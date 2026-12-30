// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { certificateBlocks, holdsOtherPem, holdsPrivateKey } from '../pem.js';

const block = (label: string): string => `-----BEGIN ${label}-----\nMIIB\n-----END ${label}-----\n`;

/** A certificate named "Test Private Key Root" with a Private Key Usage Period. */
const CERT = `-----BEGIN CERTIFICATE-----
MIIB6DCCAY+gAwIBAgIDAKsSMAoGCCqGSM49BAMCMCAxHjAcBgNVBAMMFVRlc3Qg
UHJpdmF0ZSBLZXkgUm9vdDAeFw0yNjEyMjkwNDExNDFaFw0zNjEyMjYwNDExNDFa
MCAxHjAcBgNVBAMMFVRlc3QgUHJpdmF0ZSBLZXkgUm9vdDBZMBMGByqGSM49AgEG
CCqGSM49AwEHA0IABGJkcTJgu6uRX8+Jyw/gsWxdkCHmmDNOGRWoCnZGBzS5LeQi
tWnh2qTrW1vpstDrYBRFJYCZJGcS/eU4UMfSPN2jgbcwgbQwDwYDVR0TAQH/BAUw
AwEB/zAOBgNVHQ8BAf8EBAMCAgQwKwYDVR0QBCQwIoAPMjAyNjAxMDEwMDAwMDBa
gQ8yMDM2MDEwMTAwMDAwMFowZAYDVR0fBF0wWzBZoFegVYZTaHR0cDovL2NybC5l
eGFtcGxlLmNvbS9hL3ZlcnkvbG9uZy9QYXRoL1dpdGgvRGlnaXRzLzAxMjM0NTY3
ODkvYW5kL0xldHRlcnMvbGlzdC5jcmwwCgYIKoZIzj0EAwIDRwAwRAIgLgu88MNr
UCTcNJ7gmjhPEaDICTeKGZhpEhWydoppHLECIEGs+/O8C6rOUptnrO+eOFIx5klb
myRrtIUygTiF1seC
-----END CERTIFICATE-----
`;

/** What \`openssl x509 -text\` prints before it. */
const CERT_TEXT = `Certificate:
    Data:
        Version: 3 (0x2)
        Serial Number: 43794 (0xab12)
        Signature Algorithm: ecdsa-with-SHA256
        Issuer: CN=Test Private Key Root
        Validity
            Not Before: Dec 29 04:11:41 2026 GMT
            Not After : Dec 26 04:11:41 2036 GMT
        Subject: CN=Test Private Key Root
        Subject Public Key Info:
            Public Key Algorithm: id-ecPublicKey
                Public-Key: (256 bit field, 128 bit security level)
                pub:
                    04:62:64:71:32:60:bb:ab:91:5f:cf:89:cb:0f:e0:b1:
                    6c:5d:90:21:e6:98:33:4e:19:15:a8:0a:76:46:07:34:
                    b9:2d:e4:22:b5:69:e1:da:a4:eb:5b:5b:e9:b2:d0:eb:
                    60:14:45:25:80:99:24:67:12:fd:e5:38:50:c7:d2:3c:
                    dd
                ASN1 OID: prime256v1
                NIST CURVE: P-256
        X509v3 extensions:
            X509v3 Basic Constraints: critical
                CA:TRUE
            X509v3 Key Usage: critical
                Certificate Sign
            X509v3 Private Key Usage Period: 
                Not Before: Jan  1 00:00:00 2026 GMT, Not After: Jan  1 00:00:00 2036 GMT
            X509v3 CRL Distribution Points: 
                Full Name:
                  URI:http://crl.example.com/a/very/long/Path/With/Digits/0123456789/and/Letters/list.crl

    Signature Algorithm: ecdsa-with-SHA256
    Signature Value:
        30:44:02:20:2e:0b:bc:f0:c3:6b:50:24:dc:34:9e:e0:9a:38:4f:11:a0:c8:09:37:
        8a:19:98:69:12:15:b2:76:8a:69:1c:b1:02:20:41:ac:fb:f3:bc:0b:aa:ce:52:9b:
        67:ac:ef:9e:38:52:31:e6:49:5b:9b:24:6b:b4:85:32:81:38:85:d6:c7:82
`;

/** The same certificate from \`openssl x509 -trustout -addtrust serverAuth\`. */
const TRUSTED = `Certificate may not verify: error certificate rejected
Ignoring certificate rejection error
-----BEGIN TRUSTED CERTIFICATE-----
MIIB6DCCAY+gAwIBAgIDAKsSMAoGCCqGSM49BAMCMCAxHjAcBgNVBAMMFVRlc3Qg
UHJpdmF0ZSBLZXkgUm9vdDAeFw0yNjEyMjkwNDExNDFaFw0zNjEyMjYwNDExNDFa
MCAxHjAcBgNVBAMMFVRlc3QgUHJpdmF0ZSBLZXkgUm9vdDBZMBMGByqGSM49AgEG
CCqGSM49AwEHA0IABGJkcTJgu6uRX8+Jyw/gsWxdkCHmmDNOGRWoCnZGBzS5LeQi
tWnh2qTrW1vpstDrYBRFJYCZJGcS/eU4UMfSPN2jgbcwgbQwDwYDVR0TAQH/BAUw
AwEB/zAOBgNVHQ8BAf8EBAMCAgQwKwYDVR0QBCQwIoAPMjAyNjAxMDEwMDAwMDBa
gQ8yMDM2MDEwMTAwMDAwMFowZAYDVR0fBF0wWzBZoFegVYZTaHR0cDovL2NybC5l
eGFtcGxlLmNvbS9hL3ZlcnkvbG9uZy9QYXRoL1dpdGgvRGlnaXRzLzAxMjM0NTY3
ODkvYW5kL0xldHRlcnMvbGlzdC5jcmwwCgYIKoZIzj0EAwIDRwAwRAIgLgu88MNr
UCTcNJ7gmjhPEaDICTeKGZhpEhWydoppHLECIEGs+/O8C6rOUptnrO+eOFIx5klb
myRrtIUygTiF1seCMAwwCgYIKwYBBQUHAwE=
-----END TRUSTED CERTIFICATE-----
`;

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const der = (type: 'pkcs8' | 'sec1'): string =>
  privateKey.export({ format: 'der', type }).toString('base64');
const wrap = (base64: string, eol = '\n'): string =>
  (base64.match(/.{1,64}/g) ?? []).join(eol) + eol;

describe('certificate texts', () => {
  it.each([
    ['nothing', ''],
    ['a word', 'text'],
    ['a certificate', CERT],
    ['a chain', CERT + CERT],
    ['the output of openssl x509 -text', CERT_TEXT + CERT],
    ['a comment that names a private key', `# private key: see the safe\n${CERT}`],
    ['the attributes of a PKCS #12 export', `Bag Attributes\n    localKeyID: 01 5A \n${CERT}`],
    ['Windows line ends', CERT.replaceAll('\n', '\r\n')],
    ['the old label', CERT.replaceAll('CERTIFICATE', 'X509 CERTIFICATE')],
    ['a trusted certificate', TRUSTED],
  ])('takes %s', (_what, value) => {
    expect(holdsOtherPem(value)).toBe(false);
    expect(holdsPrivateKey(value)).toBe(false);
  });

  const jwk = privateKey.export({ format: 'jwk' });
  it.each([
    ['a PKCS #8 key', privateKey.export({ format: 'pem', type: 'pkcs8' })],
    ['a PKCS #1 key', rsa.export({ format: 'pem', type: 'pkcs1' })],
    [
      'an encrypted key',
      privateKey.export({ format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase: 'x' }),
    ],
    ['a key without its first and last line', wrap(der('pkcs8'))],
    ['the same with Windows line ends', wrap(der('sec1'), '\r\n')],
    ['a key on one line', der('pkcs8')],
    [
      'an encrypted key without its first and last line',
      wrap(
        privateKey
          .export({ format: 'der', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase: 'x' })
          .toString('base64'),
      ),
    ],
    [
      'a key under the label of a certificate',
      `-----BEGIN CERTIFICATE-----\n${wrap(der('pkcs8'))}-----END CERTIFICATE-----\n`,
    ],
    ['a JWK', JSON.stringify(jwk)],
    ['a JWK on several lines', JSON.stringify(jwk, null, 2)],
    ['a symmetric JWK', '{"kty":"oct","k":"GawgguFyGrWKav7AX4VKUg"}'],
    ['a service account file', '{ "private_key": "x" }'],
    ['a damaged first line', '----- begin private key -----\nMIIB'],
    ['a damaged last line', 'MIIB\n-----END PRIVATE KEY-----'],
    [
      'a PuTTY key',
      'PuTTY-User-Key-File-3: ecdsa-sha2-nistp256\nEncryption: none\nPrivate-Lines: 1\nAAAAIQC7\n',
    ],
    ['the output of openssl pkey -text', 'Private-Key: (256 bit)\npriv:\n    00:a1:b2\n'],
  ])('finds %s, alone and beside a certificate', (_what, key) => {
    for (const text of [key, CERT + key, `${key}\n${CERT}`]) {
      expect(holdsPrivateKey(text)).toBe(true);
      expect(holdsOtherPem(text)).toBe(true);
    }
  });

  it.each([
    ['a public key', publicKey.export({ format: 'pem', type: 'spki' })],
    ['a certificate request', block('CERTIFICATE REQUEST')],
    ['32 bytes as base64', 'q83vEjRWeJq83vEjRWeJq83vEjRWeJq83vEjRWeJq80='],
    ['32 bytes as hex', 'a1b2c3d4'.repeat(8)],
    ['the public part of a JWK', '{"kty":"EC","crv":"P-256"}'],
  ])('refuses %s beside a certificate, which is no private key', (_what, other) => {
    expect(holdsOtherPem(CERT + other)).toBe(true);
    expect(holdsPrivateKey(CERT + other)).toBe(false);
  });
});

describe('certificateBlocks', () => {
  it('keeps the certificates and drops the text around them', () => {
    expect(certificateBlocks(`${CERT_TEXT}${CERT}note\n${CERT}`)).toBe(CERT + CERT);
  });

  it('leaves a plain chain as it is', () => {
    expect(certificateBlocks(CERT + CERT)).toBe(CERT + CERT);
    expect(certificateBlocks(CERT.trimEnd())).toBe(CERT.trimEnd());
  });

  it('writes Windows line ends and the older labels as plain certificates', () => {
    expect(certificateBlocks(CERT.replaceAll('\n', '\r\n'))).toBe(CERT);
    expect(certificateBlocks(CERT.replaceAll('CERTIFICATE', 'X509 CERTIFICATE'))).toBe(CERT);
  });

  it('drops the trust settings of a trusted certificate', () => {
    const plain = certificateBlocks(TRUSTED) ?? '';
    expect(plain).toBe(CERT);
    expect(new X509Certificate(plain).subject).toBe('CN=Test Private Key Root');
  });

  it('finds none in another text', () => {
    expect(certificateBlocks('text')).toBeNull();
    expect(certificateBlocks(block('PUBLIC KEY'))).toBeNull();
  });
});
