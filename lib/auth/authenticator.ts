import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function toBase32(secret: Buffer) {
  let result = '';
  let bits = 0;
  let buffer = 0;
  for (const byte of secret) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += BASE32_ALPHABET[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) result += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  return result;
}

export function matchAuthenticatorStep(secret: Buffer, code: string, now = Date.now()) {
  if (code.length !== 6 || !/^[0-9]{6}$/.test(code)) return null;
  const submitted = Buffer.from(code);
  const currentStep = Math.floor(now / 30_000);
  const counter = Buffer.alloc(8);
  for (const step of [currentStep, currentStep - 1, currentStep + 1]) {
    if (step < 0) continue;
    counter.writeBigUInt64BE(BigInt(step));
    const digest = createHmac('sha1', secret).update(counter).digest();
    const offset = digest[digest.length - 1] & 15;
    const value = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
    if (timingSafeEqual(submitted, Buffer.from(String(value).padStart(6, '0')))) return step;
  }
  return null;
}

function encryptionKey() {
  const key = process.env.AUTHENTICATOR_ENCRYPTION_KEY;
  if (!key || !/^[a-f0-9]{64}$/i.test(key)) {
    throw new Error('Authenticator encryption key is missing or invalid.');
  }
  return Buffer.from(key, 'hex');
}

export function encryptAuthenticatorSecret(secret: Buffer, studentId: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(Buffer.from(studentId));
  const encrypted = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function decryptAuthenticatorSecret(value: string, studentId: string) {
  const encrypted = Buffer.from(value, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), encrypted.subarray(0, 12));
  decipher.setAAD(Buffer.from(studentId));
  decipher.setAuthTag(encrypted.subarray(12, 28));
  return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]);
}
