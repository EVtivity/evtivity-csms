// The encryption of *Enc settings for plain node scripts, which cannot import the
// TypeScript source of @evtivity/lib: the same format as its encryptString and
// decryptString (scrypt key from the passphrase and a 32-byte salt, AES-256-GCM
// with a 12-byte IV, base64 of salt, IV, auth tag and ciphertext). A unit test
// checks both directions against @evtivity/lib.

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

const SALT_LENGTH = 32;
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const KEY_LENGTH = 32;

export function encryptSettingValue(plaintext, passphrase) {
  const salt = randomBytes(SALT_LENGTH);
  const iv = randomBytes(IV_LENGTH);
  const key = scryptSync(passphrase, salt, KEY_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([salt, iv, cipher.getAuthTag(), encrypted]).toString('base64');
}

export function decryptSettingValue(encoded, passphrase) {
  const combined = Buffer.from(encoded, 'base64');
  const salt = combined.subarray(0, SALT_LENGTH);
  const iv = combined.subarray(SALT_LENGTH, SALT_LENGTH + IV_LENGTH);
  const authTag = combined.subarray(
    SALT_LENGTH + IV_LENGTH,
    SALT_LENGTH + IV_LENGTH + AUTH_TAG_LENGTH,
  );
  const encrypted = combined.subarray(SALT_LENGTH + IV_LENGTH + AUTH_TAG_LENGTH);
  const key = scryptSync(passphrase, salt, KEY_LENGTH);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}
