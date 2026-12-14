import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildServer } from '../../../apps/server/dist/index.js';
import { computeTotpCode } from '../../../apps/server/dist/auth/totp.js';

function makeTempDirs() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-auth-test-'));
  const webDistDir = path.join(base, 'web-dist');
  fs.mkdirSync(webDistDir, { recursive: true });
  fs.writeFileSync(path.join(webDistDir, 'index.html'), '<!doctype html><html><body><div id="root"></div></body></html>', 'utf8');
  return {
    base,
    vaultDir: path.join(base, 'vault'),
    ttrpgDir: path.join(base, 'ttrpg'),
    webDistDir,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

function sendRawHttpRequest(port: number, rawRequest: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.write(rawRequest);
    });
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.on('error', reject);
    socket.setTimeout(2000, () => {
      socket.destroy();
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

test('Auth & Security: protected routes return 401, public routes work, Argon2id + TOTP + backup codes + logout + CF-Connecting-IP rate limit + security headers', async () => {
  const tmp = makeTempDirs();
  const ctx = await buildServer({
    dbPath: ':memory:',
    vaultDir: tmp.vaultDir,
    ttrpgDir: tmp.ttrpgDir,
    enableWatcher: false,
  });

  try {
    // 1. Public routes work
    const healthRes = await ctx.app.inject({ method: 'GET', url: '/api/v1/health' });
    assert.equal(healthRes.statusCode, 200);
    assert.equal(healthRes.headers['x-content-type-options'], 'nosniff');
    assert.equal(healthRes.headers['x-frame-options'], 'DENY');
    assert.equal(healthRes.headers['referrer-policy'], 'no-referrer');
    assert.equal(healthRes.headers['cache-control'], 'no-store');
    assert.equal(healthRes.json().initialized, false);

    const statusRes = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/status' });
    assert.equal(statusRes.statusCode, 200);
    assert.equal(statusRes.json().initialized, false);
    assert.equal('vaultDir' in statusRes.json(), false);

    // 2. All protected routes reject unauthenticated, invalid, and malformed Bearer requests with 401
    const protectedEndpoints: Array<{ method: 'GET' | 'POST'; url: string }> = [
      { method: 'GET', url: '/api/v1/auth/me' },
      { method: 'POST', url: '/api/v1/auth/logout' },
      { method: 'POST', url: '/api/v1/auth/password' },
      { method: 'POST', url: '/api/v1/auth/totp/enroll' },
      { method: 'POST', url: '/api/v1/auth/totp/confirm' },
      { method: 'POST', url: '/api/v1/auth/totp/disable' },
      { method: 'GET', url: '/api/v1/vault/notes' },
      { method: 'GET', url: '/api/v1/vault/search?q=test' },
      { method: 'GET', url: '/api/v1/vault/canvases' },
      { method: 'GET', url: '/api/v1/vault/links' },
      { method: 'POST', url: '/api/v1/vault/sync' },
      { method: 'POST', url: '/api/v1/vault/import-ttrpg' },
      { method: 'GET', url: '/api/v1/calendar/overlays' },
      { method: 'GET', url: '/api/v1/mihogar/health' },
      { method: 'GET', url: '/api/v1/calendar/health' },
      { method: 'GET', url: '/api/v1/did/health' },
      { method: 'GET', url: '/api/v1/finance/health' },
      { method: 'GET', url: '/api/v1/mindspace/health' },
      { method: 'GET', url: '/api/v1/copilot/health' },
      { method: 'GET', url: '/api/v1/nonexistent' },
    ];

    for (const ep of protectedEndpoints) {
      const noAuth = await ctx.app.inject({ method: ep.method, url: ep.url });
      assert.equal(noAuth.statusCode, 401, `Expected 401 without auth on ${ep.method} ${ep.url}`);

      const badToken = await ctx.app.inject({
        method: ep.method,
        url: ep.url,
        headers: { authorization: 'Bearer ads_invalidtokenvalue00000000000000000000000000000' },
      });
      assert.equal(badToken.statusCode, 401, `Expected 401 with invalid token on ${ep.method} ${ep.url}`);

      const malformed = await ctx.app.inject({
        method: ep.method,
        url: ep.url,
        headers: { authorization: 'Basic dXNlcjpwYXNz' },
      });
      assert.equal(malformed.statusCode, 401, `Expected 401 with malformed header on ${ep.method} ${ep.url}`);
    }

    // 3. Initial owner setup stores Argon2id PHC hash and returns 256-bit Bearer token
    const setupRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: {
        username: 'owner',
        displayName: 'Prime Owner',
        password: 'SuperSecurePassword!2026',
      },
    });
    assert.equal(setupRes.statusCode, 201);
    const setupBody = setupRes.json();
    assert.ok(setupBody.token.startsWith('ads_'));
    assert.ok(setupBody.token.length >= 47);

    const userRow = ctx.db
      .prepare(`SELECT password_hash FROM users WHERE username = ?`)
      .get('owner') as { password_hash: string };
    assert.ok(userRow.password_hash.startsWith('$argon2id$v=19$'));

    // Second setup must return 409
    const secondSetup = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: {
        username: 'attacker',
        displayName: 'Attacker',
        password: 'AnotherPassword123!',
      },
    });
    assert.equal(secondSetup.statusCode, 409);

    // Authenticated request works and returns 200
    const token1 = setupBody.token as string;
    const meRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token1}` },
    });
    assert.equal(meRes.statusCode, 200);
    assert.equal(meRes.json().username, 'owner');
    assert.equal(meRes.json().vaultDir, fs.realpathSync(tmp.vaultDir));

    const overlaysRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/calendar/overlays?from=2026-01-01&to=2026-12-31',
      headers: { authorization: `Bearer ${token1}` },
    });
    assert.equal(overlaysRes.statusCode, 200);
    assert.deepEqual(overlaysRes.json().financeDeadlines, []);
    assert.deepEqual(overlaysRes.json().didFrontHistory, []);

    // 4. TOTP 2FA enroll -> confirm -> challenge -> backup codes -> disable
    const enrollRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/enroll',
      headers: { authorization: `Bearer ${token1}` },
    });
    assert.equal(enrollRes.statusCode, 200);
    const { secret, otpauthUri, qrDataUrl } = enrollRes.json() as {
      secret: string;
      otpauthUri: string;
      qrDataUrl: string;
    };
    assert.ok(otpauthUri.startsWith('otpauth://totp/'));
    assert.ok(qrDataUrl.startsWith('data:image/png;base64,'));

    // Confirm using step - 1 so we can immediately test same-step replay rejection AND valid step login
    const confirmStep = Math.floor(Date.now() / 1000 / 30) - 1;
    const confirmTotp = computeTotpCode(secret, confirmStep);
    const confirmRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/confirm',
      headers: { authorization: `Bearer ${token1}` },
      payload: { code: confirmTotp },
    });
    assert.equal(confirmRes.statusCode, 200);
    const { enabled, backupCodes } = confirmRes.json() as { enabled: boolean; backupCodes: string[] };
    assert.equal(enabled, true);
    assert.equal(backupCodes.length, 8);

    // ADV-04: Replaying the /totp/confirm code on /login in the same step MUST fail with 401
    const replayConfirmLogin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        username: 'owner',
        password: 'SuperSecurePassword!2026',
        totpCode: confirmTotp,
      },
    });
    assert.equal(replayConfirmLogin.statusCode, 401);

    // Login without totpCode returns 401 totpRequired: true
    const loginNoTotp = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'owner', password: 'SuperSecurePassword!2026' },
    });
    assert.equal(loginNoTotp.statusCode, 401);
    assert.equal(loginNoTotp.json().totpRequired, true);

    // Login with distinct next TOTP step succeeds once, and same-step replay MUST return 401
    const loginStep = confirmStep + 1;
    const loginCode = computeTotpCode(secret, loginStep);
    const loginWithTotp = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        username: 'owner',
        password: 'SuperSecurePassword!2026',
        totpCode: loginCode,
      },
    });
    assert.equal(loginWithTotp.statusCode, 200);
    const token2 = loginWithTotp.json().token as string;
    assert.ok(token2.startsWith('ads_'));

    const replayLogin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        username: 'owner',
        password: 'SuperSecurePassword!2026',
        totpCode: loginCode,
      },
    });
    assert.equal(replayLogin.statusCode, 401);

    // Login with single-use backup code succeeds once, fails on reuse
    const backupOnce = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        username: 'owner',
        password: 'SuperSecurePassword!2026',
        backupCode: backupCodes[0],
      },
    });
    assert.equal(backupOnce.statusCode, 200);

    const backupReuse = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        username: 'owner',
        password: 'SuperSecurePassword!2026',
        backupCode: backupCodes[0],
      },
    });
    assert.equal(backupReuse.statusCode, 401);

    // Re-enrolling TOTP when already enabled requires currentPassword + valid 2FA (and blocks replay)
    const rotateNoAuth = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/enroll',
      headers: { authorization: `Bearer ${token2}` },
    });
    assert.equal(rotateNoAuth.statusCode, 401);

    const rotateReplay = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/enroll',
      headers: { authorization: `Bearer ${token2}` },
      payload: {
        currentPassword: 'SuperSecurePassword!2026',
        totpCode: loginCode,
      },
    });
    assert.equal(rotateReplay.statusCode, 401);

    const rotateWithBackup = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/enroll',
      headers: { authorization: `Bearer ${token2}` },
      payload: {
        currentPassword: 'SuperSecurePassword!2026',
        backupCode: backupCodes[1],
      },
    });
    assert.equal(rotateWithBackup.statusCode, 200);
    const rotatedSecret = rotateWithBackup.json().secret as string;
    assert.notEqual(rotatedSecret, secret);

    const rotatedConfirmStep = Math.floor(Date.now() / 1000 / 30) - 1;
    const rotatedConfirmCode = computeTotpCode(rotatedSecret, rotatedConfirmStep);
    const confirmRotated = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/confirm',
      headers: { authorization: `Bearer ${token2}` },
      payload: { code: rotatedConfirmCode },
    });
    assert.equal(confirmRotated.statusCode, 200);
    const rotatedBackupCodes = confirmRotated.json().backupCodes as string[];

    // Replay of rotated confirm step on /login MUST return 401
    const replayRotatedConfirm = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        username: 'owner',
        password: 'SuperSecurePassword!2026',
        totpCode: rotatedConfirmCode,
      },
    });
    assert.equal(replayRotatedConfirm.statusCode, 401);

    // Disable 2FA rejects replayed step after login, succeeds with next step or backup code
    const rotatedStep = rotatedConfirmStep + 1;
    const rotatedLoginCode = computeTotpCode(rotatedSecret, rotatedStep);
    const loginRotated = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        username: 'owner',
        password: 'SuperSecurePassword!2026',
        totpCode: rotatedLoginCode,
      },
    });
    assert.equal(loginRotated.statusCode, 200);

    const disableReplay = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/disable',
      headers: { authorization: `Bearer ${token2}` },
      payload: {
        password: 'SuperSecurePassword!2026',
        code: rotatedLoginCode,
      },
    });
    assert.equal(disableReplay.statusCode, 401);

    const disableRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/disable',
      headers: { authorization: `Bearer ${token2}` },
      payload: {
        password: 'SuperSecurePassword!2026',
        backupCode: rotatedBackupCodes[0],
      },
    });
    assert.equal(disableRes.statusCode, 200);
    assert.equal(disableRes.json().enabled, false);

    // 5. Token revocation on logout
    const logoutRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { authorization: `Bearer ${token1}` },
    });
    assert.equal(logoutRes.statusCode, 200);

    const afterLogout = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token1}` },
    });
    assert.equal(afterLogout.statusCode, 401);

    // 6. CF-Connecting-IP rate limiting (429) on loopback & anti-spoof on non-loopback
    for (let i = 0; i < 5; i++) {
      const fail = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        remoteAddress: '127.0.0.1',
        headers: { 'cf-connecting-ip': '203.0.113.10' },
        payload: { username: 'owner', password: 'WrongPassword' },
      });
      assert.equal(fail.statusCode, 401);
    }

    const locked = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      remoteAddress: '127.0.0.1',
      headers: { 'cf-connecting-ip': '203.0.113.10' },
      payload: { username: 'owner', password: 'WrongPassword' },
    });
    assert.equal(locked.statusCode, 429);
    assert.ok(Number(locked.headers['retry-after']) >= 1);

    // Distinct CF-Connecting-IP over loopback is NOT locked out
    const otherCfIp = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      remoteAddress: '127.0.0.1',
      headers: { 'cf-connecting-ip': '203.0.113.11' },
      payload: { username: 'owner', password: 'WrongPassword' },
    });
    assert.equal(otherCfIp.statusCode, 401);

    // Non-loopback remoteAddress MUST NOT trust spoofed CF-Connecting-IP
    for (let i = 0; i < 5; i++) {
      const nonLoopFail = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        remoteAddress: '198.51.100.77',
        headers: { 'cf-connecting-ip': `192.0.2.${i + 1}` },
        payload: { username: 'owner', password: 'WrongPassword' },
      });
      assert.equal(nonLoopFail.statusCode, 401);
    }
    const nonLoopLocked = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      remoteAddress: '198.51.100.77',
      headers: { 'cf-connecting-ip': '192.0.2.99' },
      payload: { username: 'owner', password: 'WrongPassword' },
    });
    assert.equal(nonLoopLocked.statusCode, 429);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Auth Rate Limiting (ADV-04): /auth/password, /totp/confirm, and /totp/disable lock out after repeated failures with 429', async () => {
  const tmp = makeTempDirs();
  const ctx = await buildServer({
    dbPath: ':memory:',
    vaultDir: tmp.vaultDir,
    ttrpgDir: tmp.ttrpgDir,
    enableWatcher: false,
  });

  try {
    const setupRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: {
        username: 'owner',
        displayName: 'Owner',
        password: 'SuperSecurePassword!2026',
      },
    });
    assert.equal(setupRes.statusCode, 201);
    const token = setupRes.json().token as string;
    const authHeader = { authorization: `Bearer ${token}` };

    // 1. /api/v1/auth/password rate limiting (IP A locked at 6th, IP B unaffected)
    for (let i = 0; i < 5; i += 1) {
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/password',
        remoteAddress: '127.0.0.1',
        headers: { ...authHeader, 'cf-connecting-ip': '203.0.113.51' },
        payload: { currentPassword: 'WrongPassword!123', newPassword: 'NewPassword!2026' },
      });
      assert.equal(res.statusCode, 401);
    }
    const pwLocked = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password',
      remoteAddress: '127.0.0.1',
      headers: { ...authHeader, 'cf-connecting-ip': '203.0.113.51' },
      payload: { currentPassword: 'SuperSecurePassword!2026', newPassword: 'NewPassword!2026' },
    });
    assert.equal(pwLocked.statusCode, 429);
    assert.ok(Number(pwLocked.headers['retry-after']) >= 1);

    // 2. /api/v1/auth/totp/confirm rate limiting on isolated IP C
    const enrollRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/enroll',
      headers: authHeader,
    });
    assert.equal(enrollRes.statusCode, 200);
    const secret = enrollRes.json().secret as string;

    for (let i = 0; i < 5; i += 1) {
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/totp/confirm',
        remoteAddress: '127.0.0.1',
        headers: { ...authHeader, 'cf-connecting-ip': '203.0.113.52' },
        payload: { code: '000000' },
      });
      assert.equal(res.statusCode, 401);
    }
    const confirmLocked = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/confirm',
      remoteAddress: '127.0.0.1',
      headers: { ...authHeader, 'cf-connecting-ip': '203.0.113.52' },
      payload: { code: computeTotpCode(secret, Math.floor(Date.now() / 1000 / 30)) },
    });
    assert.equal(confirmLocked.statusCode, 429);
    assert.ok(Number(confirmLocked.headers['retry-after']) >= 1);

    // Confirm validly from clean IP D
    const confirmOk = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/confirm',
      remoteAddress: '127.0.0.1',
      headers: { ...authHeader, 'cf-connecting-ip': '203.0.113.53' },
      payload: { code: computeTotpCode(secret, Math.floor(Date.now() / 1000 / 30) - 1) },
    });
    assert.equal(confirmOk.statusCode, 200);

    // 3. /api/v1/auth/totp/disable rate limiting on isolated IP E
    for (let i = 0; i < 5; i += 1) {
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/totp/disable',
        remoteAddress: '127.0.0.1',
        headers: { ...authHeader, 'cf-connecting-ip': '203.0.113.54' },
        payload: { password: 'WrongPassword!123', code: '000000' },
      });
      assert.equal(res.statusCode, 401);
    }
    const disableLocked = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/disable',
      remoteAddress: '127.0.0.1',
      headers: { ...authHeader, 'cf-connecting-ip': '203.0.113.54' },
      payload: {
        password: 'SuperSecurePassword!2026',
        code: computeTotpCode(secret, Math.floor(Date.now() / 1000 / 30)),
      },
    });
    assert.equal(disableLocked.statusCode, 429);
    assert.ok(Number(disableLocked.headers['retry-after']) >= 1);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('HTTP/WS/CORS Hardening: rejects WebSocket upgrades on non-WS routes, blocks //api and /API SPA fallthrough, restricts CORS origins', async () => {
  const tmp = makeTempDirs();
  const ctx = await buildServer({
    dbPath: ':memory:',
    vaultDir: tmp.vaultDir,
    ttrpgDir: tmp.ttrpgDir,
    webDistDir: tmp.webDistDir,
    enableWatcher: false,
  });

  try {
    const setupRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: {
        username: 'owner',
        displayName: 'Owner',
        password: 'SuperSecurePassword!2026',
      },
    });
    assert.equal(setupRes.statusCode, 201);
    const token = setupRes.json().token as string;

    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = ctx.app.server.address();
    assert.ok(addr && typeof addr === 'object');
    const port = addr.port;

    // 1. Real TCP WebSocket upgrades on non-WS routes must NEVER return 101
    for (const targetPath of ['/', '/api/v1/health']) {
      const rawRes = await sendRawHttpRequest(
        port,
        `GET ${targetPath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
      assert.equal(rawRes.includes('101 Switching Protocols'), false, `Unexpected 101 on ${targetPath}`);
      assert.match(rawRes, /^HTTP\/1\.1 426 /);
    }

    // Unauthenticated WS upgrade on /api/v1/copilot/ws must return 401
    const copilotWsUnauth = await sendRawHttpRequest(
      port,
      `GET /api/v1/copilot/ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
    assert.match(copilotWsUnauth, /^HTTP\/1\.1 401 /);

    // Authenticated WS upgrade on non-WS protected route returns 426
    const vaultWsAuth = await sendRawHttpRequest(
      port,
      `GET /api/v1/vault/notes HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${token}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
    assert.match(vaultWsAuth, /^HTTP\/1\.1 426 /);

    // 2. Non-canonical API paths must return 401 + Cache-Control: no-store, not SPA index.html (200)
    for (const nonCanonical of [
      '//api/v1/vault/notes',
      '/api',
      '/API/v1/vault/notes',
      '/%61pi/v1/vault/notes',
      '/foo/../api/v1/vault/notes',
    ]) {
      const res = await fetch(`http://127.0.0.1:${port}${nonCanonical}`);
      assert.equal(res.status, 401, `Expected 401 on ${nonCanonical}`);
      assert.equal(res.headers.get('cache-control'), 'no-store');

      // Also verify directly via inject() without WHATWG URL client-side dot-segment normalization
      const injected = await ctx.app.inject({ method: 'GET', url: nonCanonical });
      assert.equal(injected.statusCode, 401, `Expected 401 via inject on ${nonCanonical}`);
      assert.equal(injected.headers['cache-control'], 'no-store');
    }

    // Normal SPA route still returns index.html (200)
    const spaRes = await fetch(`http://127.0.0.1:${port}/mindspace/layer/deep`);
    assert.equal(spaRes.status, 200);
    assert.ok((await spaRes.text()).includes('<div id="root">'));

    // 3. CORS restricts origin reflection to safe local/native origins
    const allowedOrigin = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { origin: 'http://localhost:5173' },
    });
    assert.equal(allowedOrigin.headers['access-control-allow-origin'], 'http://localhost:5173');

    const tauriOrigin = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { origin: 'tauri://localhost' },
    });
    assert.equal(tauriOrigin.headers['access-control-allow-origin'], 'tauri://localhost');

    const disallowedOrigin = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { origin: 'https://evil.example' },
    });
    assert.equal(disallowedOrigin.headers['access-control-allow-origin'], undefined);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});
