// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The checks of an authority the operator imports to sign charger certificates. A problem is a
// code: the page has the text, and nothing of the private key or its password can be in it.

import 'reflect-metadata';
import crypto, { X509Certificate } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import { certificateBlocks, signingAlgorithmOf } from './ca-common.js';
import { MAX_ORGANIZATION_LENGTH, issueChargerCertificate } from './charger-ca.js';
import type { ChargerCa } from './charger-ca.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** 13 months: a charger certificate lives 365 days and never outlives its authority. */
export const MIN_REMAINING_DAYS = 396;
const NAME_CONSTRAINTS = '2.5.29.30';
const PRIVATE_KEY = /-----BEGIN ([A-Z0-9 ]*)PRIVATE KEY-----[\s\S]+?-----END \1PRIVATE KEY-----/g;

export const CHARGER_CA_PROBLEMS = [
  'certificate_unreadable',
  'no_authority',
  'no_client_certificates',
  'not_valid_yet',
  'ended',
  'ends_too_soon',
  'chain_unreadable',
  'chain_incomplete',
  'chain_not_needed',
  'chain_not_allowed',
  'chain_ends_first',
  'key_unreadable',
  'password_required',
  'wrong_password',
  'key_not_accepted',
  'other_key',
  'organization_name',
  'cannot_sign',
] as const;
export type ChargerCaProblem = (typeof CHARGER_CA_PROBLEMS)[number];

export interface ChargerCaImport {
  /** PEM, exactly one certificate. */
  certificate: string;
  /** The certificates above it up to its root in any order, PEM, each exactly one; none for a root. */
  chain: readonly string[];
  /** PEM, exactly one private key; without it the operator signs by hand, outside of the CSMS. */
  privateKey?: string | undefined;
  /** Of an encrypted private key; used once, never stored. */
  password?: string | undefined;
  organizationName: string;
}

export interface ImportedChargerCa {
  organizationName: string;
  certificate: string;
  /** From its issuer up to the root, PEM; null when the authority is a root. */
  chain: string | null;
  /** PKCS#8 PEM, no longer encrypted; null when it was not given. */
  privateKey: string | null;
  fingerprint: string;
  subject: string;
  issuer: string;
  serialNumber: string;
  validFrom: Date;
  validTo: Date;
  /** Whether it excludes any host names, as an authority the CSMS makes does. */
  hasNameConstraints: boolean;
}

function readOne(text: string): X509Certificate | null {
  const blocks = certificateBlocks(text);
  const [pem] = blocks;
  if (pem == null || blocks.length !== 1) return null;
  try {
    return new X509Certificate(pem);
  } catch {
    // fail-open: what does not parse is refused by the caller
    return null;
  }
}

const parsed = (cert: X509Certificate): x509.X509Certificate => new x509.X509Certificate(cert.raw);
const issued = (issuer: X509Certificate, cert: X509Certificate): boolean =>
  cert.checkIssued(issuer) && cert.verify(issuer.publicKey);

/** A CA that may sign certificates, with room for `below` authorities under it. */
function maySign(cert: X509Certificate, below: number): boolean {
  const usage = parsed(cert).getExtension(x509.KeyUsagesExtension);
  const basic = parsed(cert).getExtension(x509.BasicConstraintsExtension);
  return (
    basic?.ca === true &&
    usage != null &&
    (usage.usages & x509.KeyUsageFlags.keyCertSign) !== 0 &&
    (basic.pathLength == null || basic.pathLength >= below)
  );
}

/** An authority limited to other purposes: OpenSSL refuses the client certificates under it. */
function refusesClients(cert: X509Certificate): boolean {
  const extended = parsed(cert).getExtension(x509.ExtendedKeyUsageExtension);
  if (extended == null) return false;
  const usages = extended.usages.map(String);
  return !usages.includes(x509.ExtendedKeyUsage.clientAuth) && !usages.includes('2.5.29.37.0');
}

/** The path from the issuer of `leaf` to its root, out of `above`. */
function pathToRoot(
  leaf: X509Certificate,
  above: X509Certificate[],
): X509Certificate[] | 'chain_incomplete' | 'chain_not_needed' {
  const left = [...above];
  const path: X509Certificate[] = [];
  let current = leaf;
  while (!issued(current, current)) {
    const subject = current;
    const at = left.findIndex((cert) => issued(cert, subject));
    const [issuer] = at === -1 ? [] : left.splice(at, 1);
    if (issuer == null) return 'chain_incomplete';
    path.push(issuer);
    current = issuer;
  }
  return left.length === 0 ? path : 'chain_not_needed';
}

function readKey(
  text: string,
  password: string | undefined,
): crypto.KeyObject | 'key_unreadable' | 'password_required' | 'wrong_password' {
  const blocks = text.match(PRIVATE_KEY) ?? [];
  const [pem] = blocks;
  if (pem == null || blocks.length !== 1) return 'key_unreadable';
  const encrypted = pem.includes('ENCRYPTED');
  if (encrypted && (password == null || password === '')) return 'password_required';
  try {
    return crypto.createPrivateKey({
      key: pem,
      format: 'pem',
      ...(encrypted ? { passphrase: password } : {}),
    });
  } catch {
    // fail-open: an unreadable private key is refused, and the error of OpenSSL is not repeated
    return encrypted ? 'wrong_password' : 'key_unreadable';
  }
}

/** Signs a request made here, as the authority will for a charger. */
async function signsForChargers(ca: ChargerCa, now: Date): Promise<boolean> {
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;
  try {
    const keys = await crypto.webcrypto.subtle.generateKey(algorithm, false, ['sign', 'verify']);
    const request = await x509.Pkcs10CertificateRequestGenerator.create({
      name: [{ CN: ['EVTIVITY-TEST'] }],
      keys: keys as CryptoKeyPair,
      signingAlgorithm: algorithm,
    });
    await issueChargerCertificate(ca, request.toString('pem'), 'EVTIVITY-TEST', now, []);
    return true;
  } catch {
    // fail-open: an authority that cannot sign is refused
    return false;
  }
}

/** Checks what the operator gave; the authority ready to store, or the first problem. */
export async function checkImportedChargerCa(
  input: ChargerCaImport,
  now: Date = new Date(),
): Promise<{ ca: ImportedChargerCa } | { problem: ChargerCaProblem }> {
  const organizationName = input.organizationName.trim();
  if (organizationName === '' || organizationName.length > MAX_ORGANIZATION_LENGTH) {
    return { problem: 'organization_name' };
  }
  const cert = readOne(input.certificate);
  if (cert == null) return { problem: 'certificate_unreadable' };
  if (!maySign(cert, 0)) return { problem: 'no_authority' };
  const { notBefore, notAfter } = parsed(cert);
  if (notBefore > now) return { problem: 'not_valid_yet' };
  if (notAfter <= now) return { problem: 'ended' };
  if (notAfter.getTime() - now.getTime() < MIN_REMAINING_DAYS * DAY_MS) {
    return { problem: 'ends_too_soon' };
  }

  const above = input.chain.map(readOne);
  if (above.some((entry) => entry == null)) return { problem: 'chain_unreadable' };
  const path = pathToRoot(
    cert,
    above.filter((entry) => entry != null),
  );
  if (typeof path === 'string') return { problem: path };
  // The certificates it signs are valid until its own end at the latest, so its root must last too.
  if (path.some((entry) => parsed(entry).notAfter < notAfter || parsed(entry).notBefore > now)) {
    return { problem: 'chain_ends_first' };
  }
  if (path.some((entry, at) => !maySign(entry, at + 1))) return { problem: 'chain_not_allowed' };
  if ([cert, ...path].some(refusesClients)) return { problem: 'no_client_certificates' };

  if (signingAlgorithmOf(cert.publicKey) == null) return { problem: 'key_not_accepted' };
  const given = input.privateKey != null && input.privateKey.trim() !== '';
  const key = given ? readKey(input.privateKey ?? '', input.password) : null;
  if (typeof key === 'string') return { problem: key };
  if (key != null && !cert.checkPrivateKey(key)) return { problem: 'other_key' };
  const privateKey = key?.export({ format: 'pem', type: 'pkcs8' }) ?? null;

  const ca: ImportedChargerCa = {
    organizationName,
    certificate: cert.toString(),
    chain: path.length === 0 ? null : path.map(String).join('\n'),
    privateKey,
    fingerprint: cert.fingerprint256,
    subject: parsed(cert).subject,
    issuer: parsed(cert).issuer,
    serialNumber: cert.serialNumber,
    validFrom: notBefore,
    validTo: notAfter,
    hasNameConstraints: parsed(cert).getExtension(NAME_CONSTRAINTS) != null,
  };
  if (privateKey == null) return { ca };
  const signs = await signsForChargers({ id: '', ...ca, privateKey }, now);
  return signs ? { ca } : { problem: 'cannot_sign' };
}
