// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the answers of a station about its certificates do to the
// station_certificates mirror. The statements run against a real database in
// __integration__/v21/172-installed-certificates.

import 'reflect-metadata';
import { createHash, webcrypto, X509Certificate } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type postgres from 'postgres';

const { mockWriteAudit, mockStoreRoot } = vi.hoisted(() => ({
  mockWriteAudit: vi.fn(),
  mockStoreRoot: vi.fn(),
}));
vi.mock('@evtivity/services/charger-server-roots', () => ({ storeStationRoot: mockStoreRoot }));
vi.mock('@evtivity/database', () => ({
  certificateAuditLog: 'certificate_audit_log',
  writeAudit: mockWriteAudit,
}));

import { handleInstallCertificateResult } from '../../../services/pki/certificate-projections.js';
import { parseCertificate } from '../../../services/pki/ocsp.js';
import {
  recordDeletedCertificate,
  recordInstalledCertificates,
} from '../../../services/pki/installed-certificates.js';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);
const ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };

interface Statement {
  text: string;
  values: unknown[];
}

/** A database that answers every SELECT with `rows` and records the writes. */
function makeSql(rows: Record<string, unknown>[], updated = 0) {
  const writes: Statement[] = [];
  const tag = (strings: TemplateStringsArray | unknown[], ...values: unknown[]): unknown => {
    // `tx([1, 2])` builds a list, not a statement.
    if (!('raw' in strings)) return strings;
    const text = strings.join('?').replace(/\s+/g, ' ').trim();
    if (text.startsWith('SELECT')) return Promise.resolve(rows);
    writes.push({ text, values });
    return Promise.resolve(
      Object.assign(text.startsWith('INSERT') ? [{ id: 900 }] : [], {
        count: text.startsWith('UPDATE') ? updated : 1,
      }),
    );
  };
  const sql = Object.assign(tag, { begin: (run: (tx: unknown) => unknown) => run(tag) });
  const of = (verb: string): Statement[] => writes.filter((w) => w.text.startsWith(verb));
  return { sql: sql as unknown as postgres.Sql, of };
}

/** The values of an INSERT ... SELECT by column; the station comes last, as its id in the WHERE. */
function inserted(statement: Statement | undefined): Record<string, unknown> {
  const columns = /\(([^)]*)\)/.exec(statement?.text ?? '')?.[1]?.split(', ') ?? [];
  const [station, ...rest] = columns;
  expect(statement?.values).toHaveLength(columns.length);
  return Object.fromEntries([...rest, station].map((name, i) => [name, statement?.values[i]]));
}

const ASKED_AT = '2026-12-28T10:00:00.123Z';

type Hash = Record<'hashAlgorithm' | 'issuerNameHash' | 'issuerKeyHash' | 'serialNumber', string>;

let pem = '';
let hash: Hash;
/** Another root of the same name and serial number, with another key. */
let twinPem = '';
let twinHash: Hash;

async function makeRoot(): Promise<{ pem: string; hash: Hash }> {
  const keys = (await webcrypto.subtle.generateKey(ALG, true, ['sign', 'verify'])) as CryptoKeyPair;
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: '00ab12',
    name: 'CN=QA Root, O=EVtivity',
    notBefore: new Date('2026-01-01T00:00:00Z'),
    notAfter: new Date('2036-01-01T00:00:00Z'),
    keys,
    signingAlgorithm: ALG,
  });
  const digest = (data: ArrayBuffer): string =>
    createHash('sha256').update(Buffer.from(data)).digest('hex').toUpperCase();
  const text = cert.toString('pem');
  const { subjectPublicKey } = parseCertificate(text).tbsCertificate.subjectPublicKeyInfo;
  return {
    pem: text,
    hash: {
      hashAlgorithm: 'SHA256',
      issuerNameHash: digest(cert.issuerName.toArrayBuffer()),
      issuerKeyHash: digest(subjectPublicKey),
      serialNumber: 'AB12',
    },
  };
}

beforeAll(async () => {
  ({ pem, hash } = await makeRoot());
  ({ pem: twinPem, hash: twinHash } = await makeRoot());
});

beforeEach(() => {
  vi.clearAllMocks();
});

function stored(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    certificate_type: 'ManufacturerRootCertificate',
    certificate: pem,
    serial_number: '00AB12',
    hash_algorithm: null,
    issuer_name_hash: null,
    issuer_key_hash: null,
    source: 'manual_install',
    status: 'active',
    confirmed: true,
    known_when_asked: true,
    ...over,
  };
}

const chain = (type: string, data = hash) => ({ certificateType: type, certificateHashData: data });

describe('handleInstallCertificateResult', () => {
  it('stores the subject, the issuer, the serial number and the validity of the certificate', async () => {
    const db = makeSql([]);
    const key = '-----BEGIN PRIVATE KEY-----\nSECRET\n-----END PRIVATE KEY-----';
    await handleInstallCertificateResult(db.sql, 'sta_1', `${key}\n${pem}`, 'V2GRoot', 'Accepted');
    const [insert] = db.of('INSERT');
    expect(inserted(insert)).toEqual({
      station_id: 'sta_1',
      certificate_type: 'V2GRoot',
      certificate: pem,
      serial_number: 'AB12',
      issuer: expect.stringContaining('CN=QA Root'),
      subject: expect.stringContaining('CN=QA Root'),
      valid_from: new Date('2026-01-01T00:00:00Z'),
      valid_to: new Date('2036-01-01T00:00:00Z'),
      fingerprint: new X509Certificate(pem).fingerprint256,
      hash_algorithm: null,
      issuer_name_hash: null,
      issuer_key_hash: null,
      source: 'manual_install',
      authority_id: null,
      sent_count: 0,
      renew_after: null,
      listed_at: null,
      confirmed_at: true,
    });
    expect(JSON.stringify(insert?.values)).not.toContain('SECRET');
  });

  it('keeps one row for a certificate installed again', async () => {
    const db = makeSql([{ id: 4, certificate: pem }], 1);
    await handleInstallCertificateResult(db.sql, 'sta_1', pem, 'V2GRoot', 'Accepted');
    expect(db.of('UPDATE')).toHaveLength(1);
    expect(db.of('UPDATE')[0]?.values).toEqual([[4]]);
    expect(db.of('INSERT')).toHaveLength(0);
  });

  it('stores a second root of the same name and serial number beside the first', async () => {
    const db = makeSql([{ id: 4, certificate: twinPem }], 1);
    await handleInstallCertificateResult(db.sql, 'sta_1', pem, 'V2GRoot', 'Accepted');
    expect(db.of('UPDATE')).toHaveLength(0);
    expect(db.of('INSERT')).toHaveLength(1);
  });

  it('fills the row of a certificate the station listed before, and no other one', async () => {
    const listed = (data: Hash) => ({
      id: 7,
      certificate: '',
      serial_number: data.serialNumber,
      hash_algorithm: data.hashAlgorithm,
      issuer_name_hash: data.issuerNameHash,
      issuer_key_hash: data.issuerKeyHash,
    });
    const db = makeSql([listed(hash)], 1);
    await handleInstallCertificateResult(db.sql, 'sta_1', pem, 'V2GRoot', 'Accepted');
    expect(db.of('INSERT')).toHaveLength(0);
    expect(db.of('UPDATE')[0]?.values).toEqual(
      expect.arrayContaining([pem, expect.stringContaining('CN=QA Root'), 7]),
    );
    const other = makeSql([listed(twinHash)], 1);
    await handleInstallCertificateResult(other.sql, 'sta_1', pem, 'V2GRoot', 'Accepted');
    expect(other.of('UPDATE')).toHaveLength(0);
    expect(other.of('INSERT')).toHaveLength(1);
  });

  it.each(['CSMSRootCertificate', 'CentralSystemRootCertificate'])(
    'hands a %s to the one writer of CSMS roots',
    async (type) => {
      const db = makeSql([]);
      const key = '-----BEGIN PRIVATE KEY-----\nSECRET\n-----END PRIVATE KEY-----';
      await handleInstallCertificateResult(db.sql, 'sta_1', `${key}\n${pem}`, type, 'Accepted');
      expect(mockStoreRoot).toHaveBeenCalledExactlyOnceWith(db.sql, 'sta_1', pem, 'manual_install');
      const running = makeSql([{ id: 1 }]);
      await handleInstallCertificateResult(running.sql, 'sta_1', pem, type, 'Accepted');
      expect(mockStoreRoot.mock.lastCall?.[3]).toBe('certificate_install');
      expect([...db.of('INSERT'), ...db.of('UPDATE'), ...running.of('UPDATE')]).toHaveLength(0);
    },
  );

  it('stores nothing for a refusal or a text that is no certificate', async () => {
    const db = makeSql([]);
    await handleInstallCertificateResult(db.sql, 'sta_1', pem, 'V2GRoot', 'Rejected');
    await handleInstallCertificateResult(db.sql, 'sta_1', 'no certificate', 'V2GRoot', 'Accepted');
    expect(db.of('INSERT')).toHaveLength(0);
  });
});

describe('recordInstalledCertificates', () => {
  it('knows the stored certificate again by its serial number and issuer', async () => {
    const db = makeSql([stored({ serial_number: null })]);
    await recordInstalledCertificates(
      db.sql,
      'sta_1',
      {},
      {
        status: 'Accepted',
        certificateHashDataChain: [chain('ManufacturerRootCertificate')],
      },
      ASKED_AT,
    );
    expect(db.of('INSERT')).toHaveLength(0);
    expect(db.of('DELETE')).toHaveLength(0);
    // A row stored without them takes the subject and validity from its certificate.
    expect(db.of('UPDATE')[0]?.values).toEqual(
      expect.arrayContaining(['AB12', new Date('2036-01-01T00:00:00Z')]),
    );
  });

  it('stores a certificate the CSMS never had by its hash data', async () => {
    const db = makeSql([]);
    await recordInstalledCertificates(
      db.sql,
      'sta_1',
      {},
      {
        status: 'Accepted',
        certificateHashDataChain: [chain('V2GRootCertificate', { ...hash, serialNumber: '04' })],
      },
      ASKED_AT,
    );
    expect(inserted(db.of('INSERT')[0])).toEqual({
      station_id: 'sta_1',
      certificate_type: 'V2GRootCertificate',
      certificate: '',
      serial_number: '04',
      issuer: null,
      subject: null,
      valid_from: null,
      valid_to: null,
      fingerprint: null,
      hash_algorithm: 'SHA256',
      issuer_name_hash: hash.issuerNameHash,
      issuer_key_hash: hash.issuerKeyHash,
      source: 'station',
      authority_id: null,
      sent_count: 0,
      renew_after: null,
      listed_at: null,
      confirmed_at: true,
    });
  });

  it('removes only what the station had and no longer names', async () => {
    const db = makeSql([
      stored(),
      stored({ id: 2, serial_number: '77', certificate: '', issuer_name_hash: 'ff' }),
      stored({ id: 3, certificate: '', confirmed: false }),
      stored({ id: 4, certificate: '', status: 'revoked' }),
      stored({ id: 5, certificate: '', source: 'pki_provider' }),
      stored({ id: 6, certificate: '', known_when_asked: false }),
    ]);
    await recordInstalledCertificates(
      db.sql,
      'sta_1',
      {},
      {
        status: 'Accepted',
        certificateHashDataChain: [chain('ManufacturerRootCertificate')],
      },
      ASKED_AT,
    );
    expect(db.of('DELETE')).toHaveLength(1);
    expect(db.of('DELETE')[0]?.values).toEqual([[2]]);
    expect(mockWriteAudit).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({
        entityId: '2',
        action: 'certificate_deleted',
        actor: 'system',
        actorLabel: 'ocpp:GetInstalledCertificateIds',
      }),
      undefined,
      expect.anything(),
    );
  });

  const list = (db: { sql: postgres.Sql }, ...hashes: Hash[]) =>
    recordInstalledCertificates(
      db.sql,
      'sta_1',
      {},
      {
        status: 'Accepted',
        certificateHashDataChain: hashes.map((h) => chain('ManufacturerRootCertificate', h)),
      },
      ASKED_AT,
    );
  /** The row each update wrote last in its WHERE, with the key hash it took. */
  const updates = (db: ReturnType<typeof makeSql>) => db.of('UPDATE').map((u) => u.values.at(-1));

  it('keeps the only certificate of a station that hashes the issuer in its own way', async () => {
    const own = { ...hash, issuerNameHash: 'c0', issuerKeyHash: 'c1' };
    const db = makeSql([stored()]);
    await list(db, own);
    expect(updates(db)).toEqual([1]);
    expect(db.of('UPDATE')[0]?.values).toEqual(expect.arrayContaining(['c0', 'c1']));
    expect([...db.of('INSERT'), ...db.of('DELETE')]).toHaveLength(0);
    // From then on its own hashes name it, also beside a twin.
    const again = makeSql([
      stored({ hash_algorithm: 'SHA256', issuer_name_hash: 'c0', issuer_key_hash: 'c1' }),
      stored({ id: 2, certificate: twinPem }),
    ]);
    await list(again, own);
    expect(updates(again)).toEqual([1]);
  });

  it('decides nothing between two certificates a station names in its own way', async () => {
    const own = { ...hash, issuerNameHash: 'c0', issuerKeyHash: 'c1' };
    const rows = [stored(), stored({ id: 2, certificate: twinPem })];
    const one = makeSql(rows);
    await list(one, own);
    expect([...one.of('UPDATE'), ...one.of('INSERT'), ...one.of('DELETE')]).toHaveLength(0);
    const single = makeSql([stored()]);
    await list(single, own, { ...own, issuerKeyHash: 'c2' });
    expect([...single.of('UPDATE'), ...single.of('INSERT'), ...single.of('DELETE')]).toHaveLength(
      0,
    );
  });

  it('tells two roots of the same name and serial number apart by their key', async () => {
    const rows = [stored(), stored({ id: 2, certificate: twinPem })];
    const both = makeSql(rows);
    await list(both, twinHash, hash);
    expect(updates(both)).toEqual([2, 1]);
    const left = makeSql(rows);
    await list(left, twinHash);
    expect(updates(left)).toEqual([2]);
    expect(left.of('DELETE')[0]?.values).toEqual([[1]]);
  });

  it('compares the key also for a certificate known by its hashes only', async () => {
    const db = makeSql([
      stored({
        certificate: '',
        hash_algorithm: 'SHA256',
        issuer_name_hash: hash.issuerNameHash,
        issuer_key_hash: hash.issuerKeyHash,
      }),
    ]);
    await list(db, twinHash);
    expect(db.of('INSERT')[0]?.values).toContain(twinHash.issuerKeyHash);
    expect(db.of('DELETE')[0]?.values).toEqual([[1]]);
  });

  it.each([{}, { certificateType: 'CentralSystemRootCertificate' }])(
    'leaves the CSMS roots to their one writer (request %j)',
    async (request) => {
      const db = makeSql([]);
      const answer =
        'certificateType' in request
          ? { status: 'Accepted', certificateHashData: [hash] }
          : { status: 'Accepted', certificateHashDataChain: [chain('CSMSRootCertificate')] };
      await recordInstalledCertificates(db.sql, 'sta_1', request, answer, ASKED_AT);
      expect([...db.of('INSERT'), ...db.of('UPDATE'), ...db.of('DELETE')]).toHaveLength(0);
    },
  );

  it('empties the list of a station that has none of the asked types', async () => {
    const db = makeSql([stored()]);
    await recordInstalledCertificates(db.sql, 'sta_1', {}, { status: 'NotFound' }, ASKED_AT);
    expect(db.of('DELETE')[0]?.values).toEqual([[1]]);
  });

  it('reads the OCPP 1.6 answer to a request for one type', async () => {
    const db = makeSql([stored()]);
    await recordInstalledCertificates(
      db.sql,
      'sta_1',
      { certificateType: 'ManufacturerRootCertificate' },
      { status: 'Accepted', certificateHashData: [hash] },
      ASKED_AT,
    );
    expect(db.of('UPDATE')).toHaveLength(1);
    expect(db.of('INSERT')).toHaveLength(0);
    expect(db.of('DELETE')).toHaveLength(0);
  });

  it('changes nothing for another answer', async () => {
    const db = makeSql([stored()]);
    await recordInstalledCertificates(db.sql, 'sta_1', {}, { status: 'Failed' }, ASKED_AT);
    await recordInstalledCertificates(
      db.sql,
      'sta_1',
      { certificateType: ['X'] },
      {
        status: 'NotFound',
      },
      ASKED_AT,
    );
    expect([...db.of('DELETE'), ...db.of('UPDATE'), ...db.of('INSERT')]).toHaveLength(0);
  });
});

describe('recordDeletedCertificate', () => {
  it('removes the certificate the station deleted, and nothing for a refusal', async () => {
    const db = makeSql([stored(), stored({ id: 2, certificate: '', serial_number: '09' })]);
    const request = { certificateHashData: hash };
    await recordDeletedCertificate(db.sql, 'sta_1', request, { status: 'Failed' }, ASKED_AT);
    expect(db.of('DELETE')).toHaveLength(0);
    await recordDeletedCertificate(db.sql, 'sta_1', request, { status: 'Accepted' }, ASKED_AT);
    expect(db.of('DELETE')[0]?.values).toEqual([[1]]);
  });

  it('removes the root with the key named, and none when the name fits two', async () => {
    const db = makeSql([stored(), stored({ id: 2, certificate: twinPem })]);
    const accepted = { status: 'Accepted' };
    await recordDeletedCertificate(
      db.sql,
      'sta_1',
      { certificateHashData: twinHash },
      accepted,
      ASKED_AT,
    );
    expect(db.of('DELETE').map((d) => d.values)).toEqual([[[2]]]);
    const unknownKey = { certificateHashData: { ...hash, issuerKeyHash: 'c1' } };
    const none = makeSql([stored(), stored({ id: 2, certificate: twinPem })]);
    await recordDeletedCertificate(none.sql, 'sta_1', unknownKey, accepted, ASKED_AT);
    expect(none.of('DELETE')).toHaveLength(0);
  });

  it('keeps a certificate installed again after the command', async () => {
    const db = makeSql([stored({ known_when_asked: false })]);
    const request = { certificateHashData: hash };
    await recordDeletedCertificate(db.sql, 'sta_1', request, { status: 'Accepted' }, ASKED_AT);
    expect(db.of('DELETE')).toHaveLength(0);
  });
});
