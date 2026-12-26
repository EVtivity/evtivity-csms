// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { vi, type Mock } from 'vitest';
import type { MeasuredReading, RegisterSample, SessionMessage } from '@evtivity/database';

type Row = Record<string, unknown>;
type FakeSql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Row[]>;

/**
 * The session measurement writer for projection tests on a mocked database: every
 * time of the station counts and energy is register minus start. It reads the
 * register state from the mocked client (`meter_start`, `energy_delivered_wh`,
 * `last_rise_at`; a row with an `id` before it is the session lookup) and writes
 * it back in one statement, so a test controls and sees both. What the real
 * writer judges is tested in session-judge.test.ts (lib) and on the real
 * database in integration v21 162.
 */
export function sessionMeasurementFake(): Record<
  | 'measureSession'
  | 'measureSessionEnd'
  | 'judgeSessionTime'
  | 'previewSession'
  | 'setRemoteStartClock',
  Mock
> {
  return {
    measureSession: vi.fn(
      async (
        client: unknown,
        p: SessionMessage & { sessionId: string; readingAt?: Date },
      ): Promise<MeasuredReading | null> => {
        const sql = client as FakeSql;
        const registerWh = p.samples.at(-1)?.registerWh;
        const at = p.readingAt ?? p.stationAt;
        const read = () => sql`SELECT meter_start, energy_delivered_wh AS measured_state`;
        if (registerWh == null) {
          return {
            at,
            kind: null,
            energyWh: null,
            previousEnergyWh: null,
            lastRiseAt: at,
          };
        }
        let [row] = await read();
        if (row == null) return null;
        const roseAt = row['last_rise_at'] as string | undefined;
        if ('id' in row) [row] = await read();
        const stored = row?.['energy_delivered_wh'];
        const previous = stored == null ? null : Number(stored);
        const first = row?.['meter_start'] == null;
        const startWh = first ? Math.round(registerWh) : Number(row?.['meter_start']);
        const energyWh = Math.max(previous ?? 0, registerWh - startWh);
        await sql`UPDATE charging_sessions SET meter_start = ${startWh},
          meter_register_offset_wh = ${0}, meter_last_register_wh = ${registerWh},
          meter_last_register_at = ${at.toISOString()},
          energy_delivered_wh = ${energyWh}, rose = ${energyWh - (previous ?? 0) >= 1}
          WHERE id = ${p.sessionId}`;
        return {
          at,
          kind: first ? 'first' : 'advance',
          energyWh,
          previousEnergyWh: previous,
          lastRiseAt: new Date(roseAt ?? (row?.['last_rise_at'] as string | undefined) ?? 0),
        };
      },
    ),
    measureSessionEnd: vi.fn(
      (_sql: unknown, p: { stationAt: Date; samples: readonly RegisterSample[] }) =>
        Promise.resolve({ at: p.stationAt, energyWh: 0 }),
    ),
    judgeSessionTime: vi.fn((_sql: unknown, _id: string, stationAt: Date) =>
      Promise.resolve(stationAt),
    ),
    previewSession: vi.fn().mockResolvedValue(null),
    setRemoteStartClock: vi.fn().mockResolvedValue(undefined),
  };
}
