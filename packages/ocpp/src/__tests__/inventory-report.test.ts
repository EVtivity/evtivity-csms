// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type postgres from 'postgres';
import type { CommandResult } from '@evtivity/services/ocpp-command';
import {
  INVENTORY_REPORT_RETRY_DELAYS_MS,
  InventoryReportRequester,
  inventoryReportOutcome,
  isInventoryReportNeeded,
  recordInventoryReportAnswer,
  recordInventoryReportPart,
  type InventoryReportSend,
  type InventoryReportState,
} from '../server/inventory-report.js';

const T0 = new Date('2026-12-15T10:00:00Z');
const later = (ms: number): Date => new Date(T0.getTime() + ms);

function state(overrides: Partial<InventoryReportState> = {}): InventoryReportState {
  return {
    stationOcppId: 'CS-1',
    ocppProtocol: 'ocpp2.1',
    firmwareVersion: '1.0',
    gapSince: T0,
    completedAt: null,
    notSupportedAt: null,
    notSupportedFirmware: null,
    ...overrides,
  };
}

describe('isInventoryReportNeeded', () => {
  it('asks a 2.x station with an unknown connector and no report', () => {
    expect(isInventoryReportNeeded(state())).toBe(true);
    expect(isInventoryReportNeeded(state({ ocppProtocol: 'ocpp2.0.1' }))).toBe(true);
  });

  it('never asks a 1.6 station or one without a protocol', () => {
    expect(isInventoryReportNeeded(state({ ocppProtocol: 'ocpp1.6' }))).toBe(false);
    expect(isInventoryReportNeeded(state({ ocppProtocol: null }))).toBe(false);
  });

  it('does not ask when every connector has a type and rated power', () => {
    expect(isInventoryReportNeeded(state({ gapSince: null }))).toBe(false);
  });

  it('does not ask again once a report completed after the connector appeared', () => {
    expect(isInventoryReportNeeded(state({ completedAt: later(1) }))).toBe(false);
    expect(isInventoryReportNeeded(state({ completedAt: T0 }))).toBe(false);
  });

  it('asks again for a connector that appeared after the last report', () => {
    expect(isInventoryReportNeeded(state({ completedAt: later(-1) }))).toBe(true);
  });

  it('stops after NotSupported until the firmware changes', () => {
    expect(
      isInventoryReportNeeded(state({ notSupportedAt: T0, notSupportedFirmware: '1.0' })),
    ).toBe(false);
    expect(
      isInventoryReportNeeded(
        state({ firmwareVersion: null, notSupportedAt: T0, notSupportedFirmware: null }),
      ),
    ).toBe(false);
    expect(
      isInventoryReportNeeded(state({ notSupportedAt: T0, notSupportedFirmware: '0.9' })),
    ).toBe(true);
  });
});

describe('inventoryReportOutcome', () => {
  const answer = (status: string): CommandResult => ({ commandId: 'c', response: { status } });

  it('is done on Accepted, EmptyResultSet and NotSupported', () => {
    expect(inventoryReportOutcome(answer('Accepted'))).toBe('done');
    expect(inventoryReportOutcome(answer('EmptyResultSet'))).toBe('done');
    expect(inventoryReportOutcome(answer('NotSupported'))).toBe('done');
  });

  it('retries a busy station, a closed connection and no answer', () => {
    expect(inventoryReportOutcome(answer('Rejected'))).toBe('retry');
    expect(inventoryReportOutcome({ commandId: 'c', error: 'Connection closed' })).toBe('retry');
    expect(inventoryReportOutcome({ commandId: 'c', error: 'x', timedOut: true })).toBe('retry');
  });

  it('stops for an offline station or a refused version', () => {
    expect(inventoryReportOutcome({ commandId: 'c', error: 'offline', offline: true })).toBe(
      'stop',
    );
    expect(
      inventoryReportOutcome({ commandId: 'c', error: 'x', code: 'OCPP_VERSION_MISMATCH' }),
    ).toBe('stop');
  });
});

// ---- The requester, with a scripted database, send and clock ----

interface Harness {
  requester: InventoryReportRequester;
  send: Mock<InventoryReportSend>;
  queries: string[];
  timers: Array<{ fn: () => void; ms: number; cleared: boolean }>;
  setState: (s: InventoryReportState | null) => void;
  answers: CommandResult[];
  settle: () => Promise<void>;
  fireTimer: () => Promise<void>;
}

function stateRow(s: InventoryReportState): Record<string, unknown> {
  return {
    station_id: s.stationOcppId,
    ocpp_protocol: s.ocppProtocol,
    firmware_version: s.firmwareVersion,
    gap_since: s.gapSince?.toISOString() ?? null,
    completed_at: s.completedAt?.toISOString() ?? null,
    not_supported_at: s.notSupportedAt?.toISOString() ?? null,
    not_supported_firmware: s.notSupportedFirmware,
  };
}

function harness(): Harness {
  let current: InventoryReportState | null = state();
  const queries: string[] = [];
  const sql = ((strings: TemplateStringsArray) => {
    const text = strings.join('?');
    queries.push(text);
    if (text.includes('FROM charging_stations cs')) {
      return Promise.resolve(current == null ? [] : [stateRow(current)]);
    }
    return Promise.resolve([]);
  }) as unknown as postgres.Sql;
  const answers: CommandResult[] = [];
  const send = vi.fn<InventoryReportSend>(() =>
    Promise.resolve(answers.shift() ?? { commandId: 'c', response: { status: 'Accepted' } }),
  );
  const timers: Harness['timers'] = [];
  let nextId = 100;
  const requester = new InventoryReportRequester({
    sql,
    send,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    setTimer: (fn, ms) => {
      const entry = { fn, ms, cleared: false };
      timers.push(entry);
      return entry as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (t) => {
      (t as unknown as { cleared: boolean }).cleared = true;
    },
    newRequestId: () => nextId++,
  });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  return {
    requester,
    send,
    queries,
    timers,
    answers,
    setState: (s) => {
      current = s;
    },
    settle,
    fireTimer: async () => {
      const t = timers.find((x) => !x.cleared && x.ms > 0 && !(x as { fired?: boolean }).fired);
      if (t == null) throw new Error('no pending timer');
      (t as { fired?: boolean }).fired = true;
      t.fn();
      await settle();
    },
  };
}

const closed: CommandResult = { commandId: 'c', error: 'Connection closed' };

describe('InventoryReportRequester', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('asks for FullInventory and stores the request id before sending', async () => {
    h.requester.request('sta_1', 'discovered');
    await h.settle();
    expect(h.send).toHaveBeenCalledWith(
      'CS-1',
      'GetBaseReport',
      { requestId: 100, reportBase: 'FullInventory' },
      'ocpp2.1',
      { noQueue: true },
    );
    const insertAt = h.queries.findIndex((q) =>
      q.includes('INSERT INTO station_inventory_reports'),
    );
    expect(insertAt).toBeGreaterThan(0);
    expect(h.timers).toHaveLength(0);
  });

  it('sends nothing when the report is not needed', async () => {
    h.setState(state({ gapSince: null }));
    h.requester.request('sta_1', 'boot');
    await h.settle();
    expect(h.send).not.toHaveBeenCalled();
  });

  it('retries after 30 s, 2 min and 10 min, then waits for the next boot', async () => {
    expect(INVENTORY_REPORT_RETRY_DELAYS_MS).toEqual([30_000, 120_000, 600_000]);
    h.answers.push(closed, closed, { ...closed }, closed);
    h.requester.request('sta_1', 'discovered');
    await h.settle();
    expect(h.timers.map((t) => t.ms)).toEqual([30_000]);
    await h.fireTimer();
    expect(h.timers.map((t) => t.ms)).toEqual([30_000, 120_000]);
    await h.fireTimer();
    expect(h.timers.map((t) => t.ms)).toEqual([30_000, 120_000, 600_000]);
    await h.fireTimer();
    expect(h.send).toHaveBeenCalledTimes(4);
    // Cap reached: no further timer.
    expect(h.timers).toHaveLength(3);

    // The next boot starts over.
    h.answers.push(closed);
    h.requester.request('sta_1', 'boot');
    await h.settle();
    expect(h.send).toHaveBeenCalledTimes(5);
    expect(h.timers.at(-1)?.ms).toBe(30_000);
  });

  it('retries a station that is busy with another report (Rejected)', async () => {
    h.answers.push({ commandId: 'c', response: { status: 'Rejected' } });
    h.requester.request('sta_1', 'discovered');
    await h.settle();
    expect(h.timers.map((t) => t.ms)).toEqual([30_000]);
    await h.fireTimer();
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it('does not retry NotSupported, an offline station or an accepted request', async () => {
    for (const result of [
      { commandId: 'c', response: { status: 'NotSupported' } },
      { commandId: 'c', error: 'offline', offline: true },
      { commandId: 'c', response: { status: 'Accepted' } },
    ] as CommandResult[]) {
      const one = harness();
      one.answers.push(result);
      one.requester.request('sta_1', 'discovered');
      await one.settle();
      expect(one.send).toHaveBeenCalledTimes(1);
      expect(one.timers).toHaveLength(0);
    }
  });

  it('a boot cancels the pending retry and asks at once', async () => {
    h.answers.push(closed);
    h.requester.request('sta_1', 'discovered');
    await h.settle();
    expect(h.timers).toHaveLength(1);
    h.requester.request('sta_1', 'boot');
    await h.settle();
    expect(h.timers[0]?.cleared).toBe(true);
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it('a discovery while a retry waits sends nothing extra', async () => {
    h.answers.push(closed);
    h.requester.request('sta_1', 'discovered');
    await h.settle();
    h.requester.request('sta_1', 'discovered');
    await h.settle();
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('a boot during a request that then fails asks again at once', async () => {
    let release: (r: CommandResult) => void = () => {};
    h.send.mockImplementationOnce(
      () =>
        new Promise<CommandResult>((resolve) => {
          release = resolve;
        }),
    );
    h.requester.request('sta_1', 'discovered');
    await h.settle();
    h.requester.request('sta_1', 'boot');
    h.requester.request('sta_1', 'discovered');
    await h.settle();
    expect(h.send).toHaveBeenCalledTimes(1);
    release(closed);
    await h.settle();
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it('a trigger during an accepted request sends nothing extra', async () => {
    let release: (r: CommandResult) => void = () => {};
    h.send.mockImplementationOnce(
      () =>
        new Promise<CommandResult>((resolve) => {
          release = resolve;
        }),
    );
    h.requester.request('sta_1', 'discovered');
    await h.settle();
    h.requester.request('sta_1', 'discovered');
    release({ commandId: 'c', response: { status: 'Accepted' } });
    await h.settle();
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('stop cancels pending retries', async () => {
    h.answers.push(closed);
    h.requester.request('sta_1', 'discovered');
    await h.settle();
    h.requester.stop();
    expect(h.timers[0]?.cleared).toBe(true);
    h.requester.request('sta_1', 'boot');
    await h.settle();
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('a failed database read retries with the backoff', async () => {
    const sql = (() => Promise.reject(new Error('db down'))) as unknown as postgres.Sql;
    const timers: number[] = [];
    const requester = new InventoryReportRequester({
      sql,
      send: vi.fn(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      setTimer: (_fn, ms) => {
        timers.push(ms);
        return 0 as unknown as ReturnType<typeof setTimeout>;
      },
    });
    requester.request('sta_1', 'discovered');
    await h.settle();
    expect(timers).toEqual([30_000]);
  });
});

describe('inventory report writers', () => {
  function recordingSql(): { sql: postgres.Sql; texts: string[] } {
    const texts: string[] = [];
    const sql = ((strings: TemplateStringsArray) => {
      texts.push(strings.join('?'));
      return Promise.resolve([]);
    }) as unknown as postgres.Sql;
    return { sql, texts };
  }

  it('records only FullInventory answers', async () => {
    const { sql, texts } = recordingSql();
    await recordInventoryReportAnswer(
      sql,
      'sta_1',
      { requestId: 1, reportBase: 'ConfigurationInventory' },
      { status: 'NotSupported' },
    );
    expect(texts).toHaveLength(0);
  });

  it('NotSupported stores the firmware the station runs', async () => {
    const { sql, texts } = recordingSql();
    await recordInventoryReportAnswer(
      sql,
      'sta_1',
      { requestId: 1, reportBase: 'FullInventory' },
      { status: 'NotSupported' },
    );
    expect(texts[0]).toMatch(/not_supported_firmware/);
    expect(texts[0]).toMatch(/SELECT id, now\(\), firmware_version/);
  });

  it('Accepted lifts a NotSupported block and EmptyResultSet completes the report', async () => {
    const { sql, texts } = recordingSql();
    const request = { requestId: 1, reportBase: 'FullInventory' };
    await recordInventoryReportAnswer(sql, 'sta_1', request, { status: 'Accepted' });
    expect(texts[0]).toMatch(/not_supported_at = NULL/);
    await recordInventoryReportAnswer(sql, 'sta_1', request, { status: 'EmptyResultSet' });
    expect(texts[1]).toMatch(/completed_at = now\(\)/);
    await recordInventoryReportAnswer(sql, 'sta_1', request, { status: 'Rejected' });
    expect(texts).toHaveLength(2);
  });

  it('only the last part of a report completes it', async () => {
    const { sql, texts } = recordingSql();
    await recordInventoryReportPart(sql, 'sta_1', 5, true);
    expect(texts).toHaveLength(0);
    await recordInventoryReportPart(sql, 'sta_1', 5, false);
    await recordInventoryReportPart(sql, 'sta_1', 5, undefined);
    expect(texts).toHaveLength(2);
    expect(texts[0]).toMatch(/AND request_id = \?/);
  });
});
