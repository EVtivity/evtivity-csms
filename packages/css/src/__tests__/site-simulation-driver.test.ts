// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import type postgres from 'postgres';
import type { PubSubClient } from '@evtivity/lib';
import { SiteSimulationDriver } from '../site-simulation-driver.js';

interface World {
  provider: string;
  fail?: boolean;
  stopped?: boolean;
  /** The run ended while the simulator was down: only listed as an ended run. */
  ended?: boolean;
  charging?: boolean;
}

/** A tagged template `sql` answering by the table the query reads. */
function fakeSql(world: World): postgres.Sql {
  return ((strings: TemplateStringsArray) => {
    const text = strings.join('?');
    if (world.fail === true) return Promise.reject(new Error('database down'));
    if (text.includes('FROM site_simulation_runs')) {
      if (world.stopped === true) return Promise.resolve([]);
      return Promise.resolve([
        {
          id: 'ssr_1',
          site_id: 'sit_a',
          cars: 1,
          driver_id: 'drv_1',
          remaining_ms: world.ended === true ? -60_000 : 3_600_000,
          live: world.ended !== true,
        },
      ]);
    }
    if (text.includes('FROM settings')) {
      return Promise.resolve([{ key: 'payments.provider', value: world.provider }]);
    }
    if (text.includes('FROM charging_stations cs')) {
      return Promise.resolve([
        {
          site_id: 'sit_a',
          station_id: 'SIM-1',
          evse_id: 1,
          free: world.charging !== true,
          charging: world.charging === true,
        },
      ]);
    }
    if (text.includes('FROM driver_tokens t')) {
      return Promise.resolve([
        { driver_id: 'drv_1', id_token: 'RFID-1', token_type: 'ISO14443', ac_phases: null },
      ]);
    }
    return Promise.resolve([]);
  }) as unknown as postgres.Sql;
}

/** `failures.left` publishes fail before the next ones succeed. */
function pubsub(
  failures: { left: number } = { left: 0 },
): PubSubClient & { publish: ReturnType<typeof vi.fn> } {
  return {
    publish: vi.fn(() => {
      if (failures.left > 0) {
        failures.left -= 1;
        return Promise.reject(new Error('redis down'));
      }
      return Promise.resolve();
    }),
    subscribe: vi.fn(),
  } as unknown as PubSubClient & {
    publish: ReturnType<typeof vi.fn>;
  };
}

const actions = (p: { publish: ReturnType<typeof vi.fn> }): string[] =>
  p.publish.mock.calls.map((c) => (JSON.parse(String(c[1])) as { action: string }).action);

describe('SiteSimulationDriver', () => {
  it('counts only operator stations as real stations, so a Local Controller keeps the run live', async () => {
    const queries: string[] = [];
    const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      queries.push(strings.join('?'));
      return (
        fakeSql({ provider: 'simulated' }) as unknown as (
          s: TemplateStringsArray,
          ...v: unknown[]
        ) => Promise<unknown>
      )(strings, ...values);
    }) as unknown as postgres.Sql;
    await new SiteSimulationDriver(sql, pubsub(), () => 0).refresh();
    const runQuery = queries.find((q) => q.includes('FROM site_simulation_runs')) ?? '';
    // The same rule as the start route's operator station check (kind station, not conformance).
    expect(runQuery).toMatch(
      /cs\.is_simulator = false\s+AND cs\.is_conformance = false AND cs\.kind = 'station'/,
    );
  });

  it('drives the run site while payments are test only', async () => {
    const p = pubsub();
    const driver = new SiteSimulationDriver(fakeSql({ provider: 'simulated' }), p, () => 0);
    await driver.refresh();
    expect([...driver.drivenStations()]).toEqual(['SIM-1']);
    await driver.tick();
    expect(actions(p)).toEqual(['plugIn']);
  });

  it('stops its cars and drives nothing once payments could be live (I-D4)', async () => {
    const world: World = { provider: 'simulated' };
    const p = pubsub();
    const driver = new SiteSimulationDriver(fakeSql(world), p, () => 0);
    await driver.refresh();
    await driver.tick();
    world.provider = 'another';
    await driver.refresh();
    expect([...driver.drivenStations()]).toEqual([]);
    await driver.tick();
    expect(actions(p)).toEqual(['plugIn', 'unplug']);
  });

  it('still stops the cars of a run that was stopped (I-D2)', async () => {
    const world: World = { provider: 'simulated' };
    const p = pubsub();
    const driver = new SiteSimulationDriver(fakeSql(world), p, () => 0);
    await driver.refresh();
    await driver.tick();
    world.stopped = true;
    await driver.refresh();
    await driver.tick();
    expect(actions(p)).toEqual(['plugIn', 'unplug']);
  });

  it('starts no car after a failed read', async () => {
    const world: World = { provider: 'simulated', fail: true };
    const p = pubsub();
    const driver = new SiteSimulationDriver(fakeSql(world), p, () => 0);
    await driver.refresh();
    await driver.tick();
    expect(actions(p)).toEqual([]);
  });

  it('stops the sessions of a run that ended while the simulator was down (OO-L1)', async () => {
    const p = pubsub();
    const world: World = { provider: 'simulated', ended: true, charging: true };
    const driver = new SiteSimulationDriver(fakeSql(world), p, () => 0);
    await driver.refresh();
    expect([...driver.drivenStations()]).toEqual([]);
    await driver.tick();
    expect(actions(p)).toEqual(['stopCharging']);
  });

  it('retries a stop whose publish failed (OO-L3)', async () => {
    const failures = { left: 0 };
    const p = pubsub(failures);
    const world: World = { provider: 'simulated' };
    const driver = new SiteSimulationDriver(fakeSql(world), p, () => 0);
    await driver.refresh();
    await driver.tick(0);
    await driver.tick(60_000);
    world.stopped = true;
    await driver.refresh();
    failures.left = 1;
    await driver.tick(61_000);
    await driver.tick(63_000);
    expect(actions(p)).toEqual(['plugIn', 'startCharging', 'stopCharging', 'stopCharging']);
  });
});
