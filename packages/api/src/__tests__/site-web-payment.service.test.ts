// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../lib/config.js', () => ({ config: { SETTINGS_ENCRYPTION_KEY: 'k'.repeat(32) } }));

import { describeStation, filterStations } from '../services/site-web-payment.service.js';
import type { StationChange } from '../services/web-payment-change.service.js';
import type { StoredSupport } from '../services/web-payment.service.js';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const row = (extra: Record<string, unknown> = {}) => ({
  id: 'sta_1',
  stationId: 'CS-1',
  ocppProtocol: 'ocpp2.1' as string | null,
  isOnline: true,
  enabledAt: null as Date | null,
  configuredAt: null as Date | null,
  ...extra,
});

const support = (
  status: 'supported' | 'not_supported',
  checkedAt = iso(NOW - HOUR),
  enabled: { value: boolean; at: number } | null = null,
): StoredSupport => ({
  view: {
    status,
    reason: status === 'supported' ? 'reported' : 'not_available',
    source: 'device_model',
    stationEnabled: enabled?.value ?? null,
    checkedAt,
    urlParameters: null,
    qrCodeQualityAvailable: null,
  },
  enabledReportedAt: enabled == null ? null : new Date(enabled.at),
});

const change = (extra: Partial<StationChange> = {}): StationChange => ({
  action: 'enable',
  status: 'done',
  reason: null,
  at: iso(NOW - HOUR),
  batchId: 'b1',
  batchSiteId: 'sit_1',
  unconfirmed: false,
  notSupportedAt: null,
  requestedAt: new Date(NOW - HOUR),
  ...extra,
});

describe('describeStation', () => {
  it.each([
    ['off, can be enabled', row(), support('supported'), undefined, 'off', null, null],
    [
      'not checked yet, can be enabled',
      row(),
      undefined,
      undefined,
      'unknown',
      'not_checked',
      null,
    ],
    ['on', row({ enabledAt: new Date(NOW) }), undefined, undefined, 'on', null, 'already_on'],
    [
      'on wins over an old version',
      row({ enabledAt: new Date(NOW), ocppProtocol: 'ocpp2.0.1' }),
      undefined,
      undefined,
      'on',
      null,
      'already_on',
    ],
    [
      'OCPP 1.6',
      row({ ocppProtocol: 'ocpp1.6' }),
      undefined,
      undefined,
      'not_supported',
      'ocpp_version',
      'ocpp_version',
    ],
    [
      'OCPP 2.0.1',
      row({ ocppProtocol: 'ocpp2.0.1' }),
      undefined,
      undefined,
      'not_supported',
      'ocpp_version',
      'ocpp_version',
    ],
    [
      'reported not available',
      row(),
      support('not_supported'),
      undefined,
      'not_supported',
      'not_available',
      'not_supported',
    ],
    ['offline', row({ isOnline: false }), support('supported'), undefined, 'off', null, 'offline'],
    [
      'never connected',
      row({ isOnline: false, ocppProtocol: null }),
      undefined,
      undefined,
      'unknown',
      'not_checked',
      'offline',
    ],
    [
      'the station refused the component',
      row(),
      undefined,
      change({ status: 'failed', reason: 'not_supported', notSupportedAt: new Date(NOW - HOUR) }),
      'not_supported',
      'not_supported',
      'not_supported',
    ],
    [
      'a report after that refusal',
      row(),
      support('supported', iso(NOW - HOUR / 2)),
      change({ status: 'failed', reason: 'not_supported', notSupportedAt: new Date(NOW - HOUR) }),
      'off',
      null,
      null,
    ],
    [
      'a refusal a day old',
      row(),
      undefined,
      change({
        status: 'skipped',
        reason: 'not_supported',
        notSupportedAt: new Date(NOW - 25 * HOUR),
      }),
      'unknown',
      'not_checked',
      null,
    ],
    ['queued', row(), undefined, change({ status: 'queued' }), 'unknown', 'not_checked', 'busy'],
    [
      'running',
      row({ enabledAt: new Date(NOW) }),
      undefined,
      change({ status: 'running' }),
      'on',
      null,
      'busy',
    ],
  ])('%s', (_name, station, reported, last, status, statusReason, enableBlocker) => {
    const view = describeStation(station, reported, last, NOW);
    expect(view).toMatchObject({ status, statusReason, enableBlocker });
    expect(view.canDisable).toBe(status === 'on' && enableBlocker !== 'busy');
  });
});

describe('filterStations', () => {
  const list = [
    describeStation(
      row({ id: 'sta_a', stationId: 'HARBOR-01' }),
      support('supported'),
      undefined,
      NOW,
    ),
    describeStation(
      row({ id: 'sta_b', stationId: 'harbor-02', isOnline: false }),
      undefined,
      undefined,
      NOW,
    ),
    describeStation(
      row({ id: 'sta_c', stationId: 'PIER-01', enabledAt: new Date(NOW) }),
      undefined,
      undefined,
      NOW,
    ),
  ];
  it.each([
    [{}, ['sta_a', 'sta_b', 'sta_c']],
    [{ search: ' Harbor ' }, ['sta_a', 'sta_b']],
    [{ search: 'STA_C' }, ['sta_c']],
    [{ status: 'on' as const }, ['sta_c']],
    [{ status: 'unknown' as const }, ['sta_b']],
    [{ isOnline: 'false' as const }, ['sta_b']],
    [{ isOnline: 'true' as const, search: 'harbor' }, ['sta_a']],
    [{ status: 'not_supported' as const }, []],
  ])('%j', (filters, ids) => {
    expect(filterStations(list, filters).map((s) => s.id)).toEqual(ids);
  });
});

describe('warning of a station that is on', () => {
  const on = row({ enabledAt: new Date(NOW - 9 * HOUR), configuredAt: new Date(NOW - 2 * HOUR) });
  it.each([
    ['nothing known', on, undefined, undefined, null],
    [
      'an enable without a clear answer',
      on,
      undefined,
      change({ unconfirmed: true }),
      'unconfirmed',
    ],
    [
      'off since the enable, says the station',
      on,
      support('supported', undefined, { value: false, at: NOW - HOUR }),
      undefined,
      'reported_off',
    ],
    [
      'off before the enable',
      on,
      support('supported', undefined, { value: false, at: NOW - 3 * HOUR }),
      undefined,
      null,
    ],
    [
      'on, says the station',
      on,
      support('supported', undefined, { value: true, at: NOW - HOUR }),
      undefined,
      null,
    ],
    ['off in the CSMS', row(), undefined, change({ unconfirmed: true }), null],
  ])('%s', (_name, station, reported, last, warning) => {
    const view = describeStation(station, reported, last, NOW);
    expect(view.warning).toBe(warning);
    if (station === on)
      expect(view).toMatchObject({ status: 'on', canDisable: true, enableBlocker: 'already_on' });
  });
});

describe('shutdown order', () => {
  it('waits for the running stations before pub/sub closes', () => {
    const index = readFileSync(new URL('../index.ts', import.meta.url), 'utf8');
    const stop = index.indexOf('await stopSiteBatches()');
    expect(stop).toBeGreaterThan(index.indexOf("addHook('onClose'"));
    expect(stop).toBeLessThan(index.indexOf('await pubsub.close()'));
  });
});

describe('state model guard', () => {
  it('only the change service touches station_web_payment_changes', () => {
    const src = new URL('..', import.meta.url).pathname;
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
      (f) => f.endsWith('.ts') && !f.includes('__tests__') && !f.includes('__integration__'),
    );
    const users = files.filter((f) =>
      /stationWebPaymentChanges|station_web_payment_changes/.test(
        readFileSync(join(src, f), 'utf8').replace(/^\s*(\/\/|\*).*$/gm, ''),
      ),
    );
    expect(users).toEqual([join('services', 'web-payment-change.service.ts')]);
  });
});
