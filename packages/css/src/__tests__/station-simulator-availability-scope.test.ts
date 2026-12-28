// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// ChangeAvailability for one connector of a station with two (browser test 2026-12-26: it took the
// whole simulated station down), and the starts an unavailable or faulted EVSE refuses.

import { describe, it, expect, vi } from 'vitest';
import type postgres from 'postgres';
import { StationSimulator } from '../station-simulator.js';

type Protocol = 'ocpp1.6' | 'ocpp2.0.1' | 'ocpp2.1';
const PROTOCOLS: Protocol[] = ['ocpp1.6', 'ocpp2.0.1', 'ocpp2.1'];

interface Internals {
  evseContexts: Map<number, Record<string, unknown>>;
  evseConnectorStatus: Map<number, string>;
  configVariables: Map<string, { value: string; readonly: boolean }>;
  handleCsmsCommand: (
    id: string,
    action: string,
    payload: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
}

function twoConnectors(protocol: Protocol): Internals {
  const sql = ((..._args: unknown[]) => Promise.resolve([])) as unknown as postgres.Sql;
  const evse = (evseId: number) => ({
    evseId,
    connectorId: 1,
    connectorType: 'ac_type2' as const,
    maxPowerW: 22000,
    phases: 3,
    voltage: 230,
  });
  const sim = new StationSimulator(
    {
      id: 'css_scope',
      stationId: 'SCOPE-001',
      ocppProtocol: protocol,
      securityProfile: 0,
      targetUrl: 'ws://localhost:7103',
      vendorName: 'TestVendor',
      model: 'TestModel',
      serialNumber: 'SN-1',
      firmwareVersion: '1.0',
      evses: [evse(1), evse(2)],
    },
    sql,
  );
  Object.defineProperty(sim.client, 'sendCall', {
    value: vi.fn(async () => ({ status: 'Accepted' })),
    writable: true,
  });
  Object.defineProperty(sim.client, 'isConnected', { value: true, writable: true });
  const inside = sim as unknown as Internals;
  for (const evseId of [1, 2]) {
    inside.evseContexts.set(evseId, {
      state: 'Available',
      authorizedToken: null,
      authorizedTokenType: null,
      transactionId: null,
      remoteStartId: null,
      cablePlugged: false,
    });
    inside.evseConnectorStatus.set(evseId, 'Available');
  }
  return inside;
}

const send = (sim: Internals, action: string, payload: Record<string, unknown>) =>
  sim.handleCsmsCommand.call(sim, 'm1', action, payload);

function availability(protocol: Protocol, type: string, evseId?: number): Record<string, unknown> {
  if (protocol === 'ocpp1.6') return { type, connectorId: evseId ?? 0 };
  return { operationalStatus: type, ...(evseId == null ? {} : { evse: { id: evseId } }) };
}

function start(sim: Internals, protocol: Protocol, evseId: number) {
  return protocol === 'ocpp1.6'
    ? send(sim, 'RemoteStartTransaction', { idTag: 'TAG-1', connectorId: evseId })
    : send(sim, 'RequestStartTransaction', {
        idToken: { idToken: 'TAG-1', type: 'ISO14443' },
        remoteStartId: 1,
        evseId,
      });
}

describe.each(PROTOCOLS)('availability of one connector (%s)', (protocol) => {
  it('takes down only the connector it names', async () => {
    const sim = twoConnectors(protocol);
    expect(
      (await send(sim, 'ChangeAvailability', availability(protocol, 'Inoperative', 1)))['status'],
    ).toBe('Accepted');
    expect(sim.evseConnectorStatus.get(1)).toBe('Unavailable');
    expect(sim.evseConnectorStatus.get(2)).toBe('Available');
    expect((await start(sim, protocol, 2))['status']).toBe('Accepted');
  });

  it('takes the whole station down and back up without a connector', async () => {
    const sim = twoConnectors(protocol);
    await send(sim, 'ChangeAvailability', availability(protocol, 'Inoperative'));
    expect([...sim.evseConnectorStatus.values()]).toEqual(['Unavailable', 'Unavailable']);
    await send(sim, 'ChangeAvailability', availability(protocol, 'Operative'));
    expect([...sim.evseConnectorStatus.values()]).toEqual(['Available', 'Available']);
  });

  it('applies the change while the other connector charges', async () => {
    const sim = twoConnectors(protocol);
    const other = sim.evseContexts.get(2);
    if (other != null) other['transactionId'] = 'tx-2';
    const reply = await send(sim, 'ChangeAvailability', availability(protocol, 'Inoperative', 1));
    expect(reply['status']).toBe('Accepted');
    expect(sim.evseConnectorStatus.get(1)).toBe('Unavailable');
  });

  // OCPP 2.1 F01.FR.23.
  it('refuses a start on an unavailable or faulted connector', async () => {
    const sim = twoConnectors(protocol);
    await send(sim, 'ChangeAvailability', availability(protocol, 'Inoperative', 1));
    expect((await start(sim, protocol, 1))['status']).toBe('Rejected');
    expect(sim.evseConnectorStatus.get(1)).toBe('Unavailable');
    sim.evseConnectorStatus.set(2, 'Faulted');
    expect((await start(sim, protocol, 2))['status']).toBe('Rejected');
  });
});

describe.each(['ocpp2.0.1', 'ocpp2.1'] as const)('SetVariables of a number (%s)', (protocol) => {
  const set = (sim: Internals, value: string) =>
    send(sim, 'SetVariables', {
      setVariableData: [
        {
          component: { name: 'OCPPCommCtrlr' },
          variable: { name: 'HeartbeatInterval' },
          attributeValue: value,
        },
      ],
    }).then((r) => (r['setVariableResult'] as Array<Record<string, unknown>>)[0]);

  it('takes a whole number and refuses anything else', async () => {
    const sim = twoConnectors(protocol);
    sim.configVariables.set('OCPPCommCtrlr.HeartbeatInterval', { value: '300', readonly: false });
    expect((await set(sim, '45'))?.['attributeStatus']).toBe('Accepted');
    for (const bad of ['abc', '-5', '1.5', '']) {
      expect((await set(sim, bad))?.['attributeStatus'], bad).toBe('Rejected');
    }
  });
});

describe('messages only a station sends', () => {
  it.each(['OpenPeriodicEventStream', 'ClosePeriodicEventStream', 'GetCertificateChainStatus'])(
    'answers %s from the CSMS as not implemented',
    async (action) => {
      await expect(send(twoConnectors('ocpp2.1'), action, {})).rejects.toThrow('NotImplemented');
    },
  );
});
