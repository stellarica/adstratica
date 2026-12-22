import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ENC_PREFIX = 'enc:v1:';
const ephemeralKeys = new Map<string, Buffer>();

/**
 * Resolves a 32-byte AES-256-GCM key for encrypting Discord secrets at rest.
 * Priority: ADSTRATICA_SECRET_KEY env var -> persisted key file in dataDir -> ephemeral in-memory key.
 */
export function resolveDiscordSecretKey(dataDir: string, dbPath: string): Buffer {
  const envSecret = process.env.ADSTRATICA_SECRET_KEY?.trim();
  if (envSecret) {
    return crypto.createHash('sha256').update(envSecret, 'utf8').digest();
  }

  if (dbPath === ':memory:') {
    const cacheKey = `mem:${dataDir}`;
    let key = ephemeralKeys.get(cacheKey);
    if (!key) {
      key = crypto.randomBytes(32);
      ephemeralKeys.set(cacheKey, key);
    }
    return key;
  }

  const keyFile = path.join(dataDir, '.discord-secret.key');
  try {
    if (fs.existsSync(keyFile)) {
      const hex = fs.readFileSync(keyFile, 'utf8').trim();
      const buf = Buffer.from(hex, 'hex');
      if (buf.length === 32) {
        return buf;
      }
    }
  } catch {
    // Regenerate below if unreadable
  }

  const key = crypto.randomBytes(32);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(keyFile, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  return key;
}

export function encryptSecretAes256Gcm(plaintext: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecretAes256Gcm(ciphertext: string, key: Buffer): string {
  if (!ciphertext.startsWith(ENC_PREFIX)) {
    throw new Error('Invalid encrypted secret format');
  }
  const rest = ciphertext.slice(ENC_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted secret payload');
  }
  const iv = Buffer.from(parts[0], 'base64');
  const authTag = Buffer.from(parts[1], 'base64');
  const data = Buffer.from(parts[2], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export function maskSecretValue(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 6) return '***';
  return `${trimmed.slice(0, 3)}***${trimmed.slice(-4)}`;
}
