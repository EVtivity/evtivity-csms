// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The root certificates a charger needs before it switches to security profile 3, and whether it
// has them.

import crypto, { X509Certificate } from 'node:crypto';
import { AsnConvert } from '@peculiar/asn1-schema';
import { Certificate } from '@peculiar/asn1-x509';
import type { OcppProcessConfig } from '@evtivity/database';

// The base64 body holds no '-', so the scan stays linear on input without an END line.
const PEM_CERTIFICATE = /-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g;

const HASHES = { SHA256: 'sha256', SHA384: 'sha384', SHA512: 'sha512' } as const;
export type CertificateHashAlgorithm = keyof typeof HASHES;

/** OCPP CertificateHashDataType, all versions. */
export interface CertificateHash {
  hashAlgorithm: CertificateHashAlgorithm;
  issuerNameHash: string;
  issuerKeyHash: string;
  serialNumber: string;
}

/** The certificates of a PEM text, in its order. */
export function certificatesOf(pem: string): X509Certificate[] {
  return (pem.match(PEM_CERTIFICATE) ?? []).flatMap((block) => {
    try {
      return [new X509Certificate(block)];
    } catch {
      // fail-open: a block that does not parse is no certificate
      return [];
    }
  });
}

const isRoot = (cert: X509Certificate): boolean =>
  cert.checkIssued(cert) && cert.verify(cert.publicKey);

/** The first root of a PEM text, as node:crypto writes it. */
function firstRoot(pem: string): string | null {
  return certificatesOf(pem).find(isRoot)?.toString() ?? null;
}

/** The root of an authority: itself, or the one that ends its chain. */
export function authorityRoot(certificate: string, chain: string | null): string | null {
  const own = firstRoot(certificate);
  if (own != null || chain == null) return own;
  let current = certificatesOf(certificate)[0];
  const above = certificatesOf(chain);
  // Each step uses up one certificate, so a loop in the chain ends too.
  while (current != null && !isRoot(current)) {
    const subject = current;
    const at = above.findIndex((c) => subject.checkIssued(c) && subject.verify(c.publicKey));
    current = at === -1 ? undefined : above.splice(at, 1)[0];
  }
  return current?.toString() ?? null;
}

export function rootFingerprint(pem: string | null): string | null {
  return pem == null ? null : new X509Certificate(pem).fingerprint256;
}

/** Hex without leading zeros, lower case (OCPP CertificateHashDataType.serialNumber). */
function serialOf(value: unknown): string {
  const digits = typeof value === 'string' ? value.toLowerCase().replace(/^0+/, '') : '';
  return digits === '' ? '0' : digits;
}

/**
 * The hash data of a root as a charger reports it: its issuer is itself, so the hash of the DER
 * issuer name and of its own public key bits (as in an OCSP CertID, RFC 6960).
 */
export function rootHash(pem: string, hashAlgorithm: CertificateHashAlgorithm): CertificateHash {
  const cert = new X509Certificate(pem);
  const { tbsCertificate } = AsnConvert.parse(new Uint8Array(cert.raw), Certificate);
  const hash = (data: ArrayBuffer): string =>
    crypto.createHash(HASHES[hashAlgorithm]).update(new Uint8Array(data)).digest('hex');
  return {
    hashAlgorithm,
    issuerNameHash: hash(AsnConvert.serialize(tbsCertificate.issuer)),
    issuerKeyHash: hash(tbsCertificate.subjectPublicKeyInfo.subjectPublicKey),
    serialNumber: serialOf(cert.serialNumber),
  };
}

/** The hash data of a listed CSMS root, in one spelling; null for anything else. */
export function listedHash(entry: unknown): CertificateHash | null {
  const { certificateType, certificateHashData } = (entry ?? {}) as {
    certificateType?: unknown;
    certificateHashData?: Record<string, unknown>;
  };
  if (certificateType !== 'CSMSRootCertificate' || certificateHashData == null) return null;
  const { hashAlgorithm, issuerNameHash, issuerKeyHash, serialNumber } = certificateHashData;
  if (
    typeof hashAlgorithm !== 'string' ||
    !(hashAlgorithm in HASHES) ||
    typeof issuerNameHash !== 'string' ||
    typeof issuerKeyHash !== 'string' ||
    typeof serialNumber !== 'string'
  ) {
    return null;
  }
  return {
    hashAlgorithm: hashAlgorithm as CertificateHashAlgorithm,
    issuerNameHash: issuerNameHash.toLowerCase().slice(0, 128),
    issuerKeyHash: issuerKeyHash.toLowerCase().slice(0, 128),
    serialNumber: serialOf(serialNumber).slice(0, 255),
  };
}

/**
 * Whether the station means this root with a listed entry (`certificateHashDataChain`), in the
 * algorithm it used:
 * - `exact`: the serial number and the key, of which some stations hash the whole structure;
 * - `unclear`: only the serial number. Some stations hash the issuer in their own way;
 * - null: another certificate, also one of the same name with another key.
 */
export function rootFit(entry: unknown, pem: string): 'exact' | 'unclear' | null {
  const listed = listedHash(entry);
  if (listed == null) return null;
  const own = rootHash(pem, listed.hashAlgorithm);
  if (listed.serialNumber !== own.serialNumber) return null;
  const wholeKey = crypto
    .createHash(HASHES[listed.hashAlgorithm])
    .update(new X509Certificate(pem).publicKey.export({ format: 'der', type: 'spki' }))
    .digest('hex');
  if ([own.issuerKeyHash, wholeKey].includes(listed.issuerKeyHash)) return 'exact';
  return listed.issuerNameHash === own.issuerNameHash ? null : 'unclear';
}

/** Whether GetInstalledCertificateIds lists the root as a CSMS root, without a doubt. */
export function listsRoot(entries: readonly unknown[], pem: string): boolean {
  return entries.some((entry) => rootFit(entry, pem) === 'exact');
}

/**
 * The root a charger needs to trust the OCPP servers: what the running processes report, else the
 * one the operator uploaded (setting `localController.csmsRootCa`). `agreed` is false while the
 * processes show certificates of different roots, as during a change of the server certificate.
 */
export function serverRoot(
  processes: readonly {
    config?: Pick<OcppProcessConfig, 'serverCertificate'> | null | undefined;
  }[],
  uploaded: string,
): { agreed: boolean; pem: string | null } {
  const reported = processes.flatMap((p) => {
    const root = p.config?.serverCertificate?.root;
    return root == null ? [] : [firstRoot(root)];
  });
  const roots = [...new Set(reported.filter((root) => root != null))];
  if (roots.length > 1) return { agreed: false, pem: null };
  return { agreed: true, pem: roots[0] ?? firstRoot(uploaded) };
}
