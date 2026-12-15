// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import type postgres from 'postgres';
import { StationSimulator } from '../station-simulator.js';
import { makeConfig } from './sim-test-helpers.js';

function noopSql(): postgres.Sql {
  const fn = ((..._args: unknown[]) => Promise.resolve([])) as unknown as postgres.Sql;
  (fn as unknown as { json: (v: unknown) => unknown }).json = (v: unknown) => v;
  return fn;
}

describe('StationSimulator NotifyReport', () => {
  it('reports EVSE rated power as variableCharacteristics maxLimit in W', async () => {
    const sim = new StationSimulator(makeConfig(), noopSql());
    const sendCall = vi.fn(async (_action: string, _payload: unknown) => ({}));
    Object.defineProperty(sim.client, 'sendCall', { value: sendCall, writable: true });
    const configVariables = (
      sim as unknown as { configVariables: Map<string, { value: string; readonly: boolean }> }
    ).configVariables;
    configVariables.set('EVSE[1].Power', { value: '22000', readonly: true });
    configVariables.set('OCPPCommCtrlr.HeartbeatInterval', { value: '300', readonly: false });

    await sim.sendNotifyReport(1);

    const call = sendCall.mock.calls.find((c) => c[0] === 'NotifyReport');
    const reportData =
      (call?.[1] as { reportData: Array<Record<string, unknown>> } | undefined)?.reportData ?? [];
    const power = reportData.find(
      (r) =>
        (r['component'] as { name: string }).name === 'EVSE' &&
        (r['variable'] as { name: string }).name === 'Power',
    );
    expect(power?.['variableCharacteristics']).toMatchObject({
      unit: 'W',
      dataType: 'decimal',
      maxLimit: 22000,
    });
    const heartbeat = reportData.find(
      (r) => (r['variable'] as { name: string }).name === 'HeartbeatInterval',
    );
    expect(heartbeat?.['variableCharacteristics']).toEqual({
      dataType: 'string',
      supportsMonitoring: false,
    });
  });

  it('a FullInventory report of a seeded station holds each connector type and EVSE rated power', async () => {
    const sim = new StationSimulator(makeConfig(), noopSql());
    const sendCall = vi.fn(async (_action: string, _payload: unknown) => ({}));
    Object.defineProperty(sim.client, 'sendCall', { value: sendCall, writable: true });
    (sim as unknown as { seedDefaultConfigVariables: () => void }).seedDefaultConfigVariables();

    await sim.sendNotifyReport(42);

    const call = sendCall.mock.calls.find((c) => c[0] === 'NotifyReport');
    const payload = call?.[1] as
      | { requestId: number; tbc: boolean; reportData: Array<Record<string, unknown>> }
      | undefined;
    expect(payload).toMatchObject({ requestId: 42, tbc: false });
    const reportData = payload?.reportData ?? [];
    const type = reportData.find(
      (r) =>
        (r['component'] as { name: string }).name === 'Connector' &&
        (r['variable'] as { name: string }).name === 'ConnectorType',
    );
    expect(type?.['component']).toEqual({ name: 'Connector', evse: { id: 1, connectorId: 1 } });
    expect(type?.['variableAttribute']).toEqual([
      { type: 'Actual', mutability: 'ReadOnly', value: 'cType2' },
    ]);
    const power = reportData.find(
      (r) =>
        (r['component'] as { name: string }).name === 'EVSE' &&
        (r['variable'] as { name: string }).name === 'Power',
    );
    expect(power?.['component']).toEqual({ name: 'EVSE', evse: { id: 1 } });
    expect(power?.['variableCharacteristics']).toMatchObject({ unit: 'W', maxLimit: 22000 });
  });

  it('reports the modem signal in dBm and as monitorable', async () => {
    const sim = new StationSimulator(makeConfig(), noopSql());
    const sendCall = vi.fn(async (_action: string, _payload: unknown) => ({}));
    Object.defineProperty(sim.client, 'sendCall', { value: sendCall, writable: true });
    const configVariables = (
      sim as unknown as { configVariables: Map<string, { value: string; readonly: boolean }> }
    ).configVariables;
    configVariables.set('DataLink.SignalStrength', { value: '-71', readonly: true });
    configVariables.set('DataLink.Active', { value: 'true', readonly: true });

    await sim.sendNotifyReport(1);

    const call = sendCall.mock.calls.find((c) => c[0] === 'NotifyReport');
    const reportData =
      (call?.[1] as { reportData: Array<Record<string, unknown>> } | undefined)?.reportData ?? [];
    const of = (name: string): Record<string, unknown> | undefined =>
      reportData.find(
        (r) =>
          (r['component'] as { name: string }).name === 'DataLink' &&
          (r['variable'] as { name: string }).name === name,
      );
    expect(of('SignalStrength')?.['variableCharacteristics']).toEqual({
      unit: 'dBm',
      dataType: 'decimal',
      supportsMonitoring: true,
    });
    expect(of('Active')?.['variableCharacteristics']).toEqual({
      dataType: 'string',
      supportsMonitoring: false,
    });
  });
});
