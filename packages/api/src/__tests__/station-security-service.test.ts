// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { sendMock, syncCssMock, updates, station, configState, publishMock } = vi.hoisted(() => ({
  publishMock: vi.fn((_channel: string, _payload: string) => Promise.resolve(undefined)),
  sendMock: vi.fn(),
  syncCssMock: vi.fn(() => Promise.resolve(undefined)),
  updates: [] as Record<string, unknown>[],
  station: {},
  configState: { OCPP_STATION_TLS_URL: undefined as string | undefined },
}));

vi.mock('@evtivity/services/ocpp-command', () => ({ sendOcppCommandAndWait: sendMock }));
vi.mock('../lib/config.js', () => ({ config: configState }));
vi.mock('../lib/css-pairing.js', () => ({ syncCssStationSecurity: syncCssMock }));
vi.mock('argon2', () => ({ hash: vi.fn((pw: string) => Promise.resolve(`hash(${pw})`)) }));
vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: () => ({ publish: publishMock }),
}));

vi.mock('@evtivity/database', () => {
  const selectChain = {
    from: () => selectChain,
    where: () => Promise.resolve([{ ...station }]),
  };
  const updateChain = {
    set: (v: Record<string, unknown>) => {
      updates.push(v);
      return updateChain;
    },
    where: () => Promise.resolve(undefined),
  };
  return {
    db: {
      select: () => selectChain,
      update: () => updateChain,
      insert: () => ({ values: () => Promise.resolve(undefined) }),
    },
    chargingStations: {},
    connectionLogs: {},
    stationAuditLog: {},
    writeAudit: vi.fn(() => Promise.resolve(undefined)),
  };
});

import { hash } from 'argon2';
import { STATION_PASSWORD_HASH_OPTIONS } from '@evtivity/lib';
import {
  changeStationPassword,
  initialStationPassword,
  rotateStationPassword,
  changeSecurityProfile,
} from '../services/station-security.service.js';

const ctx = {
  actor: {
    actor: 'operator' as const,
    actorUserId: 'usr_1',
    actorDriverId: null,
    actorApiKeyId: null,
    actorLabel: null,
  },
  log: { warn: vi.fn() },
};
const PW = 'abcdefghijKLMNOP1234';

function setStation(overrides: Record<string, unknown>): void {
  for (const k of Object.keys(station)) Reflect.deleteProperty(station, k);
  Object.assign(station, {
    id: 'sta_1',
    stationId: 'CS-1',
    ocppProtocol: 'ocpp2.1',
    securityProfile: 1,
    pendingSecurityProfile: null,
    isOnline: true,
    basicAuthPasswordHash: 'old-hash',
    ocppEndpointUrl: null,
    ...overrides,
  });
}

const accepted = {
  commandId: 'c',
  response: { setVariableResult: [{ attributeStatus: 'Accepted' }] },
};
const actions = (): string[] => sendMock.mock.calls.map((c) => c[1] as string);
const hashUpdates = (): unknown[] =>
  updates.filter((u) => 'basicAuthPasswordHash' in u).map((u) => u['basicAuthPasswordHash']);

const authInvalidations = (): unknown[] =>
  publishMock.mock.calls
    .filter((c) => c[0] === 'cache_invalidate')
    .map((c) => JSON.parse(c[1]) as unknown);

beforeEach(() => {
  publishMock.mockClear();
  sendMock.mockReset();
  updates.length = 0;
  configState.OCPP_STATION_TLS_URL = undefined;
  setStation({});
});

describe('changeStationPassword', () => {
  it('sends SetVariables(BasicAuthPassword) without a version and stores the hash on Accepted', async () => {
    sendMock.mockResolvedValueOnce(accepted);

    await expect(changeStationPassword('sta_1', PW, ctx)).resolves.toEqual({
      appliedTo: 'station',
    });

    expect(sendMock).toHaveBeenCalledWith('CS-1', 'SetVariables', {
      setVariableData: [
        {
          component: { name: 'SecurityCtrlr' },
          variable: { name: 'BasicAuthPassword' },
          attributeValue: PW,
        },
      ],
    });
    expect(sendMock.mock.calls[0]).toHaveLength(3);
    expect(hashUpdates()).toEqual([`hash(${PW})`]);
  });

  it('accepts a 1.6 ChangeConfiguration status reply', async () => {
    setStation({ ocppProtocol: 'ocpp1.6' });
    sendMock.mockResolvedValueOnce({ commandId: 'c', response: { status: 'Accepted' } });

    await changeStationPassword('sta_1', PW, ctx);

    expect(hashUpdates()).toEqual([`hash(${PW})`]);
  });

  it('keeps the old password when the station rejects (no lockout, A01.FR.03)', async () => {
    sendMock.mockResolvedValueOnce({ commandId: 'c', response: { status: 'NotSupported' } });

    await expect(changeStationPassword('sta_1', PW, ctx)).rejects.toMatchObject({
      statusCode: 502,
      code: 'STATION_SECURITY_CHANGE_REJECTED',
    });
    expect(hashUpdates()).toEqual([]);
  });

  it('keeps the old password when the station does not answer', async () => {
    sendMock.mockResolvedValueOnce({ commandId: 'c', error: 'No response within 35s' });

    await expect(changeStationPassword('sta_1', PW, ctx)).rejects.toMatchObject({
      code: 'OCPP_COMMAND_FAILED',
    });
    expect(hashUpdates()).toEqual([]);
  });

  it('rejects a 1.6 password longer than 20 characters before sending anything', async () => {
    setStation({ ocppProtocol: 'ocpp1.6' });

    await expect(changeStationPassword('sta_1', 'a'.repeat(21), ctx)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('stores the password without sending when the station is offline', async () => {
    setStation({ isOnline: false });

    await expect(changeStationPassword('sta_1', PW, ctx)).resolves.toEqual({ appliedTo: 'stored' });
    expect(sendMock).not.toHaveBeenCalled();
    expect(hashUpdates()).toEqual([`hash(${PW})`]);
  });
});

describe('initialStationPassword', () => {
  it('hashes a given password after validating it for the protocol', async () => {
    await expect(
      initialStationPassword({ ocppProtocol: 'ocpp2.1', securityProfile: 2, password: PW }),
    ).resolves.toEqual({ password: PW, passwordHash: `hash(${PW})` });
  });

  it.each([1, 2])('generates a 20-character password for profile %i', async (securityProfile) => {
    const result = await initialStationPassword({ ocppProtocol: 'ocpp1.6', securityProfile });
    expect(result.password).toMatch(/^[A-Za-z0-9]{20}$/);
    expect(result.passwordHash).toBe(`hash(${String(result.password)})`);
  });

  it.each([0, 3])('sets no password for profile %i without one', async (securityProfile) => {
    await expect(
      initialStationPassword({ ocppProtocol: 'ocpp2.1', securityProfile }),
    ).resolves.toEqual({ password: null, passwordHash: null });
  });

  it('rejects a password longer than OCPP 1.6 allows', async () => {
    await expect(
      initialStationPassword({
        ocppProtocol: 'ocpp1.6',
        securityProfile: 1,
        password: 'a'.repeat(21),
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
  });
});

describe('rotateStationPassword', () => {
  it('requires an online station', async () => {
    setStation({ isOnline: false });
    await expect(rotateStationPassword('sta_1', ctx)).rejects.toMatchObject({
      code: 'STATION_OFFLINE',
    });
  });

  it('only applies to security profiles 1 and 2', async () => {
    setStation({ securityProfile: 3 });
    await expect(rotateStationPassword('sta_1', ctx)).rejects.toMatchObject({
      code: 'ROTATION_NOT_APPLICABLE',
    });
  });

  it('sends a generated 20-character password and stores it on Accepted', async () => {
    sendMock.mockResolvedValueOnce(accepted);

    await rotateStationPassword('sta_1', ctx);

    const payload = sendMock.mock.calls[0]?.[2] as {
      setVariableData: { attributeValue: string }[];
    };
    const sent = payload.setVariableData[0]?.attributeValue ?? '';
    expect(sent).toMatch(/^[a-zA-Z0-9]{20}$/);
    expect(hashUpdates()).toEqual([`hash(${sent})`]);
  });
});

describe('changeSecurityProfile', () => {
  it('refuses to lower a connected station profile', async () => {
    setStation({ securityProfile: 2 });
    await expect(changeSecurityProfile('sta_1', 1, undefined, ctx)).rejects.toMatchObject({
      code: 'SECURITY_PROFILE_DOWNGRADE',
    });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('saves the profile directly for an offline station', async () => {
    setStation({ isOnline: false, securityProfile: 2 });

    await expect(changeSecurityProfile('sta_1', 1, undefined, ctx)).resolves.toEqual({
      status: 'updated',
    });
    expect(updates[0]).toMatchObject({ securityProfile: 1, pendingSecurityProfile: null });
    expect(sendMock).not.toHaveBeenCalled();
    expect(syncCssMock).toHaveBeenCalledWith('CS-1', { securityProfile: 1, password: undefined });
  });

  it('cancels a pending upgrade when the current profile is saved', async () => {
    setStation({ pendingSecurityProfile: 2 });

    await expect(changeSecurityProfile('sta_1', 1, undefined, ctx)).resolves.toEqual({
      status: 'updated',
    });
    expect(updates[0]).toMatchObject({ pendingSecurityProfile: null });
  });

  it('requires a password when a station without one moves to profile 1', async () => {
    setStation({ securityProfile: 0, basicAuthPasswordHash: null });
    await expect(changeSecurityProfile('sta_1', 1, undefined, ctx)).rejects.toMatchObject({
      code: 'PASSWORD_REQUIRED',
    });
  });

  describe('OCPP 2.1 (A05)', () => {
    function stationReplies(priority: string): void {
      sendMock.mockImplementation(
        (_id: string, action: string, payload: Record<string, unknown>) => {
          if (action === 'GetVariables') {
            const items = payload['getVariableData'] as {
              component: { name: string; instance?: string };
              variable: { name: string };
            }[];
            const values: Record<string, string> = {
              NetworkConfigurationPriority: priority,
              OcppCsmsUrl: 'ws://csms.example.com/ocpp',
              OcppInterface: 'Wireless0',
              MessageTimeout: '45',
            };
            return Promise.resolve({
              commandId: 'c',
              response: {
                getVariableResult: items.map((i) => ({
                  attributeStatus: 'Accepted',
                  attributeValue: values[i.variable.name],
                  component: i.component,
                  variable: i.variable,
                })),
              },
            });
          }
          if (action === 'SetNetworkProfile' || action === 'Reset') {
            return Promise.resolve({ commandId: 'c', response: { status: 'Accepted' } });
          }
          return Promise.resolve({
            commandId: 'c',
            response: { setVariableResult: [{ attributeStatus: 'RebootRequired' }] },
          });
        },
      );
    }

    it('moves a station from profile 1 to 2 over the public TLS address', async () => {
      configState.OCPP_STATION_TLS_URL = 'wss://ocpp.example.com/ocpp';
      stationReplies('1');

      await expect(changeSecurityProfile('sta_1', 2, undefined, ctx)).resolves.toEqual({
        status: 'pending',
      });

      expect(actions()).toEqual([
        'GetVariables',
        'GetVariables',
        'SetNetworkProfile',
        'SetVariables',
        'Reset',
      ]);
      expect(sendMock.mock.calls[2]?.[2]).toEqual({
        configurationSlot: 2,
        connectionData: {
          ocppVersion: 'OCPP20',
          ocppInterface: 'Wireless0',
          ocppTransport: 'JSON',
          messageTimeout: 45,
          ocppCsmsUrl: 'wss://ocpp.example.com/ocpp',
          securityProfile: 2,
        },
      });
      expect(sendMock.mock.calls[3]?.[2]).toEqual({
        setVariableData: [
          {
            component: { name: 'OCPPCommCtrlr' },
            variable: { name: 'NetworkConfigurationPriority' },
            attributeValue: '2,1',
          },
        ],
      });
      expect(sendMock.mock.calls[4]?.[2]).toEqual({ type: 'OnIdle' });
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: 2 });
    });

    it('refuses the TLS move when the public TLS address is not configured', async () => {
      stationReplies('1');

      await expect(changeSecurityProfile('sta_1', 2, undefined, ctx)).rejects.toMatchObject({
        code: 'STATION_TLS_URL_NOT_CONFIGURED',
      });
      expect(actions()).not.toContain('SetNetworkProfile');
    });

    it('moves 0 to 1 on the current address and carries the new password in the profile', async () => {
      setStation({ securityProfile: 0, basicAuthPasswordHash: null });
      stationReplies('1,3');

      await changeSecurityProfile('sta_1', 1, PW, ctx);

      expect(sendMock.mock.calls[2]?.[2]).toMatchObject({
        configurationSlot: 2,
        connectionData: {
          ocppCsmsUrl: 'ws://csms.example.com/ocpp',
          securityProfile: 1,
          identity: 'CS-1',
          basicAuthPassword: PW,
        },
      });
      expect(hashUpdates()).toEqual([`hash(${PW})`]);
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: 1 });
    });

    it('leaves out the identity when the station id exceeds the 48-character profile limit', async () => {
      setStation({ stationId: 'S'.repeat(49), securityProfile: 0, basicAuthPasswordHash: null });
      stationReplies('1');

      await changeSecurityProfile('sta_1', 1, PW, ctx);

      const profile = sendMock.mock.calls.find((c) => c[1] === 'SetNetworkProfile')?.[2] as {
        connectionData: Record<string, unknown>;
      };
      expect(profile.connectionData['basicAuthPassword']).toBe(PW);
      expect(profile.connectionData).not.toHaveProperty('identity');
    });

    describe('OCPP 2.0.1 stations (no NetworkConfiguration component)', () => {
      const ENDPOINT = 'ws://csms.example.com:7103';

      function acceptPassword(): void {
        const replies = sendMock.getMockImplementation();
        sendMock.mockImplementation(
          (id: string, action: string, payload: Record<string, unknown>) => {
            const data = payload['setVariableData'] as { variable: { name: string } }[] | undefined;
            if (data?.[0]?.variable.name === 'BasicAuthPassword') {
              return Promise.resolve(accepted);
            }
            return replies?.(id, action, payload);
          },
        );
      }

      it('moves 0 to 1 with the password first and a network profile built from CSMS data', async () => {
        setStation({
          ocppProtocol: 'ocpp2.0.1',
          securityProfile: 0,
          basicAuthPasswordHash: null,
          ocppEndpointUrl: ENDPOINT,
        });
        stationReplies('1');
        acceptPassword();

        await expect(
          changeSecurityProfile('sta_1', 1, PW, ctx, { ocppInterface: 'Wireless1' }),
        ).resolves.toEqual({ status: 'pending' });

        expect(actions()).toEqual([
          'GetVariables',
          'SetVariables',
          'SetNetworkProfile',
          'SetVariables',
          'Reset',
        ]);
        // Only OCPPCommCtrlr variables: a 2.0.1 station has no NetworkConfiguration.
        expect(sendMock.mock.calls[0]?.[2]).toEqual({
          getVariableData: [
            {
              component: { name: 'OCPPCommCtrlr' },
              variable: { name: 'NetworkConfigurationPriority' },
            },
            {
              component: { name: 'OCPPCommCtrlr' },
              variable: { name: 'MessageTimeout', instance: 'Default' },
            },
          ],
        });
        expect(sendMock.mock.calls[1]?.[2]).toEqual({
          setVariableData: [
            {
              component: { name: 'SecurityCtrlr' },
              variable: { name: 'BasicAuthPassword' },
              attributeValue: PW,
            },
          ],
        });
        expect(sendMock.mock.calls[2]?.[2]).toEqual({
          configurationSlot: 2,
          connectionData: {
            ocppVersion: 'OCPP20',
            ocppTransport: 'JSON',
            ocppCsmsUrl: ENDPOINT,
            messageTimeout: 45,
            securityProfile: 1,
            ocppInterface: 'Wireless1',
          },
        });
        // The old slot stays second: the station falls back to it if the new one fails.
        expect(sendMock.mock.calls[3]?.[2]).toMatchObject({
          setVariableData: [{ attributeValue: '2,1' }],
        });
        expect(sendMock.mock.calls[4]?.[2]).toEqual({ type: 'OnIdle' });
        expect(hashUpdates()).toEqual([`hash(${PW})`]);
        expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: 1 });
      });

      it('requires the network interface and sends nothing without it', async () => {
        setStation({ ocppProtocol: 'ocpp2.0.1', securityProfile: 1, ocppEndpointUrl: ENDPOINT });
        configState.OCPP_STATION_TLS_URL = 'wss://ocpp.example.com';
        stationReplies('1');

        await expect(changeSecurityProfile('sta_1', 2, PW, ctx)).rejects.toMatchObject({
          statusCode: 400,
          code: 'VALIDATION_ERROR',
        });
        expect(sendMock).not.toHaveBeenCalled();
        expect(hashUpdates()).toEqual([]);
      });

      it('refuses when the CSMS has not recorded the endpoint URL, before sending anything', async () => {
        setStation({ ocppProtocol: 'ocpp2.0.1', securityProfile: 0, basicAuthPasswordHash: null });
        stationReplies('1');

        await expect(
          changeSecurityProfile('sta_1', 1, PW, ctx, { ocppInterface: 'Wired0' }),
        ).rejects.toMatchObject({ statusCode: 400, code: 'STATION_ENDPOINT_URL_UNKNOWN' });
        expect(sendMock).not.toHaveBeenCalled();
      });

      it('moves to TLS over the public TLS address and uses 30 s when MessageTimeout is not reported', async () => {
        setStation({ ocppProtocol: 'ocpp2.0.1', securityProfile: 1, ocppEndpointUrl: ENDPOINT });
        configState.OCPP_STATION_TLS_URL = 'wss://ocpp.example.com';
        sendMock.mockImplementation((_id: string, action: string) => {
          if (action === 'GetVariables') {
            return Promise.resolve({
              commandId: 'c',
              response: {
                getVariableResult: [
                  {
                    attributeStatus: 'Accepted',
                    attributeValue: '1',
                    component: { name: 'OCPPCommCtrlr' },
                    variable: { name: 'NetworkConfigurationPriority' },
                  },
                  {
                    attributeStatus: 'UnknownVariable',
                    component: { name: 'OCPPCommCtrlr' },
                    variable: { name: 'MessageTimeout', instance: 'Default' },
                  },
                ],
              },
            });
          }
          if (action === 'SetNetworkProfile' || action === 'Reset') {
            return Promise.resolve({ commandId: 'c', response: { status: 'Accepted' } });
          }
          return Promise.resolve(accepted);
        });

        await changeSecurityProfile('sta_1', 2, undefined, ctx, { ocppInterface: 'Wired0' });

        const profile = sendMock.mock.calls.find((c) => c[1] === 'SetNetworkProfile')?.[2] as {
          connectionData: Record<string, unknown>;
        };
        expect(profile.connectionData).toMatchObject({
          ocppCsmsUrl: 'wss://ocpp.example.com',
          messageTimeout: 30,
          securityProfile: 2,
          ocppInterface: 'Wired0',
        });
      });

      it('names the missing CA certificate when the station refuses to switch to TLS', async () => {
        setStation({ ocppProtocol: 'ocpp2.0.1', securityProfile: 1, ocppEndpointUrl: ENDPOINT });
        configState.OCPP_STATION_TLS_URL = 'wss://ocpp.example.com';
        stationReplies('1');
        const replies = sendMock.getMockImplementation();
        sendMock.mockImplementation((id: string, action: string, payload: unknown) =>
          action === 'SetVariables'
            ? Promise.resolve({
                commandId: 'c',
                response: { setVariableResult: [{ attributeStatus: 'Rejected' }] },
              })
            : replies?.(id, action, payload),
        );

        await expect(
          changeSecurityProfile('sta_1', 2, undefined, ctx, { ocppInterface: 'Wired0' }),
        ).rejects.toMatchObject({
          code: 'STATION_SECURITY_CHANGE_REJECTED',
          message: expect.stringContaining(
            'the CA certificate that signed the server certificate: install it',
          ) as string,
        });
      });

      it('keeps the old state when the station refuses the password before the upgrade', async () => {
        setStation({
          ocppProtocol: 'ocpp2.0.1',
          securityProfile: 0,
          basicAuthPasswordHash: null,
          ocppEndpointUrl: ENDPOINT,
        });
        stationReplies('1');

        await expect(
          changeSecurityProfile('sta_1', 1, PW, ctx, { ocppInterface: 'Wired0' }),
        ).rejects.toMatchObject({ code: 'STATION_SECURITY_CHANGE_REJECTED' });
        expect(actions()).not.toContain('SetNetworkProfile');
        expect(hashUpdates()).toEqual([]);
      });

      it('does not need the interface for an offline station (provisioning)', async () => {
        setStation({ ocppProtocol: 'ocpp2.0.1', securityProfile: 0, isOnline: false });

        await expect(changeSecurityProfile('sta_1', 1, PW, ctx)).resolves.toEqual({
          status: 'updated',
        });
        expect(sendMock).not.toHaveBeenCalled();
      });
    });

    it('ignores ocppInterface for a 2.1 station and keeps the slot interface it reports', async () => {
      configState.OCPP_STATION_TLS_URL = 'wss://ocpp.example.com/ocpp';
      stationReplies('1');

      await changeSecurityProfile('sta_1', 2, undefined, ctx, { ocppInterface: 'Wired3' });

      const profile = sendMock.mock.calls.find((c) => c[1] === 'SetNetworkProfile')?.[2] as {
        connectionData: Record<string, unknown>;
      };
      expect(profile.connectionData['ocppInterface']).toBe('Wireless0');
    });

    it('accepts a 40-character password for a 2.0.1 station (2.0.1 A00.FR.205 rule)', async () => {
      setStation({ ocppProtocol: 'ocpp2.0.1' });
      sendMock.mockResolvedValue({
        commandId: 'c',
        response: { setVariableResult: [{ attributeStatus: 'Accepted' }] },
      });

      await changeStationPassword('sta_1', 'p'.repeat(40), ctx);

      expect(hashUpdates()).toEqual([`hash(${'p'.repeat(40)})`]);
    });

    it('does not mark the upgrade pending when the station rejects the priority (no root certificate)', async () => {
      configState.OCPP_STATION_TLS_URL = 'wss://ocpp.example.com/ocpp';
      stationReplies('1');
      const base = sendMock.getMockImplementation() as (
        id: string,
        action: string,
        payload: Record<string, unknown>,
      ) => Promise<unknown>;
      sendMock.mockImplementation((id: string, action: string, payload: Record<string, unknown>) =>
        action === 'SetVariables'
          ? Promise.resolve({
              commandId: 'c',
              response: { setVariableResult: [{ attributeStatus: 'Rejected' }] },
            })
          : base(id, action, payload),
      );

      await expect(changeSecurityProfile('sta_1', 2, undefined, ctx)).rejects.toMatchObject({
        code: 'STATION_SECURITY_CHANGE_REJECTED',
      });
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: null });
      expect(actions()).not.toContain('Reset');
    });

    it('applies a new password first when the station already uses one, then upgrades without it', async () => {
      configState.OCPP_STATION_TLS_URL = 'wss://ocpp.example.com/ocpp';
      stationReplies('1');
      const base = sendMock.getMockImplementation() as (
        id: string,
        action: string,
        payload: Record<string, unknown>,
      ) => Promise<unknown>;
      sendMock.mockImplementation((id: string, action: string, payload: Record<string, unknown>) =>
        action === 'SetVariables' && JSON.stringify(payload).includes('BasicAuthPassword')
          ? Promise.resolve(accepted)
          : base(id, action, payload),
      );

      await changeSecurityProfile('sta_1', 2, PW, ctx);

      expect(actions()[0]).toBe('SetVariables');
      const profile = sendMock.mock.calls.find((c) => c[1] === 'SetNetworkProfile')?.[2] as {
        connectionData: Record<string, unknown>;
      };
      expect(profile.connectionData).not.toHaveProperty('basicAuthPassword');
      expect(profile.connectionData).not.toHaveProperty('identity');
    });
  });

  describe('OCPP 1.6 (Security Whitepaper)', () => {
    it('sends AuthorizationKey, SecurityProfile, then a Hard reset', async () => {
      setStation({ ocppProtocol: 'ocpp1.6', securityProfile: 0, basicAuthPasswordHash: null });
      sendMock.mockResolvedValue({ commandId: 'c', response: { status: 'Accepted' } });

      await expect(changeSecurityProfile('sta_1', 1, PW, ctx)).resolves.toEqual({
        status: 'pending',
      });

      expect(actions()).toEqual(['SetVariables', 'SetVariables', 'Reset']);
      expect(JSON.stringify(sendMock.mock.calls[0]?.[2])).toContain('BasicAuthPassword');
      expect(sendMock.mock.calls[1]?.[2]).toEqual({
        setVariableData: [
          {
            component: { name: 'SecurityCtrlr' },
            variable: { name: 'SecurityProfile' },
            attributeValue: '1',
          },
        ],
      });
      // 2.1 Immediate is translated to the 1.6 Hard reset.
      expect(sendMock.mock.calls[2]?.[2]).toEqual({ type: 'Immediate' });
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: 1 });
    });
  });
});

describe('the station may switch at any moment after it heard of the new profile', () => {
  const CURRENT = { commandId: 'c', response: { getVariableResult: [] } };

  /** Answers every command, and notes which profile was pending when it was sent. */
  function watch(replies: Record<string, unknown>): Record<string, unknown> {
    const pendingAt: Record<string, unknown> = {};
    sendMock.mockImplementation((_id: string, action: string, payload: Record<string, unknown>) => {
      const items = (payload['getVariableData'] ?? payload['setVariableData']) as
        | { variable: { name: string } }[]
        | undefined;
      const name = `${action} ${items?.[0]?.variable.name ?? ''}`.trim();
      const pending = updates.filter((u) => 'pendingSecurityProfile' in u).at(-1);
      pendingAt[name] = pending?.['pendingSecurityProfile'];
      if (name in replies) return Promise.resolve(replies[name]);
      if (action === 'GetVariables') {
        const values: Record<string, string> = {
          NetworkConfigurationPriority: '1',
          OcppCsmsUrl: 'wss://csms.example.com',
        };
        return Promise.resolve({
          ...CURRENT,
          response: {
            getVariableResult: items?.map((item) => ({
              ...item,
              attributeStatus: 'Accepted',
              attributeValue: values[item.variable.name] ?? '',
            })),
          },
        });
      }
      return Promise.resolve(
        action === 'SetVariables' ? accepted : { commandId: 'c', response: { status: 'Accepted' } },
      );
    });
    return pendingAt;
  }

  const SWITCH = {
    'ocpp1.6': 'SetVariables SecurityProfile',
    'ocpp2.1': 'SetVariables NetworkConfigurationPriority',
  };
  const PROTOCOLS = ['ocpp1.6', 'ocpp2.1'] as const;

  it.each(PROTOCOLS)('accepts the new profile before the station can use it (%s)', async (p) => {
    setStation({ ocppProtocol: p, securityProfile: 2 });
    const pendingAt = watch({});
    await expect(changeSecurityProfile('sta_1', 3, undefined, ctx)).resolves.toEqual({
      status: 'pending',
    });
    // OCPP 1.6 A05.FR.06: the station disconnects on this command and connects with profile 3.
    expect(pendingAt[SWITCH[p]]).toBe(3);
    expect(pendingAt['Reset']).toBe(3);
  });

  it.each(PROTOCOLS)('takes it back when the station refuses the profile (%s)', async (p) => {
    setStation({ ocppProtocol: p, securityProfile: 2 });
    watch({ [SWITCH[p]]: { commandId: 'c', response: { status: 'Rejected' } } });
    await expect(changeSecurityProfile('sta_1', 3, undefined, ctx)).rejects.toMatchObject({
      code: 'STATION_SECURITY_CHANGE_REJECTED',
    });
    expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: null });
  });

  it.each(PROTOCOLS)('keeps it when an earlier upgrade may have arrived (%s)', async (p) => {
    // A05.FR.01: a station refuses the value it has already.
    setStation({ ocppProtocol: p, securityProfile: 2, pendingSecurityProfile: 3 });
    watch({ [SWITCH[p]]: { commandId: 'c', response: { status: 'Rejected' } } });
    await expect(changeSecurityProfile('sta_1', 3, undefined, ctx)).rejects.toThrow();
    expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: 3 });
  });

  it.each(PROTOCOLS)('keeps it when the answer or the reset is missing (%s)', async (p) => {
    for (const name of [SWITCH[p], 'Reset']) {
      setStation({ ocppProtocol: p, securityProfile: 2 });
      updates.length = 0;
      watch({ [name]: { commandId: 'c', error: 'No response within 35s', timedOut: true } });
      await expect(changeSecurityProfile('sta_1', 3, undefined, ctx)).rejects.toMatchObject({
        code: 'OCPP_COMMAND_FAILED',
      });
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: 3 });
    }
  });

  it('stores the first password before the station uses it', async () => {
    setStation({ ocppProtocol: 'ocpp1.6', securityProfile: 0, basicAuthPasswordHash: null });
    let stored = false;
    watch({});
    const answer = sendMock.getMockImplementation();
    sendMock.mockImplementation((id: string, action: string, payload: object) => {
      if (JSON.stringify(payload).includes('"SecurityProfile"')) stored = hashUpdates().length > 0;
      return answer?.(id, action, payload) as unknown;
    });
    await changeSecurityProfile('sta_1', 1, PW, ctx);
    expect(stored).toBe(true);
  });
});

describe('station auth cache invalidation and hash parameters', () => {
  it('hashes station passwords with the station argon2id parameters', async () => {
    await initialStationPassword({ ocppProtocol: 'ocpp2.1', securityProfile: 1, password: PW });

    expect(hash).toHaveBeenCalledWith(PW, { ...STATION_PASSWORD_HASH_OPTIONS });
  });

  it('evicts the cached password check in every OCPP process after a password change', async () => {
    sendMock.mockResolvedValueOnce(accepted);

    await changeStationPassword('sta_1', PW, ctx);

    expect(authInvalidations()).toEqual([{ kind: 'station_auth', stationId: 'sta_1' }]);
  });

  it('publishes nothing when the station rejects the new password', async () => {
    sendMock.mockResolvedValueOnce({ commandId: 'c', response: { status: 'Rejected' } });

    await expect(changeStationPassword('sta_1', PW, ctx)).rejects.toThrow();
    expect(authInvalidations()).toEqual([]);
  });

  it('evicts after an offline profile change', async () => {
    setStation({ isOnline: false, securityProfile: 2 });
    await changeSecurityProfile('sta_1', 1, undefined, ctx);

    expect(authInvalidations()).toEqual([{ kind: 'station_auth', stationId: 'sta_1' }]);
  });

  it('publishes nothing for a cancelled upgrade: the cache binds only the stored hash', async () => {
    setStation({ pendingSecurityProfile: 2 });
    await changeSecurityProfile('sta_1', 1, undefined, ctx);

    expect(authInvalidations()).toEqual([]);
  });

  it('still completes the change when the publish fails, and warns', async () => {
    setStation({ isOnline: false });
    publishMock.mockRejectedValueOnce(new Error('redis down'));
    const log = { warn: vi.fn() };

    await expect(changeStationPassword('sta_1', PW, { ...ctx, log })).resolves.toEqual({
      appliedTo: 'stored',
    });
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ stationDbId: 'sta_1' }),
      'Failed to publish station auth cache invalidation',
    );
  });
});
