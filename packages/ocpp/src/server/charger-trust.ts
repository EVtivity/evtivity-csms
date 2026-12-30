// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Which certificate authorities the OCPP TLS listener trusts for the client certificates of
// chargers, and what the listener's own certificate is.

import 'reflect-metadata';
import { X509Certificate } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import type postgres from 'postgres';
import type { OcppServerCertificate } from '@evtivity/database';
import { readTrustedAuthorities } from '@evtivity/services/accepted-certificates';
import { certificateBlocks } from '../services/pki/ca-common.js';

/** Longest path from the server certificate to its root that is followed. */
const MAX_PATH = 8;

function parse(pem: string): X509Certificate | null {
  try {
    return new X509Certificate(pem);
  } catch {
    // fail-open: a certificate that does not parse is trusted by nobody
    return null;
  }
}

/**
 * The value of the TLS option `ca`: OCPP_TLS_CA as it is, then every stored authority.
 * Null when nothing is trusted: the caller then refuses profile 3 and never passes an empty `ca`,
 * which Node would read as its public web authorities.
 */
export function buildTrustedAuthorities(
  envCa: string | undefined,
  stored: string[],
): string[] | null {
  const trusted = [
    ...(envCa != null && envCa.trim() !== '' ? [envCa] : []),
    // One broken row must not take the trust of all others.
    ...stored.filter((pem) => parse(pem) != null),
  ];
  return trusted.length > 0 ? trusted : null;
}

/** The SHA-256 fingerprints of every trusted certificate, sorted, each once. */
export function certificateFingerprints(trusted: string[] | null): string[] {
  const all = (trusted ?? [])
    .flatMap((pem) => certificateBlocks(pem))
    .flatMap((pem) => parse(pem)?.fingerprint256 ?? []);
  return [...new Set(all)].sort();
}

/** The stored authorities that sign or are trusted. */
export interface StoredAuthorities {
  /** Their certificates, with the ones above each. */
  certificates: string[];
  /** Their subjects, for System Information. */
  names: string[];
}

export async function readStoredAuthorities(sql: postgres.Sql): Promise<StoredAuthorities> {
  const authorities = await readTrustedAuthorities(sql);
  return {
    certificates: authorities.flatMap(({ certificate, above }) => [certificate, ...above]),
    names: authorities.map(({ subject }) => subject),
  };
}

/**
 * The listener's own certificate and the root a charger needs to trust it: searched in the
 * certificate file, in OCPP_TLS_CA, then in the public web roots. `root` is null when the chain
 * does not reach a root; the whole result when the file holds no certificate.
 */
export function describeServerCertificate(
  certPem: string,
  envCa: string | undefined,
  publicRoots: readonly string[],
): OcppServerCertificate | null {
  const [leaf, ...sent] = certificateBlocks(certPem).flatMap((pem) => parse(pem) ?? []);
  if (leaf == null) return null;
  const known = [...sent, ...certificateBlocks(envCa ?? '').flatMap((pem) => parse(pem) ?? [])];
  const issued = (issuer: X509Certificate, cert: X509Certificate): boolean =>
    cert.checkIssued(issuer) && cert.verify(issuer.publicKey);
  let current = leaf;
  for (let step = 0; step < MAX_PATH; step++) {
    if (issued(current, current)) {
      return { fingerprint: leaf.fingerprint256, root: current.toString() };
    }
    const subject = current;
    const issuer =
      known.find((cert) => issued(cert, subject)) ??
      publicRoots.flatMap((pem) => parse(pem) ?? []).find((cert) => issued(cert, subject));
    if (issuer == null) break;
    current = issuer;
  }
  return { fingerprint: leaf.fingerprint256, root: null };
}

/**
 * The names on the listener's own certificate, lower case: its common name and its alternative
 * names. They count as hosts the CSMS serves, whatever its configured addresses say.
 */
export function serverCertificateHosts(certPem: string): string[] {
  const leaf = parse(certificateBlocks(certPem)[0] ?? '');
  if (leaf == null) return [];
  const cert = new x509.X509Certificate(leaf.raw);
  const alternative = cert.getExtension(x509.SubjectAlternativeNameExtension)?.names.items ?? [];
  const names = [
    ...cert.subjectName.getField('CN'),
    ...alternative.filter((n) => n.type === 'dns' || n.type === 'ip').map((n) => n.value),
  ];
  return [...new Set(names.map((name) => name.toLowerCase().replace(/\.$/, '')))];
}
