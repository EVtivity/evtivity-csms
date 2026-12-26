// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  settings: {
    holdEnabled: true,
    holdSeconds: 600,
    qrValiditySeconds: 60,
    qrLength: 8,
    qrCodeQuality: null as string | null,
  },
  claimRows: [{ stationId: 'sta_1' }] as unknown[],
  claimError: null as Error | null,
  settingsError: null as Error | null,
  conflict: [] as unknown[],
  values: [] as unknown[],
  inserts: [] as string[],
  deletes: [] as string[],
  running: [] as unknown[],
  usedCode: [] as unknown[],
  selects: 0,
  locks: 0,
}));

vi.mock('@evtivity/database', () => {
  const chain: Record<string, unknown> = {};
  chain['values'] = vi.fn((v: unknown) => {
    state.values.push(v);
    return chain;
  });
  chain['onConflictDoUpdate'] = vi.fn((v: unknown) => {
    state.conflict.push(v);
    return chain;
  });
  chain['returning'] = vi.fn(() =>
    state.claimError != null ? Promise.reject(state.claimError) : Promise.resolve(state.claimRows),
  );
  // The claim reads the running holds first, then the claimed code intervals.
  const select = {
    from: () => select,
    where: () => select,
    limit: () => Promise.resolve(state.selects++ === 0 ? state.running : state.usedCode),
  };
  const tx = {
    execute: vi.fn(() => {
      state.locks++;
      return Promise.resolve([]);
    }),
    select: vi.fn(() => select),
    insert: vi.fn((table: { table: string }) => {
      state.inserts.push(table.table);
      return chain;
    }),
    delete: vi.fn((table: { table: string }) => {
      state.deletes.push(table.table);
      return { where: () => Promise.resolve([]) };
    }),
  };
  return {
    db: {
      transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    },
    stationWebPaymentHolds: { table: 'holds', stationId: 'station_id', evseId: 'evse_id' },
    stationWebPaymentHoldCodes: {
      table: 'hold_codes',
      stationId: 'station_id',
      codeStartedAt: 'code_started_at',
    },
    getWebPaymentSettings: () =>
      state.settingsError != null
        ? Promise.reject(state.settingsError)
        : Promise.resolve({ ...state.settings }),
  };
});

const openStart = vi.hoisted(() => ({ value: false }));
vi.mock('@evtivity/payments', () => ({
  lockEvseStarts: () => Promise.resolve(),
  startOpen: () => Promise.resolve(openStart.value),
}));

const sendOcppCommandAndWait = vi.fn();
vi.mock('@evtivity/services/ocpp-command', () => ({
  sendOcppCommandAndWait: (...args: unknown[]) => sendOcppCommandAndWait(...args),
}));

import { holdEvseAfterScan } from '../services/web-payment-hold.service.js';

const log = { info: vi.fn(), warn: vi.fn() };
const SCAN = {
  stationDbId: 'sta_1',
  stationOcppId: 'CS-1',
  ocppProtocol: 'ocpp2.1',
  evseId: 2,
  codeStartedAt: new Date('2026-12-17T10:00:00Z'),
};

beforeEach(() => {
  vi.clearAllMocks();
  state.settings = {
    holdEnabled: true,
    holdSeconds: 180,
    qrValiditySeconds: 60,
    qrLength: 8,
    qrCodeQuality: null,
  };
  state.claimRows = [{ stationId: 'sta_1' }];
  state.claimError = null;
  state.settingsError = null;
  state.conflict = [];
  state.values = [];
  state.inserts = [];
  state.deletes = [];
  state.running = [];
  state.usedCode = [];
  state.selects = 0;
  state.locks = 0;
  sendOcppCommandAndWait.mockResolvedValue({ commandId: 'c', response: {} });
});

describe('holdEvseAfterScan', () => {
  it('claims and sends nothing while the start of another guest is open', async () => {
    openStart.value = true;
    expect(await holdEvseAfterScan(SCAN, log)).toBe('already_held');
    openStart.value = false;
    expect(state.inserts).toEqual([]);
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
  });

  it('sends one NotifyWebPaymentStarted with the EVSE and the hold seconds, never queued', async () => {
    state.settings.holdSeconds = 300;
    expect(await holdEvseAfterScan(SCAN, log)).toBe('sent');
    expect(sendOcppCommandAndWait).toHaveBeenCalledTimes(1);
    const [stationId, action, payload, version, options] = sendOcppCommandAndWait.mock.calls[0] as [
      string,
      string,
      unknown,
      unknown,
      { noQueue?: boolean },
    ];
    expect(stationId).toBe('CS-1');
    expect(action).toBe('NotifyWebPaymentStarted');
    expect(payload).toEqual({ evseId: 2, timeout: 300 });
    expect(version).toBeUndefined();
    expect(options.noQueue).toBe(true);
  });

  it('claims the EVSE before the send, keyed by station, EVSE and code start', async () => {
    await holdEvseAfterScan(SCAN, log);
    expect(state.values[0]).toMatchObject({
      stationId: 'sta_1',
      evseId: 2,
      codeStartedAt: SCAN.codeStartedAt,
    });
    const conflict = state.conflict[0] as { target: unknown[]; setWhere: unknown };
    expect(conflict.target).toEqual(['station_id', 'evse_id']);
    expect(conflict.setWhere).toBeDefined();
    // The code interval is recorded for the station in the same transaction.
    expect(state.inserts).toEqual(['holds', 'hold_codes']);
    expect(state.values[1]).toEqual({ stationId: 'sta_1', codeStartedAt: SCAN.codeStartedAt });
    expect(state.deletes).toEqual(['hold_codes']);
  });

  it('takes the station lock and sends nothing while another EVSE of the station is held (I2c)', async () => {
    state.running = [{ evseId: 1 }];
    expect(await holdEvseAfterScan(SCAN, log)).toBe('already_held');
    expect(state.locks).toBe(1);
    expect(state.values).toHaveLength(0);
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
  });

  it('sends nothing when the code interval already held an EVSE of the station (I2b)', async () => {
    state.usedCode = [{ codeStartedAt: SCAN.codeStartedAt }];
    expect(await holdEvseAfterScan(SCAN, log)).toBe('already_held');
    expect(state.locks).toBe(1);
    expect(state.values).toHaveLength(0);
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
  });

  it('sends nothing while an earlier hold may run or for a code that is not newer', async () => {
    state.claimRows = [];
    expect(await holdEvseAfterScan(SCAN, log)).toBe('already_held');
    expect(state.inserts).toEqual(['holds']);
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
  });

  it('sends nothing while the hold is off', async () => {
    state.settings.holdEnabled = false;
    expect(await holdEvseAfterScan(SCAN, log)).toBe('off');
    expect(state.values).toHaveLength(0);
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
  });

  it('sends nothing when the settings cannot be read', async () => {
    state.settingsError = new Error('database down');
    expect(await holdEvseAfterScan(SCAN, log)).toBe('claim_failed');
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalled();
  });

  it('sends nothing to a station that is not OCPP 2.1', async () => {
    for (const protocol of ['ocpp2.0.1', 'ocpp1.6', null]) {
      expect(await holdEvseAfterScan({ ...SCAN, ocppProtocol: protocol }, log)).toBe('not_ocpp21');
    }
    expect(state.values).toHaveLength(0);
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
  });

  it('keeps the hold seconds inside 30 to 300', async () => {
    state.settings.holdSeconds = 5000;
    await holdEvseAfterScan(SCAN, log);
    expect((sendOcppCommandAndWait.mock.calls[0]?.[2] as { timeout: number }).timeout).toBe(300);
    state.settings.holdSeconds = 1;
    await holdEvseAfterScan(SCAN, log);
    expect((sendOcppCommandAndWait.mock.calls[1]?.[2] as { timeout: number }).timeout).toBe(30);
  });

  it('logs an offline station, a timeout and a failure without throwing', async () => {
    sendOcppCommandAndWait.mockResolvedValueOnce({ commandId: 'c', error: 'x', offline: true });
    expect(await holdEvseAfterScan(SCAN, log)).toBe('offline');
    sendOcppCommandAndWait.mockResolvedValueOnce({ commandId: 'c', error: 'x', timedOut: true });
    expect(await holdEvseAfterScan(SCAN, log)).toBe('timeout');
    sendOcppCommandAndWait.mockResolvedValueOnce({ commandId: 'c', error: 'CALLERROR' });
    expect(await holdEvseAfterScan(SCAN, log)).toBe('failed');
    sendOcppCommandAndWait.mockRejectedValueOnce(new Error('pubsub down'));
    expect(await holdEvseAfterScan(SCAN, log)).toBe('claim_failed');
    expect(log.info).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledTimes(3);
  });

  it('sends nothing when the claim fails', async () => {
    state.claimError = new Error('database down');
    expect(await holdEvseAfterScan(SCAN, log)).toBe('claim_failed');
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
  });
});
