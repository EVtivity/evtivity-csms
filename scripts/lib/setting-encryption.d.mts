// Types for setting-encryption.mjs, which plain node runs without a build step.

export function encryptSettingValue(plaintext: string, passphrase: string): string;
export function decryptSettingValue(encoded: string, passphrase: string): string;
