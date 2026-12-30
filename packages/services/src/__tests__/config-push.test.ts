// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  send: vi.fn(),
  /** Whether a station's row is still this sender's, asked before each command and at the result. */
  held: vi.fn((_set: Record<string, unknown>): boolean => true),
  updates: [] as { table: string; set: Record<string, unknown> }[],
  failPushUpdateOnce: false,
}));

vi.mock('../ocpp-command.js', () => ({ sendOcppCommandAndWait: h.send }));
vi.mock('@evtivity/database', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { getTableName } = await import('drizzle-orm');
  return {
    ...actual,
    db: {
      update: (table: Parameters<typeof getTableName>[0]) => ({
        set: (set: Record<string, unknown>) => {
          const name = getTableName(table);
          h.updates.push({ table: name, set });
          return {
            where: () => {
              if (name === 'config_template_pushes') {
                if (!h.failPushUpdateOnce) return Promise.resolve();
                h.failPushUpdateOnce = false;
                return Promise.reject(new Error('push update failed'));
              }
              return {
                returning: () => Promise.resolve().then(() => (h.held(set) ? [{ id: 1 }] : [])),
              };
            },
          };
        },
      }),
    },
  };
});

import { addPushStations, processConfigPush, pushableTemplateVariables } from '../config-push.js';

const sendOcppCommandAndWaitMock = h.send;
const updateCalls = h.updates;
type UpdateCall = (typeof h.updates)[number];
const STATION = { rowId: 1, id: 'sta_1', stationId: 'CS-1' };

beforeEach(() => {
  h.send.mockReset();
  h.held.mockReset().mockReturnValue(true);
  h.updates.length = 0;
  h.failPushUpdateOnce = false;
});

const variables = [{ component: 'AuthCtrlr', variable: 'Enabled', value: 'false' }];

function findStationUpdate(): UpdateCall | undefined {
  return updateCalls.find(
    (c) => c.table === 'config_template_push_stations' && c.set['status'] !== undefined,
  );
}
function findPushUpdate(): UpdateCall | undefined {
  return updateCalls.find((c) => c.table === 'config_template_pushes');
}

/** An answer that takes the variable of `variables`. */
const TAKEN = {
  attributeStatus: 'Accepted',
  component: { name: 'AuthCtrlr' },
  variable: { name: 'Enabled' },
};

describe('processConfigPush (OCPP 2.1)', () => {
  it('marks a station accepted on a successful bulk SetVariables and triggers GetBaseReport', async () => {
    sendOcppCommandAndWaitMock
      .mockResolvedValueOnce({
        response: { setVariableResult: [TAKEN] },
      })
      .mockResolvedValueOnce({ response: {} }); // GetBaseReport refresh

    await processConfigPush('ctp_1', [STATION], variables, '2.1');

    const stationUpdate = findStationUpdate();
    expect(stationUpdate?.set['status']).toBe('accepted');

    // SetVariables sent in bulk form.
    const firstCall = sendOcppCommandAndWaitMock.mock.calls[0];
    expect(firstCall?.[1]).toBe('SetVariables');
    expect(firstCall?.[2]).toEqual({
      setVariableData: [
        {
          component: { name: 'AuthCtrlr' },
          variable: { name: 'Enabled' },
          attributeValue: 'false',
        },
      ],
    });
    // Refresh command sent.
    expect(sendOcppCommandAndWaitMock.mock.calls[1]?.[1]).toBe('GetBaseReport');
    expect(findPushUpdate()?.set['status']).toBe('completed');
  });

  it('marks a station failed when the command returns an error', async () => {
    sendOcppCommandAndWaitMock.mockResolvedValueOnce({ error: 'No response within 35s' });

    await processConfigPush('ctp_1', [STATION], variables, '2.1');

    const stationUpdate = findStationUpdate();
    expect(stationUpdate?.set['status']).toBe('failed');
    expect(stationUpdate?.set['errorInfo']).toBe('No response within 35s');
  });

  it('marks a station rejected when a variable is not Accepted', async () => {
    sendOcppCommandAndWaitMock.mockResolvedValueOnce({
      response: {
        setVariableResult: [
          {
            attributeStatus: 'Rejected',
            component: { name: 'AuthCtrlr' },
            variable: { name: 'Enabled' },
          },
        ],
      },
    });

    await processConfigPush('ctp_1', [STATION], variables, '2.1');

    const stationUpdate = findStationUpdate();
    expect(stationUpdate?.set['status']).toBe('rejected');
    expect(stationUpdate?.set['errorInfo']).toBe('AuthCtrlr.Enabled: Rejected');
  });

  it('sends a variable instance and names it in the rejection detail', async () => {
    sendOcppCommandAndWaitMock.mockResolvedValueOnce({
      response: {
        setVariableResult: [
          {
            attributeStatus: 'Rejected',
            component: { name: 'OCPPCommCtrlr' },
            variable: { name: 'MessageTimeout', instance: 'Default' },
          },
        ],
      },
    });
    await processConfigPush(
      'ctp_1',
      [STATION],
      [
        {
          component: 'OCPPCommCtrlr',
          variable: 'MessageTimeout',
          variableInstance: 'Default',
          value: '60',
        },
        {
          component: 'OCPPCommCtrlr',
          variable: 'QueueAllMessages',
          variableInstance: null,
          value: 'true',
        },
      ],
      '2.1',
    );
    expect(sendOcppCommandAndWaitMock.mock.calls[0]?.[2]).toEqual({
      setVariableData: [
        {
          component: { name: 'OCPPCommCtrlr' },
          variable: { name: 'MessageTimeout', instance: 'Default' },
          attributeValue: '60',
        },
        {
          component: { name: 'OCPPCommCtrlr' },
          variable: { name: 'QueueAllMessages' },
          attributeValue: 'true',
        },
      ],
    });
    expect(findStationUpdate()?.set['errorInfo']).toBe(
      'OCPPCommCtrlr.MessageTimeout[Default]: Rejected; OCPPCommCtrlr.QueueAllMessages: Unknown',
    );
  });

  it.each([
    ['without results', {}],
    ['that is empty', null],
    ['about another variable', { setVariableResult: [{ ...TAKEN, variable: { name: 'Other' } }] }],
  ])('counts a variable as refused after an answer %s', async (_what, response) => {
    sendOcppCommandAndWaitMock.mockResolvedValueOnce({ response });
    await processConfigPush('ctp_1', [STATION], variables, '2.1');
    expect(findStationUpdate()?.set['status']).toBe('rejected');
    expect(findStationUpdate()?.set['errorInfo']).toBe('AuthCtrlr.Enabled: Unknown');
  });

  it('knows a variable again in another spelling', async () => {
    sendOcppCommandAndWaitMock.mockResolvedValue({
      response: { setVariableResult: [{ ...TAKEN, component: { name: 'authctrlr' } }] },
    });
    await processConfigPush('ctp_1', [STATION], variables, '2.1');
    expect(findStationUpdate()?.set['status']).toBe('accepted');
  });

  it('renders empty component/variable names in the rejection detail when missing', async () => {
    sendOcppCommandAndWaitMock.mockResolvedValueOnce({
      response: { setVariableResult: [{ attributeStatus: 'Rejected' }] },
    });
    await processConfigPush('ctp_1', [STATION], variables, '2.1');
    expect(findStationUpdate()?.set['status']).toBe('rejected');
    expect(findStationUpdate()?.set['errorInfo']).toBe('.: Rejected; AuthCtrlr.Enabled: Unknown');
  });

  it('falls back to Unknown when a rejected 2.1 item omits attributeStatus', async () => {
    sendOcppCommandAndWaitMock.mockResolvedValueOnce({
      response: {
        setVariableResult: [{ component: { name: 'C' }, variable: { name: 'V' } }],
      },
    });
    await processConfigPush('ctp_1', [STATION], variables, '2.1');
    expect(findStationUpdate()?.set['errorInfo']).toBe('C.V: Unknown; AuthCtrlr.Enabled: Unknown');
  });

  it('still marks accepted when the post-push GetBaseReport refresh throws', async () => {
    sendOcppCommandAndWaitMock
      .mockResolvedValueOnce({ response: { setVariableResult: [TAKEN] } })
      .mockRejectedValueOnce(new Error('refresh failed'));

    await processConfigPush('ctp_1', [STATION], variables, '2.1');

    expect(findStationUpdate()?.set['status']).toBe('accepted');
    expect(findPushUpdate()?.set['status']).toBe('completed');
  });

  it('marks a station failed when sendOcppCommandAndWait throws', async () => {
    sendOcppCommandAndWaitMock.mockRejectedValueOnce(new Error('boom'));

    await processConfigPush('ctp_1', [STATION], variables, '2.1');

    const stationUpdate = findStationUpdate();
    expect(stationUpdate?.set['status']).toBe('failed');
    expect(stationUpdate?.set['errorInfo']).toBe('Internal error');
  });
});

describe('processConfigPush (OCPP 1.6)', () => {
  it('marks accepted when each per-variable SetVariables is Accepted and triggers GetConfiguration', async () => {
    sendOcppCommandAndWaitMock
      .mockResolvedValueOnce({ response: { status: 'Accepted' } }) // SetVariables
      .mockResolvedValueOnce({ response: {} }); // GetConfiguration refresh

    await processConfigPush('ctp_1', [STATION], variables, '1.6');

    expect(findStationUpdate()?.set['status']).toBe('accepted');
    // No version: the OCPP server translates SetVariables to ChangeConfiguration
    // for 1.6. With a version the 2.1 action reached the station unchanged.
    expect(sendOcppCommandAndWaitMock.mock.calls[0]?.[1]).toBe('SetVariables');
    expect(sendOcppCommandAndWaitMock.mock.calls[0]?.[3]).toBeUndefined();
    expect(sendOcppCommandAndWaitMock.mock.calls[1]?.[1]).toBe('GetConfiguration');
  });

  it('marks rejected and joins per-variable errors when a 1.6 variable is not Accepted', async () => {
    sendOcppCommandAndWaitMock.mockResolvedValueOnce({ response: { status: 'Rejected' } });

    await processConfigPush(
      'ctp_1',
      [STATION],
      [{ component: 'C', variable: 'Enabled', value: 'x' }],
      '1.6',
    );

    const stationUpdate = findStationUpdate();
    expect(stationUpdate?.set['status']).toBe('rejected');
    expect(stationUpdate?.set['errorInfo']).toBe('Enabled: Rejected');
  });

  it('collects the command error string for a 1.6 variable', async () => {
    sendOcppCommandAndWaitMock.mockResolvedValueOnce({ error: 'timeout' });

    await processConfigPush(
      'ctp_1',
      [STATION],
      [{ component: 'C', variable: 'Enabled', value: 'x' }],
      '1.6',
    );

    expect(findStationUpdate()?.set['errorInfo']).toBe('Enabled: timeout');
  });

  it('reads the 2.1-style setVariableResult status on a 1.6 push when present', async () => {
    sendOcppCommandAndWaitMock
      .mockResolvedValueOnce({ response: { setVariableResult: [TAKEN] } })
      .mockResolvedValueOnce({ response: {} });

    await processConfigPush('ctp_1', [STATION], variables, '1.6');

    expect(findStationUpdate()?.set['status']).toBe('accepted');
  });

  it('still marks accepted when the GetConfiguration refresh throws', async () => {
    sendOcppCommandAndWaitMock
      .mockResolvedValueOnce({ response: { status: 'Accepted' } })
      .mockRejectedValueOnce(new Error('refresh failed'));

    await processConfigPush('ctp_1', [STATION], variables, '1.6');

    expect(findStationUpdate()?.set['status']).toBe('accepted');
  });

  it.each([{}, null])(
    'reports Unknown when a 1.6 response names no status (%#)',
    async (response) => {
      sendOcppCommandAndWaitMock.mockResolvedValueOnce({ response });

      await processConfigPush(
        'ctp_1',
        [STATION],
        [{ component: 'C', variable: 'Enabled', value: 'x' }],
        '1.6',
      );

      expect(findStationUpdate()?.set['errorInfo']).toBe('Enabled: Unknown');
    },
  );
});

describe('processConfigPush batching', () => {
  it('processes more than the concurrency limit across multiple batches', async () => {
    sendOcppCommandAndWaitMock.mockResolvedValue({
      response: { setVariableResult: [TAKEN] },
    });
    const stations = Array.from({ length: 12 }, (_, i) => ({
      rowId: i,
      id: `sta_${String(i)}`,
      stationId: `CS-${String(i)}`,
    }));

    await processConfigPush('ctp_1', stations, variables, '2.1');

    const acceptedWrites = updateCalls.filter(
      (c) => c.table === 'config_template_push_stations' && c.set['status'] === 'accepted',
    );
    expect(acceptedWrites.length).toBe(12);
    expect(findPushUpdate()?.set['status']).toBe('completed');
  });

  it('retries the completed-mark via the outer catch when the first push update throws', async () => {
    sendOcppCommandAndWaitMock.mockResolvedValue({
      response: { setVariableResult: [TAKEN] },
    });
    h.failPushUpdateOnce = true;

    await expect(processConfigPush('ctp_1', [STATION], variables, '2.1')).resolves.toMatchObject([
      { status: 'accepted' },
    ]);

    // Two completed-mark attempts: the failing one and the retry in the catch.
    const pushWrites = updateCalls.filter(
      (c) => c.table === 'config_template_pushes' && c.set['status'] === 'completed',
    );
    expect(pushWrites.length).toBe(2);
  });
});

describe('processConfigPush outcomes', () => {
  // Refused is final for a Free Vend switch, no answer is tried again at the next connection.
  it.each([
    ['1.6', { error: 'Timeout', timedOut: true }, 'failed'],
    ['1.6', { error: 'Station offline, command not queued', offline: true }, 'failed'],
    ['1.6', { error: 'CALLERROR NotSupported: no', callError: true }, 'rejected'],
    ['1.6', { error: 'CALLERROR SecurityError: not booted', callError: true }, 'failed'],
    ['2.1', { error: 'Connection closed', replyLost: true }, 'failed'],
    ['2.1', { error: 'Internal error sending command' }, 'failed'],
    ['2.1', { error: 'CALLERROR NotSupported: no', callError: true }, 'rejected'],
    ['2.1', { error: 'CALLERROR SecurityError: not booted', callError: true }, 'failed'],
    ['2.1', { error: 'not in 2.0.1', code: 'OCPP_VERSION_MISMATCH' }, 'rejected'],
  ])('%s: %o is %s and reads nothing again', async (version, result, status) => {
    h.send.mockResolvedValue(result);
    await processConfigPush('ctp_1', [STATION], variables, version);
    expect(findStationUpdate()?.set['status']).toBe(status);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('counts a 1.6 station that answered only a part as not answered', async () => {
    h.send
      .mockResolvedValueOnce({ response: { status: 'Rejected' } })
      .mockResolvedValueOnce({ error: 'Timeout', timedOut: true });
    await processConfigPush('ctp_1', [STATION], [...variables, ...variables], '1.6');
    expect(findStationUpdate()?.set['status']).toBe('failed');
  });

  it('passes noQueue and the client to every command, and never the site', async () => {
    const pubsub = { publish: vi.fn(), subscribe: vi.fn(), close: vi.fn() };
    h.send.mockResolvedValue({
      response: { setVariableResult: [TAKEN] },
    });
    await processConfigPush('ctp_1', [STATION], variables, '2.1', {
      siteId: 'sit_1',
      noQueue: true,
      pubsub,
    });
    expect(h.send.mock.calls.map((c) => [c[1], c[4]])).toEqual([
      ['SetVariables', { noQueue: true, pubsub }],
      ['GetBaseReport', { noQueue: true, pubsub }],
    ]);
  });
});

describe('processConfigPush: RebootRequired', () => {
  it.each(['1.6', '2.1'])('%s: is taken, and the configuration is read again', async (version) => {
    h.send.mockResolvedValue({
      response: {
        status: 'RebootRequired',
        setVariableResult: [{ ...TAKEN, attributeStatus: 'RebootRequired' }],
      },
    });
    await processConfigPush('ctp_1', [STATION], variables, version);
    expect(findStationUpdate()?.set['status']).toBe('accepted');
    expect(h.send.mock.calls.at(-1)?.[1]).toBe(
      version === '1.6' ? 'GetConfiguration' : 'GetBaseReport',
    );
  });
});

describe('processConfigPush: storing an answer fails', () => {
  it('goes on with the other stations, also of the later batches', async () => {
    h.send.mockResolvedValue({
      response: { setVariableResult: [TAKEN] },
    });
    let failures = 0;
    h.held.mockImplementation((set) => {
      if (set['status'] === 'accepted' && failures++ === 0) throw new Error('db down');
      return true;
    });
    const stations = Array.from({ length: 25 }, (_, i) => ({
      rowId: i,
      id: `sta_${String(i)}`,
      stationId: `CS-${String(i)}`,
    }));
    await processConfigPush('ctp_1', stations, variables, '2.1');
    const sent = h.send.mock.calls
      .filter((c) => c[1] === 'SetVariables')
      .map((c) => c[0] as string);
    expect(new Set(sent).size).toBe(25);
    expect(findPushUpdate()?.set['status']).toBe('completed');
  });
});

describe('processConfigPush: the row is the claim of its sender', () => {
  it('sends nothing for a row that is no longer pending', async () => {
    h.held.mockReturnValue(false);
    await processConfigPush('ctp_1', [STATION], variables, '2.1');
    await processConfigPush('ctp_1', [STATION], variables, '1.6');
    expect(h.send).not.toHaveBeenCalled();
  });

  it('stops a 1.6 push between two variables', async () => {
    h.held.mockReturnValueOnce(true).mockReturnValue(false);
    h.send.mockResolvedValue({ response: { status: 'Accepted' } });
    await processConfigPush('ctp_1', [STATION], [...variables, ...variables], '1.6');
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('does not read the configuration again when the row was replaced meanwhile', async () => {
    h.held.mockImplementation((set) => set['status'] === undefined);
    h.send.mockResolvedValue({
      response: { setVariableResult: [TAKEN] },
    });
    await processConfigPush('ctp_1', [STATION], variables, '2.1');
    expect(h.send.mock.calls.map((c) => c[1])).toEqual(['SetVariables']);
  });
});

describe('push helpers', () => {
  it('writes one pending row per station and names each station', async () => {
    const values = vi.fn((_rows: unknown) => ({
      returning: () => Promise.resolve([{ rowId: 7, id: 'sta_1' }]),
    }));
    const tx = { insert: () => ({ values }) } as unknown as Parameters<typeof addPushStations>[0];
    expect(await addPushStations(tx, 'ctp_1', [{ id: 'sta_1', stationId: 'CS-1' }])).toEqual([
      { rowId: 7, id: 'sta_1', stationId: 'CS-1' },
    ]);
    expect(values.mock.calls[0]?.[0]).toMatchObject([
      { pushId: 'ctp_1', stationId: 'sta_1', status: 'pending' },
    ]);
    expect(await addPushStations(tx, 'ctp_1', [])).toEqual([]);
    expect(values).toHaveBeenCalledTimes(1);
  });

  it('leaves out the values the data plan owns', () => {
    const template = {
      id: 'ctm_1',
      ocppVersion: '1.6',
      variables: [
        { component: 'HeartbeatInterval', variable: 'HeartbeatInterval', value: '60' },
        { component: 'FreeMode', variable: 'FreeMode', value: 'true' },
      ],
    };
    expect(pushableTemplateVariables(template)).toEqual([template.variables[1]]);
  });
});
