// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';
import type { HandlerContext } from '../server/middleware/pipeline.js';
import { handleBatterySwap } from '../handlers/v2_1/battery-swap.handler.js';
import { handleClearedChargingLimit } from '../handlers/v2_1/cleared-charging-limit.handler.js';
import { handleFirmwareStatusNotification } from '../handlers/v2_1/firmware-status-notification.handler.js';
import { handleGet15118EVCertificate } from '../handlers/v2_1/get-15118-ev-certificate.handler.js';
import { handleGetCertificateChainStatus } from '../handlers/v2_1/get-certificate-chain-status.handler.js';
import { handleGetCertificateStatus } from '../handlers/v2_1/get-certificate-status.handler.js';
import { handleLogStatusNotification } from '../handlers/v2_1/log-status-notification.handler.js';
import { handleMeterValues } from '../handlers/v2_1/meter-values.handler.js';
import { handleNotifyAllowedEnergyTransfer } from '../handlers/v2_1/notify-allowed-energy-transfer.handler.js';
import { handleNotifyChargingLimit } from '../handlers/v2_1/notify-charging-limit.handler.js';
import { handleNotifyCustomerInformation } from '../handlers/v2_1/notify-customer-information.handler.js';
import { handleNotifyDERAlarm } from '../handlers/v2_1/notify-der-alarm.handler.js';
import { handleNotifyDERStartStop } from '../handlers/v2_1/notify-der-start-stop.handler.js';
import { handleNotifyDisplayMessages } from '../handlers/v2_1/notify-display-messages.handler.js';
import { handleNotifyEVChargingNeeds } from '../handlers/v2_1/notify-ev-charging-needs.handler.js';
import { handleNotifyEVChargingSchedule } from '../handlers/v2_1/notify-ev-charging-schedule.handler.js';
import { handleNotifyEvent } from '../handlers/v2_1/notify-event.handler.js';
import { handleNotifyMonitoringReport } from '../handlers/v2_1/notify-monitoring-report.handler.js';
import { handleNotifyPeriodicEventStream } from '../handlers/v2_1/notify-periodic-event-stream.handler.js';
import { handleNotifyPriorityCharging } from '../handlers/v2_1/notify-priority-charging.handler.js';
import { handleNotifyReport } from '../handlers/v2_1/notify-report.handler.js';
import { handleNotifySettlement } from '../handlers/v2_1/notify-settlement.handler.js';
import { handlePublishFirmwareStatusNotification } from '../handlers/v2_1/publish-firmware-status-notification.handler.js';
import { handlePullDynamicScheduleUpdate } from '../handlers/v2_1/pull-dynamic-schedule-update.handler.js';
import { handleReportChargingProfiles } from '../handlers/v2_1/report-charging-profiles.handler.js';
import { handleReportDERControl } from '../handlers/v2_1/report-der-control.handler.js';
import { handleReservationStatusUpdate } from '../handlers/v2_1/reservation-status-update.handler.js';
import { handleSecurityEventNotification } from '../handlers/v2_1/security-event-notification.handler.js';
import { handleSignCertificate } from '../handlers/v2_1/sign-certificate.handler.js';
import { handleStatusNotification } from '../handlers/v2_1/status-notification.handler.js';
import { handleTransactionEvent } from '../handlers/v2_1/transaction-event.handler.js';
import { handleVatNumberValidation } from '../handlers/v2_1/vat-number-validation.handler.js';
import { isPncEnabled } from '@evtivity/database';
import {
  evScheduleWithinLimits,
  loadChargingNeedsProfile,
  scheduledChargingTransaction,
} from '../services/charging-needs.js';

vi.mock('../services/charging-needs.js', () => ({
  scheduledChargingTransaction: vi.fn(() => Promise.resolve(null)),
  loadChargingNeedsProfile: vi.fn(() => Promise.resolve(null)),
  evScheduleWithinLimits: vi.fn(() => true),
}));

// Mock isPncEnabled to return true for certificate handler tests, and stub
// the Drizzle `db.select(...).from(...).where(...)` chain to return [] so
// the TransactionEvent handler's driver_tokens lookup hits the "no row"
// branch deterministically (otherwise it tries a real postgres query and
// the catch block silently swallows the error, omitting groupIdToken).
vi.mock('@evtivity/database', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const select = vi.fn(() => ({
    from: vi.fn(() => {
      const where = vi.fn().mockResolvedValue([]);
      return { where, leftJoin: vi.fn(() => ({ where })) };
    }),
  }));
  return {
    ...actual,
    isPncEnabled: vi.fn().mockResolvedValue(true),
    db: { select },
  };
});

// Mock PKI provider for SignCertificate handler
vi.mock('../services/pki/index.js', () => ({
  getPkiProvider: vi.fn().mockResolvedValue({
    signCsr: vi.fn().mockResolvedValue({
      certificateChain: 'mock-chain',
      providerReference: 'mock-ref',
    }),
    getContractCertificate: vi.fn().mockResolvedValue({
      status: 'Accepted',
      exiResponse: 'mock-exi',
    }),
    getOcspStatus: vi.fn().mockResolvedValue({
      status: 'Accepted',
      ocspResult: 'mock-ocsp',
    }),
    getRootCertificates: vi.fn().mockResolvedValue([]),
  }),
}));

// The M07 status checks are covered in services/pki/certificate-chain-status.test.ts.
vi.mock('../services/pki/certificate-chain-status.js', () => ({
  getCertificateChainStatus: vi.fn((requests: Array<Record<string, unknown>>) =>
    Promise.resolve(
      requests.map((r) => ({
        source: r['source'],
        status: 'Good',
        nextUpdate: '2026-10-15T00:00:00.000Z',
        certificateHashData: r['certificateHashData'],
      })),
    ),
  ),
}));

// CSR checks and recording (the handler's own DB writes) are covered in
// v2_1-sign-certificate.test.ts and services/pki/csr-requests.test.ts.
vi.mock('../services/pki/csr-requests.js', () => ({
  isValidCsr: vi.fn().mockResolvedValue(true),
  recordCsrRequest: vi.fn().mockResolvedValue(1),
  markCsrFailed: vi.fn().mockResolvedValue(undefined),
}));

const logger = pino({ level: 'silent' });

function makeCtx(
  action: string,
  payload: Record<string, unknown>,
): { ctx: HandlerContext; publishMock: ReturnType<typeof vi.fn> } {
  const publishMock = vi.fn().mockResolvedValue(undefined);
  const ctx: HandlerContext = {
    stationId: 'CS-001',
    stationDbId: null,
    session: {
      stationId: 'CS-001',
      stationDbId: null,
      connectedAt: new Date(),
      lastHeartbeat: new Date(),
      authenticated: true,
      pendingMessages: new Map(),
      ocppProtocol: 'ocpp2.1',
      bootStatus: null,
      readyAnnounced: false,
      dataPlan: 'wifi_or_wired',
      lastInboundAt: new Date(),
      answeredPing: false,
    },
    messageId: 'msg-1',
    action,
    protocolVersion: 'ocpp2.1',
    payload,
    logger,
    eventBus: {
      publish: publishMock,
      subscribe: vi.fn(),
      drain: vi.fn(),
      track: vi.fn(),
    },
    correlator: {} as unknown as HandlerContext['correlator'],
    dispatcher: {} as unknown as HandlerContext['dispatcher'],
  };
  return { ctx, publishMock };
}

describe('BatterySwap handler', () => {
  it('publishes event and returns Accepted', async () => {
    const { ctx, publishMock } = makeCtx('BatterySwap', {
      eventType: 'Started',
      transactionId: 'tx-1',
      idToken: { idToken: 'token-1', type: 'ISO14443' },
    });
    const response = await handleBatterySwap(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.BatterySwap' }),
    );
  });
});

describe('ClearedChargingLimit handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('ClearedChargingLimit', {
      chargingLimitSource: 'EMS',
      evseId: 1,
    });
    const response = await handleClearedChargingLimit(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.ClearedChargingLimit' }),
    );
  });
});

describe('FirmwareStatusNotification handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('FirmwareStatusNotification', {
      status: 'Installed',
      requestId: 42,
    });
    const response = await handleFirmwareStatusNotification(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.FirmwareStatusNotification' }),
    );
  });

  it('passes the statusInfo on to the projection', async () => {
    const statusInfo = { reasonCode: 'DiskFull', additionalInfo: 'No space left' };
    const { ctx, publishMock } = makeCtx('FirmwareStatusNotification', {
      status: 'DownloadFailed',
      requestId: 43,
      statusInfo,
    });
    await handleFirmwareStatusNotification(ctx);
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ requestId: 43, statusInfo }) as unknown,
      }),
    );
  });
});

describe('Get15118EVCertificate handler', () => {
  it('publishes event and returns Accepted with empty exiResponse', async () => {
    const { ctx, publishMock } = makeCtx('Get15118EVCertificate', {
      iso15118SchemaVersion: '2',
      action: 'Install',
      exiRequest: 'base64data',
    });
    const response = await handleGet15118EVCertificate(ctx);
    expect(response).toEqual({ status: 'Accepted', exiResponse: 'mock-exi' });
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.Get15118EVCertificate' }),
    );
  });
});

describe('GetCertificateChainStatus handler', () => {
  it('publishes event and returns certificateStatus array', async () => {
    const { ctx, publishMock } = makeCtx('GetCertificateChainStatus', {
      certificateStatusRequests: [
        {
          source: 'OCSP',
          urls: ['http://ocsp.example.com'],
          certificateHashData: {
            hashAlgorithm: 'SHA256',
            issuerNameHash: 'abc',
            issuerKeyHash: 'def',
            serialNumber: '123',
          },
        },
      ],
    });
    const response = await handleGetCertificateChainStatus(ctx);
    expect(response).toHaveProperty('certificateStatus');
    const status = response['certificateStatus'] as Array<Record<string, unknown>>;
    expect(status).toHaveLength(1);
    expect(status[0]).toMatchObject({
      source: 'OCSP',
      status: 'Good',
      certificateHashData: {
        hashAlgorithm: 'SHA256',
        issuerNameHash: 'abc',
        issuerKeyHash: 'def',
        serialNumber: '123',
      },
    });
    expect(status[0]).toHaveProperty('nextUpdate');
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.GetCertificateChainStatus' }),
    );
  });
});

describe('GetCertificateStatus handler', () => {
  it('publishes event and returns Accepted', async () => {
    const { ctx, publishMock } = makeCtx('GetCertificateStatus', {
      ocspRequestData: { hashAlgorithm: 'SHA256' },
    });
    const response = await handleGetCertificateStatus(ctx);
    expect(response).toEqual({ status: 'Accepted', ocspResult: 'mock-ocsp' });
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.GetCertificateStatus' }),
    );
  });
});

describe('LogStatusNotification handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('LogStatusNotification', {
      status: 'Uploaded',
      requestId: 1,
    });
    const response = await handleLogStatusNotification(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.LogStatusNotification' }),
    );
  });

  it('passes the statusInfo of a failed upload to the projection', async () => {
    const { ctx, publishMock } = makeCtx('LogStatusNotification', {
      status: 'UploadFailure',
      requestId: 2,
      statusInfo: { reasonCode: 'RedirectNotAllowed' },
    });
    await handleLogStatusNotification(ctx);
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          status: 'UploadFailure',
          requestId: 2,
          statusInfo: { reasonCode: 'RedirectNotAllowed' },
        }) as unknown,
      }),
    );
  });
});

describe('MeterValues handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('MeterValues', {
      evseId: 1,
      meterValue: [{ timestamp: '2024-01-01T00:00:00Z', sampledValue: [] }],
    });
    const response = await handleMeterValues(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.MeterValues' }),
    );
  });
});

describe('NotifyAllowedEnergyTransfer handler', () => {
  it('publishes event and returns Accepted', async () => {
    const { ctx, publishMock } = makeCtx('NotifyAllowedEnergyTransfer', {
      allowedEnergyTransfer: ['AC_single_phase'],
    });
    const response = await handleNotifyAllowedEnergyTransfer(ctx);
    expect(response).toEqual({ status: 'Accepted' });
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.NotifyAllowedEnergyTransfer' }),
    );
  });
});

describe('NotifyChargingLimit handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('NotifyChargingLimit', {
      chargingLimit: { chargingLimitSource: 'EMS' },
    });
    const response = await handleNotifyChargingLimit(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.NotifyChargingLimit' }),
    );
  });
});

describe('NotifyCustomerInformation handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('NotifyCustomerInformation', {
      data: 'customer-info',
      seqNo: 0,
      generatedAt: '2024-01-01T00:00:00Z',
      requestId: 1,
    });
    const response = await handleNotifyCustomerInformation(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.NotifyCustomerInformation' }),
    );
  });
});

describe('NotifyDERAlarm handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('NotifyDERAlarm', {
      controlType: 'FreqDroop',
      gridEventFault: 'OverVoltage',
      timestamp: '2024-01-01T00:00:00Z',
    });
    const response = await handleNotifyDERAlarm(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.NotifyDERAlarm' }),
    );
  });
});

describe('NotifyDERStartStop handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('NotifyDERStartStop', {
      controlType: 'FreqDroop',
      started: true,
      timestamp: '2024-01-01T00:00:00Z',
    });
    const response = await handleNotifyDERStartStop(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.NotifyDERStartStop' }),
    );
  });
});

describe('NotifyDisplayMessages handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('NotifyDisplayMessages', {
      requestId: 1,
      messageInfo: [{ id: 1, priority: 'AlwaysFront', message: { content: 'test' } }],
    });
    const response = await handleNotifyDisplayMessages(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.NotifyDisplayMessages' }),
    );
  });
});

describe('NotifyEVChargingNeeds handler', () => {
  it('answers Accepted and passes the transaction on when the CSMS will send a schedule', async () => {
    vi.mocked(scheduledChargingTransaction).mockResolvedValueOnce('tx-1');
    const { ctx, publishMock } = makeCtx('NotifyEVChargingNeeds', {
      evseId: 1,
      chargingNeeds: { requestedEnergyTransfer: 'AC_single_phase' },
    });
    const response = await handleNotifyEVChargingNeeds(ctx);
    expect(response).toEqual({ status: 'Accepted' });
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ocpp.NotifyEVChargingNeeds',
        payload: expect.objectContaining({ evseId: 1, transactionId: 'tx-1' }),
      }),
    );
  });

  it('answers Accepted for dynamic control when the CSMS will send a schedule (K19.FR.03)', async () => {
    vi.mocked(scheduledChargingTransaction).mockResolvedValueOnce('tx-1');
    const { ctx, publishMock } = makeCtx('NotifyEVChargingNeeds', {
      evseId: 1,
      maxScheduleTuples: 3,
      chargingNeeds: { requestedEnergyTransfer: 'AC_BPT', controlMode: 'DynamicControl' },
    });
    const response = await handleNotifyEVChargingNeeds(ctx);
    expect(response).toEqual({ status: 'Accepted' });
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ transactionId: 'tx-1', maxScheduleTuples: 3 }),
      }),
    );
  });

  it('answers NoChargingProfile, never Rejected, when the CSMS will not send one', async () => {
    vi.mocked(scheduledChargingTransaction).mockResolvedValueOnce(null);
    const { ctx, publishMock } = makeCtx('NotifyEVChargingNeeds', {
      evseId: 1,
      chargingNeeds: { requestedEnergyTransfer: 'AC_BPT', controlMode: 'DynamicControl' },
    });
    const response = await handleNotifyEVChargingNeeds(ctx);
    expect(response).toEqual({ status: 'NoChargingProfile' });
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ transactionId: null }) }),
    );
  });
});

describe('NotifyEVChargingSchedule handler', () => {
  const request = {
    timeBase: '2024-01-01T00:00:00Z',
    evseId: 1,
    chargingSchedule: { id: 1, chargingRateUnit: 'W', chargingSchedulePeriod: [] },
  };

  it('answers Accepted when the CSMS sent no profile to compare with', async () => {
    const { ctx, publishMock } = makeCtx('NotifyEVChargingSchedule', request);
    const response = await handleNotifyEVChargingSchedule(ctx);
    expect(response).toEqual({ status: 'Accepted' });
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ocpp.NotifyEVChargingSchedule',
        payload: expect.objectContaining({ withinLimits: null }),
      }),
    );
  });

  it('answers Rejected when the EV schedule exceeds the CSMS schedule', async () => {
    vi.mocked(loadChargingNeedsProfile).mockResolvedValueOnce({
      payload: {
        evseId: 1,
        chargingProfile: {
          id: 1,
          stackLevel: 1,
          chargingProfilePurpose: 'TxProfile',
          chargingProfileKind: 'Absolute',
          transactionId: 'tx-1',
          chargingSchedule: [],
        },
      },
      renegotiations: 0,
    });
    vi.mocked(evScheduleWithinLimits).mockReturnValueOnce(false);
    const { ctx, publishMock } = makeCtx('NotifyEVChargingSchedule', request);
    ctx.stationDbId = 'sta_000000000001';
    const response = await handleNotifyEVChargingSchedule(ctx);
    expect(response).toMatchObject({
      status: 'Rejected',
      statusInfo: { reasonCode: 'InvalidSchedule' },
    });
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ withinLimits: false }) }),
    );
  });
});

describe('NotifyEvent handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('NotifyEvent', {
      generatedAt: '2024-01-01T00:00:00Z',
      seqNo: 0,
      eventData: [{ eventId: 1, timestamp: '2024-01-01T00:00:00Z', trigger: 'Alerting' }],
    });
    const response = await handleNotifyEvent(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.NotifyEvent' }),
    );
  });

  it('applies a Connector AvailabilityState as a connector status', async () => {
    const { ctx, publishMock } = makeCtx('NotifyEvent', {
      generatedAt: '2024-01-01T00:00:00Z',
      seqNo: 0,
      eventData: [
        {
          eventId: 1,
          timestamp: '2024-01-01T00:00:05Z',
          trigger: 'Delta',
          actualValue: 'Occupied',
          component: { name: 'Connector', evse: { id: 2, connectorId: 1 } },
          variable: { name: 'AvailabilityState' },
        },
      ],
    });
    await handleNotifyEvent(ctx);
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ocpp.StatusNotification',
        payload: expect.objectContaining({
          evseId: 2,
          connectorId: 1,
          connectorStatus: 'Occupied',
          timestamp: '2024-01-01T00:00:05Z',
          source: 'NotifyEvent',
        }) as unknown,
      }),
    );
  });

  it("keeps a Local Controller's AvailabilityState off its row (security review OO-L1)", async () => {
    const { ctx, publishMock } = makeCtx('NotifyEvent', {
      generatedAt: '2024-01-01T00:00:00Z',
      seqNo: 0,
      eventData: [
        {
          eventId: 1,
          timestamp: '2024-01-01T00:00:05Z',
          trigger: 'Delta',
          actualValue: 'Faulted',
          component: { name: 'Connector', evse: { id: 1, connectorId: 1 } },
          variable: { name: 'AvailabilityState' },
        },
      ],
    });
    ctx.session.localController = true;
    await handleNotifyEvent(ctx);
    const types = publishMock.mock.calls.map((c) => (c[0] as { eventType: string }).eventType);
    expect(types).toEqual(['ocpp.NotifyEvent']);
  });

  it('applies a ChargingStation AvailabilityState as the station status (EVSE 0)', async () => {
    const { ctx, publishMock } = makeCtx('NotifyEvent', {
      generatedAt: '2024-01-01T00:00:00Z',
      seqNo: 0,
      eventData: [
        {
          eventId: 1,
          timestamp: '2024-01-01T00:00:00Z',
          trigger: 'Delta',
          actualValue: 'Faulted',
          component: { name: 'ChargingStation' },
          variable: { name: 'AvailabilityState' },
        },
      ],
    });
    await handleNotifyEvent(ctx);
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ocpp.StatusNotification',
        payload: expect.objectContaining({
          evseId: 0,
          connectorId: 0,
          connectorStatus: 'Faulted',
          source: 'NotifyEvent',
        }) as unknown,
      }),
    );
  });

  it('ignores EVSE AvailabilityState and unknown values', async () => {
    const { ctx, publishMock } = makeCtx('NotifyEvent', {
      generatedAt: '2024-01-01T00:00:00Z',
      seqNo: 0,
      eventData: [
        {
          eventId: 2,
          timestamp: '2024-01-01T00:00:00Z',
          trigger: 'Delta',
          actualValue: 'Unavailable',
          component: { name: 'EVSE', evse: { id: 1 } },
          variable: { name: 'AvailabilityState' },
        },
        {
          eventId: 3,
          timestamp: '2024-01-01T00:00:00Z',
          trigger: 'Delta',
          actualValue: 'Bogus',
          component: { name: 'Connector', evse: { id: 1, connectorId: 1 } },
          variable: { name: 'AvailabilityState' },
        },
      ],
    });
    await handleNotifyEvent(ctx);
    expect(publishMock).toHaveBeenCalledTimes(1);
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.NotifyEvent' }),
    );
  });
});

describe('NotifyMonitoringReport handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('NotifyMonitoringReport', {
      requestId: 1,
      seqNo: 0,
      generatedAt: '2024-01-01T00:00:00Z',
    });
    const response = await handleNotifyMonitoringReport(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.NotifyMonitoringReport' }),
    );
  });
});

describe('NotifyPeriodicEventStream handler', () => {
  const stream = {
    id: 1,
    pending: 0,
    basetime: '2024-01-01T00:00:00Z',
    data: [{ t: 0, v: '230' }],
  };

  it('publishes the stream with the time its values count from', async () => {
    const { ctx, publishMock } = makeCtx('NotifyPeriodicEventStream', stream);
    expect(await handleNotifyPeriodicEventStream(ctx)).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ocpp.NotifyPeriodicEventStream',
        payload: expect.objectContaining({
          id: 1,
          basetime: stream.basetime,
          data: stream.data,
        }) as unknown,
      }),
    );
  });

  it.each([{}, null, { ...stream, id: 'x' }, { ...stream, data: 1 }, { ...stream, basetime: 'x' }])(
    'refuses %j',
    async (payload) => {
      const { ctx, publishMock } = makeCtx(
        'NotifyPeriodicEventStream',
        payload as unknown as Record<string, unknown>,
      );
      await expect(handleNotifyPeriodicEventStream(ctx)).rejects.toThrow(
        'Invalid NotifyPeriodicEventStream',
      );
      expect(publishMock).not.toHaveBeenCalled();
    },
  );
});

describe('NotifyPriorityCharging handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('NotifyPriorityCharging', {
      transactionId: 'tx-1',
      activated: true,
    });
    const response = await handleNotifyPriorityCharging(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.NotifyPriorityCharging' }),
    );
  });
});

describe('NotifyReport handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('NotifyReport', {
      requestId: 1,
      generatedAt: '2024-01-01T00:00:00Z',
      seqNo: 0,
    });
    const response = await handleNotifyReport(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.NotifyReport' }),
    );
  });

  it('sends no charging profile when MaxExternalConstraintsId is reported', async () => {
    const sendCommandMock = vi.fn().mockResolvedValue({ status: 'Accepted' });
    const { ctx, publishMock } = makeCtx('NotifyReport', {
      requestId: 1,
      generatedAt: '2024-01-01T00:00:00Z',
      seqNo: 0,
      reportData: [
        {
          component: { name: 'SmartChargingCtrlr' },
          variable: { name: 'MaxExternalConstraintsId' },
          variableAttribute: [{ value: '2147400000' }],
        },
      ],
    });
    ctx.dispatcher = { sendCommand: sendCommandMock } as unknown as HandlerContext['dispatcher'];
    const response = await handleNotifyReport(ctx);
    expect(response).toEqual({});
    expect(sendCommandMock).not.toHaveBeenCalled();
    // The value reaches the projection, which records it.
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.NotifyReport' }),
    );
  });
});

describe('NotifySettlement handler', () => {
  it('publishes event and returns empty response (no receipt URL fabricated)', async () => {
    const { ctx, publishMock } = makeCtx('NotifySettlement', {
      pspRef: 'psp-123',
      status: 'Received',
      transactionId: 'tx-1',
    });
    const response = await handleNotifySettlement(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.NotifySettlement' }),
      // Answered only once stored (finding F17).
      { requirePersisted: true },
    );
  });
});

describe('PublishFirmwareStatusNotification handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('PublishFirmwareStatusNotification', {
      status: 'Published',
      requestId: 1,
    });
    const response = await handlePublishFirmwareStatusNotification(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.PublishFirmwareStatusNotification' }),
    );
  });
});

describe('PullDynamicScheduleUpdate handler', () => {
  it('publishes event and returns Accepted', async () => {
    const { ctx, publishMock } = makeCtx('PullDynamicScheduleUpdate', {
      chargingProfileId: 1,
    });
    const response = await handlePullDynamicScheduleUpdate(ctx);
    expect(response).toEqual({ status: 'Rejected' });
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.PullDynamicScheduleUpdate' }),
    );
  });
});

describe('ReportChargingProfiles handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('ReportChargingProfiles', {
      requestId: 1,
      chargingLimitSource: 'EMS',
      chargingProfile: [],
      evseId: 1,
    });
    const response = await handleReportChargingProfiles(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.ReportChargingProfiles' }),
    );
  });
});

describe('ReportDERControl handler', () => {
  it('publishes the reported control lists and returns empty object', async () => {
    const enterService = [
      {
        id: 'enterservice_1',
        enterService: {
          priority: 1,
          highVoltage: 250,
          lowVoltage: 210,
          highFreq: 50.5,
          lowFreq: 49.5,
        },
      },
    ];
    const freqDroop = [
      {
        id: 'freqdroop_1',
        isDefault: true,
        isSuperseded: false,
        freqDroop: {
          priority: 6,
          overFreq: 50.5,
          underFreq: 49.5,
          overDroop: 0.05,
          underDroop: 0.05,
          responseTime: 10,
        },
      },
    ];
    const { ctx, publishMock } = makeCtx('ReportDERControl', {
      requestId: 1,
      tbc: true,
      enterService,
      freqDroop,
    });
    const response = await handleReportDERControl(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ocpp.ReportDERControl',
        payload: expect.objectContaining({
          requestId: 1,
          tbc: true,
          derControl: { enterService, freqDroop },
        }) as unknown,
      }),
    );
  });

  it('defaults tbc to false and reports no controls when none are sent', async () => {
    const { ctx, publishMock } = makeCtx('ReportDERControl', { requestId: 2 });
    await handleReportDERControl(ctx);
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ requestId: 2, tbc: false, derControl: {} }) as unknown,
      }),
    );
  });
});

describe('ReservationStatusUpdate handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('ReservationStatusUpdate', {
      reservationId: 1,
      reservationUpdateStatus: 'Expired',
    });
    const response = await handleReservationStatusUpdate(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.ReservationStatusUpdate' }),
    );
  });
});

describe('SecurityEventNotification handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('SecurityEventNotification', {
      type: 'FirmwareUpdated',
      timestamp: '2024-01-01T00:00:00Z',
    });
    const response = await handleSecurityEventNotification(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.SecurityEventNotification' }),
    );
  });
});

describe('SignCertificate handler', () => {
  it('publishes event and returns Accepted', async () => {
    const { ctx, publishMock } = makeCtx('SignCertificate', {
      csr: 'certificate-signing-request',
    });
    const response = await handleSignCertificate(ctx);
    expect(response).toEqual({ status: 'Accepted' });
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.SignCertificate' }),
    );
  });

  it('accepts ChargingStationCertificate even when PnC is disabled', async () => {
    // Override isPncEnabled to return false for this test
    vi.mocked(isPncEnabled).mockResolvedValueOnce(false);

    const { ctx } = makeCtx('SignCertificate', {
      csr: 'csr-data',
      certificateType: 'ChargingStationCertificate',
    });
    const response = await handleSignCertificate(ctx);
    expect(response).toEqual({ status: 'Accepted' });
  });

  it('rejects V2GCertificate when PnC is disabled', async () => {
    vi.mocked(isPncEnabled).mockResolvedValueOnce(false);

    const { ctx } = makeCtx('SignCertificate', {
      csr: 'csr-data',
      certificateType: 'V2GCertificate',
    });
    const response = await handleSignCertificate(ctx);
    expect(response).toEqual({ status: 'Rejected' });
  });
});

describe('StatusNotification handler', () => {
  it('publishes event and returns empty object', async () => {
    const { ctx, publishMock } = makeCtx('StatusNotification', {
      timestamp: '2024-01-01T00:00:00Z',
      connectorStatus: 'Available',
      evseId: 1,
      connectorId: 1,
    });
    const response = await handleStatusNotification(ctx);
    expect(response).toEqual({});
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.StatusNotification' }),
    );
  });
});

describe('TransactionEvent handler', () => {
  it('returns idTokenInfo Accepted for Started events with a CSMS-issued idToken', async () => {
    const { ctx, publishMock } = makeCtx('TransactionEvent', {
      eventType: 'Started',
      timestamp: '2024-01-01T00:00:00Z',
      triggerReason: 'Authorized',
      seqNo: 0,
      transactionInfo: { transactionId: 'tx-1' },
      idToken: { idToken: 'TEST-TOKEN-001', type: 'Central' },
    });
    const response = await handleTransactionEvent(ctx);
    // The handler returns groupIdToken when the token is not blocked/expired
    // so the station can identify the token's group on response.
    expect(response).toEqual({
      idTokenInfo: {
        status: 'Accepted',
        groupIdToken: { idToken: 'TEST-TOKEN-001', type: 'Central' },
      },
    });
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.TransactionEvent' }),
      { requirePersisted: true },
    );
  });

  it('returns empty object for Updated events', async () => {
    const { ctx } = makeCtx('TransactionEvent', {
      eventType: 'Updated',
      timestamp: '2024-01-01T00:30:00Z',
      triggerReason: 'MeterValuePeriodic',
      seqNo: 1,
      transactionInfo: { transactionId: 'tx-1' },
    });
    const response = await handleTransactionEvent(ctx);
    expect(response).toEqual({});
  });

  it('emits ocpp.MeterValues when meterValue is present', async () => {
    const { ctx, publishMock } = makeCtx('TransactionEvent', {
      eventType: 'Updated',
      timestamp: '2024-01-01T00:30:00Z',
      triggerReason: 'MeterValuePeriodic',
      seqNo: 1,
      transactionInfo: { transactionId: 'tx-1' },
      evse: { id: 1 },
      meterValue: [
        {
          timestamp: '2024-01-01T00:30:00Z',
          sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: 5000 }],
        },
      ],
    });
    await handleTransactionEvent(ctx);
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ocpp.MeterValues',
        payload: expect.objectContaining({ source: 'TransactionEvent' }),
      }),
    );
  });

  it('does not emit ocpp.MeterValues when meterValue is absent', async () => {
    const { ctx, publishMock } = makeCtx('TransactionEvent', {
      eventType: 'Started',
      timestamp: '2024-01-01T00:00:00Z',
      triggerReason: 'Authorized',
      seqNo: 0,
      transactionInfo: { transactionId: 'tx-1' },
    });
    await handleTransactionEvent(ctx);
    const meterValuesCall = publishMock.mock.calls.find(
      (call: unknown[]) => (call[0] as Record<string, unknown>).eventType === 'ocpp.MeterValues',
    );
    expect(meterValuesCall).toBeUndefined();
  });
});

describe('VatNumberValidation handler', () => {
  it('publishes event and returns Accepted', async () => {
    const { ctx, publishMock } = makeCtx('VatNumberValidation', {
      vatNumber: 'VAT123',
      evseId: 1,
    });
    const response = await handleVatNumberValidation(ctx);
    expect(response).toEqual({ status: 'Accepted', vatNumber: 'VAT123' });
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.VatNumberValidation' }),
    );
  });
});
