import crypto from 'node:crypto';

const ARGON2_MEMORY_KIB = 65536;
const ARGON2_PASSES = 3;
const ARGON2_PARALLELISM = 1;
const ARGON2_TAG_LEN = 32;
const SALT_LEN = 16;

function toUnpaddedBase64(buf: Buffer): string {
  return buf.toString('base64').replace(/=+$/g, '');
}

function fromBase64(b64: string): Buffer {
  const padLen = (4 - (b64.length % 4)) % 4;
  return Buffer.from(b64 + '='.repeat(padLen), 'base64');
}

function deriveArgon2id(password: string, salt: Buffer, memory: number, passes: number, parallelism: number, tagLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    (crypto as unknown as {
      argon2: (
        algorithm: 'argon2id',
        parameters: {
          message: Buffer;
          nonce: Buffer;
          parallelism: number;
          memory: number;
          passes: number;
          tagLength: number;
        },
        callback: (err: Error | null, derivedKey: Buffer) => void,
      ) => void;
    }).argon2(
      'argon2id',
      {
        message: Buffer.from(password, 'utf8'),
        nonce: salt,
        parallelism,
        memory,
        passes,
        tagLength,
      },
      (err, derivedKey) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(derivedKey);
      },
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(SALT_LEN);
  const hash = await deriveArgon2id(
    password,
    salt,
    ARGON2_MEMORY_KIB,
    ARGON2_PASSES,
    ARGON2_PARALLELISM,
    ARGON2_TAG_LEN,
  );
  return `$argon2id$v=19$m=${ARGON2_MEMORY_KIB},t=${ARGON2_PASSES},p=${ARGON2_PARALLELISM}$${toUnpaddedBase64(salt)}$${toUnpaddedBase64(hash)}`;
}

export async function verifyPassword(password: string, storedPhc: string): Promise<boolean> {
  const parts = storedPhc.split('$');
  if (parts.length !== 6) return false;
  const [, algo, versionPart, paramsPart, saltB64, hashB64] = parts;
  if (algo !== 'argon2id' || versionPart !== 'v=19') return false;

  const paramMap = new Map<string, number>();
  for (const segment of paramsPart.split(',')) {
    const [k, v] = segment.split('=');
    const num = Number(v);
    if (!k || !Number.isInteger(num)) return false;
    paramMap.set(k, num);
  }

  const memory = paramMap.get('m');
  const passes = paramMap.get('t');
  const parallelism = paramMap.get('p');
  if (
    memory === undefined ||
    passes === undefined ||
    parallelism === undefined ||
    memory < 8192 ||
    memory > 1048576 ||
    passes < 1 ||
    passes > 20 ||
    parallelism < 1 ||
    parallelism > 16
  ) {
    return false;
  }

  const salt = fromBase64(saltB64);
  const expected = fromBase64(hashB64);
  if (salt.length < 8 || expected.length < 16 || expected.length > 64) {
    return false;
  }

  const derived = await deriveArgon2id(password, salt, memory, passes, parallelism, expected.length);
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}
