// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { lostAuditNotes } from '@evtivity/lib/audit-metrics';
import {
  insertAudits,
  redactAuditPayload,
  reportLostAuditNotes,
  runWithAuditViaAi,
  writeAudit,
  writeAuditIn,
} from '../lib/audit.js';
import {
  localAuthListAuditLog,
  siteAuditLog,
  stationAuditLog,
  tokenAuditLog,
} from '../schema/audit.js';

/** Read before any test loses a note. */
const atStart = new Map(lostAuditNotes());

function captureDb(): { db: never; rows: Record<string, unknown>[] } {
  const rows: Record<string, unknown>[] = [];
  const db = {
    insert: vi.fn(() => ({
      values: vi.fn(async (v: Record<string, unknown>) => {
        rows.push(v);
      }),
    })),
  };
  return { db: db as never, rows };
}

describe('writeAudit', () => {
  it('inserts a row with the expected camelCase column shape for site_id', async () => {
    const insertedValues: unknown[] = [];
    const fakeDb = {
      insert: vi.fn(() => ({
        values: vi.fn(async (v: unknown) => {
          insertedValues.push(v);
        }),
      })),
    };

    await writeAudit(
      // table reference is opaque to the helper -- it just hands it back to drizzle.insert()
      { table: { _: 'siteAuditLog' } as never, idColumn: 'site_id' },
      {
        entityId: 'sit_123',
        entityIdSnapshot: 'sit_123',
        action: 'updated',
        actor: 'operator',
        actorUserId: 'usr_42',
        before: { name: 'Old' },
        after: { name: 'New' },
      },
      fakeDb as never,
    );

    expect(insertedValues).toHaveLength(1);
    expect(insertedValues[0]).toMatchObject({
      siteId: 'sit_123',
      siteIdSnapshot: 'sit_123',
      action: 'updated',
      actor: 'operator',
      actorUserId: 'usr_42',
      before: { name: 'Old' },
      after: { name: 'New' },
    });
  });

  it('refuses at compile time two sides with different fields', async () => {
    const { db } = captureDb();
    const row = { id: 'sit_1', name: 'Old', city: 'Berlin' };
    const change = {
      entityId: 'sit_1',
      entityIdSnapshot: 'sit_1',
      action: 'updated',
      actor: 'operator',
    } as const;
    const site = { table: siteAuditLog, idColumn: 'site_id' };
    await writeAudit(site, { ...change, before: { name: 'Old' }, after: { name: 'New' } }, db);
    // @ts-expect-error a full row beside the changed field: every other field would read as erased
    await writeAudit(site, { ...change, before: row, after: { name: 'New' } }, db);
  });

  it('refuses a transaction, and a parameter that may be one, at compile time', () => {
    type Pool = typeof import('../config.js').db;
    type Tx = Parameters<Parameters<Pool['transaction']>[0]>[0];
    const site = { table: siteAuditLog, idColumn: 'site_id' };
    const row = {
      entityId: 'sit_1',
      entityIdSnapshot: 'sit_1',
      action: 'updated',
      actor: 'operator',
    } as const;
    // Only compiled: a swallowed error undoes the transaction, so the change is lost with its note.
    const calls = (pool: Pool, tx: Tx, either: Pool | Tx, narrow: Pick<Pool, 'insert'>) => [
      () => writeAudit(site, row, pool),
      // @ts-expect-error a transaction
      () => writeAudit(site, row, tx),
      // @ts-expect-error the pool or a transaction
      () => writeAudit(site, row, either),
      // @ts-expect-error anything that inserts
      () => writeAudit(site, row, narrow),
      () => insertAudits(tx, site, [row]),
    ];
    expect(calls).toBeTypeOf('function');
  });

  it('handles entityId=null for hard-deleted entities', async () => {
    const insertedValues: unknown[] = [];
    const fakeDb = {
      insert: vi.fn(() => ({
        values: vi.fn(async (v: unknown) => {
          insertedValues.push(v);
        }),
      })),
    };

    await writeAudit(
      { table: { _: 'driverAuditLog' } as never, idColumn: 'driver_id' },
      {
        entityId: null,
        entityIdSnapshot: 'drv_gone',
        action: 'deleted',
        actor: 'operator',
        actorUserId: 'usr_1',
        before: { id: 'drv_gone', email: 'gone@example.com' },
      },
      fakeDb as never,
    );

    expect(insertedValues[0]).toMatchObject({
      driverId: null,
      driverIdSnapshot: 'drv_gone',
      action: 'deleted',
      before: { id: 'drv_gone', email: 'gone@example.com' },
      after: null,
    });
  });

  it('converts snake_case idColumn to camelCase field names', async () => {
    const insertedValues: unknown[] = [];
    const fakeDb = {
      insert: vi.fn(() => ({
        values: vi.fn(async (v: unknown) => {
          insertedValues.push(v);
        }),
      })),
    };

    await writeAudit(
      { table: {} as never, idColumn: 'support_case_id' },
      {
        entityId: 'cas_1',
        entityIdSnapshot: 'cas_1',
        action: 'status_changed',
        actor: 'operator',
        actorUserId: 'usr_1',
      },
      fakeDb as never,
    );

    const v = insertedValues[0] as Record<string, unknown>;
    expect(v).toHaveProperty('supportCaseId', 'cas_1');
    expect(v).toHaveProperty('supportCaseIdSnapshot', 'cas_1');
  });

  it('swallows insert errors and warns via the optional logger', async () => {
    const fakeDb = {
      insert: vi.fn(() => ({
        values: vi.fn(async () => {
          throw new Error('connection lost');
        }),
      })),
    };
    const warn = vi.fn();
    const logger = { warn };

    await expect(
      writeAudit(
        { table: {} as never, idColumn: 'site_id' },
        {
          entityId: 'sit_1',
          entityIdSnapshot: 'sit_1',
          action: 'updated',
          actor: 'system',
        },
        fakeDb as never,
        logger,
      ),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toContain('audit insert failed');
  });

  it('redacts sensitive fields like passwordHash from before/after JSONB', async () => {
    const insertedValues: unknown[] = [];
    const fakeDb = {
      insert: vi.fn(() => ({
        values: vi.fn(async (v: unknown) => {
          insertedValues.push(v);
        }),
      })),
    };

    await writeAudit(
      { table: {} as never, idColumn: 'driver_id' },
      {
        entityId: 'drv_1',
        entityIdSnapshot: 'drv_1',
        action: 'created',
        actor: 'operator',
        after: {
          id: 'drv_1',
          email: 'driver@example.com',
          passwordHash: '$argon2id$v=19$...secret-hash',
          totpSecretEnc: 'enc-totp-blob',
          mfaSecret: 'plain-mfa',
        },
      },
      fakeDb as never,
    );

    const v = insertedValues[0] as Record<string, unknown>;
    const after = v['after'] as Record<string, unknown>;
    expect(after['passwordHash']).toBe('<redacted>');
    expect(after['totpSecretEnc']).toBe('<redacted>');
    expect(after['mfaSecret']).toBe('<redacted>');
    expect(after['email']).toBe('driver@example.com');
  });

  it('redactAuditPayload recurses into nested objects', () => {
    const out = redactAuditPayload({
      driver: { id: 'drv_1', passwordHash: 'h1' },
      meta: { tokenHash: 'th', other: 'safe' },
    }) as Record<string, Record<string, unknown>>;
    expect(out['driver']?.['passwordHash']).toBe('<redacted>');
    expect(out['meta']?.['tokenHash']).toBe('<redacted>');
    expect(out['meta']?.['other']).toBe('safe');
  });

  it('redactAuditPayload recurses into arrays of objects', () => {
    const out = redactAuditPayload({
      tokens: [
        { id: 't1', tokenHash: 'h1', label: 'main' },
        { id: 't2', tokenHash: 'h2', label: 'backup' },
      ],
      certs: [{ clientCert: 'PEM', clientKey: 'KEY' }],
    }) as Record<string, Array<Record<string, unknown>>>;
    expect(out['tokens']?.[0]?.['tokenHash']).toBe('<redacted>');
    expect(out['tokens']?.[0]?.['label']).toBe('main');
    expect(out['tokens']?.[1]?.['tokenHash']).toBe('<redacted>');
    expect(out['certs']?.[0]?.['clientCert']).toBe('<redacted>');
    expect(out['certs']?.[0]?.['clientKey']).toBe('<redacted>');
  });

  it('redactAuditPayload redacts every encrypted-at-rest key (*Enc, *_enc)', () => {
    const out = redactAuditPayload({
      id: 'ocpiPartner_1',
      partnerRegistrationTokenEnc: 'cipher-1',
      nested: { outbound_token_enc: 'cipher-2', name: 'Partner' },
      encoding: 'utf-8',
    }) as Record<string, unknown>;
    expect(out['partnerRegistrationTokenEnc']).toBe('<redacted>');
    expect((out['nested'] as Record<string, unknown>)['outbound_token_enc']).toBe('<redacted>');
    expect((out['nested'] as Record<string, unknown>)['name']).toBe('Partner');
    expect(out['encoding']).toBe('utf-8');
    expect(out['id']).toBe('ocpiPartner_1');
  });

  it('redactAuditPayload masks the password of a firmware campaign URL', () => {
    expect(
      redactAuditPayload({
        firmwareUrl: 'ftp://fw:UrlSecret99@files.example.com:21/fw.bin',
        name: 'Fall rollout',
        retries: 3,
        nested: ['sftp://u:p@[2001:db8::1]/x', 'https://files.example.com/fw.bin'],
      }),
    ).toEqual({
      firmwareUrl: 'ftp://fw:[redacted]@files.example.com:21/fw.bin',
      name: 'Fall rollout',
      retries: 3,
      nested: ['sftp://u:[redacted]@[2001:db8::1]/x', 'https://files.example.com/fw.bin'],
    });
  });

  it('redactAuditPayload redacts the value of a setting row whose key is encrypted at rest', () => {
    expect(redactAuditPayload({ key: 'stripe.secretKeyEnc', value: 'abc' })).toEqual({
      key: 'stripe.secretKeyEnc',
      value: '<redacted>',
    });
    // A cleared secret holds nothing to hide.
    expect(redactAuditPayload({ key: 'smtp.passwordEnc', value: '' })).toEqual({
      key: 'smtp.passwordEnc',
      value: '',
    });
    expect(redactAuditPayload({ key: 'smtp.host', value: 'mail.example.com' })).toEqual({
      key: 'smtp.host',
      value: 'mail.example.com',
    });
    expect(
      redactAuditPayload({ settings: [{ key: 'pnc.hubject.clientSecretEnc', value: 'x' }] }),
    ).toEqual({ settings: [{ key: 'pnc.hubject.clientSecretEnc', value: '<redacted>' }] });
  });

  it('null-defaults all optional actor and snapshot fields', async () => {
    const insertedValues: unknown[] = [];
    const fakeDb = {
      insert: vi.fn(() => ({
        values: vi.fn(async (v: unknown) => {
          insertedValues.push(v);
        }),
      })),
    };

    await writeAudit(
      { table: {} as never, idColumn: 'fleet_id' },
      {
        entityId: 'flt_1',
        entityIdSnapshot: 'flt_1',
        action: 'created',
        actor: 'operator',
      },
      fakeDb as never,
    );

    const v = insertedValues[0] as Record<string, unknown>;
    expect(v['actorUserId']).toBeNull();
    expect(v['actorDriverId']).toBeNull();
    expect(v['actorApiKeyId']).toBeNull();
    expect(v['actorLabel']).toBeNull();
    expect(v['before']).toBeNull();
    expect(v['after']).toBeNull();
    expect(v['notes']).toBeNull();
  });

  describe('station site stamp (security case 707)', () => {
    const dialect = new PgDialect();

    it.each([
      ['station', stationAuditLog],
      ['local auth list', localAuthListAuditLog],
    ])('stamps a %s row with the station site read at write time', async (_name, table) => {
      const { db, rows } = captureDb();
      await writeAudit(
        { table, idColumn: 'station_id' },
        {
          entityId: 'sta_1',
          entityIdSnapshot: 'sta_1',
          action: 'command_dispatched',
          actor: 'operator',
          after: { action: 'RequestStartTransaction' },
        },
        db,
      );
      const stamp = rows[0]?.['auditSiteId'] as SQL;
      const query = dialect.sqlToQuery(stamp);
      expect(query.sql).toBe('(SELECT site_id FROM charging_stations WHERE id = $1)');
      expect(query.params).toEqual(['sta_1']);
    });

    it('stamps no site on a row of a deleted station', async () => {
      const { db, rows } = captureDb();
      await writeAudit(
        { table: stationAuditLog, idColumn: 'station_id' },
        { entityId: null, entityIdSnapshot: 'sta_1', action: 'deleted', actor: 'operator' },
        db,
      );
      expect(rows[0]).toHaveProperty('auditSiteId', null);
    });

    it('adds no site column to other audit tables', async () => {
      const { db, rows } = captureDb();
      await writeAudit(
        { table: siteAuditLog, idColumn: 'site_id' },
        { entityId: 'sit_1', entityIdSnapshot: 'sit_1', action: 'updated', actor: 'operator' },
        db,
      );
      expect(rows[0]).not.toHaveProperty('auditSiteId');
    });
  });
});

describe('insertAudits', () => {
  const via = { channel: 'mcp', mcpCallId: 'mcp_1' } as const;
  const station = { table: stationAuditLog, idColumn: 'station_id' };
  const row = {
    entityId: 'sta_1',
    entityIdSnapshot: 'sta_1',
    action: 'updated',
    actor: 'system',
    actorLabel: 'cron',
    before: { basicAuthPasswordHash: 'h' },
    after: { basicAuthPasswordHash: 'i' },
    facts: { reason: 'why' },
    notes: 'note',
  } as const;

  it('stores the same fields as writeAudit, the AI tool call and the site included', async () => {
    const { db, rows } = captureDb();
    await runWithAuditViaAi(via, async () => {
      await writeAudit(station, row, db);
      await insertAudits(db, station, [row, row]);
    });
    const [single, both] = rows as unknown as [Record<string, unknown>, Record<string, unknown>[]];
    expect(both).toEqual([single, single]);
    expect(single).toMatchObject({
      viaAi: via,
      actorLabel: 'cron',
      notes: 'note',
      before: { basicAuthPasswordHash: '<redacted>' },
      after: { basicAuthPasswordHash: '<redacted>', reason: 'why' },
    });
    expect(single).toHaveProperty('auditSiteId');
  });

  it('splits many rows into statements of 1000', async () => {
    const { db, rows } = captureDb();
    await insertAudits(
      db,
      station,
      Array.from({ length: 1001 }, () => row),
    );
    const inserts = rows as unknown as Record<string, unknown>[][];
    expect(inserts.map((part) => part.length)).toEqual([1000, 1]);
  });

  it('throws when the rows cannot be stored, so the transaction of the caller ends', async () => {
    const db = { insert: () => ({ values: () => Promise.reject(new Error('db down')) }) };
    await expect(insertAudits(db as never, station, [row])).rejects.toThrow('db down');
  });
});

describe('text PostgreSQL cannot store (security case 1118)', () => {
  const site = { table: siteAuditLog, idColumn: 'site_id' };
  const bad = {
    entityId: 'sit_1',
    entityIdSnapshot: 'sit_1',
    action: 'updated',
    actor: 'system',
    actorLabel: 'cr\u0000on',
    before: { name: 'A\u0000', list: ['\ud83d'], 'to\u0000kenHash': 'h' },
    after: { name: 'B\udc00 \u{1f50c}', list: [], 'to\u0000kenHash': 'i' },
    facts: { url: 'ftp://user:p\u0000w@host/fw.bin' },
    notes: 'Billed\u0000 again \ud83d \u{1f50c}',
  } as const;
  const stored = {
    actorLabel: 'cron',
    before: { name: 'A', list: [''], tokenHash: '<redacted>' },
    after: {
      name: 'B \u{1f50c}',
      list: [],
      tokenHash: '<redacted>',
      url: 'ftp://user:[redacted]@host/fw.bin',
    },
    notes: 'Billed again  \u{1f50c}',
  };

  it('is removed by both drizzle writers, whole characters stay', async () => {
    const { db, rows } = captureDb();
    await writeAudit(site, bad, db);
    await insertAudits(db, site, [bad]);
    expect(rows[0]).toMatchObject(stored);
    expect((rows[1] as unknown as unknown[])[0]).toMatchObject(stored);
  });

  it('never hides the value of an encrypted setting', () => {
    for (const setting of [
      { 'k\u0000ey': 'stripe.secretKeyEnc', value: 'cipher' },
      { key: 'stripe.secretKey\u0000Enc', value: 'cipher' },
      { key: 'stripe.secretKeyEnc', 'val\ud83due': 'cipher' },
    ]) {
      expect(redactAuditPayload(setting)).toEqual({
        key: 'stripe.secretKeyEnc',
        value: '<redacted>',
      });
    }
  });

  it('is removed by the writer on the plain client', async () => {
    const values: unknown[] = [];
    const tx = (first: unknown, ...rest: unknown[]) => {
      if (Array.isArray(first) && 'raw' in first) values.push(...rest);
      return Promise.resolve([]);
    };
    await writeAuditIn(tx as never, site, bad);
    expect(values).toContain(stored.notes);
    expect(values).toContain(stored.actorLabel);
    expect(values).toContain(JSON.stringify(stored.before));
    expect(values).toContain(JSON.stringify(stored.after));
  });
});

describe('the time of a note', () => {
  it('is the time of the change when it is given, else the time of the insert', async () => {
    const { db, rows } = captureDb();
    const site = { table: siteAuditLog, idColumn: 'site_id' };
    const row = {
      entityId: 'sit_1',
      entityIdSnapshot: 'sit_1',
      action: 'x',
      actor: 'system',
    } as const;
    const at = new Date('2026-12-29T10:00:00Z');
    await writeAudit(site, { ...row, at }, db);
    await writeAudit(site, row, db);
    expect(rows[0]).toHaveProperty('createdAt', at);
    expect(rows[1]).not.toHaveProperty('createdAt');
  });
});

describe('a lost note', () => {
  it('can be counted for every audit table from the start', () => {
    const schema = readFileSync(join(import.meta.dirname, '../schema/audit.ts'), 'utf8');
    const tables = [...schema.matchAll(/pgTable\(\s*'(\w+)'/g)].map((match) => match[1]);
    expect(tables.length).toBeGreaterThan(40);
    expect([...atStart.keys()].sort()).toEqual(tables.sort());
    expect(new Set(atStart.values())).toEqual(new Set([0]));
  });

  it('of many rows is one log line that names them all', () => {
    const before = lostAuditNotes().get('token_audit_log') ?? 0;
    const warn = vi.fn();
    const rows = ['dtk_1', 'dtk_2'].map((id) => ({ entityIdSnapshot: id, action: 'activated' }));
    const config = { table: tokenAuditLog, idColumn: 'token_id' };
    reportLostAuditNotes(new Error('db down'), config, rows, { warn });
    expect(lostAuditNotes().get('token_audit_log')).toBe(before + 2);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ entityId: ['dtk_1', 'dtk_2'], action: 'activated' }),
      expect.stringContaining('audit insert failed'),
    );
  });

  it('is counted by table and logged, with and without a logger of the caller', async () => {
    const db = { insert: () => ({ values: () => Promise.reject(new Error('db down')) }) } as never;
    const site = { table: siteAuditLog, idColumn: 'site_id' };
    const row = {
      entityId: 'sit_1',
      entityIdSnapshot: 'sit_1',
      action: 'x',
      actor: 'system',
    } as const;
    const before = lostAuditNotes().get('site_audit_log') ?? 0;
    const warn = vi.fn();
    await writeAudit(site, row, db);
    await writeAudit(site, row, db, { warn });
    expect(lostAuditNotes().get('site_audit_log')).toBe(before + 2);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ table: 'site_audit_log', entityId: 'sit_1' }),
      expect.stringContaining('audit insert failed'),
    );
  });
});
