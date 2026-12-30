// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the certificate authorities of the CSMS share: the Local Controller CA
// (lc-operator-ca.ts) and the charger certificate authority (charger-ca.ts). Each keeps its own
// key, rules and storage; nothing here reads one.

// @peculiar/x509 resolves its algorithm providers through tsyringe.
import 'reflect-metadata';
import crypto, { webcrypto } from 'node:crypto';
import * as x509 from '@peculiar/x509';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

export interface SigningAlgorithm {
  importParams: EcKeyImportParams | RsaHashedImportParams;
  sign: EcdsaParams | Algorithm;
}

const CURVES: Record<string, { curve: string; hash: string }> = {
  prime256v1: { curve: 'P-256', hash: 'SHA-256' },
  secp384r1: { curve: 'P-384', hash: 'SHA-384' },
  secp521r1: { curve: 'P-521', hash: 'SHA-512' },
};

/** The WebCrypto algorithm of a private key: ECDSA P-256, P-384, P-521 or RSA of 2048 bits or more. */
export function signingAlgorithmOf(key: crypto.KeyObject): SigningAlgorithm | null {
  if (key.asymmetricKeyType === 'ec') {
    const named = CURVES[key.asymmetricKeyDetails?.namedCurve ?? ''];
    if (named == null) return null;
    return {
      importParams: { name: 'ECDSA', namedCurve: named.curve },
      sign: { name: 'ECDSA', hash: named.hash },
    };
  }
  if (key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048) {
    return {
      importParams: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      sign: { name: 'RSASSA-PKCS1-v1_5' },
    };
  }
  return null;
}

/** 16 random octets with the high bit cleared, so the INTEGER is positive. */
export function randomSerial(): string {
  const bytes = crypto.randomBytes(16);
  bytes[0] = (bytes[0] ?? 0) & 0x7f;
  return bytes.toString('hex');
}

/** The certificates of a PEM text, in its order. */
export function certificateBlocks(pem: string): string[] {
  return pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
}

/** The private key of an authority, ready to sign with its algorithm. Throws when the key type is not supported. */
export async function importSigningKey(
  privateKeyPem: string,
): Promise<{ signingKey: CryptoKey; algorithm: EcdsaParams | Algorithm }> {
  const keyObject = crypto.createPrivateKey({ key: privateKeyPem, format: 'pem' });
  const algorithm = signingAlgorithmOf(keyObject);
  if (algorithm == null) throw new Error('The CA key type is not supported');
  const der = keyObject.export({ format: 'der', type: 'pkcs8' });
  const signingKey = (await webcrypto.subtle.importKey(
    'pkcs8',
    der,
    algorithm.importParams,
    false,
    ['sign'],
  )) as CryptoKey;
  return { signingKey, algorithm: algorithm.sign };
}

/** A generated private key as PKCS#8 PEM. */
export async function privateKeyPem(key: CryptoKey): Promise<string> {
  const der = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', key));
  return crypto
    .createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
    .export({ format: 'pem', type: 'pkcs8' });
}
