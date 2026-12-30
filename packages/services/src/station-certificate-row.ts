// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one place that adds a row to `station_certificates`. A row always has the fingerprint of its
// certificate: a sign-in through a Local Controller names a certificate by it, and one the CSMS does
// not find is not known as revoked (accepted-certificates.ts).

import { X509Certificate } from 'node:crypto';
import type postgres from 'postgres';
import type { CertificateHash } from './charger-roots.js';

type Sql = postgres.Sql | postgres.TransactionSql;

/** What a row keeps of its PEM certificate. */
export interface CertificateFields {
  serialNumber: string;
  issuer: string;
  subject: string;
  validFrom: Date;
  validTo: Date;
  /** SHA-256, as node:crypto writes it. */
  fingerprint: string;
}

const oneLine = (name: string): string => name.replace(/\n/g, ', ').slice(0, 500);

/** Null when it does not parse. */
export function describeCertificate(pem: string | null): CertificateFields | null {
  if (pem == null) return null;
  try {
    const cert = new X509Certificate(pem);
    return {
      serialNumber: cert.serialNumber,
      issuer: oneLine(cert.issuer),
      subject: oneLine(cert.subject),
      validFrom: new Date(cert.validFrom),
      validTo: new Date(cert.validTo),
      fingerprint: cert.fingerprint256,
    };
  } catch {
    // fail-open: an unparseable certificate is reported to the caller as null
    return null;
  }
}

export interface NewStationCertificate {
  stationId: string;
  certificateType: string;
  source: string;
  /** PEM of the certificate alone, or the hash data of one the station listed and nobody here has. */
  certificate: string | (Omit<CertificateHash, 'hashAlgorithm'> & { hashAlgorithm: string });
  authorityId?: string | null;
  sentCount?: number;
  renewAfter?: Date | null;
  listedAt?: Date | null;
  /** The station said that it has it. */
  confirmed: boolean;
}

/** Null when the station is gone. Throws for a certificate that does not parse. */
export async function insertStationCertificate(
  sql: Sql,
  row: NewStationCertificate,
): Promise<number | null> {
  const pem = typeof row.certificate === 'string' ? row.certificate : null;
  const hash = typeof row.certificate === 'string' ? null : row.certificate;
  const fields = describeCertificate(pem);
  if (hash == null && fields == null) throw new Error('A certificate without a readable PEM');
  const [stored] = await sql<{ id: number }[]>`
    INSERT INTO station_certificates
      (station_id, certificate_type, certificate, serial_number, issuer, subject, valid_from,
       valid_to, fingerprint, hash_algorithm, issuer_name_hash, issuer_key_hash, source,
       authority_id, sent_count, renew_after, listed_at, confirmed_at)
    SELECT cs.id, ${row.certificateType}, ${pem ?? ''},
           ${fields?.serialNumber ?? hash?.serialNumber ?? null}, ${fields?.issuer ?? null},
           ${fields?.subject ?? null}, ${fields?.validFrom ?? null}, ${fields?.validTo ?? null},
           ${fields?.fingerprint ?? null}, ${hash?.hashAlgorithm ?? null},
           ${hash?.issuerNameHash ?? null}, ${hash?.issuerKeyHash ?? null}, ${row.source},
           ${row.authorityId ?? null}, ${row.sentCount ?? 0}, ${row.renewAfter ?? null},
           ${row.listedAt ?? null}, CASE WHEN ${row.confirmed} THEN now() END
    FROM charging_stations cs WHERE cs.id = ${row.stationId}
    RETURNING id
  `;
  return stored?.id ?? null;
}
