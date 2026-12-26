// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockExecute = vi.fn();
const mockLoggerError = vi.fn();

type MockSql = { strings: string[]; values: unknown[] };

function sqlText(q: MockSql): string {
  return q.strings.join('?');
}

const mockInterfaceOn = vi.fn(() => Promise.resolve(true));

vi.mock('@evtivity/database', () => ({
  db: { execute: (q: MockSql) => mockExecute(sqlText(q)) },
  isVdv463Enabled: () => mockInterfaceOn(),
  operatorStationSql: (alias: string) => `${alias}.is_conformance = false`,
  toDateOrNull: (v: Date | string | null | undefined) => (v == null ? null : new Date(v)),
  INVOICE_ISSUE_ALERT_KINDS: [
    'rules_missing',
    'exemption_note_missing',
    'number_overlap',
    'number_taken',
    'numbering_invalid',
    'reverse_charge_not_applied',
  ],
}));

vi.mock('drizzle-orm', () => ({
  sql: Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => ({
      // A raw fragment is part of the SQL text, not a bound value.
      strings: strings.flatMap((s, i) => {
        const v = values[i] as { raw?: string } | undefined;
        return i < values.length && v?.raw != null ? [`${s}${v.raw}`] : [s];
      }),
      values: values.filter((v) => (v as { raw?: string } | undefined)?.raw == null),
    }),
    { raw: (text: string) => ({ raw: text }) },
  ),
}));

vi.mock('@evtivity/lib', () => ({
  createLogger: () => ({ error: mockLoggerError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

const { collectFeatureMetrics } = await import('../services/feature-metrics-collector.js');
const m = await import('../plugins/metrics.js');

type LabelGauge = {
  get: () => Promise<{ values: { labels: Record<string, unknown>; value: number }[] }>;
};

async function single(gauge: LabelGauge): Promise<number | undefined> {
  return (await gauge.get()).values[0]?.value;
}

async function series(gauge: LabelGauge, label: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const v of (await gauge.get()).values) out[String(v.labels[label])] = v.value;
  return out;
}

/** Answers each query by a phrase of its SQL. */
function answer(map: [string, unknown[]][]): void {
  mockExecute.mockImplementation((text: string) => {
    const hit = map.find(([phrase]) => text.includes(phrase));
    return Promise.resolve(hit?.[1] ?? []);
  });
}

describe('collectFeatureMetrics', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    mockExecute.mockReset();
    mockLoggerError.mockReset();
  });

  it('sets the worker, load management, departure, asset and depot gauges', async () => {
    answer([
      [
        'SELECT queue, status::text',
        [
          { queue: 'load-management', status: 'completed', count: 360 },
          { queue: 'cron-jobs', status: 'failed', count: 2 },
        ],
      ],
      ['AVG(duration_ms)', [{ queue: 'load-management', avg_ms: 42.5, max_ms: 900 }]],
      [
        'FROM cronjobs',
        [
          { name: 'departure-expand', failed: 0 },
          { name: 'payment-reconcile', failed: 1 },
        ],
      ],
      [
        'FROM site_load_management slm',
        [
          {
            enabled: 3,
            over_capacity: 1,
            send_failed: 1,
            applied_age_max: 120.5,
            supply_credit_kw: '12.5',
          },
        ],
      ],
      [
        "COALESCE(readiness, 'unplanned') AS readiness",
        [
          { readiness: 'at_risk', count: 2 },
          { readiness: 'unplanned', count: 4 },
        ],
      ],
      ['FROM vehicle_departure_notices', [{ kind: 'missed', count: 1 }]],
      ["status = 'completed'", [{ outcome: 'met', count: 7 }]],
      ['FROM site_charging_plans', [{ stale: 1, staleness_max: 75, runtime_max: 340 }]],
      [
        'FROM site_energy_assets a',
        [
          { type: 'battery', total: 2, stale: 1 },
          { type: 'solar', total: 1, stale: 0 },
        ],
      ],
      ['FROM depot_systems\n', [{ enabled: 2, locked: 1 }]],
      ['FROM depot_system_refused_requests r', [{ reason: 'unknown_vehicle', count: 3 }]],
      ["e.severity = 'critical'", [{ critical: 2 }]],
      ['AS paused', [{ paused: 2 }]],
      [
        'FROM load_allocation_entries',
        [
          { reply: 'accepted', count: 40 },
          { reply: 'rejected', count: 3 },
          { reply: 'no_reply', count: 1 },
        ],
      ],
    ]);

    await collectFeatureMetrics();

    expect(mockLoggerError).not.toHaveBeenCalled();
    expect((await m.workerJobsLastHour.get()).values).toEqual(
      expect.arrayContaining([
        { labels: { queue: 'load-management', status: 'completed' }, value: 360 },
        { labels: { queue: 'cron-jobs', status: 'failed' }, value: 2 },
      ]),
    );
    expect(await series(m.workerJobDurationAvgMs, 'queue')).toEqual({ 'load-management': 42.5 });
    expect(await series(m.workerJobDurationMaxMs, 'queue')).toEqual({ 'load-management': 900 });
    expect(await series(m.cronJobLastFailed, 'name')).toEqual({
      'departure-expand': 0,
      'payment-reconcile': 1,
    });
    expect(await single(m.loadManagementSitesEnabled)).toBe(3);
    expect(await single(m.loadManagementSitesOverCapacity)).toBe(1);
    expect(await single(m.loadManagementSitesSendFailed)).toBe(1);
    expect(await single(m.loadManagementAppliedAgeMaxSeconds)).toBe(120.5);
    expect(await single(m.loadManagementSupplyCreditKw)).toBe(12.5);
    expect(await series(m.departuresScheduled, 'readiness')).toEqual({ at_risk: 2, unplanned: 4 });
    // Both notice kinds export, so the missed alert reads 0 rather than no data.
    expect(await series(m.departureNoticesLastHour, 'kind')).toEqual({ at_risk: 0, missed: 1 });
    expect(await series(m.departuresCompletedLast24h, 'outcome')).toEqual({ met: 7 });
    expect(await single(m.chargingPlansStale)).toBe(1);
    expect(await single(m.chargingPlanStalenessMaxSeconds)).toBe(75);
    expect(await single(m.chargingPlanRuntimeMaxMs)).toBe(340);
    expect(await series(m.energyAssetsTotal, 'type')).toEqual({ battery: 2, solar: 1 });
    expect(await series(m.energyAssetsReadingStale, 'type')).toEqual({ battery: 1, solar: 0 });
    expect(await single(m.depotInterfaceEnabled)).toBe(1);
    expect(await single(m.depotSystemsEnabled)).toBe(2);
    expect(await single(m.depotSystemsAuthLocked)).toBe(1);
    expect(await series(m.depotSystemRefusedRequests, 'reason')).toEqual({ unknown_vehicle: 3 });
    expect(await single(m.securityEventsCriticalLastHour)).toBe(2);
    expect(await single(m.loadManagementEvseSessionsPaused)).toBe(2);
    expect(await series(m.loadAllocationEntriesLastHour, 'reply')).toEqual({
      accepted: 40,
      rejected: 3,
      not_sent: 0,
      no_reply: 1,
      pending: 0,
    });
    const securitySql = mockExecute.mock.calls
      .map((c) => String(c[0]))
      .find((text) => text.includes("severity = 'critical'"));
    // By receipt time, never the station-reported timestamp.
    expect(securitySql).toContain("e.created_at > NOW() - INTERVAL '1 hour'");
    // Conformance stations are left out, like the dashboard card.
    expect(securitySql).toContain('s.is_conformance = false');
  });

  it('sets the unfinished worker jobs and the overdue cron jobs', async () => {
    // A fixed clock, so the yearly cron's missed due time is a known distance away.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));
    const now = Date.now();
    answer([
      ['AS unfinished', [{ queue: 'reports', unfinished: 2 }]],
      [
        'FROM cronjobs',
        [
          // Every minute, nothing for an hour: overdue.
          {
            name: 'stalled',
            failed: 0,
            schedule: '* * * * *',
            last_run_at: new Date(now - 3_600_000).toISOString(),
            updated_at: new Date(now - 3_600_000).toISOString(),
            created_at: '2026-01-01T00:00:00.000Z',
          },
          // Every minute, started a run just now: on time.
          {
            name: 'fresh',
            failed: 0,
            schedule: '* * * * *',
            last_run_at: new Date(now - 3_600_000).toISOString(),
            updated_at: new Date(now).toISOString(),
            created_at: '2026-01-01T00:00:00.000Z',
          },
          // Yearly on January 1, missed months ago: the Dashboard still flags it,
          // the gauge (which reports a scheduler that is down now) does not.
          {
            name: 'yearly',
            failed: 0,
            schedule: '0 0 1 1 *',
            last_run_at: '2025-01-01T00:00:05.000Z',
            updated_at: '2025-01-01T00:00:05.000Z',
            created_at: '2024-01-01T00:00:00.000Z',
          },
          // A schedule that does not parse is never overdue.
          {
            name: 'broken',
            failed: 1,
            schedule: 'not a cron',
            last_run_at: null,
            updated_at: null,
            created_at: null,
          },
        ],
      ],
    ]);

    await collectFeatureMetrics();

    expect(await series(m.workerJobsUnfinished, 'queue')).toEqual({ reports: 2 });
    expect(await series(m.cronJobOverdue, 'name')).toEqual({
      stalled: 1,
      fresh: 0,
      yearly: 0,
      broken: 0,
    });
    expect(await series(m.cronJobLastFailed, 'name')).toEqual({
      stalled: 0,
      fresh: 0,
      yearly: 0,
      broken: 1,
    });
  });

  it('drops labels that no longer have rows and reads empty results as 0', async () => {
    answer([]);
    mockInterfaceOn.mockResolvedValueOnce(false);
    await collectFeatureMetrics();
    expect(await single(m.depotInterfaceEnabled)).toBe(0);
    expect(await series(m.workerJobDurationMaxMs, 'queue')).toEqual({});
    expect(await series(m.depotSystemRefusedRequests, 'reason')).toEqual({});
    expect(await single(m.loadManagementSitesEnabled)).toBe(0);
    expect(await single(m.chargingPlanStalenessMaxSeconds)).toBe(0);
    expect(await series(m.departureNoticesLastHour, 'kind')).toEqual({ at_risk: 0, missed: 0 });
    expect(await single(m.securityEventsCriticalLastHour)).toBe(0);
    expect(await single(m.loadManagementEvseSessionsPaused)).toBe(0);
    expect(await series(m.loadAllocationEntriesLastHour, 'reply')).toEqual({
      accepted: 0,
      rejected: 0,
      not_sent: 0,
      no_reply: 0,
      pending: 0,
    });
  });

  it('counts invoice issue problems by kind and failing e-invoices by reason (review M4)', async () => {
    answer([
      [
        'FROM invoice_issue_alerts',
        [
          { kind: 'rules_missing', count: 2 },
          { kind: 'exemption_note_missing', count: 5 },
        ],
      ],
      [
        'FROM invoice_einvoice_failures',
        [
          { reason: 'buyer_country_code', count: 3 },
          { reason: 'error', count: 1 },
        ],
      ],
    ]);
    await collectFeatureMetrics();
    // Every kind exports, so an alert reads 0 rather than no data.
    expect(await series(m.invoiceIssueProblemsLastHour, 'kind')).toEqual({
      rules_missing: 2,
      exemption_note_missing: 5,
      number_overlap: 0,
      number_taken: 0,
      numbering_invalid: 0,
      reverse_charge_not_applied: 0,
    });
    expect(await series(m.einvoicesFailing, 'reason')).toEqual({
      buyer_country_code: 3,
      error: 1,
    });
    answer([]);
    await collectFeatureMetrics();
    expect(await series(m.einvoicesFailing, 'reason')).toEqual({});
    expect((await series(m.invoiceIssueProblemsLastHour, 'kind'))['rules_missing']).toBe(0);
  });

  it('exports an unknown e-invoice failure reason as other, never its stored text', async () => {
    answer([
      [
        'FROM invoice_einvoice_failures',
        [
          { reason: 'INV-2026-0001 failed', count: 2 },
          { reason: 'seller_email', count: 1 },
          { reason: 'buyer@example.com', count: 4 },
        ],
      ],
    ]);
    await collectFeatureMetrics();
    expect(await series(m.einvoicesFailing, 'reason')).toEqual({ other: 6, seller_email: 1 });
  });

  it('counts load managed stations by limit status and those waiting long for a reading', async () => {
    const now = Date.now();
    const issue = (state: string, severity: string) => ({ state, severity });
    // What the cycle stored: A refused and possibly over, B offline, C waiting
    // for a reading since `since`, D in force; a second site holds E over its limit.
    const health = (since: number) => [
      {
        limit_health: {
          version: 1,
          at: new Date(now).toISOString(),
          drawKw: 20,
          capacityKw: 40,
          overCapacity: false,
          stations: [
            {
              id: 'sta_a',
              stationId: 'A',
              limitStatus: [
                issue('refused_retrying', 'warning'),
                issue('may_exceed_limit', 'warning'),
              ],
            },
            { id: 'sta_b', stationId: 'B', limitStatus: [issue('offline_power_kept', 'warning')] },
            {
              id: 'sta_c',
              stationId: 'C',
              limitStatus: [issue('waiting_for_reading', 'neutral')],
              awaitingReadingSinceMs: since,
            },
            { id: 'sta_d', stationId: 'D', limitStatus: [] },
          ],
        },
      },
      {
        limit_health: {
          version: 1,
          at: new Date(now).toISOString(),
          drawKw: 50,
          capacityKw: 40,
          overCapacity: true,
          stations: [{ id: 'sta_e', stationId: 'E', limitStatus: [issue('over_limit', 'error')] }],
        },
      },
      // A site whose cycle has not stored one yet counts nothing.
      { limit_health: null },
    ];
    answer([['SELECT limit_health FROM site_load_management', health(now - 20 * 60_000)]]);
    await collectFeatureMetrics();
    expect(await series(m.loadManagementStationsByLimitStatus, 'status')).toEqual({
      in_force: 1,
      over_limit: 1,
      above_limit: 0,
      refused_retrying: 1,
      no_reply_retrying: 0,
      session_stop_refused: 0,
      other_limit_found: 0,
      offline_power_kept: 1,
      may_exceed_limit: 1,
      waiting_for_reply: 0,
      waiting_for_reading: 1,
      raise_waiting: 0,
      held_for_limit_check: 0,
    });
    expect(await single(m.loadManagementStationsWaitingForReadingLong)).toBe(1);
    // Accepted 5 minutes ago: waiting, not yet long.
    answer([['SELECT limit_health FROM site_load_management', health(now - 5 * 60_000)]]);
    await collectFeatureMetrics();
    expect(
      (await series(m.loadManagementStationsByLimitStatus, 'status'))['waiting_for_reading'],
    ).toBe(1);
    expect(await single(m.loadManagementStationsWaitingForReadingLong)).toBe(0);
  });

  it('keeps the previous values and logs when a query fails', async () => {
    answer([['FROM depot_systems\n', [{ enabled: 4, locked: 0 }]]]);
    await collectFeatureMetrics();
    expect(await single(m.depotSystemsEnabled)).toBe(4);

    mockExecute.mockImplementation((text: string) =>
      text.includes('FROM cronjobs') ? Promise.reject(new Error('db down')) : Promise.resolve([]),
    );
    await collectFeatureMetrics();
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.any(Error),
      'Failed to collect feature metrics',
    );
    expect(await single(m.depotSystemsEnabled)).toBe(4);
  });

  it('skips a tick while the previous run is still going', async () => {
    const pending: ((value: unknown[]) => void)[] = [];
    mockExecute.mockImplementation(
      () =>
        new Promise<unknown[]>((resolve) => {
          pending.push(resolve);
        }),
    );
    const first = collectFeatureMetrics();
    const calls = mockExecute.mock.calls.length;
    await collectFeatureMetrics();
    expect(mockExecute.mock.calls.length).toBe(calls);
    for (const resolve of pending) resolve([]);
    await first;
  });
});
