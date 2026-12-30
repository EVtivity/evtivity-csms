// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What a pasted certificate text holds, decided by its structure and not by its words: the
// output of `openssl x509 -text` or a comment that speaks about a private key is harmless, a key
// is not. Browser-safe, so the CSMS checks the field with the same rules as the API.

/** A complete certificate block, also with the older labels OpenSSL reads. */
const CERTIFICATE_BLOCK =
  /-----BEGIN (X509 |TRUSTED )?CERTIFICATE-----([A-Za-z0-9+/=\s]*)-----END \1?CERTIFICATE-----/g;

/** The other ways to write a private key: PuTTY, `openssl pkey -text`, a JWK, a key in JSON. */
const KEY_MARKERS = [
  /--\s{0,10}(?:BEGIN|END)[^-\n]{0,60}PRIVATE KEY/i,
  /PRIVATE KEY(?: BLOCK)?\s{0,10}--/i,
  /PuTTY-User-Key-File|Private-(?:Lines|MAC|Hash)[ \t]*:/i,
  /^[ \t]*(?:RSA )?Private-Key[ \t]*:|^[ \t]*(?:privateExponent|priv)[ \t]*:/im,
  /["'](?:d|k)["']\s{0,10}:\s{0,10}["'][\w+/=-]{16,}["']/,
  /["']private_?key["']\s{0,10}:/i,
];

const OTHER_BLOCK = /--\s{0,10}(?:BEGIN|END)\s{1,10}(?!(?:X509 |TRUSTED )?CERTIFICATE\s*-)/i;

function decode(base64: string): number[] {
  try {
    return Array.from(atob(base64), (c) => c.charCodeAt(0));
  } catch {
    // fail-open: a text that does not decode is no DER structure
    return [];
  }
}

/** Header size and content length of the DER element at the start; null for anything else. */
function derSequence(bytes: readonly number[]): { header: number; length: number } | null {
  const first = bytes[1];
  if (bytes[0] !== 0x30 || first == null) return null;
  if (first < 0x80) return { header: 2, length: first };
  const size = first & 0x7f;
  if (size === 0 || size > 3 || bytes.length < 2 + size) return null;
  return {
    header: 2 + size,
    length: bytes.slice(2, 2 + size).reduce((sum, byte) => sum * 256 + byte, 0),
  };
}

/** PKCS #5 encryption, the algorithm of an encrypted PKCS #8 key. */
const PKCS5 = '06092a864886f70d0105';

/**
 * Whether a base64 text starts like a private key: a sequence that opens with a version number
 * (PKCS #1, SEC 1, PKCS #8, PKCS #12) or with a password encryption. A certificate and a public
 * key open with another sequence.
 */
function startsLikeKey(base64: string): boolean {
  const bytes = decode(base64.slice(0, 32));
  const outer = derSequence(bytes);
  if (outer == null) return false;
  const inner = bytes.slice(outer.header);
  if (inner[0] === 0x02 && inner[1] === 0x01 && [0, 1, 3].includes(inner[2] ?? -1)) return true;
  const algorithm = derSequence(inner);
  if (algorithm == null) return false;
  const oid = inner.slice(algorithm.header, algorithm.header + PKCS5.length / 2);
  return oid.map((byte) => byte.toString(16).padStart(2, '0')).join('') === PKCS5;
}

/** Whether a text holds a private key in any form (fields that take a public key, the log). */
export function holdsPrivateKey(value: string): boolean {
  if (KEY_MARKERS.some((marker) => marker.test(value))) return true;
  // The base64 of a DER key, also under the label of a certificate.
  for (const [start] of value.matchAll(/(?<![A-Za-z0-9+/])M[A-Za-z0-9+/]{31}/g)) {
    if (startsLikeKey(start)) return true;
  }
  return false;
}

/** Base64 mixes upper case, lower case and digits; words, separators and paths do not. */
const mixed = (text: string): boolean =>
  /[A-Z]/.test(text) && /[a-z]/.test(text) && /\d/.test(text);

/** The base64 length of 32 bytes, the smallest private key in use. */
const KEY_LENGTH = 43;

/** A text long enough to be a key: one run, or lines that hold nothing else. */
function holdsLongData(text: string): boolean {
  if (/(?<![0-9a-f])[0-9a-f]{64}/i.test(text)) return true;
  if ((text.match(/[\w+/-]{43,}/g) ?? []).some(mixed)) return true;
  let lines = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    lines = /^[\w+/-]{16,}={0,2}$/.test(line) ? lines + line : '';
    if (lines.length >= KEY_LENGTH && mixed(lines)) return true;
  }
  return false;
}

/**
 * Whether a pasted certificate text also holds something that must never be stored, shown or sent
 * with it: a private key in any form, another PEM block (a certificate request) or a long encoded
 * text outside a certificate block.
 */
export function holdsOtherPem(value: string): boolean {
  if (holdsPrivateKey(value)) return true;
  const outside = value
    .replace(CERTIFICATE_BLOCK, '\n')
    // The web addresses `openssl x509 -text` prints (CRL, OCSP) can be long.
    .replace(/\bhttps?:\/\/\S+/gi, '');
  return (
    OTHER_BLOCK.test(outside) || /["']kty["']\s{0,10}:/.test(outside) || holdsLongData(outside)
  );
}

/** The certificate alone: a trusted certificate has the settings of OpenSSL behind it. */
function withoutTrustSettings(body: string): string {
  const bytes = decode(body.replace(/\s+/g, ''));
  const outer = derSequence(bytes);
  if (outer == null) return body;
  const der = bytes.slice(0, outer.header + outer.length);
  const base64 = btoa(der.map((byte) => String.fromCharCode(byte)).join(''));
  return `\n${(base64.match(/.{1,64}/g) ?? []).join('\n')}\n`;
}

/**
 * The certificates of a pasted text and nothing else, each as a `CERTIFICATE` block with plain
 * line ends; null when it holds none.
 */
export function certificateBlocks(value: string): string | null {
  const blocks = [...value.matchAll(CERTIFICATE_BLOCK)].map(([, label, body = '']) => {
    const lines = label === 'TRUSTED ' ? withoutTrustSettings(body) : body;
    const plain = lines.replace(/[ \t]*(?:\r\n?|\n)[ \t]*/g, '\n');
    return `-----BEGIN CERTIFICATE-----${plain}-----END CERTIFICATE-----`;
  });
  if (blocks.length === 0) return null;
  return blocks.join('\n') + (/\n\s*$/.test(value) ? '\n' : '');
}
