// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('@evtivity/database', () => ({ db: { execute } }));
vi.mock('../lib/sim-site-scope.js', async () => {
  const { sql } = await import('drizzle-orm');
  return { simVisibleSql: () => sql`sim_visible_condition` };
});
vi.mock('../lib/support-case-scope.js', async () => {
  const { sql } = await import('drizzle-orm');
  return { supportCaseSiteCondition: () => sql`support_case_site_condition` };
});

import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

import { resolveAuditEntityNames, resolveAuditValueNames } from '../lib/audit-entity-names.js';

function row(
  entityType: string,
  entityId: string | null,
  extra: Partial<{ before: unknown; after: unknown; entityIdSnapshot: string }> = {},
) {
  return {
    entityType,
    entityId,
    entityIdSnapshot: extra.entityIdSnapshot ?? entityId ?? '',
    before: extra.before ?? null,
    after: extra.after ?? null,
    entityName: null as string | null,
  };
}

beforeEach(() => {
  execute.mockReset();
});

describe('resolveAuditEntityNames', () => {
  it('runs one query per entity type and sets the readable names', async () => {
    execute
      .mockResolvedValueOnce([{ id: 'sit_1', name: 'Downtown Garage' }])
      .mockResolvedValueOnce([{ id: 'sta_1', name: 'CS-001' }]);
    const rows = [row('site', 'sit_1'), row('site', 'sit_1'), row('station', 'sta_1')];
    await resolveAuditEntityNames(rows, null);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(rows.map((r) => r.entityName)).toEqual(['Downtown Garage', 'Downtown Garage', 'CS-001']);
  });

  it('legal_document resolves by document id to the English name, else the first name, else the key (AZ15-L1)', async () => {
    execute.mockResolvedValueOnce([{ id: 'ldc_abc123def456', name: 'Charging Rules' }]);
    const rows = [
      row('legal_document', 'ldc_abc123def456', { entityIdSnapshot: 'charging_rules' }),
    ];
    await resolveAuditEntityNames(rows, null);
    expect(rows[0]?.entityName).toBe('Charging Rules');
    const query = new PgDialect().sqlToQuery(execute.mock.calls[0]?.[0] as SQL);
    expect(query.sql).toContain('FROM legal_documents WHERE id IN');
    expect(query.sql.replace(/\s+/g, ' ')).toContain(
      "COALESCE(NULLIF(btrim(names->>'en'), ''), NULLIF(btrim(names->>'de'), ''), NULLIF(btrim(names->>'es'), ''), NULLIF(btrim(names->>'zh'), ''), NULLIF(btrim(names->>'zh-TW'), ''), key)",
    );
    expect(query.sql).not.toMatch(/\btype\b/);
    expect(query.params).toEqual(['ldc_abc123def456']);
  });

  it.each([
    ['Created', { after: { stationId: 'CS-GONE' } }],
    ['Deleted', { before: { stationId: 'CS-GONE' } }],
  ])('names a deleted station from its own entry (%s), and no other record', async (_a, extra) => {
    execute.mockResolvedValue([]);
    const rows = [
      row('station', null, { ...extra, entityIdSnapshot: 'sta_gone' }),
      row('pricing_assignment', null, { ...extra, entityIdSnapshot: '7' }),
    ];
    await resolveAuditEntityNames(rows, null);
    expect(rows.map((r) => r.entityName)).toEqual(['CS-GONE', null]);
  });

  it('names a maintenance window by its site and its planned times on the clock of the site', async () => {
    execute.mockResolvedValue([
      { id: 'mnt_1', name: 'Depot, 2026-12-01 10:00 - 2026-12-01 12:00' },
    ]);
    const rows = [row('maintenance_event', 'mnt_1')];
    await resolveAuditEntityNames(rows, null);
    expect(rows[0]?.entityName).toBe('Depot, 2026-12-01 10:00 - 2026-12-01 12:00');
    const all = new PgDialect().sqlToQuery(execute.mock.calls[0]?.[0] as SQL);
    expect(all.sql).toContain('m.planned_start_at AT TIME ZONE ms.timezone');
    // A viewer of some sites gets the names of the windows at these sites only.
    await resolveAuditEntityNames(rows, ['sit_a']);
    const scoped = new PgDialect().sqlToQuery(execute.mock.calls[1]?.[0] as SQL);
    expect(scoped.sql).toMatch(/m\.site_id IN/);
    expect(scoped.params).toContain('sit_a');
  });

  it('names a deleted entity from its snapshot and a setting by its key', async () => {
    execute.mockResolvedValueOnce([]);
    const rows = [
      row('fleet', null, { entityIdSnapshot: 'flt_1', before: { name: 'Night Buses' } }),
      row('setting', 'smtp.host'),
      row('certificate', '7'),
    ];
    await resolveAuditEntityNames(rows, null);
    expect(rows.map((r) => r.entityName)).toEqual(['Night Buses', 'smtp.host', null]);
  });

  it('names a report by itself, not by the schedule it came from', async () => {
    execute.mockResolvedValue([{ id: '70', name: 'Weekly Energy' }]);
    const rows = [
      row('report_schedule', '70', {
        entityIdSnapshot: 'report:12',
        after: { name: 'Energy March' },
      }),
      row('report_schedule', '70'),
    ];
    await resolveAuditEntityNames(rows, null);
    expect(rows.map((r) => r.entityName)).toEqual(['Energy March', 'Weekly Energy']);
  });

  it('leaves the name null when a lookup fails', async () => {
    execute.mockRejectedValueOnce(new Error('db down'));
    const warn = vi.fn();
    const rows = [row('driver', 'drv_1')];
    await resolveAuditEntityNames(rows, null, { warn });
    expect(rows[0]?.entityName).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  // Security case 390: a site-restricted viewer never gets the current name of
  // an entity that now belongs to another site.
  describe('site-restricted viewer', () => {
    const dialect = new PgDialect();
    const queryOf = (call: number) => dialect.sqlToQuery(execute.mock.calls[call]?.[0] as SQL);

    it('filters each name query by the entity current site', async () => {
      execute.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
      const rows = [
        row('payment_terminal', 'ptm_1', { after: { label: 'Old Reader' } }),
        row('station', 'sta_1'),
      ];
      await resolveAuditEntityNames(rows, ['sit_a']);
      expect(execute).toHaveBeenCalledTimes(2);
      const queries = [queryOf(0), queryOf(1)];
      const terminal = queries.find((q) => q.sql.includes('payment_terminals'));
      const station = queries.find((q) => q.sql.includes('charging_stations'));
      expect(terminal?.sql).toContain('payment_terminals.site_id IN');
      expect(terminal?.params).toContain('sit_a');
      expect(station?.sql).toContain('charging_stations.site_id IN');
      // Out of scope now: the snapshot name, else none.
      expect(rows.map((r) => r.entityName)).toEqual(['Old Reader', null]);
    });

    it('checks a session by its own and its station site, and a SIM by its visibility', async () => {
      execute.mockResolvedValue([]);
      await resolveAuditEntityNames([row('session', 'ses_1'), row('sim', 'sim_1')], ['sit_a']);
      const texts = [queryOf(0).sql, queryOf(1).sql];
      expect(texts.find((t) => t.includes('charging_sessions'))).toMatch(
        /s\.site_id IN [\s\S]* AND cs\.site_id IN/,
      );
      expect(texts.find((t) => t.includes('FROM sims'))).toContain('sim_visible_condition');
    });

    it('reads no current name of a type without a site check, only the snapshot', async () => {
      const rows = [
        row('driver', 'drv_1', { before: { name: 'Snapshot Driver' } }),
        row('fleet', 'flt_1'),
      ];
      await resolveAuditEntityNames(rows, ['sit_a']);
      expect(execute).not.toHaveBeenCalled();
      expect(rows.map((r) => r.entityName)).toEqual(['Snapshot Driver', null]);
    });

    it('reads nothing for a viewer without sites', async () => {
      const rows = [row('station', 'sta_1')];
      await resolveAuditEntityNames(rows, []);
      expect(execute).not.toHaveBeenCalled();
      expect(rows[0]?.entityName).toBeNull();
    });

    it('keeps the current name for an all-site viewer, with no site filter', async () => {
      execute.mockResolvedValueOnce([{ id: 'ptm_1', name: 'Site B Reader' }]);
      const rows = [row('payment_terminal', 'ptm_1', { after: { label: 'Old Reader' } })];
      await resolveAuditEntityNames(rows, null);
      expect(queryOf(0).sql).not.toContain('site_id IN');
      expect(rows[0]?.entityName).toBe('Site B Reader');
    });
  });
});

describe('resolveAuditValueNames', () => {
  const EVSE = 'evs_000000000001';
  const DRIVER = 'drv_000000000001';
  const CARD = 'dtk_000000000001';
  const edit = () =>
    row('reservation', 'rsv_1', {
      before: { evseId: null, driverId: DRIVER, status: 'active' },
      after: { evseId: EVSE, driverId: DRIVER, tokenId: CARD, status: 'active' },
    }) as ReturnType<typeof row> & { valueNames?: Record<string, string> };

  it('names the records of before and after, one query per type', async () => {
    execute.mockImplementation((query: SQL) => {
      const text = new PgDialect().sqlToQuery(query).sql;
      if (text.includes('FROM evses')) return Promise.resolve([{ id: EVSE, name: '2' }]);
      if (text.includes('FROM drivers')) return Promise.resolve([{ id: DRIVER, name: 'Ada Lane' }]);
      return Promise.resolve([{ id: CARD, name: 'TAG-1' }]);
    });
    const rows = [edit()];
    await resolveAuditValueNames(rows, null, (types) => Promise.resolve(types));
    expect(rows[0]?.valueNames).toEqual({ [EVSE]: '2', [DRIVER]: 'Ada Lane', [CARD]: 'TAG-1' });
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it('names no record the caller may not read, and none outside its sites', async () => {
    execute.mockResolvedValue([{ id: EVSE, name: '2' }]);
    const asked = vi.fn((types: string[]) => Promise.resolve(types.filter((t) => t === 'station')));
    const rows = [edit()];
    await resolveAuditValueNames(rows, ['sit_1'], asked);
    // An EVSE is read with the right to its station.
    expect([...(asked.mock.calls[0]?.[0] ?? [])].sort()).toEqual(['driver', 'station', 'token']);
    expect(rows[0]?.valueNames).toEqual({ [EVSE]: '2' });
    expect(execute).toHaveBeenCalledTimes(1);
    const query = new PgDialect().sqlToQuery(execute.mock.calls[0]?.[0] as SQL);
    expect(query.sql).toContain('charging_stations.site_id IN');
    expect(query.params).toEqual([EVSE, 'sit_1']);
  });

  it('asks nothing for a row without such an id', async () => {
    await resolveAuditValueNames([row('site', 'sit_1', { after: { name: 'x' } })], null, () =>
      Promise.reject(new Error('not asked')),
    );
    expect(execute).not.toHaveBeenCalled();
  });
});
