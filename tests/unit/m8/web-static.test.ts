import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildServer } from '../../../apps/server/dist/index.js';

test('Web static serving: picks up assets rebuilt after startup and never answers missing assets with index.html', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-web-static-test-'));
  const webDistDir = path.join(base, 'web-dist');
  fs.mkdirSync(path.join(webDistDir, 'assets'), { recursive: true });
  fs.writeFileSync(
    path.join(webDistDir, 'index.html'),
    '<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/index-old.js"></script></body></html>',
    'utf8',
  );
  fs.writeFileSync(path.join(webDistDir, 'assets', 'index-old.js'), 'console.log("old");', 'utf8');

  const ctx = await buildServer({
    dbPath: ':memory:',
    vaultDir: path.join(base, 'vault'),
    ttrpgDir: path.join(base, 'ttrpg'),
    webDistDir,
    enableWatcher: false,
  });

  try {
    const oldAsset = await ctx.app.inject({ method: 'GET', url: '/assets/index-old.js' });
    assert.equal(oldAsset.statusCode, 200);
    assert.match(String(oldAsset.headers['content-type']), /javascript/);

    // Simulate `vite build` / OTA web bundle swap while the server keeps running
    fs.rmSync(path.join(webDistDir, 'assets', 'index-old.js'));
    fs.writeFileSync(path.join(webDistDir, 'assets', 'index-new.js'), 'console.log("new");', 'utf8');
    fs.writeFileSync(path.join(webDistDir, 'assets', 'index-new.css'), 'body{}', 'utf8');

    const newAsset = await ctx.app.inject({ method: 'GET', url: '/assets/index-new.js' });
    assert.equal(newAsset.statusCode, 200, 'asset created after startup must be served');
    assert.match(String(newAsset.headers['content-type']), /javascript/);
    assert.equal(newAsset.body, 'console.log("new");');
    const newCss = await ctx.app.inject({ method: 'GET', url: '/assets/index-new.css' });
    assert.equal(newCss.statusCode, 200);
    assert.match(String(newCss.headers['content-type']), /text\/css/);

    // Missing assets / file-like paths must 404, not fall back to index.html (white screen)
    for (const url of ['/assets/index-old.js', '/assets/missing.css', '/favicon-missing.png', '/missing.js']) {
      const res = await ctx.app.inject({ method: 'GET', url });
      assert.equal(res.statusCode, 404, `expected 404 for ${url}`);
      assert.doesNotMatch(String(res.headers['content-type'] ?? ''), /text\/html/, `no HTML for ${url}`);
    }

    // Client-side routes still get the SPA shell
    for (const url of ['/', '/mindspace', '/settings/updates', '/share/abc123']) {
      const res = await ctx.app.inject({ method: 'GET', url });
      assert.equal(res.statusCode, 200, `expected SPA shell for ${url}`);
      assert.match(String(res.headers['content-type']), /text\/html/);
      assert.match(res.body, /<div id="root">/);
    }

    // API routes are unaffected by the static wildcard
    const health = await ctx.app.inject({ method: 'GET', url: '/api/v1/health' });
    assert.equal(health.statusCode, 200);
    const unknownApi = await ctx.app.inject({ method: 'GET', url: '/api/v1/does-not-exist' });
    assert.equal(unknownApi.statusCode, 401);
  } finally {
    await ctx.app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
