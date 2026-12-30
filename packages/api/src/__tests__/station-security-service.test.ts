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
const openInstall = vi.hoisted(() => vi.fn(() => Promise.resolve<string | null>(null)));
const maySwitch = vi.hoisted(() => vi.fn(() => Promise.resolve(false)));
const auditMock = vi.hoisted(() => vi.fn((..._args: unknown[]) => Promise.resolve(undefined)));
const signIn = vi.hoisted(() => vi.fn(() => Promise.resolve('yes')));
vi.mock('@evtivity/services/certificate-install', () => ({
  certificateSignIn: signIn,
  mayStillSwitch: maySwitch,
  openCertificateInstall: openInstall,
}));
const change = vi.hoisted(() => ({
  offered: [] as string[],
  afterRestart: false,
  mayUseCertificate: false,
  token: null as string | null,
  onWrite: (columns: Record<string, unknown>): void => {
    updates.push(columns);
    if ('basicAuthPasswordHash' in columns) Object.assign(station, columns);
  },
  inUse: (): unknown => (station as Record<string, unknown>)['basicAuthPasswordHash'],
}));
vi.mock('@evtivity/services/station-security-state', async () => {
  const { stationSecurityStateFake } = await import('./helpers/station-security-state.js');
  return stationSecurityStateFake(change);
});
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
    client: {},
    db: {
      select: () => selectChain,
      update: () => updateChain,
      insert: () => ({ values: () => Promise.resolve(undefined) }),
    },
    chargingStations: {},
    connectionLogs: {},
    stationConfigurations: {},
    stationAuditLog: {},
    writeAudit: auditMock,
  };
});

import { hash } from 'argon2';
import { STATION_PASSWORD_HASH_OPTIONS } from '@evtivity/lib';
import {
  acceptOnlyOldPassword,
  changeStationPassword,
  initialStationPassword,
  rotateStationPassword,
  changeSecurityProfile,
  moveStationEndpoint,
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
    // Every read gives this row: also the ItemsPerMessage[GetVariables] the station reported.
    value: '50',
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
  Object.assign(change, {
    offered: [],
    afterRestart: false,
    mayUseCertificate: false,
    token: null,
  });
  auditMock.mockClear();
  configState.OCPP_STATION_TLS_URL = undefined;
  setStation({});
});

describe('changeStationPassword', () => {
  it('sends SetVariables(BasicAuthPassword) without a version and stores the hash on Accepted', async () => {
    sendMock.mockResolvedValueOnce(accepted);

    await expect(changeStationPassword('sta_1', PW, ctx)).resolves.toEqual({
      appliedTo: 'station',
      restartNeeded: false,
    });

    expect(sendMock).toHaveBeenCalledWith(
      'CS-1',
      'SetVariables',
      {
        setVariableData: [
          {
            component: { name: 'SecurityCtrlr' },
            variable: { name: 'BasicAuthPassword' },
            attributeValue: PW,
          },
        ],
      },
      undefined,
      // Never kept for a later connection.
      { noQueue: true, waitForHolder: true, timeoutMs: 35_000 },
    );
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

  it('accepts the old and the new password when the answer is missing', async () => {
    sendMock.mockResolvedValueOnce({
      commandId: 'c',
      error: 'No response within 35s',
      timedOut: true,
    });

    await expect(changeStationPassword('sta_1', PW, ctx)).rejects.toMatchObject({
      statusCode: 504,
      code: 'STATION_CHANGE_UNCONFIRMED',
    });
    expect(hashUpdates()).toEqual([]);
    expect(change.offered).toEqual([`hash(${PW})`]);
  });

  it('accepts the password before it is sent, and takes a refused one back', async () => {
    let offeredThen: string[] = [];
    sendMock.mockImplementationOnce(() => {
      offeredThen = [...change.offered];
      return Promise.resolve({ commandId: 'c', response: { status: 'Rejected' } });
    });
    await expect(changeStationPassword('sta_1', PW, ctx)).rejects.toMatchObject({
      code: 'STATION_SECURITY_CHANGE_REJECTED',
    });
    expect(offeredThen).toEqual([`hash(${PW})`]);
    expect(change.offered).toEqual([]);
  });

  // M1: a CALLERROR that says the command did not run, and a command that never left.
  it.each([
    [{ callError: true, error: 'CALLERROR NotImplemented: x' }, 'OCPP_COMMAND_FAILED'],
    [{ notSent: true, code: 'OCPP_VERSION_MISMATCH', error: 'x' }, 'OCPP_COMMAND_FAILED'],
  ])('takes the password back after %o', async (result, code) => {
    sendMock.mockResolvedValueOnce({ commandId: 'c', ...result });
    await expect(changeStationPassword('sta_1', PW, ctx)).rejects.toMatchObject({ code });
    expect(change.offered).toEqual([]);
    expect(auditMock).not.toHaveBeenCalled();
  });

  // The table "Every answer" of the spec: what does not prove a no keeps both.
  it.each([
    { callError: true, error: 'CALLERROR InternalError: x' },
    { callError: true, error: 'CALLERROR GenericError: x' },
    { response: { setVariableResult: [] } },
    { response: { status: 'Something' } },
    { error: 'Station offline, command not queued', offline: true, code: 'NOT_CERTAIN' },
  ])('accepts both passwords after %o', async (result) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      sendMock.mockResolvedValue({ commandId: 'c', ...result });
      const failed = expect(changeStationPassword('sta_1', PW, ctx)).rejects.toMatchObject({
        code: 'STATION_CHANGE_UNCONFIRMED',
      });
      await vi.advanceTimersByTimeAsync(60_000);
      await failed;
      expect(change.offered).toEqual([`hash(${PW})`]);
      expect(hashUpdates()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  // H1: the station has stored the password and uses it after its next restart.
  describe.each(['ocpp1.6', 'ocpp2.0.1', 'ocpp2.1'])('RebootRequired from %s', (ocppProtocol) => {
    const later = {
      commandId: 'c',
      response:
        ocppProtocol === 'ocpp1.6'
          ? { status: 'RebootRequired' }
          : { setVariableResult: [{ attributeStatus: 'RebootRequired' }] },
    };

    it('keeps the old password in use and accepts the new one beside it', async () => {
      setStation({ ocppProtocol });
      sendMock.mockResolvedValueOnce(later);
      await expect(changeStationPassword('sta_1', PW, ctx)).resolves.toEqual({
        appliedTo: 'station',
        restartNeeded: true,
      });
      expect(change.offered).toEqual([`hash(${PW})`]);
      expect(change.afterRestart).toBe(true);
      expect(hashUpdates()).toEqual([]);
      // The operator restarts the station: a charge may run.
      expect(actions()).toEqual(['SetVariables']);
    });

    it('does the same for a generated password', async () => {
      setStation({ ocppProtocol });
      sendMock.mockResolvedValueOnce(later);
      await expect(rotateStationPassword('sta_1', ctx)).resolves.toEqual({ restartNeeded: true });
      expect(change.offered).toHaveLength(1);
      expect(hashUpdates()).toEqual([]);
    });
  });

  // M2
  it('refuses every change while a certificate is being installed, and sends nothing', async () => {
    openInstall.mockResolvedValue('cin_1');
    try {
      for (const isOnline of [true, false]) {
        setStation({ isOnline });
        for (const refused of [
          () => changeStationPassword('sta_1', PW, ctx),
          () => rotateStationPassword('sta_1', ctx),
          () => acceptOnlyOldPassword('sta_1', ctx),
          () => changeSecurityProfile('sta_1', 2, PW, ctx),
          () => moveStationEndpoint('sta_1', 'wss://lc.example.com', ctx),
        ]) {
          await expect(refused()).rejects.toMatchObject({
            statusCode: 409,
            code: 'CERTIFICATE_INSTALL_RUNNING',
          });
          expect(change.token).toBeNull();
        }
      }
      expect(sendMock).not.toHaveBeenCalled();
      expect(updates).toEqual([]);
      expect(change.offered).toEqual([]);
    } finally {
      openInstall.mockResolvedValue(null);
    }
  });

  // A 1.6 station that never confirms: the refusal names the way out, and that is audited.
  it('refuses a fourth unconfirmed password until the operator keeps the old one', async () => {
    setStation({ ocppProtocol: 'ocpp1.6' });
    change.offered = ['a', 'b', 'c'];
    const refused = await changeStationPassword('sta_1', PW, ctx).catch((e: unknown) => e);
    expect(refused).toMatchObject({ statusCode: 409, code: 'STATION_PASSWORDS_UNCONFIRMED' });
    expect((refused as Error).message).toContain(
      'accept only the old password on its Security tab',
    );
    expect(sendMock).not.toHaveBeenCalled();
    expect(change.offered).toEqual(['a', 'b', 'c']);

    await acceptOnlyOldPassword('sta_1', ctx);
    expect(change.offered).toEqual([]);
    expect(hashUpdates()).toEqual([]);
    expect(auditMock).toHaveBeenCalledTimes(1);
    expect(auditMock.mock.calls[0]?.[1]).toMatchObject({
      actorUserId: 'usr_1',
      notes: 'New passwords the station did not confirm are not accepted any more',
    });
    // Nothing is left to end: no second row.
    await acceptOnlyOldPassword('sta_1', ctx);
    expect(auditMock).toHaveBeenCalledTimes(1);
  });

  // M6: the station has the password, only its answer was lost.
  it.each(['its sign-in used the new one', 'it is not known'])(
    'sends the same password again after a lost reply (%s)',
    async (why) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        sendMock.mockResolvedValueOnce({ commandId: 'c', error: 'lost', replyLost: true });
        sendMock.mockImplementationOnce(() => {
          if (why.startsWith('its'))
            Object.assign(station, { basicAuthPasswordHash: `hash(${PW})` });
          return Promise.resolve({ commandId: 'c', response: { status: 'Rejected' } });
        });
        const result = changeStationPassword('sta_1', PW, ctx).catch((err: unknown) => err);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(sendMock.mock.calls[1]?.[2]).toEqual(sendMock.mock.calls[0]?.[2]);
        if (why.startsWith('its')) {
          expect(await result).toEqual({ appliedTo: 'station', restartNeeded: false });
          expect(change.offered).toEqual([]);
        } else {
          expect(await result).toMatchObject({ code: 'STATION_CHANGE_UNCONFIRMED' });
          expect(change.offered).toEqual([`hash(${PW})`]);
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('sends nothing while three passwords have no answer yet', async () => {
    change.offered = ['a', 'b', 'c'];
    await expect(changeStationPassword('sta_1', PW, ctx)).rejects.toMatchObject({
      code: 'STATION_PASSWORDS_UNCONFIRMED',
    });
    expect(sendMock).not.toHaveBeenCalled();
    expect(change.offered).toEqual(['a', 'b', 'c']);
  });

  // M4
  it('refuses a second change while one runs, also for an offline station', async () => {
    change.token = 'another';
    for (const isOnline of [true, false]) {
      setStation({ isOnline });
      for (const second of [
        changeStationPassword('sta_1', PW, ctx),
        rotateStationPassword('sta_1', ctx),
        changeSecurityProfile('sta_1', 2, undefined, ctx),
        moveStationEndpoint('sta_1', 'wss://lc.example.com', ctx),
      ]) {
        await expect(second).rejects.toMatchObject({
          statusCode: 409,
          code: 'STATION_CHANGE_IN_PROGRESS',
        });
      }
    }
    expect(sendMock).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  // A setup code was redeemed meanwhile: the late end of the change stores nothing.
  it('writes nothing after another change took the station over', async () => {
    sendMock.mockImplementationOnce(() => {
      Object.assign(change, { token: null, offered: [] });
      return Promise.resolve(accepted);
    });
    await expect(changeStationPassword('sta_1', PW, ctx)).rejects.toMatchObject({
      statusCode: 409,
      code: 'STATION_CHANGE_IN_PROGRESS',
    });
    expect(updates).toEqual([]);
    expect(change.offered).toEqual([]);
    expect(authInvalidations()).toEqual([]);
    expect(JSON.stringify(auditMock.mock.calls)).toContain('another change took over');
  });

  it('sends nothing more after another change took the station over', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      sendMock.mockImplementationOnce(() => {
        change.token = null;
        return Promise.resolve({ commandId: 'c', error: 'Connection closed', replyLost: true });
      });
      const ended = expect(changeStationPassword('sta_1', PW, ctx)).rejects.toMatchObject({
        code: 'STATION_CHANGE_IN_PROGRESS',
      });
      await vi.advanceTimersByTimeAsync(60_000);
      await ended;
      expect(sendMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('frees the station after a change that worked and one that failed', async () => {
    sendMock.mockResolvedValueOnce(accepted);
    await changeStationPassword('sta_1', PW, ctx);
    expect(change.token).toBeNull();
    sendMock.mockRejectedValueOnce(new Error('redis down'));
    await expect(changeStationPassword('sta_1', PW, ctx)).rejects.toThrow('redis down');
    expect(change.token).toBeNull();
  });

  // L4
  it('writes what stayed stored to the audit log, without the password or its hash', async () => {
    sendMock.mockResolvedValueOnce({ commandId: 'c', error: 'x', timedOut: true });
    await expect(changeStationPassword('sta_1', PW, ctx)).rejects.toThrow();
    expect(auditMock).toHaveBeenCalledTimes(1);
    const row = JSON.stringify(auditMock.mock.calls[0]?.[1]);
    expect(row).toContain(
      'Password change failed (STATION_TIMEOUT), stored: new password accepted',
    );
    expect(row).not.toContain(PW);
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

    await expect(changeStationPassword('sta_1', PW, ctx)).resolves.toEqual({
      appliedTo: 'stored',
      restartNeeded: false,
    });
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
  it('refuses while a certificate is being installed, and sends nothing', async () => {
    openInstall.mockResolvedValueOnce('cin_1');
    // The same profile too: it would take back the profile the installation has sent.
    setStation({ securityProfile: 2, pendingSecurityProfile: 3 });
    await expect(changeSecurityProfile('sta_1', 2, undefined, ctx)).rejects.toMatchObject({
      statusCode: 409,
      code: 'CERTIFICATE_INSTALL_RUNNING',
    });
    expect(sendMock).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  it('asks first when the station may still switch to the certificate of a failed run', async () => {
    maySwitch.mockResolvedValue(true);
    try {
      setStation({ securityProfile: 2, pendingSecurityProfile: 3 });
      await expect(changeSecurityProfile('sta_1', 2, undefined, ctx)).rejects.toMatchObject({
        statusCode: 409,
        code: 'CHARGER_MAY_STILL_SWITCH',
      });
      expect(updates).toEqual([]);
      await expect(
        changeSecurityProfile('sta_1', 2, undefined, ctx, { confirmMayStillSwitch: true }),
      ).resolves.toEqual({ status: 'updated' });
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: null });
    } finally {
      maySwitch.mockResolvedValue(false);
    }
  });

  it('does not ask for No Auth, which lets the station in with its certificate too', async () => {
    maySwitch.mockResolvedValue(true);
    try {
      setStation({ isOnline: false, securityProfile: 2, pendingSecurityProfile: 3 });
      await expect(changeSecurityProfile('sta_1', 0, undefined, ctx)).resolves.toEqual({
        status: 'updated',
      });
      // The next change to profile 1 or 2 asks: the station may still switch.
      expect(change.mayUseCertificate).toBe(true);
      await changeSecurityProfile('sta_1', 1, PW, ctx, { confirmMayStillSwitch: true });
      expect(change.mayUseCertificate).toBe(false);
    } finally {
      maySwitch.mockResolvedValue(false);
    }
  });

  // H1
  it.each([true, false])(
    'refuses profile 3 for a station that cannot sign in with a certificate (online %s)',
    async (isOnline) => {
      signIn.mockResolvedValueOnce('no');
      setStation({ isOnline, securityProfile: 2 });
      await expect(
        changeSecurityProfile('sta_1', 3, undefined, ctx, { confirmCertificateUnknown: true }),
      ).rejects.toMatchObject({ statusCode: 409, code: 'STATION_CERTIFICATE_MISSING' });
      expect(sendMock).not.toHaveBeenCalled();
      expect(updates).toEqual([]);
    },
  );

  it.each([true, false])(
    'asks before profile 3 when the certificate is not known (online %s)',
    async (isOnline) => {
      setStation({ isOnline, ocppProtocol: 'ocpp1.6', securityProfile: 2 });
      signIn.mockResolvedValue('unknown');
      sendMock.mockResolvedValue({ commandId: 'c', response: { status: 'Accepted' } });
      try {
        await expect(changeSecurityProfile('sta_1', 3, undefined, ctx)).rejects.toMatchObject({
          statusCode: 409,
          code: 'STATION_CERTIFICATE_UNKNOWN',
        });
        expect(updates).toEqual([]);
        await expect(
          changeSecurityProfile('sta_1', 3, undefined, ctx, { confirmCertificateUnknown: true }),
        ).resolves.toEqual({ status: isOnline ? 'pending' : 'updated' });
      } finally {
        signIn.mockResolvedValue('yes');
      }
    },
  );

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

  // M5
  it.each([
    [0, []],
    [1, ['a']],
  ])('ends the offered passwords with a cancel only on No Auth (%i)', async (profile, left) => {
    setStation({ securityProfile: profile, pendingSecurityProfile: 2 });
    change.offered = ['a'];
    await changeSecurityProfile('sta_1', profile, undefined, ctx);
    expect(change.offered).toEqual(left);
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
                getVariableResult: items.map((i) => {
                  // Only the slots of the priority list are set up.
                  const { instance } = i.component;
                  const known = instance == null || priority.split(',').includes(instance);
                  return {
                    attributeStatus: known ? 'Accepted' : 'UnknownComponent',
                    ...(known ? { attributeValue: values[i.variable.name] } : {}),
                    component: i.component,
                    variable: i.variable,
                  };
                }),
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
        'GetVariables',
        'SetNetworkProfile',
        'SetVariables',
        'Reset',
      ]);
      expect(sendMock.mock.calls[3]?.[2]).toEqual({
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
      expect(sendMock.mock.calls[4]?.[2]).toEqual({
        setVariableData: [
          {
            component: { name: 'OCPPCommCtrlr' },
            variable: { name: 'NetworkConfigurationPriority' },
            attributeValue: '2,1',
          },
        ],
      });
      expect(sendMock.mock.calls[5]?.[2]).toEqual({ type: 'OnIdle' });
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

      expect(sendMock.mock.calls[3]?.[2]).toMatchObject({
        configurationSlot: 2,
        connectionData: {
          ocppCsmsUrl: 'ws://csms.example.com/ocpp',
          securityProfile: 1,
          identity: 'CS-1',
          basicAuthPassword: PW,
        },
      });
      // Offered, not in use: the station uses it once it connects with the new profile.
      expect(hashUpdates()).toEqual([]);
      expect(change.offered).toEqual([`hash(${PW})`]);
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: 1 });
    });

    // M5: No Auth lets the station in, so a fourth password is no dead end there.
    it('drops the oldest offered password of a station on No Auth for a new one', async () => {
      setStation({ securityProfile: 0, basicAuthPasswordHash: null });
      change.offered = ['a', 'b', 'c'];
      stationReplies('1,3');
      await changeSecurityProfile('sta_1', 1, PW, ctx);
      expect(change.offered).toEqual(['b', 'c', `hash(${PW})`]);
    });

    it('takes the password of the network profile back with the refused profile', async () => {
      setStation({ securityProfile: 0, basicAuthPasswordHash: null });
      stationReplies('1,3');
      const base = sendMock.getMockImplementation();
      sendMock.mockImplementation((id: string, action: string, payload: object) =>
        action === 'SetVariables'
          ? Promise.resolve({ commandId: 'c', response: { status: 'Rejected' } })
          : (base?.(id, action, payload) as unknown),
      );
      await expect(changeSecurityProfile('sta_1', 1, PW, ctx)).rejects.toMatchObject({
        code: 'STATION_SECURITY_CHANGE_REJECTED',
      });
      expect(change.offered).toEqual([]);
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: null });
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

      // H1: the reset of the upgrade makes the station use it.
      it('goes on with a password that needs a restart', async () => {
        setStation({
          ocppProtocol: 'ocpp2.0.1',
          securityProfile: 0,
          basicAuthPasswordHash: null,
          ocppEndpointUrl: ENDPOINT,
        });
        stationReplies('1');

        await expect(
          changeSecurityProfile('sta_1', 1, PW, ctx, { ocppInterface: 'Wired0' }),
        ).resolves.toEqual({ status: 'pending' });
        expect(actions().at(-1)).toBe('Reset');
        expect(change.offered).toEqual([`hash(${PW})`]);
        expect(updates).toContainEqual({ pendingSecurityProfile: 1 });
        expect(hashUpdates()).toEqual([]);
      });

      it('keeps the old state when the station refuses the password before the upgrade', async () => {
        setStation({
          ocppProtocol: 'ocpp2.0.1',
          securityProfile: 0,
          basicAuthPasswordHash: null,
          ocppEndpointUrl: ENDPOINT,
        });
        sendMock.mockResolvedValue({
          commandId: 'c',
          response: { setVariableResult: [{ attributeStatus: 'Rejected' }] },
        });
        await expect(
          changeSecurityProfile('sta_1', 1, PW, ctx, { ocppInterface: 'Wired0' }),
        ).rejects.toMatchObject({ code: 'STATION_SECURITY_CHANGE_REJECTED' });
        expect(actions()).not.toContain('SetNetworkProfile');
        expect(change.offered).toEqual([]);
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
        code: 'STATION_CHANGE_UNCONFIRMED',
      });
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: 3 });
    }
  });

  // A station drops its connection after a new password (A01) and a 1.6 one after a new profile.
  describe('the reconnect in the middle of the upgrade', () => {
    const LOST = { commandId: 'c', error: 'Connection closed', replyLost: true };
    const ABSENT = {
      commandId: 'c',
      error: 'Station offline, command not queued',
      offline: true,
      notSent: true,
    };
    const REFUSED = { commandId: 'c', response: { status: 'Rejected' } };
    /** The station answered, and the answer does not fit the schema. */
    const INVALID = { commandId: 'c', error: 'Invalid reply', replyLost: true };
    const DROPS = { station: 'the connection is gone', reply: 'the reply is lost' };

    /** Runs the upgrade 0 to 1; `answers` are the first answers to the command `name`. */
    async function run(
      protocol: 'ocpp1.6' | 'ocpp2.0.1',
      name: string,
      answers: object[],
      before?: (sent: number) => void,
    ) {
      setStation({
        ocppProtocol: protocol,
        securityProfile: 0,
        basicAuthPasswordHash: null,
        ocppEndpointUrl: 'ws://csms.example.com',
      });
      watch({});
      const base = sendMock.getMockImplementation();
      const left = [...answers];
      let sent = 0;
      sendMock.mockImplementation((id: string, action: string, payload: object) => {
        const pending = updates.filter((u) => 'pendingSecurityProfile' in u).at(-1);
        if (pending != null) Object.assign(station, pending);
        const own =
          action === name ||
          (action === 'SetVariables' && JSON.stringify(payload).includes(`"name":"${name}"`));
        if (own) {
          sent++;
          before?.(sent);
          const next = left.shift();
          if (next != null) return Promise.resolve(next);
        }
        return base?.(id, action, payload) as unknown;
      });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        const result = changeSecurityProfile('sta_1', 1, PW, ctx, {
          ocppInterface: 'Wireless1',
        }).catch((err: unknown) => err as { code: string });
        await vi.advanceTimersByTimeAsync(60_000);
        return { result: await result, sent };
      } finally {
        vi.useRealTimers();
      }
    }

    it.each([
      ['ocpp2.0.1', 'SetNetworkProfile'],
      ['ocpp2.0.1', 'NetworkConfigurationPriority'],
      ['ocpp2.0.1', 'Reset'],
      ['ocpp1.6', 'SecurityProfile'],
      ['ocpp1.6', 'Reset'],
    ] as const)('%s: sends %s again when the station is back', async (protocol, name) => {
      for (const [why, answers] of [
        [DROPS.station, [ABSENT, ABSENT, ABSENT]],
        [DROPS.reply, [LOST, ABSENT]],
      ] as const) {
        // A reset whose reply is lost is done: a second one would stop the station again.
        if (name === 'Reset' && why === DROPS.reply) continue;
        updates.length = 0;
        const { result, sent } = await run(protocol, name, [...answers]);
        expect(result, why).toEqual({ status: 'pending' });
        expect(sent, why).toBe(answers.length + 1);
        expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: 1 });
        expect(hashUpdates()).toEqual([`hash(${PW})`]);
      }
    });

    it('takes the profile back when the station never came back to get it', async () => {
      const gone = Array.from({ length: 60 }, () => ABSENT);
      const { result } = await run('ocpp2.0.1', 'NetworkConfigurationPriority', gone);
      expect(result).toMatchObject({ code: 'STATION_TIMEOUT' });
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: null });
      // The station took the password, so the CSMS keeps it too (A01.FR.03).
      expect(hashUpdates()).toEqual([`hash(${PW})`]);
      expect(actions()).not.toContain('Reset');
    });

    it('keeps the profile when the station may have got it', async () => {
      const gone = [LOST, ...Array.from({ length: 60 }, () => ABSENT)];
      const { result } = await run('ocpp2.0.1', 'NetworkConfigurationPriority', gone);
      expect(result).toMatchObject({ code: 'STATION_CHANGE_UNCONFIRMED' });
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: 1 });
    });

    it('goes on when a station that has switched refuses the same value (A05.FR.01)', async () => {
      const { result } = await run('ocpp1.6', 'SecurityProfile', [LOST, REFUSED], (sent) => {
        if (sent === 2) Object.assign(station, { securityProfile: 1 });
      });
      expect(result).toEqual({ status: 'pending' });
      expect(actions().at(-1)).toBe('Reset');
    });

    // M2: no answer, a lost one and an invalid one.
    it.each([
      ['lost', LOST, { status: 'pending' }],
      ['invalid', INVALID, { status: 'pending' }],
      [
        'missing',
        { commandId: 'c', error: 'x', timedOut: true },
        { code: 'STATION_CHANGE_UNCONFIRMED' },
      ],
    ] as const)('sends no second reset after a %s reply', async (_what, reply, expected) => {
      const { result, sent } = await run('ocpp2.0.1', 'Reset', [reply]);
      expect(result).toMatchObject(expected);
      expect(sent).toBe(1);
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: 1 });
    });

    it('sends no reset to a 1.6 station that has connected with the new profile', async () => {
      const { result, sent } = await run('ocpp1.6', 'Reset', [ABSENT], () => {
        Object.assign(station, { securityProfile: 1 });
      });
      expect(result).toEqual({ status: 'pending' });
      expect(sent).toBe(1);
    });

    // M3
    it('ends at one deadline for all commands, the time inside them included', async () => {
      setStation({ ocppProtocol: 'ocpp1.6', securityProfile: 0, basicAuthPasswordHash: null });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const start = Date.now();
      const limits: number[] = [];
      sendMock.mockImplementation(
        (_id: string, _action: string, _payload: object, _v: unknown, o: { timeoutMs: number }) => {
          limits.push(o.timeoutMs);
          // Each reply is lost after 20 s.
          return new Promise((resolve) => {
            setTimeout(
              () => {
                resolve(LOST);
              },
              Math.min(20_000, o.timeoutMs),
            );
          });
        },
      );
      try {
        let ended = 0;
        const result = changeSecurityProfile('sta_1', 1, PW, ctx)
          .catch((err: unknown) => err)
          .finally(() => {
            ended = Date.now() - start;
          });
        await vi.advanceTimersByTimeAsync(120_000);
        expect(await result).toMatchObject({ code: 'STATION_CHANGE_UNCONFIRMED' });
        expect(ended).toBeLessThanOrEqual(50_000);
        expect(limits).toEqual([35_000, 29_000, 8_000]);
        // What the station may hold is still accepted.
        expect(change.offered).toEqual([`hash(${PW})`]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('says that the new password is in use when only the profile was refused', async () => {
      const { result } = await run('ocpp2.0.1', 'NetworkConfigurationPriority', [REFUSED]);
      expect(result).toMatchObject({
        code: 'STATION_SECURITY_CHANGE_REJECTED',
        about: { details: { passwordChanged: 1 } },
      });
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: null });
      expect(hashUpdates()).toEqual([`hash(${PW})`]);
    });

    it('takes the profile back after a CALLERROR', async () => {
      const { result } = await run('ocpp1.6', 'SecurityProfile', [
        { commandId: 'c', error: 'CALLERROR NotSupported: x', callError: true },
      ]);
      expect(result).toMatchObject({ code: 'OCPP_COMMAND_FAILED' });
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: null });
    });

    // H1: it changes at the reset that follows.
    it('keeps the profile a 1.6 station uses after a restart, and sends the reset', async () => {
      const { result } = await run('ocpp1.6', 'SecurityProfile', [
        { commandId: 'c', response: { status: 'RebootRequired' } },
      ]);
      expect(result).toEqual({ status: 'pending' });
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: 1 });
      expect(actions().at(-1)).toBe('Reset');
    });

    it('keeps the profile after a CALLERROR that may come late', async () => {
      const { result } = await run('ocpp1.6', 'SecurityProfile', [
        { commandId: 'c', error: 'CALLERROR InternalError: x', callError: true },
      ]);
      expect(result).toMatchObject({ code: 'STATION_CHANGE_UNCONFIRMED' });
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: 1 });
    });

    // L7: another process may hold the station and have sent the command.
    it('keeps the profile when no process is sure that it was not sent', async () => {
      const unsure = { commandId: 'c', error: ABSENT.error, offline: true };
      const { result } = await run(
        'ocpp1.6',
        'SecurityProfile',
        Array.from({ length: 60 }, () => unsure),
      );
      expect(result).toMatchObject({ code: 'STATION_CHANGE_UNCONFIRMED' });
      expect(updates.at(-1)).toMatchObject({ pendingSecurityProfile: 1 });
    });
  });

  // L1: from the priority list on the station uses the new address at its next restart.
  it.each([
    ['SetNetworkProfile', { error: 'x', timedOut: true }, 'STATION_TIMEOUT'],
    [
      'SetVariables NetworkConfigurationPriority',
      { error: 'x', timedOut: true },
      'STATION_CHANGE_UNCONFIRMED',
    ],
    [
      'SetVariables NetworkConfigurationPriority',
      { response: { status: 'Rejected' } },
      'STATION_SECURITY_CHANGE_REJECTED',
    ],
    ['Reset', { error: 'x', timedOut: true }, 'STATION_CHANGE_UNCONFIRMED'],
  ])('says after %s %o of an address change: %s', async (name, reply, code) => {
    setStation({ ocppProtocol: 'ocpp2.1', securityProfile: 2 });
    watch({ [name]: { commandId: 'c', ...reply } });
    await expect(moveStationEndpoint('sta_1', 'wss://lc.example.com', ctx)).rejects.toMatchObject({
      code,
    });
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
      restartNeeded: false,
    });
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ stationDbId: 'sta_1' }),
      'Failed to publish station auth cache invalidation',
    );
  });
});
