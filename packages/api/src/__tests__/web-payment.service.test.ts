// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { encryptString, totpV1 } from '@evtivity/lib';

const { KEY } = vi.hoisted(() => ({ KEY: 'test-settings-encryption-key-32ch' }));

vi.mock('../lib/config.js', () => ({
  config: { SETTINGS_ENCRYPTION_KEY: KEY, PORTAL_URL: 'https://portal.example.com/' },
}));

// Every awaited query chain resolves to the next queued result.
let dbResults: unknown[][] = [];
let dbCallIndex = 0;
const insertValues = vi.fn();
const onConflict = vi.fn();
function makeChain(): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  for (const m of ['from', 'where', 'innerJoin', 'returning']) {
    chain[m] = vi.fn(() => chain);
  }
  chain['values'] = vi.fn((v: unknown) => {
    insertValues(v);
    return chain;
  });
  chain['onConflictDoUpdate'] = vi.fn((v: unknown) => {
    onConflict(v);
    return chain;
  });
  let awaited = false;
  chain['then'] = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
    if (!awaited) {
      awaited = true;
      const r = dbResults[dbCallIndex] ?? [];
      dbCallIndex++;
      return Promise.resolve(r).then(resolve, reject);
    }
    return Promise.resolve([]).then(resolve, reject);
  };
  return chain;
}

const writeAudit = vi.fn();
const webSettings = vi.hoisted(() => ({
  value: {
    holdEnabled: false,
    holdSeconds: 600,
    qrValiditySeconds: 60,
    qrLength: 8,
    qrCodeQuality: null as string | null,
  },
}));
vi.mock('@evtivity/database', () => ({
  getWebPaymentSettings: () => Promise.resolve({ ...webSettings.value }),
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
  },
  chargingStations: {},
  evses: {},
  stationAuditLog: {},
  stationConfigurations: {},
  stationWebPaymentConfigs: {},
  writeAudit: (...args: unknown[]) => {
    writeAudit(...args);
    return Promise.resolve();
  },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  gte: vi.fn(),
  inArray: vi.fn(),
  isNull: vi.fn(),
}));
vi.mock('../lib/public-station.js', () => ({ qrCheckableStation: () => 'QR_CHECKABLE_STATION' }));

const resetHolds = vi.fn(() => Promise.resolve());
vi.mock('../services/web-payment-hold.service.js', () => ({
  resetWebPaymentHoldCodes: (...args: unknown[]) => resetHolds(...(args as [])),
}));

// The claim itself is tested against the database (61-web-payments).
const changes = vi.hoisted(() => ({
  claimChange: vi.fn(),
  finishChange: vi.fn(() => Promise.resolve()),
  renewClaim: vi.fn(() => Promise.resolve()),
  readChanges: vi.fn(() => Promise.resolve(new Map<string, { unconfirmed: boolean }>())),
  lost: false,
}));
vi.mock('../services/web-payment-change.service.js', async () => {
  const { db } = await import('@evtivity/database');
  const { AppError } = await import('@evtivity/lib');
  const inProgress = () => new AppError('Another change', 409, 'STATION_CHANGE_IN_PROGRESS');
  return {
    ...changes,
    changeInProgress: inProgress,
    withHeldClaim: (_claim: unknown, write: (tx: unknown) => Promise<unknown>) =>
      changes.lost ? Promise.reject(inProgress()) : write(db),
  };
});

const sendOcppCommandAndWait = vi.fn();
vi.mock('@evtivity/services/ocpp-command', () => ({
  sendOcppCommandAndWait: (...args: unknown[]) => sendOcppCommandAndWait(...args),
}));

import {
  enableWebPayments,
  changeFailureReason,
  disableWebPayments,
  validateQrCodeUrl,
  qrUrlTemplate,
  getWebPaymentConfig,
  checkWebPaymentSupport,
  checkQrCodeUrl,
} from '../services/web-payment.service.js';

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
const STATION = { id: 'sta_1', stationId: 'CS-1', ocppProtocol: 'ocpp2.1', isOnline: true };

function accepted(names: string[]) {
  return {
    commandId: 'c',
    response: {
      setVariableResult: names.map((name) => ({
        attributeStatus: 'Accepted',
        component: { name: 'WebPaymentsCtrlr' },
        variable: { name },
      })),
    },
  };
}

const ALL_VARIABLES = [
  'URLTemplate',
  'TOTPVersion',
  'ValidityTime',
  'Length',
  'SharedSecret',
  'Enabled',
];

const DEFAULTS_VIEW = { validitySeconds: 60, totpLength: 8, qrCodeQuality: null };

beforeEach(() => {
  vi.clearAllMocks();
  changes.lost = false;
  changes.claimChange.mockResolvedValue({ stationDbId: 'sta_1', token: 'own' });
  dbResults = [];
  dbCallIndex = 0;
  webSettings.value = {
    holdEnabled: false,
    holdSeconds: 600,
    qrValiditySeconds: 60,
    qrLength: 8,
    qrCodeQuality: null,
  };
});

describe('enableWebPayments', () => {
  it('sets WebPaymentsCtrlr on the station and stores the encrypted secret once accepted', async () => {
    sendOcppCommandAndWait.mockResolvedValue(accepted(ALL_VARIABLES));
    dbResults = [
      [STATION], // loadStation
      [], // stored support (none reported)
      [], // no earlier configuration
      [], // upsert
      [STATION], // getWebPaymentConfig: loadStation
      [
        {
          validitySeconds: 30,
          totpLength: 8,
          totpVersion: 'v1',
          urlTemplate: await qrUrlTemplate(),
          qrCodeQuality: null,
        },
      ],
    ];

    const view = await enableWebPayments('sta_1', { validitySeconds: 30, totpLength: 8 }, ctx);

    expect(view).toEqual({
      enabled: true,
      unconfirmed: false,
      validitySeconds: 30,
      totpLength: 8,
      totpVersion: 'v1',
      urlTemplate: 'https://portal.example.com/qr/{chargingstationid}/{evse}/{totp}/{version}',
      currentUrlTemplate:
        'https://portal.example.com/qr/{chargingstationid}/{evse}/{totp}/{version}',
      portalUrlLoopback: false,
      qrCodeQuality: null,
      defaults: DEFAULTS_VIEW,
      qrCodeQualityStatus: 'not_sent',
    });
    const payload = sendOcppCommandAndWait.mock.calls[0]?.[2] as {
      setVariableData: { variable: { name: string }; attributeValue: string }[];
    };
    const values = Object.fromEntries(
      payload.setVariableData.map((d) => [d.variable.name, d.attributeValue]),
    );
    expect(values).toMatchObject({
      URLTemplate: 'https://portal.example.com/qr/{chargingstationid}/{evse}/{totp}/{version}',
      TOTPVersion: 'v1',
      ValidityTime: '30',
      Length: '8',
      Enabled: 'true',
    });
    expect(values['SharedSecret']?.length).toBeGreaterThanOrEqual(8);
    const stored = insertValues.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(stored['sharedSecretEnc']).not.toBe(values['SharedSecret']);
    expect(stored).toMatchObject({ stationId: 'sta_1', validitySeconds: 30, totpLength: 8 });
    expect(writeAudit).toHaveBeenCalledTimes(1);
  });

  it('reports the template the station would get now and a loopback portal address', async () => {
    const { portalUrl } = await import('../lib/portal-url.js');
    vi.mocked(portalUrl).mockResolvedValueOnce('http://localhost:7101');
    dbResults = [
      [STATION],
      [
        {
          validitySeconds: 30,
          totpLength: 8,
          totpVersion: 'v1',
          urlTemplate: 'https://old.example.com/qr/{chargingstationid}/{evse}/{totp}/{version}',
        },
      ],
    ];
    const view = await getWebPaymentConfig('sta_1');
    expect(view.urlTemplate).toBe(
      'https://old.example.com/qr/{chargingstationid}/{evse}/{totp}/{version}',
    );
    expect(view.currentUrlTemplate).toBe(
      'http://localhost:7101/qr/{chargingstationid}/{evse}/{totp}/{version}',
    );
    expect(view.portalUrlLoopback).toBe(true);
  });

  it('takes the company defaults when the body names no values', async () => {
    webSettings.value = { ...webSettings.value, qrValiditySeconds: 45, qrLength: 10 };
    sendOcppCommandAndWait.mockResolvedValue(accepted(ALL_VARIABLES));
    dbResults = [[STATION], [], [], [], [STATION], []];
    await enableWebPayments('sta_1', {}, ctx);
    const payload = sendOcppCommandAndWait.mock.calls[0]?.[2] as {
      setVariableData: { variable: { name: string }; attributeValue: string }[];
    };
    const names = payload.setVariableData.map((d) => d.variable.name);
    expect(names).not.toContain('QRCodeQuality');
    const values = Object.fromEntries(
      payload.setVariableData.map((d) => [d.variable.name, d.attributeValue]),
    );
    expect(values).toMatchObject({ ValidityTime: '45', Length: '10' });
    expect(insertValues.mock.calls[0]?.[0]).toMatchObject({
      validitySeconds: 45,
      totpLength: 10,
      qrCodeQuality: null,
    });
  });

  it('sends the QR code quality and stores it when the station accepts it', async () => {
    webSettings.value = { ...webSettings.value, qrCodeQuality: 'High' };
    sendOcppCommandAndWait.mockResolvedValue(accepted([...ALL_VARIABLES, 'QRCodeQuality']));
    dbResults = [[STATION], [], [], [], [STATION], []];
    const view = await enableWebPayments('sta_1', {}, ctx);
    const payload = sendOcppCommandAndWait.mock.calls[0]?.[2] as {
      setVariableData: { variable: { name: string }; attributeValue: string }[];
    };
    expect(payload.setVariableData).toContainEqual(
      expect.objectContaining({ variable: { name: 'QRCodeQuality' }, attributeValue: 'High' }),
    );
    expect(insertValues.mock.calls[0]?.[0]).toMatchObject({ qrCodeQuality: 'High' });
    expect(view.qrCodeQualityStatus).toBe('accepted');
  });

  it.each([
    ['UnknownVariable', 'not_supported'],
    ['NotSupportedAttributeType', 'not_supported'],
    ['Rejected', 'rejected'],
  ])(
    'enables without the QR code quality when the station answers %s for it',
    async (status, expected) => {
      const response = accepted([...ALL_VARIABLES, 'QRCodeQuality']);
      (response.response.setVariableResult[6] as { attributeStatus: string }).attributeStatus =
        status;
      sendOcppCommandAndWait.mockResolvedValue(response);
      dbResults = [[STATION], [], [], [], [STATION], []];
      const view = await enableWebPayments('sta_1', { qrCodeQuality: 'Low' }, ctx);
      expect(view.qrCodeQualityStatus).toBe(expected);
      expect(insertValues).toHaveBeenCalledTimes(1);
      expect(insertValues.mock.calls[0]?.[0]).toMatchObject({ qrCodeQuality: null });
      expect(ctx.log.warn).toHaveBeenCalled();
    },
  );

  it('still refuses when a required variable is unknown next to an accepted QR code quality', async () => {
    const response = accepted([...ALL_VARIABLES, 'QRCodeQuality']);
    (response.response.setVariableResult[3] as { attributeStatus: string }).attributeStatus =
      'UnknownVariable';
    sendOcppCommandAndWait.mockResolvedValue(response);
    dbResults = [[STATION], []];
    await expect(enableWebPayments('sta_1', { qrCodeQuality: 'Low' }, ctx)).rejects.toMatchObject({
      code: 'WEB_PAYMENTS_NOT_SUPPORTED',
    });
    expect(insertValues).not.toHaveBeenCalled();
  });

  it('sends no QR code quality when the body sets it to null over a company default', async () => {
    webSettings.value = { ...webSettings.value, qrCodeQuality: 'High' };
    sendOcppCommandAndWait.mockResolvedValue(accepted(ALL_VARIABLES));
    dbResults = [[STATION], [], [], [], [STATION], []];
    const view = await enableWebPayments('sta_1', { qrCodeQuality: null }, ctx);
    const payload = sendOcppCommandAndWait.mock.calls[0]?.[2] as {
      setVariableData: { variable: { name: string } }[];
    };
    expect(payload.setVariableData.map((d) => d.variable.name)).not.toContain('QRCodeQuality');
    expect(view.qrCodeQualityStatus).toBe('not_sent');
  });

  it('restarts the hold code order of the station on every enable and rotate', async () => {
    sendOcppCommandAndWait.mockResolvedValue(accepted(ALL_VARIABLES));
    dbResults = [[STATION], [], [], [], [STATION], []];
    await enableWebPayments('sta_1', {}, ctx);
    expect(resetHolds).toHaveBeenCalledWith('sta_1');
  });

  it('keeps the QR code quality the station held when none is sent or it is refused', async () => {
    const previous = {
      stationId: 'sta_1',
      sharedSecretEnc: encryptString('old-shared-secret', KEY),
      validitySeconds: 60,
      totpLength: 8,
      totpVersion: 'v1',
      urlTemplate: 'https://portal.example.com/qr/{chargingstationid}/{evse}/{totp}/{version}',
      qrCodeQuality: 'High',
    };
    sendOcppCommandAndWait.mockResolvedValue(accepted(ALL_VARIABLES));
    dbResults = [[STATION], [], [previous], [], [STATION], []];
    await enableWebPayments('sta_1', { qrCodeQuality: null }, ctx);
    expect(insertValues.mock.calls[0]?.[0]).toMatchObject({ qrCodeQuality: 'High' });

    const refused = accepted([...ALL_VARIABLES, 'QRCodeQuality']);
    (refused.response.setVariableResult[6] as { attributeStatus: string }).attributeStatus =
      'Rejected';
    sendOcppCommandAndWait.mockResolvedValue(refused);
    dbResults = [[STATION], [], [previous], [], [STATION], []];
    dbCallIndex = 0;
    await enableWebPayments('sta_1', { qrCodeQuality: 'Low' }, ctx);
    expect(insertValues.mock.calls[1]?.[0]).toMatchObject({ qrCodeQuality: 'High' });
  });

  describe('a change the station takes only in part', () => {
    const previous = {
      stationId: 'sta_1',
      sharedSecretEnc: encryptString('old-shared-secret', KEY),
      validitySeconds: 60,
      totpLength: 8,
      totpVersion: 'v1',
      urlTemplate: 'https://portal.example.com/qr/{chargingstationid}/{evse}/{totp}/{version}',
      qrCodeQuality: null,
    };
    const secretRefused = () => {
      const response = accepted(ALL_VARIABLES);
      (response.response.setVariableResult[4] as { attributeStatus: string }).attributeStatus =
        'Rejected';
      return response;
    };
    const sentValues = (call: number) =>
      Object.fromEntries(
        (
          sendOcppCommandAndWait.mock.calls[call]?.[2] as {
            setVariableData: { variable: { name: string }; attributeValue: string }[];
          }
        ).setVariableData.map((d) => [d.variable.name, d.attributeValue]),
      );

    it('sends the stored configuration back, its secret included, and keeps the row', async () => {
      sendOcppCommandAndWait
        .mockResolvedValueOnce(secretRefused())
        .mockResolvedValueOnce(accepted(ALL_VARIABLES));
      dbResults = [[STATION], [], [previous]];
      await expect(
        enableWebPayments('sta_1', { validitySeconds: 30, totpLength: 10 }, ctx),
      ).rejects.toMatchObject({
        code: 'WEB_PAYMENTS_REJECTED',
        message: expect.stringContaining('sent back'),
      });
      expect(sentValues(1)).toEqual({
        URLTemplate: previous.urlTemplate,
        TOTPVersion: 'v1',
        ValidityTime: '60',
        Length: '8',
        SharedSecret: 'old-shared-secret',
        Enabled: 'true',
      });
      expect(insertValues).not.toHaveBeenCalled();
      expect(sendOcppCommandAndWait).toHaveBeenCalledTimes(2);
    });

    it('turns dynamic QR codes off when the station does not take the stored configuration back', async () => {
      sendOcppCommandAndWait
        .mockResolvedValueOnce(secretRefused())
        .mockResolvedValueOnce(secretRefused())
        .mockResolvedValueOnce(accepted(['Enabled']));
      dbResults = [[STATION], [], [previous], [], [{ stationId: 'sta_1' }]];
      await expect(enableWebPayments('sta_1', {}, ctx)).rejects.toMatchObject({
        code: 'WEB_PAYMENTS_REJECTED',
        message: expect.stringContaining('turned off'),
      });
      expect(sentValues(2)).toEqual({ Enabled: 'false' });
      const { db } = await import('@evtivity/database');
      expect(db.delete).toHaveBeenCalled();
      expect(insertValues).not.toHaveBeenCalled();
    });

    it('turns the station off when it had no earlier configuration', async () => {
      sendOcppCommandAndWait
        .mockResolvedValueOnce(secretRefused())
        .mockResolvedValueOnce(accepted(['Enabled']));
      dbResults = [[STATION], [], [], []];
      await expect(enableWebPayments('sta_1', {}, ctx)).rejects.toMatchObject({
        code: 'WEB_PAYMENTS_REJECTED',
      });
      expect(sentValues(1)).toEqual({ Enabled: 'false' });
      expect(insertValues).not.toHaveBeenCalled();
    });

    it('changes nothing more when the station took none of the variables', async () => {
      const response = accepted(ALL_VARIABLES);
      for (const r of response.response.setVariableResult) {
        (r as { attributeStatus: string }).attributeStatus = 'Rejected';
      }
      sendOcppCommandAndWait.mockResolvedValue(response);
      dbResults = [[STATION], [], [previous]];
      await expect(enableWebPayments('sta_1', {}, ctx)).rejects.toMatchObject({
        code: 'WEB_PAYMENTS_REJECTED',
        stationAnswer: expect.stringContaining('WebPaymentsCtrlr.URLTemplate (Rejected)'),
      });
      expect(sendOcppCommandAndWait).toHaveBeenCalledTimes(1);
    });
  });

  it('stores nothing when the station refuses a variable', async () => {
    const response = accepted(ALL_VARIABLES);
    (response.response.setVariableResult[4] as { attributeStatus: string }).attributeStatus =
      'Rejected';
    sendOcppCommandAndWait.mockResolvedValue(response);
    dbResults = [[STATION]];

    await expect(
      enableWebPayments('sta_1', { validitySeconds: 30, totpLength: 8 }, ctx),
    ).rejects.toMatchObject({ code: 'WEB_PAYMENTS_REJECTED', statusCode: 502 });
    expect(insertValues).not.toHaveBeenCalled();
  });

  it('refuses with WEB_PAYMENTS_NOT_SUPPORTED when the last report shows Available false', async () => {
    dbResults = [
      [STATION],
      [{ stationId: 'sta_1', variable: 'Available', value: 'false', updatedAt: new Date() }],
    ];

    await expect(
      enableWebPayments('sta_1', { validitySeconds: 30, totpLength: 8 }, ctx),
    ).rejects.toMatchObject({ code: 'WEB_PAYMENTS_NOT_SUPPORTED', statusCode: 409 });
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
    expect(insertValues).not.toHaveBeenCalled();
  });

  it('refuses with WEB_PAYMENTS_NOT_SUPPORTED when the station lacks the component', async () => {
    const response = accepted(ALL_VARIABLES);
    for (const r of response.response.setVariableResult) {
      (r as { attributeStatus: string }).attributeStatus = 'UnknownComponent';
    }
    sendOcppCommandAndWait.mockResolvedValue(response);
    dbResults = [[STATION]];

    await expect(
      enableWebPayments('sta_1', { validitySeconds: 30, totpLength: 8 }, ctx),
    ).rejects.toMatchObject({ code: 'WEB_PAYMENTS_NOT_SUPPORTED', statusCode: 409 });
    expect(insertValues).not.toHaveBeenCalled();
  });

  it('says that the station did not answer', async () => {
    sendOcppCommandAndWait.mockResolvedValue({
      commandId: 'c',
      error: 'No response within 35s',
      timedOut: true,
    });
    dbResults = [[STATION]];

    await expect(
      enableWebPayments('sta_1', { validitySeconds: 30, totpLength: 8 }, ctx),
    ).rejects.toMatchObject({ code: 'STATION_TIMEOUT' });
    expect(insertValues).not.toHaveBeenCalled();
  });

  it('refuses an offline station and an OCPP 1.6 station', async () => {
    dbResults = [[{ ...STATION, isOnline: false }]];
    await expect(
      enableWebPayments('sta_1', { validitySeconds: 30, totpLength: 8 }, ctx),
    ).rejects.toMatchObject({ code: 'STATION_OFFLINE' });

    dbResults = [[{ ...STATION, ocppProtocol: 'ocpp1.6' }]];
    dbCallIndex = 0;
    await expect(
      enableWebPayments('sta_1', { validitySeconds: 30, totpLength: 8 }, ctx),
    ).rejects.toMatchObject({ code: 'OCPP_VERSION_MISMATCH' });

    dbResults = [[{ ...STATION, ocppProtocol: 'ocpp2.0.1' }]];
    dbCallIndex = 0;
    await expect(
      enableWebPayments('sta_1', { validitySeconds: 30, totpLength: 8 }, ctx),
    ).rejects.toMatchObject({ code: 'OCPP_VERSION_MISMATCH' });
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
  });
});

describe('one change per station', () => {
  it('says that the station may hold another secret, until a change succeeds', async () => {
    changes.readChanges.mockResolvedValue(new Map([['sta_1', { unconfirmed: true }]]));
    const row = {
      validitySeconds: 60,
      totpLength: 8,
      totpVersion: 'v1',
      urlTemplate: 'u',
      qrCodeQuality: null,
    };
    dbResults = [[STATION], [row]];
    expect((await getWebPaymentConfig('sta_1')).unconfirmed).toBe(true);

    sendOcppCommandAndWait.mockResolvedValue(accepted(ALL_VARIABLES));
    dbResults = [[STATION], [], [row], [], [STATION], [row]];
    dbCallIndex = 0;
    expect((await enableWebPayments('sta_1', {}, ctx)).unconfirmed).toBe(false);
    changes.readChanges.mockResolvedValue(new Map());
  });

  it('puts a refused or unanswered change into the station history, with the user', async () => {
    for (const [reply, note] of [
      [{ commandId: 'c', error: 'late', timedOut: true }, 'did not answer'],
      [{ commandId: 'c', response: { setVariableResult: [] } }, 'did not accept'],
    ] as const) {
      for (const run of [
        () => enableWebPayments('sta_1', {}, ctx, held),
        () => disableWebPayments('sta_1', ctx),
      ]) {
        writeAudit.mockClear();
        sendOcppCommandAndWait.mockReset();
        sendOcppCommandAndWait.mockResolvedValue(reply);
        dbResults = [[STATION], [], []];
        dbCallIndex = 0;
        await expect(run()).rejects.toThrow();
        expect(writeAudit).toHaveBeenCalledTimes(1);
        expect(writeAudit.mock.calls[0]?.[1]).toMatchObject({
          actorUserId: 'usr_1',
          notes: expect.stringContaining(note),
        });
        const sent = JSON.stringify(sendOcppCommandAndWait.mock.calls);
        const secret = /"SharedSecret"},"attributeValue":"([^"]+)"/.exec(sent)?.[1];
        if (secret != null) expect(JSON.stringify(writeAudit.mock.calls)).not.toContain(secret);
      }
    }
  });

  const held = { stationDbId: 'sta_1', token: 'batch' };

  it('sends nothing while another change holds the station', async () => {
    changes.claimChange.mockResolvedValue(null);
    for (const run of [
      () => enableWebPayments('sta_1', {}, ctx),
      () => disableWebPayments('sta_1', ctx),
    ]) {
      dbResults = [[STATION], []];
      dbCallIndex = 0;
      await expect(run()).rejects.toMatchObject({ code: 'STATION_CHANGE_IN_PROGRESS' });
    }
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
  });

  it('records the result of its own claim, and leaves that to the batch that passes one', async () => {
    sendOcppCommandAndWait.mockResolvedValue(accepted(ALL_VARIABLES));
    dbResults = [[STATION], [], [], [], [STATION], []];
    await enableWebPayments('sta_1', {}, ctx);
    expect(changes.finishChange).toHaveBeenCalledWith(
      { stationDbId: 'sta_1', token: 'own' },
      'done',
      null,
    );

    changes.claimChange.mockClear();
    changes.finishChange.mockClear();
    dbResults = [[STATION], [], [], [], [STATION], []];
    dbCallIndex = 0;
    await enableWebPayments('sta_1', {}, ctx, held);
    expect(changes.claimChange).not.toHaveBeenCalled();
    expect(changes.finishChange).not.toHaveBeenCalled();
    expect(changes.renewClaim).toHaveBeenLastCalledWith(held);
  });

  it('sends nothing once the claim is lost, and stores nothing when it is lost during the send', async () => {
    changes.renewClaim.mockRejectedValueOnce(new Error('lost'));
    dbResults = [[STATION], [], []];
    await expect(enableWebPayments('sta_1', {}, ctx, held)).rejects.toThrow('lost');
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();

    changes.lost = true;
    sendOcppCommandAndWait.mockResolvedValue(accepted(ALL_VARIABLES));
    dbResults = [[STATION], [], []];
    dbCallIndex = 0;
    await expect(enableWebPayments('sta_1', {}, ctx, held)).rejects.toMatchObject({
      code: 'STATION_CHANGE_IN_PROGRESS',
    });
    expect(insertValues).not.toHaveBeenCalled();
  });

  it('never queues a command for a reconnect and names why it failed', async () => {
    const reasonFor = async (reply: Record<string, unknown>): Promise<string> => {
      sendOcppCommandAndWait.mockResolvedValue({ commandId: 'c', ...reply });
      dbResults = [[STATION], [], []];
      dbCallIndex = 0;
      return enableWebPayments('sta_1', {}, ctx).then(
        () => 'none',
        (err: unknown) => changeFailureReason(err),
      );
    };
    expect(await reasonFor({ error: 'Station not connected', offline: true })).toBe('offline');
    expect(await reasonFor({ error: 'No response within 35s', timedOut: true })).toBe('no_answer');
    expect(await reasonFor({ error: 'Connection closed', replyLost: true })).toBe('no_answer');
    expect(await reasonFor({ error: 'CALLERROR InternalError' })).toBe('error');
    expect(changes.finishChange).toHaveBeenLastCalledWith(expect.anything(), 'failed', 'error');
    for (const call of sendOcppCommandAndWait.mock.calls) {
      expect(call[4]).toEqual({ noQueue: true });
    }
  });
});

describe('disableWebPayments', () => {
  it('removes the secret of a station that turns out to be offline', async () => {
    sendOcppCommandAndWait.mockResolvedValue({ commandId: 'c', error: 'gone', offline: true });
    dbResults = [[STATION], [{ stationId: 'sta_1' }], [STATION], []];
    await disableWebPayments('sta_1', ctx);
    expect(writeAudit).toHaveBeenCalledTimes(1);
  });

  it('keeps the secret when the station refuses or does not answer', async () => {
    sendOcppCommandAndWait.mockResolvedValue({ commandId: 'c', error: 'late', timedOut: true });
    dbResults = [[STATION], [{ stationId: 'sta_1' }]];
    await expect(disableWebPayments('sta_1', ctx)).rejects.toMatchObject({
      statusCode: 504,
      code: 'STATION_TIMEOUT',
    });
    // Only the failure is recorded: the configuration stays.
    expect(writeAudit).toHaveBeenCalledTimes(1);
    expect(writeAudit.mock.calls[0]?.[1]).toMatchObject({
      notes: expect.stringContaining('disable failed'),
    });
  });

  it('sets Enabled false on an online station and removes the secret', async () => {
    sendOcppCommandAndWait.mockResolvedValue(accepted(['Enabled']));
    dbResults = [[STATION], [{ stationId: 'sta_1' }], [STATION], []];

    const view = await disableWebPayments('sta_1', ctx);

    expect(view.enabled).toBe(false);
    expect(sendOcppCommandAndWait.mock.calls[0]?.[2]).toEqual({
      setVariableData: [
        {
          component: { name: 'WebPaymentsCtrlr' },
          variable: { name: 'Enabled' },
          attributeValue: 'false',
        },
      ],
    });
    expect(writeAudit).toHaveBeenCalledTimes(1);
  });

  it('removes the secret of an offline station without a command', async () => {
    dbResults = [[{ ...STATION, isOnline: false }], [{ stationId: 'sta_1' }], [STATION], []];
    await disableWebPayments('sta_1', ctx);
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
  });
});

describe('validateQrCodeUrl', () => {
  const NOW = 1_790_000_000_000;
  const params = { sharedSecret: 'qr-shared-secret-1', validitySeconds: 30, length: 8 };
  const config = {
    stationDbId: 'sta_1',
    sharedSecretEnc: encryptString(params.sharedSecret, KEY),
    validitySeconds: 30,
    totpLength: 8,
    totpVersion: 'v1',
  };
  const url = (path: string) => `https://portal.example.com${path}?maxenergy=20000`;

  it('looks the station up among the listed and conformance stations (qrCheckableStation)', async () => {
    const { and } = await import('drizzle-orm');
    vi.mocked(and).mockClear();
    dbResults = [[]];
    const totp = totpV1(params, NOW);
    expect(await validateQrCodeUrl(url(`/qr/CS-HIDDEN/1/${totp}/v1`), NOW)).toEqual({
      valid: false,
      reason: 'unknown_station',
    });
    expect(
      vi.mocked(and).mock.calls.some((c) => (c as unknown[]).includes('QR_CHECKABLE_STATION')),
    ).toBe(true);
  });

  it('accepts the current one-time password', async () => {
    dbResults = [[config], [{ id: 'evs_1' }]];
    const totp = totpV1(params, NOW);
    expect(await validateQrCodeUrl(url(`/qr/CS-1/1/${totp}/v1`), NOW)).toEqual({
      valid: true,
      stationId: 'CS-1',
      evseId: 1,
    });
  });

  it('accepts the code on the browser-only portal path the mobile app opens (/web/qr/...)', async () => {
    dbResults = [[config], [{ id: 'evs_1' }]];
    const totp = totpV1(params, NOW);
    expect(await validateQrCodeUrl(url(`/web/qr/CS-1/1/${totp}/v1`), NOW)).toEqual({
      valid: true,
      stationId: 'CS-1',
      evseId: 1,
    });
  });

  it('gives the hold the start of the scanned code interval, the same for a repeated scan', async () => {
    const totp = totpV1(params, NOW);
    const intervalStart = Math.floor(NOW / 1000 / 30) * 30 * 1000;
    dbResults = [[{ ...config, ocppProtocol: 'ocpp2.1' }], [{ id: 'evs_1' }]];
    const first = await checkQrCodeUrl(url(`/qr/CS-1/2/${totp}/v1`), NOW);
    expect(first.scan).toEqual({
      stationDbId: 'sta_1',
      stationOcppId: 'CS-1',
      ocppProtocol: 'ocpp2.1',
      evseId: 2,
      codeStartedAt: new Date(intervalStart),
    });
    // The same code scanned again in the next interval keeps its own start.
    dbResults = [[{ ...config, ocppProtocol: 'ocpp2.1' }], [{ id: 'evs_1' }]];
    dbCallIndex = 0;
    const again = await checkQrCodeUrl(url(`/qr/CS-1/2/${totp}/v1`), NOW + 30_000);
    expect(again.scan?.codeStartedAt).toEqual(new Date(intervalStart));
    // An invalid URL gives no scan.
    dbResults = [[{ ...config, ocppProtocol: 'ocpp2.1' }]];
    dbCallIndex = 0;
    expect((await checkQrCodeUrl(url('/qr/CS-1/2/AAAAAAAA/v1'), NOW)).scan).toBeNull();
  });

  it('accepts the previous interval and refuses an older one', async () => {
    dbResults = [[config], [{ id: 'evs_1' }]];
    expect(
      (await validateQrCodeUrl(url(`/qr/CS-1/1/${totpV1(params, NOW - 30_000)}/v1`), NOW)).valid,
    ).toBe(true);

    dbResults = [[config]];
    dbCallIndex = 0;
    expect(
      await validateQrCodeUrl(url(`/qr/CS-1/1/${totpV1(params, NOW - 90_000)}/v1`), NOW),
    ).toEqual({ valid: false, reason: 'invalid_totp' });
  });

  it('refuses a URL without the charging station identity (TC_C_132)', async () => {
    const totp = totpV1(params, NOW);
    expect(await validateQrCodeUrl(url(`/qr/1/${totp}/v1`), NOW)).toEqual({
      valid: false,
      reason: 'missing_parameter',
    });
    expect(await validateQrCodeUrl(url(`/qr//1/${totp}/v1`), NOW)).toEqual({
      valid: false,
      reason: 'missing_parameter',
    });
  });

  it('refuses an invalid one-time password (TC_C_133)', async () => {
    dbResults = [[config]];
    expect(await validateQrCodeUrl(url('/qr/CS-1/1/AAAAAAAA/v1'), NOW)).toEqual({
      valid: false,
      reason: 'invalid_totp',
    });
  });

  it('refuses an unknown station, another version, an unknown EVSE, and a malformed URL', async () => {
    const totp = totpV1(params, NOW);
    dbResults = [[]];
    expect(await validateQrCodeUrl(url(`/qr/CS-9/1/${totp}/v1`), NOW)).toEqual({
      valid: false,
      reason: 'unknown_station',
    });
    dbResults = [[config]];
    dbCallIndex = 0;
    expect(await validateQrCodeUrl(url(`/qr/CS-1/1/${totp}/v2`), NOW)).toEqual({
      valid: false,
      reason: 'unsupported_version',
    });
    dbResults = [[config], []];
    dbCallIndex = 0;
    expect(await validateQrCodeUrl(url(`/qr/CS-1/7/${totp}/v1`), NOW)).toEqual({
      valid: false,
      reason: 'unknown_evse',
    });
    expect(await validateQrCodeUrl('not a url', NOW)).toEqual({
      valid: false,
      reason: 'malformed_url',
    });
    expect(await validateQrCodeUrl(url(`/qr/CS-%E0%A4%A/1/${totp}/v1`), NOW)).toEqual({
      valid: false,
      reason: 'malformed_url',
    });
    expect(await validateQrCodeUrl(url(`/qr/CS-1/abc/${totp}/v1`), NOW)).toEqual({
      valid: false,
      reason: 'missing_parameter',
    });
  });
});

describe('checkWebPaymentSupport', () => {
  const NOW = Date.parse('2026-10-09T12:00:00Z');
  function getResult(statuses: Record<string, [string, string?]>) {
    return {
      commandId: 'c',
      response: {
        getVariableResult: Object.entries(statuses).map(([name, [status, value]]) => ({
          attributeStatus: status,
          ...(value != null ? { attributeValue: value } : {}),
          component: { name: 'WebPaymentsCtrlr' },
          variable: { name },
        })),
      },
    };
  }
  const live = { live: true, log: ctx.log };
  const stored = { live: false, log: ctx.log };

  it('asks an online station with GetVariables and reports support', async () => {
    dbResults = [[STATION]];
    sendOcppCommandAndWait.mockResolvedValue(
      getResult({
        TOTPVersion: ['Accepted', 'v1'],
        Enabled: ['Accepted', 'false'],
        Available: ['UnknownVariable'],
      }),
    );
    expect(await checkWebPaymentSupport('sta_1', live, NOW)).toEqual({
      status: 'supported',
      reason: 'reported',
      source: 'station',
      stationEnabled: false,
      checkedAt: '2026-10-09T12:00:00.000Z',
      urlParameters: null,
      qrCodeQualityAvailable: null,
    });
    const [stationId, action, payload] = sendOcppCommandAndWait.mock.calls[0] as [
      string,
      string,
      { getVariableData: { component: { name: string }; variable: { name: string } }[] },
    ];
    expect(stationId).toBe('CS-1');
    expect(action).toBe('GetVariables');
    expect(payload.getVariableData.map((d) => d.variable.name)).toEqual([
      'TOTPVersion',
      'Enabled',
      'Available',
      'URLParameters',
      'QRCodeQuality',
    ]);
  });

  it('reports the URL parameters and whether QR code quality is available', async () => {
    dbResults = [[STATION]];
    sendOcppCommandAndWait.mockResolvedValue(
      getResult({
        TOTPVersion: ['Accepted', 'v1'],
        Enabled: ['Accepted', 'true'],
        URLParameters: ['Accepted', 'maxcost, MaxTime,bogus'],
        QRCodeQuality: ['Accepted', 'Medium'],
      }),
    );
    expect(await checkWebPaymentSupport('sta_1', live, NOW)).toMatchObject({
      status: 'supported',
      urlParameters: ['maxtime', 'maxcost'],
      qrCodeQualityAvailable: true,
    });

    dbResults = [[STATION]];
    dbCallIndex = 0;
    sendOcppCommandAndWait.mockResolvedValue(
      getResult({
        TOTPVersion: ['Accepted', 'v1'],
        URLParameters: ['UnknownVariable'],
        QRCodeQuality: ['UnknownVariable'],
      }),
    );
    expect(await checkWebPaymentSupport('sta_1', live, NOW)).toMatchObject({
      status: 'supported',
      urlParameters: [],
      qrCodeQualityAvailable: false,
    });
  });

  it('reports not supported for UnknownComponent, UnknownVariable and Available false', async () => {
    dbResults = [[STATION]];
    sendOcppCommandAndWait.mockResolvedValue(
      getResult({
        TOTPVersion: ['UnknownComponent'],
        Enabled: ['UnknownComponent'],
        Available: ['UnknownComponent'],
      }),
    );
    expect(await checkWebPaymentSupport('sta_1', live, NOW)).toMatchObject({
      status: 'not_supported',
      reason: 'unknown_component',
    });

    dbResults = [[STATION]];
    dbCallIndex = 0;
    sendOcppCommandAndWait.mockResolvedValue(
      getResult({ TOTPVersion: ['UnknownVariable'], Enabled: ['Accepted', 'true'] }),
    );
    expect(await checkWebPaymentSupport('sta_1', live, NOW)).toMatchObject({
      status: 'not_supported',
      reason: 'unknown_variable',
      stationEnabled: true,
    });

    dbResults = [[STATION]];
    dbCallIndex = 0;
    sendOcppCommandAndWait.mockResolvedValue(
      getResult({ TOTPVersion: ['Accepted', 'v1'], Available: ['Accepted', 'false'] }),
    );
    expect(await checkWebPaymentSupport('sta_1', live, NOW)).toMatchObject({
      status: 'not_supported',
      reason: 'not_available',
    });
  });

  it('reports unknown on a timeout, a failed command or an unclear answer', async () => {
    dbResults = [[STATION]];
    sendOcppCommandAndWait.mockResolvedValue({
      commandId: 'c',
      error: 'No response within 35s',
      timedOut: true,
    });
    expect(await checkWebPaymentSupport('sta_1', live, NOW)).toMatchObject({
      status: 'unknown',
      reason: 'timeout',
      source: 'station',
    });
    expect(ctx.log.warn).toHaveBeenCalled();

    dbResults = [[STATION]];
    dbCallIndex = 0;
    sendOcppCommandAndWait.mockResolvedValue({ commandId: 'c', error: 'NotImplemented' });
    expect(await checkWebPaymentSupport('sta_1', live, NOW)).toMatchObject({
      reason: 'command_failed',
    });

    dbResults = [[STATION]];
    dbCallIndex = 0;
    sendOcppCommandAndWait.mockResolvedValue(getResult({ TOTPVersion: ['Rejected'] }));
    expect(await checkWebPaymentSupport('sta_1', live, NOW)).toMatchObject({
      status: 'unknown',
      reason: 'unexpected_response',
    });
  });

  it('answers OCPP 1.6 stations without asking them', async () => {
    dbResults = [[{ ...STATION, ocppProtocol: 'ocpp1.6' }]];
    expect(await checkWebPaymentSupport('sta_1', live, NOW)).toEqual({
      status: 'not_supported',
      reason: 'ocpp_version',
      source: 'none',
      stationEnabled: null,
      checkedAt: null,
      urlParameters: null,
      qrCodeQualityAvailable: null,
    });
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
  });

  it('answers from a stored device model report without contacting the station', async () => {
    const reportedAt = new Date(NOW - 60_000);
    dbResults = [
      [STATION],
      [
        {
          stationId: 'sta_1',
          variable: 'TOTPVersion',
          value: 'v1',
          updatedAt: new Date(NOW - 120_000),
        },
        { stationId: 'sta_1', variable: 'Enabled', value: 'true', updatedAt: reportedAt },
      ],
    ];
    expect(await checkWebPaymentSupport('sta_1', stored, NOW)).toEqual({
      status: 'supported',
      reason: 'reported',
      source: 'device_model',
      stationEnabled: true,
      checkedAt: reportedAt.toISOString(),
      urlParameters: null,
      qrCodeQualityAvailable: null,
    });

    dbResults = [
      [STATION],
      [{ stationId: 'sta_1', variable: 'Available', value: 'false', updatedAt: reportedAt }],
    ];
    dbCallIndex = 0;
    expect(await checkWebPaymentSupport('sta_1', stored, NOW)).toMatchObject({
      status: 'not_supported',
      reason: 'not_available',
    });
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
  });

  it('reports not checked or offline when no recent report exists', async () => {
    dbResults = [[STATION], []];
    expect(await checkWebPaymentSupport('sta_1', stored, NOW)).toMatchObject({
      status: 'unknown',
      reason: 'not_checked',
      source: 'none',
    });

    // A live check of an offline station falls back to the stored report.
    dbResults = [[{ ...STATION, isOnline: false }], []];
    dbCallIndex = 0;
    expect(await checkWebPaymentSupport('sta_1', live, NOW)).toMatchObject({
      status: 'unknown',
      reason: 'offline',
    });
    expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
  });
});
