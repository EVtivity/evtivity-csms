// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The certificates a station says it has (GetInstalledCertificateIds and
// DeleteCertificate answers) in the station_certificates mirror. A station
// names a certificate by its hash data (OCPP 2.1 CertificateHashDataType),
// never by its content.

import crypto from 'node:crypto';
import { AsnConvert } from '@peculiar/asn1-schema';
import type postgres from 'postgres';
import { certificateAuditLog, writeAudit } from '@evtivity/database';
import { createLogger } from '@evtivity/lib';
import { normalizeSerialHex, parseCertificate } from './ocsp.js';
import {
  describeCertificate,
  insertStationCertificate,
} from '@evtivity/services/station-certificate-row';

const logger = createLogger('installed-certificates');

/**
 * OCPP 2.1 GetCertificateIdUseEnumType: the types a station can be asked about, without the CSMS
 * root: `noteRootsListed` (services charger-server-roots.ts) alone writes its rows.
 */
const LISTED_TYPES = [
  'V2GRootCertificate',
  'MORootCertificate',
  'V2GCertificateChain',
  'ManufacturerRootCertificate',
  'OEMRootCertificate',
];

/** The OCPP 1.6 Security Whitepaper name of a listed type. */
const TYPE_OF_16: Record<string, string> = {
  CentralSystemRootCertificate: 'CSMSRootCertificate',
};

/** The stored types a listed type stands for. */
const STORED_TYPES: Record<string, string[]> = {
  V2GCertificateChain: ['V2GCertificateChain', 'V2GCertificate', 'V2G20Certificate'],
};

interface HashData {
  hashAlgorithm: string;
  issuerNameHash: string;
  issuerKeyHash: string;
  serialNumber: string;
}

/** The hash data of a stored certificate, as the station gave it. */
export interface HashColumns {
  serial_number: string | null;
  hash_algorithm: string | null;
  issuer_name_hash: string | null;
  issuer_key_hash: string | null;
}

interface StoredCertificate extends HashColumns {
  id: number;
  certificate_type: string;
  certificate: string;
  source: string | null;
  status: string;
  confirmed: boolean;
  /** Stored and confirmed before the station was asked: only then its answer speaks about it. */
  known_when_asked: boolean;
}

/** The OCPP 2.1 name of a certificate type, under which it is stored. */
export function storedCertificateType(type: string): string {
  return TYPE_OF_16[type] ?? type;
}

function listedType(value: unknown): string | null {
  const type = typeof value === 'string' ? storedCertificateType(value) : null;
  return type != null && LISTED_TYPES.includes(type) ? type : null;
}

function hashDataOf(value: unknown): HashData | null {
  const d = (value ?? {}) as Record<string, unknown>;
  const { hashAlgorithm, issuerNameHash, issuerKeyHash, serialNumber } = d;
  return typeof hashAlgorithm === 'string' &&
    typeof issuerNameHash === 'string' &&
    typeof issuerKeyHash === 'string' &&
    typeof serialNumber === 'string'
    ? { hashAlgorithm, issuerNameHash, issuerKeyHash, serialNumber }
    : null;
}

/** The types the station was asked about: all of them when the request names none. */
function askedTypes(request: Record<string, unknown>): string[] {
  const asked = request['certificateType'];
  const list = asked == null ? [] : Array.isArray(asked) ? asked : [asked];
  if (list.length === 0) return LISTED_TYPES;
  return list.map(listedType).filter((type) => type != null);
}

/** The certificates of a 2.x answer, or of a 1.6 answer to a request for one type. */
function reportedCertificates(response: Record<string, unknown>, types: string[]): Reported[] {
  const chains = response['certificateHashDataChain'];
  const single = response['certificateHashData'];
  const entries = Array.isArray(chains)
    ? chains.map((item: unknown) => {
        const chain = (item ?? {}) as Record<string, unknown>;
        return {
          type: listedType(chain['certificateType']),
          hash: hashDataOf(chain['certificateHashData']),
        };
      })
    : Array.isArray(single)
      ? single.map((item: unknown) => ({ type: types[0] ?? null, hash: hashDataOf(item) }))
      : [];
  return entries.flatMap(({ type, hash }) =>
    type != null && hash != null && types.includes(type) ? [{ type, hash }] : [],
  );
}

/**
 * How well the station's hash data fits a stored certificate of the asked type:
 * - `exact`: its issuer name and issuer key, as the station named it before or as they
 *   follow from the certificate;
 * - `name`: its issuer name, while the key of the issuer is not known;
 * - `serial`: only its serial number. Some stations hash the issuer in their own way;
 * - null: another certificate.
 */
type Fit = 'exact' | 'name' | 'serial' | null;

function fitOf(row: StoredCertificate, hash: HashData): Fit {
  const serial = normalizeSerialHex(hash.serialNumber);
  const nameHash = hash.issuerNameHash.toLowerCase();
  const keyHash = hash.issuerKeyHash.toLowerCase();
  // What the station itself said about the certificate decides, in its own way of hashing.
  if (row.issuer_key_hash != null && row.hash_algorithm === hash.hashAlgorithm) {
    const same =
      row.issuer_name_hash?.toLowerCase() === nameHash &&
      row.issuer_key_hash.toLowerCase() === keyHash &&
      (row.serial_number == null || normalizeSerialHex(row.serial_number) === serial);
    if (same) return 'exact';
    if (row.certificate !== '' && computedFit(row.certificate, hash) === 'exact') return 'exact';
    return null;
  }
  return row.certificate === '' ? null : computedFit(row.certificate, hash);
}

function computedFit(pem: string, hash: HashData): Fit {
  try {
    const { serialNumber, issuer, subject, subjectPublicKeyInfo } =
      parseCertificate(pem).tbsCertificate;
    if (
      normalizeSerialHex(Buffer.from(serialNumber).toString('hex')) !==
      normalizeSerialHex(hash.serialNumber)
    ) {
      return null;
    }
    const digest = (data: ArrayBuffer): string =>
      crypto.createHash(hash.hashAlgorithm.toLowerCase()).update(Buffer.from(data)).digest('hex');
    const issuerName = AsnConvert.serialize(issuer);
    if (digest(issuerName) !== hash.issuerNameHash.toLowerCase()) return 'serial';
    // Only a root holds the key of its issuer.
    if (!Buffer.from(issuerName).equals(Buffer.from(AsnConvert.serialize(subject)))) return 'name';
    // OCPP 2.1 hashes the key bits; some stations hash the whole key structure.
    const keys = [
      digest(subjectPublicKeyInfo.subjectPublicKey),
      digest(AsnConvert.serialize(subjectPublicKeyInfo)),
    ];
    return keys.includes(hash.issuerKeyHash.toLowerCase()) ? 'exact' : null;
  } catch {
    // fail-open: a stored text that does not parse is named by no hash data
    return null;
  }
}

/** Whether hash data a station gave is this certificate, without a doubt. */
export function namesCertificate(row: HashColumns, pem: string): boolean {
  const hash = hashDataOf({
    hashAlgorithm: row.hash_algorithm,
    issuerNameHash: row.issuer_name_hash,
    issuerKeyHash: row.issuer_key_hash,
    serialNumber: row.serial_number,
  });
  return hash != null && computedFit(pem, hash) === 'exact';
}

interface Reported {
  type: string;
  hash: HashData;
}

const storedAs = (type: string): string[] => STORED_TYPES[type] ?? [type];

/**
 * Which stored certificate each reported one is. The best fit of all goes first; a weaker fit
 * counts only when it is the only one on both sides. Rows that could be a reported certificate,
 * without a way to tell, are `undecided`: they are neither changed nor removed.
 */
function matchReported(
  stored: readonly StoredCertificate[],
  reported: readonly Reported[],
): { rows: Map<Reported, StoredCertificate>; undecided: Set<number>; unknown: Reported[] } {
  const rows = new Map<Reported, StoredCertificate>();
  const used = new Set<number>();
  const undecided = new Set<number>();
  let open = [...reported];
  const fitting = (entry: Reported, fit: Fit): StoredCertificate[] =>
    stored.filter(
      (row) =>
        !used.has(row.id) &&
        storedAs(entry.type).includes(row.certificate_type) &&
        fitOf(row, entry.hash) === fit,
    );
  const take = (entry: Reported, row: StoredCertificate): void => {
    rows.set(entry, row);
    used.add(row.id);
  };

  for (const entry of open) {
    const [row] = fitting(entry, 'exact');
    if (row != null) take(entry, row);
  }
  open = open.filter((entry) => !rows.has(entry));

  for (const fit of ['name', 'serial'] as const) {
    const candidates = new Map(open.map((entry) => [entry, fitting(entry, fit)]));
    for (const [entry, [row, ...more]] of candidates) {
      if (row == null) continue;
      const claimed = [...candidates].some(
        ([other, fits]) => other !== entry && fits.some((r) => r.id === row.id),
      );
      if (more.length === 0 && !claimed) take(entry, row);
      else for (const r of [row, ...more]) undecided.add(r.id);
    }
    open = open.filter(
      (entry) => !rows.has(entry) && !candidates.get(entry)?.some((r) => undecided.has(r.id)),
    );
  }
  // A certificate known by its hash data only may be one that was installed from here since.
  for (const [entry, row] of rows) {
    if (row.certificate !== '') continue;
    for (const other of fitting(entry, 'serial')) undecided.add(other.id);
  }
  return { rows, undecided, unknown: open };
}

async function storedCertificates(
  tx: postgres.TransactionSql,
  stationUuid: string,
  types: string[],
  askedAt: string | null,
): Promise<StoredCertificate[]> {
  const storedTypes = types.flatMap(storedAs);
  return tx<StoredCertificate[]>`
    SELECT id, certificate_type, certificate, serial_number, hash_algorithm, issuer_name_hash,
           issuer_key_hash, source, status, confirmed_at IS NOT NULL AS confirmed,
           COALESCE(GREATEST(created_at, confirmed_at) <= ${askedAt}::timestamptz, false)
             AS known_when_asked
    FROM station_certificates
    WHERE station_id = ${stationUuid} AND certificate_type IN ${tx(storedTypes)}
    ORDER BY (status = 'active') DESC, (certificate <> '') DESC, id
    FOR UPDATE
  `;
}

async function auditRemoved(
  stationUuid: string,
  rows: readonly StoredCertificate[],
  command: 'GetInstalledCertificateIds' | 'DeleteCertificate',
): Promise<void> {
  for (const row of rows) {
    await writeAudit(
      { table: certificateAuditLog, idColumn: 'certificate_id' },
      {
        entityId: String(row.id),
        entityIdSnapshot: String(row.id),
        action: 'certificate_deleted',
        actor: 'system',
        actorLabel: `ocpp:${command}`,
        before: {
          stationId: stationUuid,
          certificateType: row.certificate_type,
          serialNumber: row.serial_number,
          status: row.status,
        },
      },
      undefined,
      logger,
    );
  }
}

/**
 * The station listed its certificates: the mirror then holds what it named, for
 * the types it was asked about. A certificate the CSMS does not know is stored
 * by its hash data. One the station had and no longer names is removed, except:
 * - one stored or confirmed after the question (`askedAt`): the answer may be older;
 * - one that may be a reported certificate, without a way to tell (`matchReported`);
 * - one only sent so far (`confirmed_at` null): the station may still install it;
 * - a revoked one: the record of the refusal or of somebody's decision;
 * - one the CSMS signed (`pki_provider`): its renewal and sign-in follow the
 *   answers to CertificateSigned, never a list.
 */
export async function recordInstalledCertificates(
  sql: postgres.Sql,
  stationUuid: string,
  request: Record<string, unknown>,
  response: Record<string, unknown>,
  /** The database time before the question went out; null (unknown) removes nothing. */
  askedAt: string | null,
): Promise<void> {
  const status = response['status'];
  if (status !== 'Accepted' && status !== 'NotFound') return;
  const types = askedTypes(request);
  if (types.length === 0) return;
  const reported = status === 'Accepted' ? reportedCertificates(response, types) : [];

  const removed = await sql.begin(async (tx) => {
    const stored = await storedCertificates(tx, stationUuid, types, askedAt);
    const { rows, undecided, unknown } = matchReported(stored, reported);
    for (const { type, hash } of unknown) {
      await insertStationCertificate(tx, {
        stationId: stationUuid,
        certificateType: type,
        certificate: hash,
        source: 'station',
        confirmed: true,
      });
    }
    for (const [{ hash }, row] of rows) {
      // A row stored before v0.1.57 has no subject and validity of its own yet.
      const fields = row.serial_number == null ? describeCertificate(row.certificate) : null;
      await tx`
        UPDATE station_certificates
        SET hash_algorithm = ${hash.hashAlgorithm}, issuer_name_hash = ${hash.issuerNameHash},
            issuer_key_hash = ${hash.issuerKeyHash},
            serial_number = COALESCE(serial_number, ${fields?.serialNumber ?? null}),
            issuer = COALESCE(issuer, ${fields?.issuer ?? null}),
            subject = COALESCE(subject, ${fields?.subject ?? null}),
            valid_from = COALESCE(valid_from, ${fields?.validFrom ?? null}),
            valid_to = COALESCE(valid_to, ${fields?.validTo ?? null}),
            fingerprint = COALESCE(fingerprint, ${fields?.fingerprint ?? null}),
            confirmed_at = COALESCE(confirmed_at, now()),
            status = CASE WHEN refused_by_station THEN 'active' ELSE status END,
            refused_by_station = false, updated_at = now()
        WHERE id = ${row.id}
      `;
    }
    const named = new Set([...rows.values()].map((row) => row.id));
    const gone = stored.filter(
      (r) =>
        !named.has(r.id) &&
        !undecided.has(r.id) &&
        r.known_when_asked &&
        r.confirmed &&
        r.status !== 'revoked' &&
        r.source !== 'pki_provider',
    );
    if (gone.length > 0) {
      await tx`DELETE FROM station_certificates WHERE id IN ${tx(gone.map((r) => r.id))}`;
    }
    return gone;
  });
  await auditRemoved(stationUuid, removed, 'GetInstalledCertificateIds');
  logger.info(
    { stationUuid, reported: reported.length, removed: removed.length },
    'Certificates of the station listed',
  );
}

/**
 * The station deleted a certificate: its row goes too. Never one it cannot list,
 * nor one installed again after the command (`askedAt`, as above).
 */
export async function recordDeletedCertificate(
  sql: postgres.Sql,
  stationUuid: string,
  request: Record<string, unknown>,
  response: Record<string, unknown>,
  askedAt: string | null,
): Promise<void> {
  const hash = hashDataOf(request['certificateHashData']);
  if (response['status'] !== 'Accepted' || hash == null) return;
  const removed = await sql.begin(async (tx) => {
    const stored = (await storedCertificates(tx, stationUuid, LISTED_TYPES, askedAt)).filter(
      (r) => r.known_when_asked && r.status !== 'revoked',
    );
    const exact = stored.filter((r) => fitOf(r, hash) === 'exact');
    const byName = stored.filter((r) => fitOf(r, hash) === 'name');
    // Without the exact one, only a certificate that cannot be mistaken for another.
    const rows = exact.length > 0 ? exact : byName.length === 1 ? byName : [];
    if (rows.length > 0) {
      await tx`DELETE FROM station_certificates WHERE id IN ${tx(rows.map((r) => r.id))}`;
    }
    return rows;
  });
  await auditRemoved(stationUuid, removed, 'DeleteCertificate');
}
