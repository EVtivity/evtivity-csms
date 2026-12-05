// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import argon2 from 'argon2';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

interface Call {
  text: string;
  values: unknown[];
}

const h = vi.hoisted(() => ({
  calls: [] as Array<{ text: string; values: unknown[] }>,
  numbers: 0,
  rolledBack: 0,
  existingInvoices: new Set<string>(),
  // Invoice ids a concurrent seed inserts between the existence check and the insert.
  racedInvoices: new Set<string>(),
  // INSERT ... RETURNING statements (by table) that hit a conflict and return no row.
  conflicts: new Set<string>(),
  audits: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/audit.js', () => ({
  writeAudit: vi.fn((_config: unknown, args: Record<string, unknown>) => {
    h.audits.push(args);
    return Promise.resolve();
  }),
}));

const dialect = new PgDialect();

vi.mock('../lib/invoice-number.js', () => ({
  allocateInvoiceNumber: vi.fn((_tx: unknown, input: { kind: string }) => {
    h.numbers += 1;
    const number = `${input.kind === 'invoice' ? 'INV' : 'CN'}-202610-${String(h.numbers)}`;
    return Promise.resolve({ number, seriesId: 'ins_1', period: '', value: h.numbers });
  }),
}));

vi.mock('../config.js', () => ({
  db: {
    transaction: async (work: (tx: unknown) => Promise<unknown>): Promise<unknown> => {
      const tx = {
        execute: (q: SQL) => {
          const { sql: text, params } = dialect.sqlToQuery(q);
          h.calls.push({ text: text.replace(/\s+/g, ' '), values: params });
          const id = params[0] as string;
          return Promise.resolve(h.racedInvoices.has(id) ? [] : [{ id }]);
        },
      };
      try {
        return await work(tx);
      } catch (err) {
        h.rolledBack += 1;
        throw err;
      }
    },
  },
}));

const { FLEET_BILLING_DEMO, fleetBillingDemoSessions, seedFleetBillingDemo } =
  await import('../seed-fleet-billing.js');
const { allocateInvoiceNumber } = await import('../lib/invoice-number.js');
const { DEFAULT_INVOICE_NUMBERING } = await import('@evtivity/lib/invoice-number-pattern');
const { FLEET_USER_PERMISSIONS } = await import('@evtivity/lib');

const NOW = new Date('2026-10-08T12:00:00Z');

beforeEach(() => {
  h.calls = [];
  h.numbers = 0;
  h.rolledBack = 0;
  h.existingInvoices = new Set();
  h.racedInvoices = new Set();
  h.conflicts = new Set();
  h.audits = [];
  vi.mocked(allocateInvoiceNumber).mockClear();
});

function fakeSql(): { sql: unknown; calls: Call[] } {
  const sql = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?').replace(/\s+/g, ' ');
      h.calls.push({ text, values });
      if (text.includes('FROM charging_stations')) {
        return Promise.resolve([{ station_id: 'CS-0001', site_name: 'Depot' }]);
      }
      if (text.includes('SELECT 1 FROM invoices WHERE id')) {
        return Promise.resolve(
          h.existingInvoices.has(values[0] as string) ? [{ '?column?': 1 }] : [],
        );
      }
      if (text.includes('FROM fleets WHERE id')) {
        return Promise.resolve([{ id: values[0] }]);
      }
      if (text.includes('FROM roles WHERE name')) {
        return Promise.resolve([{ id: 'rol_000000000004' }]);
      }
      if (text.includes('RETURNING id')) {
        const table = /INSERT INTO (\w+)/.exec(text)?.[1] ?? '';
        return Promise.resolve(h.conflicts.has(table) ? [] : [{ id: values[0] }]);
      }
      return Promise.resolve([]);
    },
    { json: (value: unknown) => value },
  );
  return { sql, calls: h.calls };
}

const seedInput = {
  stationId: 'sta_000000000001',
  evseId: null,
  currency: 'USD',
  now: NOW,
};

describe('fleetBillingDemoSessions', () => {
  // Fleet invoices bill months of the system timezone: every session is in its
  // month in all timezones, UTC-12 (month starts 12:00 UTC) to UTC+14 (month
  // starts 10:00 UTC the day before).
  it('places unbilled sessions in this month before now and bills the rest on last month', () => {
    const sessions = fleetBillingDemoSessions(NOW);
    expect(new Set(sessions.map((s) => s.id)).size).toBe(sessions.length);
    expect(sessions.every((s) => /^ses_demoacct\d{4}$/.test(s.id))).toBe(true);
    const unbilled = sessions.filter((s) => s.invoiceId == null);
    expect(unbilled).toHaveLength(4);
    for (const s of unbilled) {
      expect(s.startedAt.getTime()).toBeGreaterThanOrEqual(Date.UTC(2026, 9, 1, 12));
      expect(s.endedAt.getTime()).toBeLessThan(NOW.getTime());
    }
    const billed = sessions.filter((s) => s.invoiceId === FLEET_BILLING_DEMO.invoiceId);
    expect(billed).toHaveLength(5);
    expect(billed.every((s) => s.endedAt.getTime() < Date.UTC(2026, 8, 30, 10))).toBe(true);
  });
});

describe('seedFleetBillingDemo', () => {
  it('writes header totals equal to the line sums and negates the credit note', async () => {
    const { sql } = fakeSql();
    const inserted = await seedFleetBillingDemo(sql as never, seedInput);
    expect(inserted).toBe(9);

    const calls = h.calls;
    const headers = calls.filter((c) => c.text.includes('INSERT INTO invoices ('));
    expect(headers.map((c) => c.values[0])).toEqual([
      FLEET_BILLING_DEMO.creditedInvoiceId,
      FLEET_BILLING_DEMO.creditNoteId,
      FLEET_BILLING_DEMO.invoiceId,
    ]);
    const lines = calls.filter((c) => c.text.startsWith(' INSERT INTO invoice_line_items'));
    for (const header of headers) {
      const own = lines.filter((l) => l.values[0] === header.values[0]);
      const net = own.reduce((sum, l) => sum + (l.values[5] as number), 0);
      const tax = own.reduce((sum, l) => sum + (l.values[6] as number), 0);
      // subtotal, tax and total follow the currency in the VALUES list.
      expect(header.values.slice(8, 11)).toEqual([net, tax, net + tax]);
      expect(own[0]?.values[8]).toMatchObject({
        kind: 'session',
        driverName: expect.any(String),
        stationName: 'Depot CS-0001',
      });
    }
    const [credited, creditNote] = headers;
    expect(creditNote?.values[10]).toBe(-(credited?.values[10] as number));
    // Written as drafts and issued after their lines: the lines of an issued invoice are frozen.
    for (const header of headers) expect(header.text).toContain("'draft'");
    const issues = calls
      .map((c, index) => ({ c, index }))
      .filter(({ c }) => c.text.includes('UPDATE invoices SET status'));
    expect(issues.map(({ c }) => [c.values[1], c.values[0]])).toEqual([
      [FLEET_BILLING_DEMO.creditedInvoiceId, 'credited'],
      [FLEET_BILLING_DEMO.creditNoteId, 'issued'],
      [FLEET_BILLING_DEMO.invoiceId, 'issued'],
    ]);
    for (const { c, index } of issues) {
      const lastLine = calls.reduce(
        (last, l, i) =>
          l.text.startsWith(' INSERT INTO invoice_line_items') && l.values[0] === c.values[1]
            ? i
            : last,
        -1,
      );
      expect(lastLine).toBeGreaterThanOrEqual(0);
      expect(index).toBeGreaterThan(lastLine);
    }
  });

  it('gives each member the demo driver password only where none is set', async () => {
    const { sql } = fakeSql();
    await seedFleetBillingDemo(sql as never, seedInput);

    const updates = h.calls.filter((c) => c.text.includes('UPDATE drivers SET password_hash'));
    expect(updates.map((c) => c.values[1])).toEqual([
      FLEET_BILLING_DEMO.accountDriverId,
      FLEET_BILLING_DEMO.secondDriverId,
      FLEET_BILLING_DEMO.optedOutDriverId,
    ]);
    for (const update of updates) {
      expect(update.text).toContain('password_hash IS NULL');
      expect(await argon2.verify(update.values[0] as string, 'driver123')).toBe(true);
    }
  });

  it('numbers the invoices and the credit note from the gap-free counter', async () => {
    const { sql } = fakeSql();
    await seedFleetBillingDemo(sql as never, seedInput);
    const headers = h.calls.filter((c) => c.text.includes('INSERT INTO invoices ('));
    expect(headers.map((c) => c.values[1])).toEqual([
      'INV-202610-1',
      'CN-202610-2',
      'INV-202610-3',
    ]);
    expect(vi.mocked(allocateInvoiceNumber).mock.calls.map((c) => c[1].kind)).toEqual([
      'invoice',
      'credit_note',
      'invoice',
    ]);
    // The demo invoices print with the Standard revision, so they use today's default series.
    for (const call of vi.mocked(allocateInvoiceNumber).mock.calls) {
      expect(call[1].numbering).toEqual(DEFAULT_INVOICE_NUMBERING);
    }
  });

  it('allocates no number for an invoice a previous run inserted', async () => {
    h.existingInvoices = new Set([
      FLEET_BILLING_DEMO.creditedInvoiceId,
      FLEET_BILLING_DEMO.creditNoteId,
      FLEET_BILLING_DEMO.invoiceId,
    ]);
    const { sql } = fakeSql();
    await seedFleetBillingDemo(sql as never, seedInput);
    expect(allocateInvoiceNumber).not.toHaveBeenCalled();
    expect(h.calls.some((c) => c.text.includes('INSERT INTO invoices ('))).toBe(false);
  });

  it('adds the Fleet Manager user with Fleets access, the fleet permissions and the fleet', async () => {
    const { sql } = fakeSql();
    await seedFleetBillingDemo(sql as never, seedInput);

    const user = h.calls.find((c) => c.text.includes('INSERT INTO users'));
    expect(user?.text).toContain("'fleets'");
    expect(user?.text).toContain('ON CONFLICT (email) DO NOTHING');
    expect(user?.values).toContain(FLEET_BILLING_DEMO.fleetUserEmail);
    expect(user?.values).toContain('rol_000000000004');
    expect(await argon2.verify(user?.values[2] as string, 'fleet123')).toBe(true);
    const userId = user?.values[0];
    const permissions = h.calls
      .filter((c) => c.text.includes('INSERT INTO user_permissions'))
      .map((c) => c.values[1]);
    expect(permissions).toEqual([...FLEET_USER_PERMISSIONS]);
    const assignment = h.calls.find((c) => c.text.includes('INSERT INTO user_fleet_assignments'));
    expect(assignment?.values.slice(1)).toEqual([userId, FLEET_BILLING_DEMO.fleetId]);
  });

  it('leaves an existing fleet user, its permissions and its fleets untouched', async () => {
    h.conflicts = new Set(['users']);
    const { sql } = fakeSql();
    await seedFleetBillingDemo(sql as never, seedInput);
    expect(h.calls.some((c) => c.text.includes('INSERT INTO user_permissions'))).toBe(false);
    expect(h.calls.some((c) => c.text.includes('INSERT INTO user_fleet_assignments'))).toBe(false);
  });

  it('adds a pool card and a member card to the fleet, each audited once', async () => {
    const { sql } = fakeSql();
    await seedFleetBillingDemo(sql as never, seedInput);

    const cards = h.calls.filter((c) => c.text.includes('INSERT INTO driver_tokens'));
    expect(cards.map((c) => c.values.slice(0, 3))).toEqual([
      [FLEET_BILLING_DEMO.poolCardId, null, FLEET_BILLING_DEMO.fleetId],
      [
        FLEET_BILLING_DEMO.memberCardId,
        FLEET_BILLING_DEMO.accountDriverId,
        FLEET_BILLING_DEMO.fleetId,
      ],
    ]);
    const cardIds: unknown[] = [FLEET_BILLING_DEMO.poolCardId, FLEET_BILLING_DEMO.memberCardId];
    const cardAudits = h.audits.filter((a) => cardIds.includes(a['entityId']));
    expect(cardAudits.map((a) => [a['entityId'], a['action'], a['actor']])).toEqual([
      [FLEET_BILLING_DEMO.poolCardId, 'created', 'system'],
      [FLEET_BILLING_DEMO.memberCardId, 'created', 'system'],
    ]);
  });

  it('audits no card a previous run inserted', async () => {
    h.conflicts = new Set(['driver_tokens', 'users']);
    const { sql } = fakeSql();
    await seedFleetBillingDemo(sql as never, seedInput);
    expect(h.audits).toEqual([]);
  });

  it('rolls the number back when a concurrent seed inserted the invoice first', async () => {
    h.racedInvoices = new Set([FLEET_BILLING_DEMO.invoiceId]);
    const { sql } = fakeSql();
    await seedFleetBillingDemo(sql as never, seedInput);
    expect(h.rolledBack).toBe(1);
  });
});

const { MEMBER_INVOICE_DEMO, memberInvoiceDemoSessions, seedMemberInvoiceDemo } =
  await import('../seed-member-invoices.js');

describe('memberInvoiceDemoSessions', () => {
  it('keeps this month unbilled and splits last month into the issued and the credited invoice', () => {
    const sessions = memberInvoiceDemoSessions(NOW);
    expect(new Set(sessions.map((s) => s.id)).size).toBe(sessions.length);
    expect(sessions.every((s) => /^ses_demomemb\d{4}$/.test(s.id))).toBe(true);
    const thisMonth = sessions.filter((s) => s.startedAt.getTime() >= Date.UTC(2026, 9, 1, 12));
    expect(thisMonth).toHaveLength(2);
    expect(thisMonth.every((s) => s.invoiceId == null && s.endedAt < NOW)).toBe(true);
    const invoiced = sessions.filter((s) => s.invoiceId === MEMBER_INVOICE_DEMO.invoiceId);
    const credited = sessions.filter(
      (s) => s.creditedInvoiceId === MEMBER_INVOICE_DEMO.creditedInvoiceId,
    );
    expect(invoiced.map((s) => s.driverIndex)).toEqual([0, 0]);
    expect(credited.map((s) => s.driverIndex)).toEqual([1, 1]);
    // A credit note releases its sessions: they carry no invoice.
    expect(credited.every((s) => s.invoiceId == null)).toBe(true);
    for (const s of [...invoiced, ...credited]) {
      expect(s.startedAt.getTime()).toBeGreaterThanOrEqual(Date.UTC(2026, 8, 1, 12));
      expect(s.endedAt.getTime()).toBeLessThan(Date.UTC(2026, 8, 30, 10));
    }
  });
});

describe('seedMemberInvoiceDemo', () => {
  it('writes member invoices with the driver, the member flag and a negated credit note', async () => {
    const { sql } = fakeSql();
    expect(await seedMemberInvoiceDemo(sql as never, seedInput)).toBe(6);
    const headers = h.calls.filter((c) => c.text.includes('INSERT INTO invoices ('));
    expect(headers.map((c) => c.values[0])).toEqual([
      MEMBER_INVOICE_DEMO.invoiceId,
      MEMBER_INVOICE_DEMO.creditedInvoiceId,
      MEMBER_INVOICE_DEMO.creditNoteId,
    ]);
    // driver_id and member_billed close the VALUES list.
    expect(headers.map((c) => c.values.slice(-2))).toEqual([
      [MEMBER_INVOICE_DEMO.addressDriverId, true],
      [MEMBER_INVOICE_DEMO.noAddressDriverId, true],
      [MEMBER_INVOICE_DEMO.noAddressDriverId, true],
    ]);
    const [, credited, creditNote] = headers;
    expect(creditNote?.values[10]).toBe(-(credited?.values[10] as number));
    const sessions = h.calls.filter((c) => c.text.includes('INSERT INTO charging_sessions'));
    expect(sessions).toHaveLength(6);
    expect(sessions.every((c) => c.values.at(-1) === true)).toBe(true);
  });
});
