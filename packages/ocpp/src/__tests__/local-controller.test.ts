// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type postgres from 'postgres';

const lcSwitch = vi.hoisted(() => ({ on: true }));

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  isLocalControllerEnabled: () => Promise.resolve(lcSwitch.on),
}));

const sync = vi.hoisted(() => ({
  refreshLocalControllerReport: vi.fn(),
  sendConfiguredFunctions: vi.fn(),
  sendMemberList: vi.fn(),
  sendStationCertificateOrganization: vi.fn(),
  stationCertificateOrganizationToSend: vi.fn(),
}));
vi.mock('@evtivity/services/local-controller-sync', () => sync);

import pino from 'pino';
import {
  flagUnregisteredLocalController,
  reportsLocalController,
  syncLocalControllerAfterBoot,
} from '../server/local-controller.js';
import { localControllerCertificateMatch } from '../server/middleware/authenticate.js';

beforeEach(() => {
  lcSwitch.on = true;
});

function sqlReturning(...results: unknown[][]): postgres.Sql & ReturnType<typeof vi.fn> {
  const fn = vi.fn();
  for (const r of results) fn.mockResolvedValueOnce(r);
  return Object.assign(fn, { json: (v: unknown) => v }) as unknown as postgres.Sql &
    ReturnType<typeof vi.fn>;
}

describe('LocalController component detection (plan 8.1)', () => {
  it('finds the component in a NotifyReport', () => {
    expect(
      reportsLocalController([
        { component: { name: 'SecurityCtrlr' } },
        { component: { name: 'LocalController' } },
      ]),
    ).toBe(true);
    expect(reportsLocalController([{ component: { name: 'ChargingStation' } }])).toBe(false);
  });

  it('flags a station once and logs it', async () => {
    const sql = sqlReturning([{ id: 'sta_1' }], []);
    expect(await flagUnregisteredLocalController(sql, 'sta_1')).toBe(true);
    expect(sql).toHaveBeenCalledTimes(2);
    const repeat = sqlReturning([]);
    expect(await flagUnregisteredLocalController(repeat, 'sta_1')).toBe(false);
    expect(repeat).toHaveBeenCalledTimes(1);
  });

  it('flags nothing while Local Controllers are off', async () => {
    lcSwitch.on = false;
    const sql = sqlReturning([{ id: 'sta_1' }], []);
    expect(await flagUnregisteredLocalController(sql, 'sta_1')).toBe(false);
    expect(sql).not.toHaveBeenCalled();
  });
});

describe('LC.083 member certificate check', () => {
  it('does not query for a station without a controller', async () => {
    const sql = sqlReturning();
    expect(await localControllerCertificateMatch(sql, 'sta_m', null, 'AB', 'fp')).toBeNull();
    expect(sql).not.toHaveBeenCalled();
  });

  it('matches no controller certificate while Local Controllers are off', async () => {
    lcSwitch.on = false;
    const sql = sqlReturning([{ certificate: 'x' }]);
    expect(await localControllerCertificateMatch(sql, 'sta_m', 'sta_lc', 'AB', 'fp')).toBeNull();
    expect(sql).not.toHaveBeenCalled();
  });

  it('accepts only the controller certificate with the presented fingerprint', async () => {
    const sql = sqlReturning([]);
    expect(await localControllerCertificateMatch(sql, 'sta_m', 'sta_lc', 'AB', 'fp')).toBeNull();
  });
});

describe('controller boot sync (F55, F69)', () => {
  const logger = pino({ level: 'silent' });
  const send = vi.fn();
  const report = (functions: string | null) => ({
    lcUrl: null,
    lcPort: null,
    lcTlsPort: null,
    functions,
    otherCertificateEnabled: false,
  });

  it('has the list of the authorities sent again, also when the sync breaks off', async () => {
    // Without a change of the list: a controller that was at another CSMS admits no certificate
    // until it comes.
    const sql = sqlReturning([{ onboarding_status: 'accepted', configured_functions: 'Proxy' }]);
    const forgets = () =>
      sql.mock.calls.filter((c) =>
        /station_trust_hash = NULL, station_trust_refused = false,\s+station_trust_lease_until = NULL/.test(
          (c[0] as string[]).join('?'),
        ),
      ).length;
    sync.refreshLocalControllerReport.mockImplementation(() => {
      // Before anything the controller may leave unanswered.
      expect(forgets()).toBe(1);
      return Promise.resolve(null);
    });
    sync.sendMemberList.mockRejectedValueOnce(new Error('gone'));
    await expect(syncLocalControllerAfterBoot(sql, send, 'sta_lc', 'LC-1', logger)).rejects.toThrow(
      'gone',
    );
    expect(forgets()).toBe(1);
  });

  it('sets the configured functions when the controller reports others, then sends the list', async () => {
    sync.refreshLocalControllerReport.mockResolvedValue(report('Proxy'));
    const sql = sqlReturning([
      {
        onboarding_status: 'accepted',
        configured_functions: 'AuthorizationCache,LocalAuthorizationList',
      },
    ]);
    await syncLocalControllerAfterBoot(sql, send, 'sta_lc', 'LC-1', logger);
    expect(sync.sendConfiguredFunctions).toHaveBeenCalledWith(
      send,
      'sta_lc',
      'LC-1',
      'AuthorizationCache,LocalAuthorizationList',
      logger,
    );
    expect(sync.sendMemberList).toHaveBeenCalledWith(send, 'sta_lc', logger);
  });

  it('sends no functions when the controller reports the same set in another order', async () => {
    sync.refreshLocalControllerReport.mockResolvedValue(
      report('LocalAuthorizationList,AuthorizationCache'),
    );
    const sql = sqlReturning([
      {
        onboarding_status: 'accepted',
        configured_functions: 'AuthorizationCache,LocalAuthorizationList',
      },
    ]);
    await syncLocalControllerAfterBoot(sql, send, 'sta_lc', 'LC-1', logger);
    expect(sync.sendConfiguredFunctions).not.toHaveBeenCalled();
    expect(sync.sendMemberList).toHaveBeenCalled();
  });

  it('drops the stored zone budget unit at boot: the budget goes out in A only', async () => {
    sync.refreshLocalControllerReport.mockResolvedValue(null);
    const sql = sqlReturning([{ onboarding_status: 'accepted', configured_functions: 'Proxy' }]);
    await syncLocalControllerAfterBoot(sql, send, 'sta_lc', 'LC-1', logger);
    const statements = sql.mock.calls.map((c) => (c[0] as string[]).join('?'));
    const reset = sql.mock.calls.find((c) =>
      (c[0] as string[]).join('?').includes('SET load_limit_rate_units = NULL'),
    );
    expect(statements.some((q) => q.includes('zone_config_hash = NULL'))).toBe(true);
    expect(reset?.slice(1)).toEqual(['sta_lc']);
    expect((reset?.[0] as string[]).join('?')).toContain("kind = 'local_controller'");
  });

  it('asks a new controller for its certificate request, which came before its first report', async () => {
    const send = vi.fn().mockResolvedValue({ response: { status: 'Accepted' } });
    const boot = async (known: boolean, enabled: boolean, newHost = false): Promise<unknown[]> => {
      send.mockClear();
      sync.refreshLocalControllerReport.mockResolvedValue({
        ...report('Proxy'),
        otherCertificateEnabled: enabled,
      });
      const sql = sqlReturning([
        {
          onboarding_status: 'accepted',
          configured_functions: 'Proxy',
          other_certificate_enabled: known,
          new_host: newHost,
        },
      ]);
      await syncLocalControllerAfterBoot(sql, send, 'sta_lc', 'LC-1', logger);
      return send.mock.calls;
    };
    expect(await boot(false, true)).toEqual([
      [
        'LC-1',
        'TriggerMessage',
        {
          requestedMessage: 'SignChargingStationCertificate',
          customData: { vendorId: expect.any(String), otherCertificateType: 'LCCertificate' },
        },
      ],
    ]);
    expect(await boot(true, true)).toEqual([]);
    // Set up with a code on another host: the certificate the CSMS knows is of the host before.
    expect(await boot(true, true, true)).toHaveLength(1);
    expect(await boot(true, false, true)).toEqual([]);
    expect(await boot(false, false)).toEqual([]);
  });

  it('sends no functions when the controller did not answer the read', async () => {
    sync.refreshLocalControllerReport.mockResolvedValue(null);
    const sql = sqlReturning([{ onboarding_status: 'accepted', configured_functions: 'Proxy' }]);
    await syncLocalControllerAfterBoot(sql, send, 'sta_lc', 'LC-1', logger);
    expect(sync.sendConfiguredFunctions).not.toHaveBeenCalled();
  });

  it('sends the station certificate organization the decider names, before the list', async () => {
    const read = { ...report('Proxy'), csoName: '' };
    sync.refreshLocalControllerReport.mockResolvedValue(read);
    sync.stationCertificateOrganizationToSend.mockReturnValue('Example CPO');
    sync.sendStationCertificateOrganization.mockClear();
    const order: string[] = [];
    sync.sendStationCertificateOrganization.mockImplementation(async () => {
      order.push('cso');
      return 'accepted';
    });
    sync.sendMemberList.mockImplementation(async () => {
      order.push('list');
      return 'accepted';
    });
    const sql = sqlReturning([
      {
        onboarding_status: 'accepted',
        configured_functions: 'Proxy',
        configured_cso_name: 'Example CPO',
      },
    ]);
    await syncLocalControllerAfterBoot(sql, send, 'sta_lc', 'LC-1', logger);
    expect(sync.stationCertificateOrganizationToSend).toHaveBeenCalledWith('Example CPO', read);
    expect(sync.sendStationCertificateOrganization).toHaveBeenCalledWith(
      send,
      'sta_lc',
      'LC-1',
      'Example CPO',
      logger,
    );
    expect(order).toEqual(['cso', 'list']);
    sync.sendMemberList.mockReset();
  });

  it('sends no station certificate organization when the decider names none', async () => {
    sync.refreshLocalControllerReport.mockResolvedValue(null);
    sync.stationCertificateOrganizationToSend.mockReturnValue(null);
    sync.sendStationCertificateOrganization.mockClear();
    const sql = sqlReturning([
      { onboarding_status: 'accepted', configured_functions: 'Proxy', configured_cso_name: 'X' },
    ]);
    await syncLocalControllerAfterBoot(sql, send, 'sta_lc', 'LC-1', logger);
    expect(sync.stationCertificateOrganizationToSend).toHaveBeenCalledWith('X', null);
    expect(sync.sendStationCertificateOrganization).not.toHaveBeenCalled();
  });

  it('does nothing while Local Controllers are off', async () => {
    lcSwitch.on = false;
    const sql = sqlReturning();
    await syncLocalControllerAfterBoot(sql, send, 'sta_lc', 'LC-1', logger);
    expect(sql).not.toHaveBeenCalled();
    expect(sync.refreshLocalControllerReport).not.toHaveBeenCalled();
  });
});
