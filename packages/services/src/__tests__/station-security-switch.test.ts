// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The steps of a security profile switch one by one. All of them together: the API's
// station-security-service.test.ts.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandResult } from '../ocpp-command.js';

/** DeviceDataCtrlr.ItemsPerMessage[GetVariables] as the station reported it. */
const limit = vi.hoisted(() => ({ rows: [] as { value: string | null }[] }));
const sendMock = vi.hoisted(() => vi.fn());
vi.mock('../ocpp-command.js', () => ({ sendOcppCommandAndWait: sendMock }));
vi.mock('@evtivity/database', () => ({
  db: { select: () => ({ from: () => ({ where: () => Promise.resolve(limit.rows) }) }) },
  chargingStations: {},
  stationConfigurations: {},
}));
beforeEach(() => {
  limit.rows = [];
  sendMock.mockReset();
});

import {
  answerOf,
  sendStationPassword,
  StationCommandFailedError,
  StationRefusedError,
  changeOutcome,
  networkProfile201,
  networkProfile21,
  ocpp201NetworkTarget,
  openChangeSender,
  planNetworkProfile,
  sendNetworkPriority,
  sendNetworkProfile,
} from '../station-security-switch.js';

const station = {
  id: 'sta_1',
  stationId: 'CS-1',
  ocppProtocol: 'ocpp2.1',
  securityProfile: 2,
  ocppEndpointUrl: 'wss://balancer.example.com',
};
const TLS_URL = 'wss://ocpp.example.com:8443';

/** Answers GetVariables from a list of values, everything else with `response`. */
function sender(values: Record<string, string>, response: Record<string, unknown> = {}) {
  return vi.fn(
    (
      _station: string,
      action: string,
      payload: Record<string, unknown>,
    ): Promise<CommandResult> => {
      if (action !== 'GetVariables') return Promise.resolve({ commandId: 'c', response });
      const items = payload['getVariableData'] as {
        component: { name: string; instance?: string };
        variable: { name: string };
      }[];
      return Promise.resolve({
        commandId: 'c',
        response: {
          getVariableResult: items.map((item) => {
            // Only the slots of the priority list are set up.
            const slot = item.component.instance;
            const known = slot == null || ['1', '2'].includes(slot);
            const value = known ? values[item.variable.name] : undefined;
            return {
              ...item,
              attributeStatus: value == null ? 'UnknownVariable' : 'Accepted',
              ...(value == null ? {} : { attributeValue: value }),
            };
          }),
        },
      });
    },
  );
}

describe('the new network profile', () => {
  const values = {
    NetworkConfigurationPriority: '2,1',
    OcppCsmsUrl: 'wss://balancer.example.com',
    OcppInterface: 'Wireless0',
    MessageTimeout: '45',
  };

  it('takes the lowest free slot and keeps the address a station on TLS uses', async () => {
    const plan = await networkProfile21(station, 3, undefined, { tlsUrl: TLS_URL }, sender(values));
    expect(plan).toMatchObject({
      slots: ['2', '1'],
      slot: 3,
      connectionData: {
        ocppCsmsUrl: 'wss://balancer.example.com',
        ocppInterface: 'Wireless0',
        messageTimeout: 45,
        securityProfile: 3,
      },
    });
  });

  it('takes slot 2 of a station that reports its slot 1 and knows nothing of the others', async () => {
    const reported: Record<string, string> = {
      'OCPPCommCtrlr#.NetworkConfigurationPriority': '1',
      'NetworkConfiguration#1.OcppCsmsUrl': 'ws://ocpp.example.com',
    };
    const send = vi.fn((_s: string, _a: string, payload: Record<string, unknown>) =>
      Promise.resolve({
        commandId: 'c',
        response: {
          getVariableResult: (
            payload['getVariableData'] as {
              component: { name: string; instance?: string };
              variable: { name: string };
            }[]
          ).map((item) => {
            const { name, instance = '' } = item.component;
            const value = reported[`${name}#${instance}.${item.variable.name}`];
            return value == null
              ? { ...item, attributeStatus: 'UnknownVariable' }
              : { ...item, attributeStatus: 'Accepted', attributeValue: value };
          }),
        },
      }),
    );
    const plain = { ...station, securityProfile: 1 };
    const plan = await networkProfile21(plain, 2, undefined, { tlsUrl: TLS_URL }, send);
    expect(plan).toMatchObject({ slots: ['1'], slot: 2, connectionData: { ocppCsmsUrl: TLS_URL } });
  });

  it('never takes a slot that holds the entry of somebody else outside the priority list', async () => {
    const slots: Record<string, string> = {
      '1': 'wss://balancer.example.com',
      '2': 'wss://other-operator.example',
      // An earlier try to the same address: used again.
      '3': 'wss://balancer.example.com',
    };
    const send = vi.fn((_s: string, _a: string, payload: Record<string, unknown>) => {
      const items = payload['getVariableData'] as {
        component: { name: string; instance?: string };
        variable: { name: string };
      }[];
      const valueOf = (item: (typeof items)[number]): string | undefined => {
        if (item.variable.name === 'NetworkConfigurationPriority') return '1';
        if (item.variable.name === 'OcppCsmsUrl') return slots[item.component.instance ?? ''];
        return undefined;
      };
      return Promise.resolve({
        commandId: 'c',
        response: {
          getVariableResult: items.map((item) => {
            const value = valueOf(item);
            return value == null
              ? { ...item, attributeStatus: 'UnknownComponent' }
              : { ...item, attributeStatus: 'Accepted', attributeValue: value };
          }),
        },
      });
    });
    const plan = () => networkProfile21(station, 3, undefined, { tlsUrl: TLS_URL }, send);
    expect((await plan()).slot).toBe(3);
    slots['3'] = 'wss://third.example';
    expect((await plan()).slot).toBe(4);
    for (const slot of ['4', '5', '6']) slots[slot] = 'wss://more.example';
    await expect(plan()).rejects.toThrow('no free network configuration slot');
  });

  // B06.FR.05; a station that named no limit gets 3 at most.
  it.each([
    [null, 3],
    ['50', 50],
    ['2', 2],
    ['1', 1],
  ])('asks for no more variables in one message than the station takes: %s', async (value, max) => {
    limit.rows = value == null ? [] : [{ value }];
    const send = sender(values);
    await expect(
      networkProfile21(station, 3, undefined, { tlsUrl: TLS_URL }, send),
    ).resolves.toMatchObject({ slot: 3 });
    const sizes = send.mock.calls
      .filter((c) => c[1] === 'GetVariables')
      .map((c) => (c[2]['getVariableData'] as unknown[]).length);
    expect(Math.max(...sizes)).toBe(Math.min(max, 5));
  });

  it.each(['ocpp2.1', 'ocpp2.0.1'])(
    'names the TLS address of the CSMS when something before it ends the encryption (%s)',
    async (ocppProtocol) => {
      const options = {
        tlsUrl: TLS_URL,
        ocppInterface: 'Wired0' as const,
        otherAddress: true,
      };
      const of = { ...station, ocppProtocol };
      const plan =
        ocppProtocol === 'ocpp2.1'
          ? await networkProfile21(of, 3, undefined, options, sender(values))
          : await networkProfile201(of, 3, ocpp201NetworkTarget(of, 3, options), sender(values));
      expect(plan.connectionData['ocppCsmsUrl']).toBe(TLS_URL);
    },
  );
});

describe('what the station answered', () => {
  const plan = planNetworkProfile(['1'], { securityProfile: 3 });

  it('tells a refusal from a missing answer', async () => {
    await expect(
      sendNetworkProfile(station, plan, sender({}, { status: 'Rejected' })),
    ).rejects.toBeInstanceOf(StationRefusedError);
    const silent = () => Promise.resolve({ commandId: 'c', error: 'No response', timedOut: true });
    const failure = await sendNetworkProfile(station, plan, silent).catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(StationCommandFailedError);
    expect((failure as StationCommandFailedError).result.timedOut).toBe(true);
    expect(failure).toMatchObject({ statusCode: 504, code: 'STATION_TIMEOUT' });
    const refused = () => Promise.resolve({ commandId: 'c', error: 'InternalError' });
    await expect(sendNetworkProfile(station, plan, refused)).rejects.toMatchObject({
      statusCode: 502,
      code: 'OCPP_COMMAND_FAILED',
    });
  });

  it('accepts a priority list that applies after a reboot', async () => {
    const send = sender({}, { setVariableResult: [{ attributeStatus: 'RebootRequired' }] });
    await sendNetworkPriority(station, ['2', '1'], 3, send);
    expect(send.mock.calls[0]?.[2]).toMatchObject({
      setVariableData: [{ attributeValue: '2,1' }],
    });
  });
});

const ANSWERED: CommandResult = { commandId: 'c', response: { status: 'Accepted' } };
const REFUSAL: CommandResult = { commandId: 'c', response: { status: 'Rejected' } };
const CALLERROR: CommandResult = {
  commandId: 'c',
  error: 'CALLERROR NotSupported: x',
  callError: true,
};
const FAILED: CommandResult = {
  commandId: 'c',
  error: 'CALLERROR InternalError: x',
  callError: true,
};
const NOT_SENT: CommandResult = { commandId: 'c', error: 'x', offline: true, notSent: true };
const QUEUE_TIMEOUT: CommandResult = { commandId: 'c', error: 'x', notSent: true };
const MISMATCH: CommandResult = {
  commandId: 'c',
  error: 'x',
  code: 'OCPP_VERSION_MISMATCH',
  notSent: true,
};
const UNSURE: CommandResult = { commandId: 'c', error: 'x', offline: true };
const LOST: CommandResult = { commandId: 'c', error: 'x', replyLost: true };
const SILENT: CommandResult = { commandId: 'c', error: 'x', timedOut: true };

describe('the outcome of a command', () => {
  it.each([
    ['an answer', ANSWERED, 'accepted'],
    ['a CALLERROR', CALLERROR, 'refused'],
    ['a CALLERROR that may come after the value was stored', FAILED, 'unknown'],
    ['a station that is certainly offline', NOT_SENT, 'never_sent'],
    ['a full queue', QUEUE_TIMEOUT, 'never_sent'],
    ['a command its version does not have', MISMATCH, 'never_sent'],
    ['offline in one process only', UNSURE, 'unknown'],
    ['a lost or invalid reply', LOST, 'unknown'],
    ['silence', SILENT, 'unknown'],
    ['a failed publish', { commandId: 'c', error: 'redis down' }, 'unknown'],
  ] as const)('%s', (_name, result, outcome) => {
    expect(changeOutcome(result)).toBe(outcome);
  });
});

// Every answer a station can give.
describe('what a status means', () => {
  it.each([
    ['Accepted', 'accepted'],
    ['RebootRequired', 'after_restart'],
    ['Rejected', 'refused'],
    ['NotSupported', 'refused'],
    ['UnknownComponent', 'refused'],
    ['UnknownVariable', 'refused'],
    ['NotSupportedAttributeType', 'refused'],
    ['Failed', 'refused'],
    ['Anything', 'unknown'],
    [undefined, 'unknown'],
  ] as const)('%s: %s', (status, meaning) => {
    expect(answerOf(status)).toBe(meaning);
  });

  it.each([
    ['NotImplemented', 'refused'],
    ['NotSupported', 'refused'],
    ['SecurityError', 'refused'],
    ['ProtocolError', 'refused'],
    ['FormatViolation', 'refused'],
    ['FormationViolation', 'refused'],
    ['MessageTypeNotSupported', 'refused'],
    ['RpcFrameworkError', 'refused'],
    ['PropertyConstraintViolation', 'refused'],
    ['OccurrenceConstraintViolation', 'refused'],
    ['OccurenceConstraintViolation', 'refused'],
    ['TypeConstraintViolation', 'refused'],
    ['InternalError', 'unknown'],
    ['GenericError', 'unknown'],
    ['VendorError', 'unknown'],
  ] as const)('CALLERROR %s: %s', (code, outcome) => {
    expect(changeOutcome({ commandId: 'c', error: `CALLERROR ${code}: x`, callError: true })).toBe(
      outcome,
    );
  });

  it.each(['Rejected', 'RebootRequired', 'Accepted', 'x'])('of a password: %s', async (status) => {
    const reply = { setVariableResult: [{ attributeStatus: status }] };
    const sent = sendStationPassword(station, 'pw', sender({}, reply));
    if (status === 'Accepted') expect(await sent).toBe('accepted');
    else if (status === 'RebootRequired') expect(await sent).toBe('after_restart');
    else if (status === 'Rejected') await expect(sent).rejects.toBeInstanceOf(StationRefusedError);
    else await expect(sent).rejects.toBeInstanceOf(StationCommandFailedError);
  });
});

describe('the sender of one change', () => {
  /** Sends one command with these answers, the last one for ever; the clock is the test's. */
  async function run(
    action: string,
    answers: CommandResult[],
    resetNeeded?: () => Promise<boolean>,
  ) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      let i = 0;
      sendMock.mockImplementation(() =>
        Promise.resolve(answers[Math.min(i++, answers.length - 1)] ?? ANSWERED),
      );
      const start = Date.now();
      const sender = openChangeSender({
        deadline: start + 50_000,
        ...(resetNeeded != null ? { resetNeeded } : {}),
      });
      let ended = 0;
      const sent = sender.send('CS-1', action, {}).finally(() => {
        ended = Date.now() - start;
      });
      await vi.advanceTimersByTimeAsync(60_000);
      const result = await sent;
      const outcome =
        result.error != null
          ? sender.outcome(new StationCommandFailedError(action, result))
          : result.response?.['status'] === 'Rejected'
            ? sender.outcome(new StationRefusedError(action, 'Rejected'))
            : 'accepted';
      return { result, outcome, tries: sendMock.mock.calls.length, ended };
    } finally {
      vi.useRealTimers();
    }
  }

  it.each([
    ['SetVariables', 'answers', [ANSWERED], 'accepted', 1],
    ['SetVariables', 'refuses', [REFUSAL], 'refused', 1],
    ['SetVariables', 'refuses with a CALLERROR', [CALLERROR], 'refused', 1],
    ['SetVariables', 'fails halfway', [FAILED], 'unknown', 1],
    ['SetVariables', 'has no such command', [MISMATCH], 'never_sent', 1],
    ['SetVariables', 'is silent', [SILENT], 'unknown', 1],
    ['SetVariables', 'comes back', [NOT_SENT, QUEUE_TIMEOUT, ANSWERED], 'accepted', 3],
    ['SetVariables', 'loses each reply', [LOST], 'unknown', 3],
    // The first try may have arrived, so neither the no nor the missing connection is certain.
    ['SetVariables', 'refuses after a lost reply', [LOST, REFUSAL], 'unknown', 2],
    ['SetVariables', 'refuses after an uncertain try', [UNSURE, REFUSAL], 'unknown', 2],
    ['Reset', 'loses the reply of the reset', [LOST], 'accepted', 1],
    ['Reset', 'comes back for the reset', [NOT_SENT, ANSWERED], 'accepted', 2],
    ['Reset', 'is silent after the reset', [SILENT], 'unknown', 1],
  ] as const)('%s: the station %s', async (action, _what, answers, outcome, tries) => {
    const run1 = await run(action, [...answers]);
    expect(run1.outcome).toBe(outcome);
    expect(run1.tries).toBe(tries);
  });

  it.each([
    [NOT_SENT, 'never_sent'],
    [UNSURE, 'unknown'],
  ] as const)('ends at the deadline when the station stays away (%o)', async (answer, outcome) => {
    const { result, outcome: found, ended } = await run('SetVariables', [answer]);
    expect(result.timedOut).toBe(true);
    expect(found).toBe(outcome);
    expect(ended).toBe(50_000);
  });

  it('sends no second reset to a station that needs none', async () => {
    const needed = vi.fn(() => Promise.resolve(false));
    expect(await run('Reset', [NOT_SENT], needed)).toMatchObject({
      outcome: 'accepted',
      tries: 1,
    });
  });

  it('sends nothing after its deadline', async () => {
    const sender = openChangeSender({ deadline: Date.now() - 1 });
    const result = await sender.send('CS-1', 'SetVariables', {});
    expect(sendMock).not.toHaveBeenCalled();
    expect(sender.outcome(new StationCommandFailedError('x', result))).toBe('never_sent');
  });

  it('judges each command on its own', async () => {
    const sender = openChangeSender({ deadline: Date.now() + 50_000 });
    sendMock.mockResolvedValueOnce(SILENT).mockResolvedValueOnce(REFUSAL);
    await sender.send('CS-1', 'SetVariables', {});
    await sender.send('CS-1', 'SetVariables', {});
    expect(sender.outcome(new StationRefusedError('x', 'Rejected'))).toBe('refused');
  });
});
