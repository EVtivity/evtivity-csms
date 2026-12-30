// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The authority that signs the client certificates of chargers (security profile 3), and the one
// decision what it signs. Its own chain: never the Local Controller CA and never the Plug and
// Charge contract CA.

import 'reflect-metadata';
import crypto, { X509Certificate } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';
import { AsnConvert } from '@peculiar/asn1-schema';
import { GeneralName, GeneralSubtree, GeneralSubtrees, NameConstraints } from '@peculiar/asn1-x509';
import { CHARGER_CERTIFICATE_DAYS } from '@evtivity/lib/certificate-renewal';
import * as x509 from '@peculiar/x509';
import { chargerNameProblem } from '@evtivity/lib/charger-name';
import {
  certificateBlocks,
  importSigningKey,
  privateKeyPem,
  randomSerial,
  signingAlgorithmOf,
} from './ca-common.js';

export { chargerNameProblem };

const DAY_MS = 24 * 60 * 60 * 1000;
const AUTHORITY_YEARS = 10;
/** Certificates start a day early: the clock of a charger may be behind (A02.FR.06). */
const CLOCK_SKEW_MS = DAY_MS;
/** Certificates one charger gets in 24 hours. */
export const MAX_CERTIFICATES_PER_DAY = 5;
/** CertificateSignedRequest.certificateChain, all versions. */
const MAX_CHAIN_LENGTH = 10_000;
/** ub-organization-name (RFC 5280). */
export const MAX_ORGANIZATION_LENGTH = 64;

/** The authority that signs, with its private key decrypted. */
export interface ChargerCa {
  id: string;
  organizationName: string;
  /** PEM. */
  certificate: string;
  /** The certificates above it up to its root, PEM; null when it is a root itself. */
  chain: string | null;
  /** PKCS#8 PEM. Never in a reply, log line or audit row. */
  privateKey: string;
}

export type CsrRefusal =
  | 'no_credentials'
  | 'blocked'
  | 'no_open_run'
  | 'not_one_name'
  | 'name_not_allowed'
  | 'name_not_own'
  | 'serial_number_shared'
  | 'key_not_accepted'
  | 'daily_limit';

export type CsrDecision =
  | { sign: true; commonName: string }
  | { sign: false; answer: 'Rejected' | 'pending'; reason: CsrRefusal };

export interface ChargerCsrFacts {
  /** The security profile the connection that carried the request signed in with. */
  securityProfile: number;
  blocked: boolean;
  runOpen: boolean;
  /** The connection signed in with this charger's own certificate, signed by an authority of the CSMS. */
  signedInWithCertificate: boolean;
  csr: { commonNames: string[]; keyAccepted: boolean };
  ownNames: { identity: string; serialNumber: string | null };
  /** The requested name is the identity or serial number of another charger. */
  nameUsedByAnother: boolean;
  /** The hosts the CSMS serves now, the names on the OCPP server's own certificate included. */
  servedHosts: readonly string[];
  signedLast24h: number;
}

/**
 * Whether the authority signs a charger's request (safety rule S4). Pure: every fact comes in.
 * `pending` leaves the request to the operator, as without an authority; `Rejected` refuses it.
 */
export function chargerCsrDecision(facts: ChargerCsrFacts): CsrDecision {
  const pending = (reason: CsrRefusal): CsrDecision => ({ sign: false, answer: 'pending', reason });
  if (facts.securityProfile < 1) return pending('no_credentials');
  if (facts.blocked) return { sign: false, answer: 'Rejected', reason: 'blocked' };
  if (!facts.runOpen && !facts.signedInWithCertificate) return pending('no_open_run');
  const name = ownChargerName(facts.csr.commonNames, facts);
  if ('problem' in name) return pending(name.problem);
  if (!facts.csr.keyAccepted) return pending('key_not_accepted');
  if (facts.signedLast24h >= MAX_CERTIFICATES_PER_DAY) return pending('daily_limit');
  return { sign: true, commonName: name.commonName };
}

/** The one name of a request or certificate, if it is the station's own (safety rule S4). */
export function ownChargerName(
  commonNames: readonly string[],
  facts: Pick<ChargerCsrFacts, 'ownNames' | 'nameUsedByAnother' | 'servedHosts'>,
): { commonName: string } | { problem: CsrRefusal } {
  const [commonName, ...others] = commonNames;
  if (commonName == null || others.length > 0) return { problem: 'not_one_name' };
  if (chargerNameProblem(commonName, facts.servedHosts) != null) {
    return { problem: 'name_not_allowed' };
  }
  // The identity is unique and the CSMS gave it. A charger reports its serial number itself: one
  // that another charger has too names neither of them, and must not block the other either.
  if (commonName !== facts.ownNames.identity) {
    if (commonName !== facts.ownNames.serialNumber) return { problem: 'name_not_own' };
    if (facts.nameUsedByAnother) return { problem: 'serial_number_shared' };
  }
  return { commonName };
}

/** The common names of a request, and whether its key is strong enough. Throws when it does not parse. */
export function readChargerCsr(csrPem: string): ChargerCsrFacts['csr'] {
  const request = new x509.Pkcs10CertificateRequest(csrPem);
  const key = crypto.createPublicKey({
    key: Buffer.from(request.publicKey.rawData),
    format: 'der',
    type: 'spki',
  });
  return {
    commonNames: request.subjectName.getField('CN'),
    // Elliptic curve keys of 256 bits or more, RSA keys of 2048 bits or more.
    keyAccepted: signingAlgorithmOf(key) != null,
  };
}

/**
 * A host as RFC 5280 writes it in a constraint: an IP address as an address, with its mask, and a
 * domain without a wildcard, because it stands for every name below it.
 */
function excludedName(host: string): GeneralName {
  const address = host.replace(/^\[|\]$/g, '');
  if (isIPv4(address)) return new GeneralName({ iPAddress: `${address}/32` });
  if (isIPv6(address)) {
    // The URL writes every form of it in the plain one.
    const plain = new URL(`http://[${address}]`).hostname.slice(1, -1);
    return new GeneralName({ iPAddress: `${plain}/128` });
  }
  return new GeneralName({ dNSName: host.replace(/^\*\./, '') });
}

/**
 * Name Constraints that exclude the hosts the CSMS serves: chargers trust the authority as a CSMS
 * root, so it must not be able to vouch for the CSMS. Not critical, against RFC 5280 4.2.1.10: a
 * small charger may refuse a certificate with a critical extension it does not know.
 */
function excludedHostsExtension(hosts: readonly string[]): x509.Extension | null {
  if (hosts.length === 0) return null;
  const subtrees = hosts.map((host) => new GeneralSubtree({ base: excludedName(host) }));
  const value = new NameConstraints({ excludedSubtrees: new GeneralSubtrees(subtrees) });
  return new x509.Extension('2.5.29.30', false, AsnConvert.serialize(value));
}

export interface GeneratedChargerCa {
  certificate: string;
  privateKey: string;
  /** SHA-256, as node:crypto writes it. */
  fingerprint: string;
  subject: string;
  serialNumber: string;
  validFrom: Date;
  validTo: Date;
}

/**
 * Makes an authority: ECDSA P-384, self-signed, for 10 years, a CA with path length 0 (it signs
 * end certificates only) that excludes the hosts the CSMS serves (`servedHosts`, names as
 * `servedHostsOf` returns them). `rsa` makes the one for chargers that know only RSA: 3072 bits,
 * PKCS#1 v1.5, because such a charger may not know RSA-PSS (A00.FR.505 says SHOULD).
 */
export async function generateChargerCa(
  organizationName: string,
  servedHosts: readonly string[],
  now: Date,
  { rsa = false }: { rsa?: boolean } = {},
): Promise<GeneratedChargerCa> {
  const organization = organizationName.trim();
  if (organization === '' || organization.length > MAX_ORGANIZATION_LENGTH) {
    throw new Error(
      `The organization name must have 1 to ${String(MAX_ORGANIZATION_LENGTH)} characters`,
    );
  }
  const algorithm = rsa
    ? {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 3072,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      }
    : { name: 'ECDSA', namedCurve: 'P-384', hash: 'SHA-384' };
  const keys = (await crypto.webcrypto.subtle.generateKey(algorithm, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const notAfter = new Date(now);
  notAfter.setUTCFullYear(notAfter.getUTCFullYear() + AUTHORITY_YEARS);
  // The random part keeps the names of two authorities of one day apart.
  const label = `Charger CA ${now.toISOString().slice(0, 10)} ${crypto.randomBytes(3).toString('hex')}`;
  const excluded = excludedHostsExtension(servedHosts);
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: randomSerial(),
    name: distinguishedName(label, organization),
    notBefore: new Date(now.getTime() - CLOCK_SKEW_MS),
    notAfter,
    signingAlgorithm: algorithm,
    keys,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(
        x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
        true,
      ),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
      ...(excluded == null ? [] : [excluded]),
    ],
  });
  const pem = cert.toString('pem');
  const node = new X509Certificate(pem);
  return {
    certificate: pem,
    privateKey: await privateKeyPem(keys.privateKey),
    fingerprint: node.fingerprint256,
    subject: cert.subject,
    serialNumber: node.serialNumber,
    validFrom: cert.notBefore,
    validTo: cert.notAfter,
  };
}

/** CN and O exactly as given: as text a name with `,`, `+` or `#` would be read as more than a name. */
function distinguishedName(commonName: string, organization: string): x509.Name {
  return new x509.Name([
    { CN: [{ utf8String: commonName }] },
    { O: [{ utf8String: organization }] },
  ]);
}

/** What a charger gets: its certificate and the ones above it, without the root. */
export function chargerChain(
  leafPem: string,
  ca: Pick<ChargerCa, 'certificate' | 'chain'>,
): string {
  const above = [ca.certificate, ...certificateBlocks(ca.chain ?? '')].filter(
    (pem) => !isRoot(pem),
  );
  return `${[leafPem.trim(), ...above].join('\n')}\n`;
}

/** Whether a certificate is a root: charger certificate chains leave it out. */
function isRoot(pem: string): boolean {
  const cert = new X509Certificate(pem);
  return cert.checkIssued(cert);
}

/**
 * Signs a charger's certificate request for `commonName`, the name `chargerCsrDecision` returned,
 * and checks that name again against the hosts the CSMS serves.
 * The certificate carries the key of the request, that name and the organization of the authority
 * (A00.FR.509), key usage digitalSignature, no Extended Key Usage (A00.FR.514) and no alternative
 * name (A00.FR.511); nothing else of the request is taken over. The chain holds the intermediates
 * and no root. Throws with a reason when it cannot sign.
 */
export async function issueChargerCertificate(
  ca: ChargerCa,
  csrPem: string,
  commonName: string,
  now: Date,
  servedHosts: readonly string[],
): Promise<{ chainPem: string; fingerprint: string; validTo: Date }> {
  const request = new x509.Pkcs10CertificateRequest(csrPem);
  if (!(await request.verify())) throw new Error('The signature of the request does not verify');
  const { commonNames, keyAccepted } = readChargerCsr(csrPem);
  if (commonNames.length !== 1 || commonNames[0] !== commonName) {
    throw new Error('The request asks for another name');
  }
  if (chargerNameProblem(commonName, servedHosts) != null) {
    throw new Error('The name is not allowed in a charger certificate');
  }
  if (!keyAccepted) throw new Error('The key of the request is not accepted');
  const caCert = new x509.X509Certificate(ca.certificate);
  if (now < caCert.notBefore || now >= caCert.notAfter) {
    throw new Error('The charger certificate authority is not valid now');
  }
  const wanted = new Date(now.getTime() + CHARGER_CERTIFICATE_DAYS * DAY_MS);
  const { signingKey, algorithm } = await importSigningKey(ca.privateKey);
  const authorityKeyId = caCert.getExtension(x509.SubjectKeyIdentifierExtension)?.keyId;
  const leaf = await x509.X509CertificateGenerator.create({
    serialNumber: randomSerial(),
    subject: distinguishedName(commonName, ca.organizationName),
    issuer: caCert.subjectName,
    notBefore: new Date(now.getTime() - CLOCK_SKEW_MS),
    notAfter: wanted > caCert.notAfter ? caCert.notAfter : wanted,
    signingAlgorithm: algorithm,
    publicKey: request.publicKey,
    signingKey,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      await x509.SubjectKeyIdentifierExtension.create(await request.publicKey.export()),
      // The identifier the authority's own certificate has: an imported one may use another method.
      ...(authorityKeyId == null ? [] : [new x509.AuthorityKeyIdentifierExtension(authorityKeyId)]),
    ],
  });
  const leafPem = leaf.toString('pem');
  // The key and the certificate of the authority belong together: checked on what they made.
  const [made, authority] = [new X509Certificate(leafPem), new X509Certificate(ca.certificate)];
  if (!made.checkIssued(authority) || !made.verify(authority.publicKey)) {
    throw new Error('The certificate does not verify against the authority');
  }
  const chainPem = chargerChain(leafPem, ca);
  if (chainPem.length > MAX_CHAIN_LENGTH) throw new Error('The certificate chain is too long');
  return {
    chainPem,
    fingerprint: new X509Certificate(leafPem).fingerprint256,
    validTo: leaf.notAfter,
  };
}
