// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The certificate the OCPP server gets next, checked before it is there: chargers that have the
// root come back only when the certificate leads to it and names the host they connect to.

import { X509Certificate } from 'node:crypto';
import net from 'node:net';
import { hostOf } from './charger-address.js';

export const SERVER_CERTIFICATE_PROBLEMS = [
  'unreadable',
  /** It is a certificate that signs others, not the one of a server. */
  'not_a_server',
  /** Its Extended Key Usage leaves servers out. */
  'not_for_servers',
  'not_valid_yet',
  'ended',
  /** A certificate between it and the root is missing or has ended, or it is of another root. */
  'other_root',
  /** The CSMS does not know the web address of the chargers. */
  'no_address',
  'other_host',
  /** Chargers refuse a wildcard unless they are told otherwise. */
  'wildcard',
] as const;
export type ServerCertificateProblem = (typeof SERVER_CERTIFICATE_PROBLEMS)[number];

const MAX_CERTIFICATES = 10;

function parse(pem: string): X509Certificate[] | null {
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g) ?? [];
  if (blocks.length === 0 || blocks.length > MAX_CERTIFICATES) return null;
  try {
    return blocks.map((block) => new X509Certificate(block));
  } catch {
    // fail-open: what does not parse is refused by the caller
    return null;
  }
}

/** Only the certificates of a PEM text: a private key pasted with them is never stored. */
export function certificatesIn(pem: string): string | null {
  return parse(pem)?.map(String).join('') ?? null;
}

/**
 * What keeps chargers with this root from accepting the server; null when nothing does. `pem` is
 * what the server will show: its certificate first, then the ones above it.
 */
export function serverCertificateProblem(
  pem: string,
  root: string,
  address: string | null,
  now: Date,
): ServerCertificateProblem | null {
  const [leaf, ...above] = parse(pem) ?? [];
  if (leaf == null) return 'unreadable';
  if (leaf.ca) return 'not_a_server';
  if (!forServers(leaf)) return 'not_for_servers';
  if (new Date(leaf.validFrom) > now) return 'not_valid_yet';
  if (new Date(leaf.validTo) <= now) return 'ended';
  if (!leadsTo(leaf, above, new X509Certificate(root), now)) return 'other_root';
  const host = address == null ? null : hostOf(address);
  if (host == null) return 'no_address';
  return hostProblem(leaf, host.replace(/\.$/, ''));
}

/**
 * Only the Subject Alternative Names count, never the common name: a certificate without them is
 * refused by many chargers, whatever its common name says (RFC 9110, 4.3.4).
 */
function hostProblem(leaf: X509Certificate, host: string): 'wildcard' | 'other_host' | null {
  if (net.isIP(host) !== 0) return leaf.checkIP(host) == null ? 'other_host' : null;
  const names = (wildcards: boolean): boolean =>
    leaf.checkHost(host, { subject: 'never', wildcards }) != null;
  if (names(false)) return null;
  return names(true) ? 'wildcard' : 'other_host';
}

const SERVER_AUTH = '1.3.6.1.5.5.7.3.1';
/** Node names the list of the Extended Key Usage `keyUsage`; undefined without the extension. */
const forServers = ({ keyUsage }: X509Certificate): boolean =>
  (keyUsage as string[] | undefined)?.includes(SERVER_AUTH) ?? true;

function leadsTo(
  leaf: X509Certificate,
  above: X509Certificate[],
  root: X509Certificate,
  now: Date,
): boolean {
  const signs = (issuer: X509Certificate, subject: X509Certificate): boolean =>
    issuer.ca &&
    forServers(issuer) &&
    new Date(issuer.validFrom) <= now &&
    new Date(issuer.validTo) > now &&
    subject.checkIssued(issuer) &&
    subject.verify(issuer.publicKey);
  const open = [...above];
  let current = leaf;
  // Each step uses up one certificate, so a loop in the chain ends too.
  while (!signs(root, current)) {
    const subject = current;
    const at = open.findIndex((c) => signs(c, subject));
    const [next] = at === -1 ? [] : open.splice(at, 1);
    if (next == null) return false;
    current = next;
  }
  return true;
}
