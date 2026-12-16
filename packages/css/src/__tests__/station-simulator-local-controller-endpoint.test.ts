// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type postgres from 'postgres';
vi.hoisted(() => {
  process.env['OCPP_SERVER_URL'] = 'ws://ocpp:7103';
  process.env['OCPP_TLS_SERVER_URL'] = 'wss://ocpp:8443';
});

import { StationSimulator, type StationConfig } from '../station-simulator.js';
import { memberControllerTarget } from '../member-controller-url.js';

// Connect Through Local Controller and Connect Directly: the CSMS sends a member
// SetNetworkProfile with the controller's station URL (or the CSMS URL), the new slot
// first in NetworkConfigurationPriority, then Reset OnIdle. The simulator reconnects
// there as a real charger does, only to the controller it is a member of.

const LC_URL = 'wss://lc01.site.example.com:8443/ocpp';
const CSMS_URL = 'wss://ocpp:8443';

interface Db {
  member: { lc_url: string; dns_name: string } | null;
  saved: Array<{ targetUrl: unknown; password: unknown }>;
}

function fakeSql(db: Db): postgres.Sql {
  const fn = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const q = strings.join(' ');
    if (q.includes('JOIN local_controllers')) {
      return Promise.resolve(db.member != null ? [db.member] : []);
    }
    if (q.includes('UPDATE css_stations') && q.includes('target_url')) {
      db.saved.push({ targetUrl: values[0], password: values[1] });
    }
    return Promise.resolve([]);
  }) as unknown as postgres.Sql;
  (fn as unknown as { json: (v: unknown) => unknown }).json = (v: unknown) => v;
  return fn;
}

function makeSimulator(db: Db, protocol: 'ocpp2.0.1' | 'ocpp2.1' = 'ocpp2.1') {
  const config: StationConfig = {
    id: 'css_lc',
    stationId: 'LC-MEMBER-1',
    ocppProtocol: protocol,
    securityProfile: 2,
    targetUrl: CSMS_URL,
    password: 'member-password-12345',
    vendorName: 'TestVendor',
    model: 'TestModel',
    serialNumber: 'SN-1',
    firmwareVersion: '1.0',
    evses: [
      {
        evseId: 1,
        connectorId: 1,
        connectorType: 'ac_type2',
        maxPowerW: 22000,
        phases: 3,
        voltage: 230,
      },
    ],
  };
  const sim = new StationSimulator(config, fakeSql(db));
  (sim as unknown as { seedDefaultConfigVariables: () => void }).seedDefaultConfigVariables();
  // A profile 2 slot needs a CSMS root certificate (A05.FR.02); the test checks the endpoint.
  (sim as unknown as { hasValidCsmsRootCertificate: () => boolean }).hasValidCsmsRootCertificate =
    () => true;
  Object.defineProperty(sim.client, 'sendCall', {
    value: vi.fn(async () => ({ status: 'Accepted' })),
    writable: true,
  });
  Object.defineProperty(sim.client, 'isConnected', { get: () => true, configurable: true });
  const reconnectNow = vi.fn();
  Object.defineProperty(sim.client, 'reconnectNow', { value: reconnectNow, writable: true });
  return { sim, reconnectNow };
}

interface Internals {
  handleCsmsCommand: (
    id: string,
    action: string,
    payload: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  rebootCandidates: Array<{ serverUrl: string; securityProfile: number }> | null;
  chooseRebootConnection: (attempt: number) => void;
  commitConnection: (c: {
    serverUrl: string;
    password: string;
    securityProfile: number;
  }) => Promise<void>;
}
const internals = (sim: StationSimulator): Internals => sim as unknown as Internals;

/** The CSMS sequence of moveStationEndpoint: SetNetworkProfile, priority, Reset OnIdle. */
async function moveEndpoint(sim: StationSimulator, url: string, slot: number): Promise<void> {
  const call = (action: string, payload: Record<string, unknown>) =>
    internals(sim).handleCsmsCommand.call(sim, 'm', action, payload);
  expect(
    await call('SetNetworkProfile', {
      configurationSlot: slot,
      connectionData: {
        ocppVersion: 'OCPP20',
        ocppInterface: 'Wired0',
        ocppTransport: 'JSON',
        messageTimeout: 30,
        ocppCsmsUrl: url,
        securityProfile: 2,
      },
    }),
  ).toMatchObject({ status: 'Accepted' });
  const priority = `${String(slot)},${slot === 2 ? '1' : '2,1'}`;
  await call('SetVariables', {
    setVariableData: [
      {
        component: { name: 'OCPPCommCtrlr' },
        variable: { name: 'NetworkConfigurationPriority' },
        attributeValue: priority,
      },
    ],
  });
  expect(await call('Reset', { type: 'OnIdle' })).toMatchObject({ status: 'Accepted' });
  await vi.advanceTimersByTimeAsync(2_000);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Connect Through Local Controller', () => {
  it.each(['ocpp2.1', 'ocpp2.0.1'] as const)(
    '%s: reconnects to its controller after the CSMS sequence',
    async (protocol) => {
      const db: Db = { member: { lc_url: LC_URL, dns_name: 'lc01.site.example.com' }, saved: [] };
      const { sim, reconnectNow } = makeSimulator(db, protocol);
      await moveEndpoint(sim, LC_URL, 2);
      expect(reconnectNow).toHaveBeenCalledTimes(1);
      expect(internals(sim).rebootCandidates?.[0]).toMatchObject({
        serverUrl: LC_URL,
        securityProfile: 2,
      });
    },
  );

  it('remembers the controller URL for a restart once connected there', async () => {
    const db: Db = { member: { lc_url: LC_URL, dns_name: 'lc01.site.example.com' }, saved: [] };
    const { sim } = makeSimulator(db);
    await moveEndpoint(sim, LC_URL, 2);
    const candidate = internals(sim).rebootCandidates?.[0];
    expect(candidate).toBeDefined();
    await internals(sim).commitConnection.call(sim, {
      serverUrl: LC_URL,
      securityProfile: 2,
      password: 'member-password-12345',
    });
    expect(db.saved.at(-1)).toEqual({ targetUrl: LC_URL, password: 'member-password-12345' });
  });

  it('never goes to a controller URL when the station is no member', async () => {
    const db: Db = { member: null, saved: [] };
    const { sim, reconnectNow } = makeSimulator(db);
    await moveEndpoint(sim, LC_URL, 2);
    expect(reconnectNow).not.toHaveBeenCalled();
    expect(internals(sim).rebootCandidates).toBeNull();
  });

  it('never goes to another controller than its own', async () => {
    const db: Db = {
      member: {
        lc_url: 'wss://lc01.other.example.com:8443/ocpp',
        dns_name: 'lc01.other.example.com',
      },
      saved: [],
    };
    const { sim, reconnectNow } = makeSimulator(db);
    await moveEndpoint(sim, LC_URL, 2);
    expect(reconnectNow).not.toHaveBeenCalled();
  });

  it('Connect Directly: returns to the CSMS URL the CSMS sends back', async () => {
    const db: Db = { member: { lc_url: LC_URL, dns_name: 'lc01.site.example.com' }, saved: [] };
    const { sim, reconnectNow } = makeSimulator(db);
    await moveEndpoint(sim, LC_URL, 2);
    // The first reconnect attempt goes to the controller and succeeds.
    internals(sim).chooseRebootConnection.call(sim, 1);
    await internals(sim).commitConnection.call(sim, {
      serverUrl: LC_URL,
      securityProfile: 2,
      password: 'member-password-12345',
    });
    // The CSMS sends the direct URL first; the membership ends after it.
    await moveEndpoint(sim, CSMS_URL, 3);
    expect(reconnectNow).toHaveBeenCalledTimes(2);
    expect(internals(sim).rebootCandidates?.[0]?.serverUrl).toBe(CSMS_URL);
    db.member = null;
    await internals(sim).commitConnection.call(sim, {
      serverUrl: CSMS_URL,
      securityProfile: 2,
      password: 'member-password-12345',
    });
    expect(db.saved.at(-1)?.targetUrl).toBe(CSMS_URL);
  });
});

describe('memberControllerTarget', () => {
  it('accepts only a wss URL on the controller DNS name without credentials', () => {
    expect(memberControllerTarget(LC_URL, 'LC01.site.example.com')).toBe(LC_URL);
    expect(memberControllerTarget(LC_URL, 'lc02.site.example.com')).toBeNull();
    expect(
      memberControllerTarget('ws://lc01.site.example.com:8443/ocpp', 'lc01.site.example.com'),
    ).toBeNull();
    expect(
      memberControllerTarget('wss://u:p@lc01.site.example.com:8443/ocpp', 'lc01.site.example.com'),
    ).toBeNull();
    expect(
      memberControllerTarget('wss://lc01.site.example.com:8443/ocpp?x=1', 'lc01.site.example.com'),
    ).toBeNull();
    expect(memberControllerTarget('not a url', 'lc01.site.example.com')).toBeNull();
    expect(memberControllerTarget(null, 'lc01.site.example.com')).toBeNull();
    expect(memberControllerTarget(LC_URL, null)).toBeNull();
  });
});
