// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import pino from 'pino';
import type { HandlerContext } from '../../../server/middleware/pipeline.js';

const isPncEnabledMock = vi.fn().mockResolvedValue(true);
const getContractCertificateMock = vi.fn();

vi.mock('@evtivity/database', () => ({
  isPncEnabled: isPncEnabledMock,
}));

vi.mock('../../../services/pki/index.js', () => ({
  getPkiProvider: vi.fn(async () => ({
    signCsr: vi.fn(),
    getContractCertificate: getContractCertificateMock,
    getOcspStatus: vi.fn(),
    getRootCertificates: vi.fn(),
  })),
}));

const logger = pino({ level: 'silent' });

function makeCtx(payload: Record<string, unknown>): {
  ctx: HandlerContext;
  publishMock: ReturnType<typeof vi.fn>;
} {
  const publishMock = vi.fn().mockResolvedValue(undefined);
  const ctx: HandlerContext = {
    stationId: 'CS-001',
    stationDbId: 'sta_db_1',
    session: {
      stationId: 'CS-001',
      stationDbId: 'sta_db_1',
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
    action: 'Get15118EVCertificate',
    protocolVersion: 'ocpp2.1',
    payload,
    logger,
    eventBus: { publish: publishMock, subscribe: vi.fn(), drain: vi.fn(), track: vi.fn() },
    correlator: {} as unknown as HandlerContext['correlator'],
    dispatcher: {} as unknown as HandlerContext['dispatcher'],
  };
  return { ctx, publishMock };
}

const reqPayload = {
  iso15118SchemaVersion: 'urn:iso:15118:2:2013:MsgDef',
  action: 'Install',
  exiRequest: 'exi-blob',
};

// Imported once, not in the first test: loading the module graph can exceed the 5 s test timeout under load.
let get15118EvCertificateHandlerModule: typeof import('../../../handlers/v2_1/get-15118-ev-certificate.handler.js');
beforeAll(async () => {
  get15118EvCertificateHandlerModule =
    await import('../../../handlers/v2_1/get-15118-ev-certificate.handler.js');
}, 30_000);

beforeEach(() => {
  vi.clearAllMocks();
  isPncEnabledMock.mockResolvedValue(true);
  getContractCertificateMock.mockResolvedValue({ status: 'Accepted', exiResponse: 'exi-resp' });
});

describe('v2_1 Get15118EVCertificate handler', () => {
  it('rejects with Failed when PnC is disabled and publishes nothing', async () => {
    isPncEnabledMock.mockResolvedValue(false);
    const { handleGet15118EVCertificate } = get15118EvCertificateHandlerModule;
    const { ctx, publishMock } = makeCtx(reqPayload);
    const response = await handleGet15118EVCertificate(ctx);

    expect(response).toEqual({ status: 'Failed', exiResponse: '' });
    expect(publishMock).not.toHaveBeenCalled();
    expect(getContractCertificateMock).not.toHaveBeenCalled();
  });

  it('publishes ocpp.Get15118EVCertificate and returns provider exiResponse on Accepted', async () => {
    const { handleGet15118EVCertificate } = get15118EvCertificateHandlerModule;
    const { ctx, publishMock } = makeCtx(reqPayload);
    const response = await handleGet15118EVCertificate(ctx);

    expect(response).toEqual({ status: 'Accepted', exiResponse: 'exi-resp' });
    expect(getContractCertificateMock).toHaveBeenCalledWith({
      stationDbId: 'sta_db_1',
      iso15118SchemaVersion: reqPayload.iso15118SchemaVersion,
      action: 'Install',
      exiRequest: 'exi-blob',
    });
    expect(publishMock).toHaveBeenCalledWith({
      eventType: 'ocpp.Get15118EVCertificate',
      aggregateType: 'ChargingStation',
      aggregateId: 'CS-001',
      payload: {
        stationId: 'CS-001',
        stationDbId: 'sta_db_1',
        iso15118SchemaVersion: reqPayload.iso15118SchemaVersion,
        action: 'Install',
        exiRequest: 'exi-blob',
      },
    });
  });

  it('forwards the ISO 15118-20 fields and returns remainingContracts', async () => {
    getContractCertificateMock.mockResolvedValue({
      status: 'Accepted',
      exiResponse: 'exi-20',
      remainingContracts: 2,
    });
    const { handleGet15118EVCertificate } = get15118EvCertificateHandlerModule;
    const payload = {
      iso15118SchemaVersion: 'urn:iso:std:iso:15118:-20:CommonMessages',
      action: 'Install',
      exiRequest: 'exi-blob-20',
      maximumContractCertificateChains: 10,
      prioritizedEMAIDs: ['USEVTC000000001'],
    };
    const { ctx } = makeCtx(payload);
    const response = await handleGet15118EVCertificate(ctx);

    expect(response).toEqual({ status: 'Accepted', exiResponse: 'exi-20', remainingContracts: 2 });
    expect(getContractCertificateMock).toHaveBeenCalledWith({
      stationDbId: 'sta_db_1',
      ...payload,
    });
  });

  it('returns Failed when the provider responds Accepted but with an empty exiResponse', async () => {
    getContractCertificateMock.mockResolvedValue({ status: 'Accepted', exiResponse: '' });
    const { handleGet15118EVCertificate } = get15118EvCertificateHandlerModule;
    const { ctx } = makeCtx(reqPayload);
    const response = await handleGet15118EVCertificate(ctx);

    expect(response).toEqual({ status: 'Failed', exiResponse: '' });
  });

  it('returns Failed when the provider responds with non-Accepted status', async () => {
    getContractCertificateMock.mockResolvedValue({ status: 'Failed', exiResponse: '' });
    const { handleGet15118EVCertificate } = get15118EvCertificateHandlerModule;
    const { ctx } = makeCtx(reqPayload);
    const response = await handleGet15118EVCertificate(ctx);

    expect(response).toEqual({ status: 'Failed', exiResponse: '' });
  });

  it('returns Failed when the provider throws', async () => {
    getContractCertificateMock.mockRejectedValue(new Error('provider error'));
    const { handleGet15118EVCertificate } = get15118EvCertificateHandlerModule;
    const { ctx, publishMock } = makeCtx(reqPayload);
    const response = await handleGet15118EVCertificate(ctx);

    expect(response).toEqual({ status: 'Failed', exiResponse: '' });
    // event still published before the provider call failed
    expect(publishMock).toHaveBeenCalledTimes(1);
  });
});
