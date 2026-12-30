// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { LOCAL_CONTROLLER_COMPATIBLE_RANGE } from '@evtivity/lib/local-controller';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@evtivity/database', () => ({
  client: vi.fn(),
  writeAudit: vi.fn(),
  stationAuditLog: {},
}));

const { parseLocalControllerReport } = await import('../local-controller-sync.js');

const result = (variable: string, attributeValue: string | undefined, status = 'Accepted') => ({
  attributeStatus: status,
  ...(attributeValue !== undefined ? { attributeValue } : {}),
  component: { name: 'LocalController' },
  variable: { name: variable },
});

describe('parseLocalControllerReport functions (OCA LC.014)', () => {
  it('keeps the Functions value the controller reports', () => {
    const report = parseLocalControllerReport({
      getVariableResult: [result('Functions', 'AuthorizationCache,LocalAuthorizationList')],
    });
    expect(report.functions).toBe('AuthorizationCache,LocalAuthorizationList');
  });

  it('assumes Proxy when the controller reports no Functions value', () => {
    expect(parseLocalControllerReport({ getVariableResult: [] }).functions).toBe('Proxy');
    expect(parseLocalControllerReport({}).functions).toBe('Proxy');
    for (const status of [
      'UnknownVariable',
      'UnknownComponent',
      'Rejected',
      'NotSupportedAttributeType',
    ]) {
      const report = parseLocalControllerReport({
        getVariableResult: [result('Functions', undefined, status)],
      });
      expect(report.functions).toBe('Proxy');
    }
    expect(
      parseLocalControllerReport({ getVariableResult: [result('Functions', '  ')] }).functions,
    ).toBe('Proxy');
  });

  it('stores no value for one too long to store', () => {
    const report = parseLocalControllerReport({
      getVariableResult: [result('Functions', 'A'.repeat(129))],
    });
    expect(report.functions).toBeNull();
  });
});

// Standard Local Controller members (plan 2026-12-19-lc-standard-members, safety spec).
const {
  localControllerExtension,
  mayMoveMember,
  joinSkipsMemberList,
  mayDelegateToController,
  mayUpdateForExtension,
  withVersionCompatible,
  sendMemberList,
  refreshLocalControllerReport,
  storedLocalControllerExtension,
  LOCAL_CONTROLLER_VARIABLES,
  sendStationCertificateOrganization,
  stationCertificateOrganizationToSend,
} = await import('../local-controller-sync.js');
const { client, writeAudit } = await import('@evtivity/database');
const clientMock = vi.mocked(client) as unknown as ReturnType<typeof vi.fn>;

const marker = (attributeStatus: string, attributeValue?: string) => ({
  getVariableResult: [
    {
      attributeStatus,
      ...(attributeValue !== undefined ? { attributeValue } : {}),
      component: { name: 'EVtivityLocalController' },
      variable: { name: 'ZoneConfigSchemaVersions' },
    },
  ],
});

const report = (extension: 'evtivity' | 'standard' | null) => ({
  lcUrl: 'wss://lc01.site.example.com:8443',
  lcPort: null,
  lcTlsPort: 8443,
  functions: 'Proxy',
  otherCertificateEnabled: false,
  extension,
  csoName: null,
  installKind: null,
  platform: null,
  releaseBaseUrl: null,
  packageVersion: null,
});

const logger = { warn: vi.fn() };

describe('localControllerExtension (the single decider)', () => {
  it('reads the EVtivity extension marker in every GetVariables read', () => {
    expect(LOCAL_CONTROLLER_VARIABLES).toContainEqual({
      component: 'EVtivityLocalController',
      variable: 'ZoneConfigSchemaVersions',
    });
  });

  it('answers evtivity for an Accepted marker listing the schema version of the CSMS', () => {
    expect(localControllerExtension(marker('Accepted', '2'))).toBe('evtivity');
    expect(localControllerExtension(marker('Accepted', '3, 2'))).toBe('evtivity');
  });

  it('answers standard only when the controller reports the component or variable unknown', () => {
    expect(localControllerExtension(marker('UnknownComponent'))).toBe('standard');
    expect(localControllerExtension(marker('UnknownVariable'))).toBe('standard');
  });

  it('answers unknown for every other reply (fail closed)', () => {
    expect(localControllerExtension(undefined)).toBeNull();
    expect(localControllerExtension({})).toBeNull();
    expect(localControllerExtension({ getVariableResult: 'x' })).toBeNull();
    expect(localControllerExtension({ getVariableResult: [] })).toBeNull();
    expect(localControllerExtension(marker('Rejected'))).toBeNull();
    expect(localControllerExtension(marker('NotSupportedAttributeType'))).toBeNull();
    expect(localControllerExtension(marker('Accepted'))).toBeNull();
    expect(localControllerExtension(marker('Accepted', ''))).toBeNull();
    expect(localControllerExtension(marker('Accepted', '1'))).toBeNull();
  });

  it('carries the decision in the parsed report', () => {
    expect(parseLocalControllerReport(marker('UnknownComponent')).extension).toBe('standard');
    expect(parseLocalControllerReport(marker('Rejected')).extension).toBeNull();
  });
});

describe('join decisions (invariant I3)', () => {
  it('moves a member after an accepted member list', () => {
    expect(mayMoveMember('accepted', null)).toBe(true);
    expect(mayMoveMember('accepted', report('evtivity'))).toBe(true);
  });

  it('moves a member without a list only when this join read the controller as standard', () => {
    expect(mayMoveMember('not_applicable', report('standard'))).toBe(true);
    expect(mayMoveMember('rejected', report('standard'))).toBe(true);
  });

  it('refuses a move after a refused, lost or skipped list without a fresh standard read', () => {
    for (const delivery of ['rejected', 'unreachable', 'not_applicable'] as const) {
      expect(mayMoveMember(delivery, null)).toBe(false);
      expect(mayMoveMember(delivery, report(null))).toBe(false);
      expect(mayMoveMember(delivery, report('evtivity'))).toBe(false);
    }
  });

  it('skips the member list only for a fresh standard read', () => {
    expect(joinSkipsMemberList(report('standard'))).toBe(true);
    expect(joinSkipsMemberList(report('evtivity'))).toBe(false);
    expect(joinSkipsMemberList(report(null))).toBe(false);
    expect(joinSkipsMemberList(null)).toBe(false);
  });

  it('delegates a panel only to a controller with the EVtivity extension', () => {
    expect(mayDelegateToController('evtivity')).toBe(true);
    expect(mayDelegateToController('standard')).toBe(false);
    expect(mayDelegateToController(null)).toBe(false);
  });

  it('offers an update to every controller but one that says it has no extension', () => {
    expect(mayUpdateForExtension(null)).toBe(true);
    expect(mayUpdateForExtension('evtivity')).toBe(true);
    expect(mayUpdateForExtension('standard')).toBe(false);
  });

  it('compares the version of a controller only when it may run the extension', () => {
    const row = (firmwareVersion: string | null, extension: string | null) =>
      withVersionCompatible({ id: 'lc', firmwareVersion, extension });
    expect(row('garbage', 'standard')).toEqual({
      id: 'lc',
      firmwareVersion: 'garbage',
      versionCompatible: true,
    });
    for (const extension of ['evtivity', null, 'other']) {
      expect(row('garbage', extension).versionCompatible).toBe(false);
      expect(row(LOCAL_CONTROLLER_COMPATIBLE_RANGE.min, extension).versionCompatible).toBe(true);
    }
  });
});

describe('member list and the stored extension state', () => {
  it('sends no member list to a controller stored as standard', async () => {
    clientMock.mockResolvedValueOnce([{ station_id: 'LC-1', extension: 'standard' }]);
    const send = vi.fn();
    expect(await sendMemberList(send, 'sta_lc', logger)).toBe('not_applicable');
    expect(send).not.toHaveBeenCalled();
  });

  it('sends the member list to a controller stored as evtivity or unknown', async () => {
    for (const extension of ['evtivity', null, 'other']) {
      clientMock
        .mockResolvedValueOnce([{ station_id: 'LC-1', extension }])
        .mockResolvedValueOnce([{ station_id: 'CS-1' }])
        .mockResolvedValueOnce([]);
      const send = vi.fn().mockResolvedValue({ response: { status: 'Accepted' } });
      expect(await sendMemberList(send, 'sta_lc', logger)).toBe('accepted');
      expect(send).toHaveBeenCalledWith('LC-1', 'DataTransfer', expect.anything());
    }
  });

  it('answers unreachable and rejected for a lost or refused list', async () => {
    clientMock
      .mockResolvedValueOnce([{ station_id: 'LC-1', extension: null }])
      .mockResolvedValueOnce([]);
    expect(
      await sendMemberList(vi.fn().mockRejectedValue(new Error('timeout')), 'sta_lc', logger),
    ).toBe('unreachable');
    clientMock
      .mockResolvedValueOnce([{ station_id: 'LC-1', extension: 'evtivity' }])
      .mockResolvedValueOnce([]);
    expect(
      await sendMemberList(
        vi.fn().mockResolvedValue({ response: { status: 'UnknownVendorId' } }),
        'sta_lc',
        logger,
      ),
    ).toBe('rejected');
  });

  /** Sends the list without members to a controller that has accepted one; returns what is written. */
  async function sentAfterAcceptance(result: object | Error): Promise<string[]> {
    clientMock.mockReset();
    clientMock
      .mockResolvedValueOnce([{ station_id: 'LC-1', extension: null }])
      .mockResolvedValue([]);
    const send =
      result instanceof Error
        ? vi.fn().mockRejectedValue(result)
        : vi.fn().mockResolvedValue(result);
    await sendMemberList(send, 'sta_lc', logger);
    return clientMock.mock.calls
      .map(([parts]) => (parts as TemplateStringsArray).join('?').replace(/\s+/g, ' ').trim())
      .filter((query) => query.startsWith('UPDATE'));
  }

  it.each([
    ['refused it', { response: { status: 'Rejected' } }],
    ['answered with an error', { error: 'InternalError: no', callError: true }],
    ['was not connected', { error: 'Station not connected', offline: true }],
  ])('keeps the list it accepted before for a controller that %s', async (_what, result) => {
    expect(await sentAfterAcceptance(result)).toEqual([]);
  });

  it.each([
    ['did not answer', { error: 'No response within 35s', timedOut: true }],
    ['went before its answer', { error: 'Connection closed', replyLost: true }],
    ['got it or not, nobody knows', new Error('publish failed')],
  ])('forgets which list it has for a controller that %s', async (_what, result) => {
    const written = await sentAfterAcceptance(result);
    expect(written).toHaveLength(1);
    expect(written[0]).toContain('SET member_list_hash = NULL');
    expect(written[0]).toContain('AND member_list_hash <> ?');
  });

  it('stores the decided state from an answered read, and keeps it when no reply came', async () => {
    clientMock.mockClear();
    clientMock.mockResolvedValueOnce([]);
    const answered = await refreshLocalControllerReport(
      vi.fn().mockResolvedValue({ response: marker('UnknownComponent') }),
      'sta_lc',
      'LC-1',
      logger,
    );
    expect(answered?.extension).toBe('standard');
    expect(clientMock).toHaveBeenCalledTimes(1);
    expect(clientMock.mock.calls[0]).toContain('standard');

    clientMock.mockClear();
    expect(
      await refreshLocalControllerReport(
        vi.fn().mockRejectedValue(new Error('timeout')),
        'sta_lc',
        'LC-1',
        logger,
      ),
    ).toBeNull();
    expect(
      await refreshLocalControllerReport(
        vi.fn().mockResolvedValue({ error: 'timeout' }),
        'sta_lc',
        'LC-1',
        logger,
      ),
    ).toBeNull();
    expect(clientMock).not.toHaveBeenCalled();
  });

  it('audits a change of the extension state with the old and new value, and nothing else', async () => {
    const auditMock = vi.mocked(writeAudit);
    const read = vi.fn().mockResolvedValue({ response: marker('UnknownComponent') });
    clientMock.mockResolvedValueOnce([{ old_extension: 'evtivity' }]);
    await refreshLocalControllerReport(read, 'sta_lc', 'LC-1', logger);
    expect(auditMock).toHaveBeenCalledTimes(1);
    expect(auditMock.mock.calls[0]?.[1]).toMatchObject({
      entityId: 'sta_lc',
      action: 'updated',
      actor: 'ocpp',
      before: { extension: 'evtivity' },
      after: { extension: 'standard' },
    });

    auditMock.mockClear();
    clientMock.mockResolvedValueOnce([{ old_extension: null }]);
    await refreshLocalControllerReport(
      vi.fn().mockResolvedValue({ response: marker('Rejected') }),
      'sta_lc',
      'LC-1',
      logger,
    );
    clientMock.mockResolvedValueOnce([{ old_extension: 'standard' }]);
    await refreshLocalControllerReport(read, 'sta_lc', 'LC-1', logger);
    clientMock.mockResolvedValueOnce([]);
    await refreshLocalControllerReport(read, 'sta_lc', 'LC-1', logger);
    expect(auditMock).not.toHaveBeenCalled();
  });

  it('reads an unexpected stored value as unknown', async () => {
    clientMock.mockResolvedValueOnce([{ extension: 'other' }]);
    expect(await storedLocalControllerExtension('sta_lc')).toBeNull();
    clientMock.mockResolvedValueOnce([{ extension: 'standard' }]);
    expect(await storedLocalControllerExtension('sta_lc')).toBe('standard');
  });
});

describe('station certificate organization (A00.FR.404)', () => {
  const cso = (attributeStatus: string, attributeValue?: string) => ({
    getVariableResult: [
      {
        attributeStatus,
        ...(attributeValue !== undefined ? { attributeValue } : {}),
        component: { name: 'EVtivityLocalController' },
        variable: { name: 'StationCertificateOrganization' },
      },
    ],
  });
  const withCso = (csoName: string | null) => ({
    ...report('evtivity'),
    csoName,
    installKind: null,
    platform: null,
    releaseBaseUrl: null,
    packageVersion: null,
  });

  it('reads the variable in every GetVariables read', () => {
    expect(LOCAL_CONTROLLER_VARIABLES).toContainEqual({
      component: 'EVtivityLocalController',
      variable: 'StationCertificateOrganization',
    });
  });

  it('parses the reported value, empty included, and nothing from an older build', () => {
    expect(parseLocalControllerReport(cso('Accepted', 'Example CPO')).csoName).toBe('Example CPO');
    expect(parseLocalControllerReport(cso('Accepted', '')).csoName).toBe('');
    expect(parseLocalControllerReport(cso('UnknownVariable')).csoName).toBeNull();
    expect(parseLocalControllerReport(cso('UnknownComponent')).csoName).toBeNull();
    expect(parseLocalControllerReport(cso('Accepted', 'A'.repeat(65))).csoName).toBeNull();
    expect(parseLocalControllerReport({ getVariableResult: [] }).csoName).toBeNull();
  });

  it('stores the reported value with the other reported values', async () => {
    clientMock.mockClear();
    clientMock.mockResolvedValueOnce([]);
    await refreshLocalControllerReport(
      vi.fn().mockResolvedValue({ response: cso('Accepted', 'Example CPO') }),
      'sta_lc',
      'LC-1',
      logger,
    );
    const statement = (clientMock.mock.calls[0]?.[0] as string[]).join('?');
    expect(statement).toContain('cso_name = ?');
    expect(clientMock.mock.calls[0]).toContain('Example CPO');
  });

  it('sends the configured value when the controller reports another', () => {
    expect(stationCertificateOrganizationToSend('Example CPO', withCso(''))).toBe('Example CPO');
    expect(stationCertificateOrganizationToSend('Example CPO', withCso('Other'))).toBe(
      'Example CPO',
    );
    // A cleared value turns the check off on a controller that still runs one.
    expect(stationCertificateOrganizationToSend(null, withCso('Other'))).toBe('');
    expect(stationCertificateOrganizationToSend('', withCso('Other'))).toBe('');
  });

  it('sends nothing when the controller reports the configured value', () => {
    expect(stationCertificateOrganizationToSend('Example CPO', withCso('Example CPO'))).toBeNull();
    expect(stationCertificateOrganizationToSend(null, withCso(''))).toBeNull();
    expect(stationCertificateOrganizationToSend('', withCso(''))).toBeNull();
  });

  it('sends nothing to an older build or a controller that did not answer', () => {
    expect(stationCertificateOrganizationToSend('Example CPO', withCso(null))).toBeNull();
    expect(stationCertificateOrganizationToSend('Example CPO', null)).toBeNull();
  });

  it('stores the value as reported only once the controller accepted it', async () => {
    clientMock.mockClear();
    clientMock.mockResolvedValueOnce([]);
    const accept = vi.fn().mockResolvedValue({
      response: { setVariableResult: [{ attributeStatus: 'Accepted' }] },
    });
    expect(
      await sendStationCertificateOrganization(accept, 'sta_lc', 'LC-1', 'Example CPO', logger),
    ).toBe('accepted');
    expect(accept).toHaveBeenCalledWith('LC-1', 'SetVariables', {
      setVariableData: [
        {
          attributeValue: 'Example CPO',
          component: { name: 'EVtivityLocalController' },
          variable: { name: 'StationCertificateOrganization' },
        },
      ],
    });
    expect(clientMock).toHaveBeenCalledTimes(1);
    expect((clientMock.mock.calls[0]?.[0] as string[]).join('?')).toContain('SET cso_name = ?');
    expect(clientMock.mock.calls[0]).toContain('Example CPO');
  });

  it('keeps the reported value after a refusal, an unknown variable or no answer', async () => {
    clientMock.mockClear();
    for (const attributeStatus of ['Rejected', 'UnknownVariable', 'UnknownComponent']) {
      const refuse = vi.fn().mockResolvedValue({
        response: { setVariableResult: [{ attributeStatus }] },
      });
      expect(
        await sendStationCertificateOrganization(refuse, 'sta_lc', 'LC-1', 'Example CPO', logger),
      ).toBe('rejected');
    }
    expect(
      await sendStationCertificateOrganization(
        vi.fn().mockRejectedValue(new Error('timeout')),
        'sta_lc',
        'LC-1',
        'Example CPO',
        logger,
      ),
    ).toBe('unreachable');
    expect(
      await sendStationCertificateOrganization(
        vi.fn().mockResolvedValue({ error: 'timeout' }),
        'sta_lc',
        'LC-1',
        'Example CPO',
        logger,
      ),
    ).toBe('unreachable');
    expect(clientMock).not.toHaveBeenCalled();
  });
});

describe('how the controller is installed', () => {
  const reply = (values: Record<string, [string, string?]>) => ({
    getVariableResult: Object.entries(values).map(([name, [attributeStatus, attributeValue]]) => ({
      attributeStatus,
      ...(attributeValue === undefined ? {} : { attributeValue }),
      component: { name: 'EVtivityLocalController' },
      variable: { name },
    })),
  });

  it('is read with the other variables and stored', async () => {
    for (const variable of ['InstallKind', 'Platform', 'ReleaseBaseUrl', 'PackageVersion']) {
      expect(LOCAL_CONTROLLER_VARIABLES).toContainEqual({
        component: 'EVtivityLocalController',
        variable,
      });
    }
    clientMock.mockClear();
    clientMock.mockResolvedValueOnce([]);
    const report = await refreshLocalControllerReport(
      vi.fn().mockResolvedValue({
        response: reply({
          InstallKind: ['Accepted', 'native'],
          Platform: ['Accepted', 'linux-arm64'],
          ReleaseBaseUrl: ['Accepted', 'https://mirror.example/lc'],
          PackageVersion: ['Accepted', '0.1.57'],
        }),
      }),
      'sta_lc',
      'LC-1',
      logger,
    );
    expect(report).toMatchObject({
      installKind: 'native',
      platform: 'linux-arm64',
      releaseBaseUrl: 'https://mirror.example/lc',
      packageVersion: '0.1.57',
    });
    const statement = (clientMock.mock.calls[0]?.[0] as string[]).join('?');
    expect(statement).toContain('install_kind = ?, platform = ?');
    expect(clientMock.mock.calls[0]).toContain('https://mirror.example/lc');
  });

  it('is unknown for an older build and for values that are none', () => {
    const nothing = {
      installKind: null,
      platform: null,
      releaseBaseUrl: null,
      packageVersion: null,
    };
    expect(
      parseLocalControllerReport(
        reply({ InstallKind: ['UnknownVariable'], Platform: ['UnknownVariable'] }),
      ),
    ).toMatchObject(nothing);
    expect(
      parseLocalControllerReport(
        reply({
          InstallKind: ['Accepted', 'snap'],
          Platform: ['Accepted', '../x'],
          ReleaseBaseUrl: ['Accepted', 'http://mirror.example'],
          PackageVersion: ['Accepted', '<b>1</b>'],
        }),
      ),
    ).toMatchObject(nothing);
    // The image reports an empty address.
    expect(
      parseLocalControllerReport(reply({ ReleaseBaseUrl: ['Accepted', ''] })).releaseBaseUrl,
    ).toBeNull();
  });
});
