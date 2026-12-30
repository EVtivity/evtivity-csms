// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import pino from 'pino';
import type { HandlerContext } from '../../../server/middleware/pipeline.js';

let whereResult: { onboardingStatus: string }[] | Error;
const whereFn = vi.fn((): Promise<{ onboardingStatus: string }[]> => {
  if (whereResult instanceof Error) return Promise.reject(whereResult);
  return Promise.resolve(whereResult);
});
const fromFn = vi.fn(() => ({ where: whereFn }));
const selectFn = vi.fn(() => ({ from: fromFn }));

// Open registration accepts a pending station with a compare-and-set UPDATE.
let updateResult: { id: string }[] = [{ id: 'sta_4' }];
const returningFn = vi.fn(() => Promise.resolve(updateResult));
const updateWhereFn = vi.fn(() => ({ returning: returningFn }));
const setFn = vi.fn((_values: Record<string, unknown>) => ({ where: updateWhereFn }));
const updateFn = vi.fn(() => ({ set: setFn }));
const writeAuditMock = vi.fn().mockResolvedValue(undefined);

const getHeartbeatIntervalSecondsMock = vi.fn().mockResolvedValue(300);
const readStationDataPlansMock = vi.fn().mockResolvedValue(new Map());
const getRegistrationPolicyMock = vi.fn().mockResolvedValue('auto-approve');

vi.mock('@evtivity/database', () => ({
  db: { select: selectFn, update: updateFn },
  chargingStations: { id: 'id', onboardingStatus: 'onboarding_status' },
  stationAuditLog: { __name: 'stationAuditLog' },
  writeAudit: writeAuditMock,
  // The plan's heartbeat comes from the mock; the plan name is recorded.
  getDataPlanValues: vi.fn(async (plan: string) => ({
    heartbeatInterval: (await getHeartbeatIntervalSecondsMock(plan)) as number,
  })),
  readStationDataPlans: readStationDataPlansMock,
  getRegistrationPolicy: getRegistrationPolicyMock,
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn((a: unknown, b: unknown) => ({ type: 'eq', a, b })),
  and: vi.fn((...conds: unknown[]) => ({ type: 'and', conds })),
}));

const logger = pino({ level: 'silent' });

function makeCtx(
  payload: Record<string, unknown>,
  stationDbId: string | null = null,
): { ctx: HandlerContext; publishMock: ReturnType<typeof vi.fn> } {
  const publishMock = vi.fn().mockResolvedValue(undefined);
  const ctx: HandlerContext = {
    stationId: 'CS-001',
    stationDbId,
    session: {
      stationId: 'CS-001',
      stationDbId,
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
    action: 'BootNotification',
    protocolVersion: 'ocpp2.1',
    payload,
    logger,
    eventBus: { publish: publishMock, subscribe: vi.fn(), drain: vi.fn(), track: vi.fn() },
    correlator: {} as unknown as HandlerContext['correlator'],
    dispatcher: {} as unknown as HandlerContext['dispatcher'],
  };
  return { ctx, publishMock };
}

const bootPayload = {
  reason: 'PowerUp',
  chargingStation: {
    vendorName: 'EVtivity',
    model: 'Model-X',
    serialNumber: 'SN-123',
    firmwareVersion: '1.2.3',
    modem: { iccid: 'ICC-1', imsi: 'IMSI-1' },
  },
};

// Imported once, not in the first test: loading the module graph can exceed the 5 s test timeout under load.
let bootNotificationHandlerModule: typeof import('../../../handlers/v2_1/boot-notification.handler.js');
beforeAll(async () => {
  bootNotificationHandlerModule =
    await import('../../../handlers/v2_1/boot-notification.handler.js');
}, 30_000);

beforeEach(() => {
  vi.clearAllMocks();
  whereResult = [];
  updateResult = [{ id: 'sta_4' }];
  getHeartbeatIntervalSecondsMock.mockResolvedValue(300);
  getRegistrationPolicyMock.mockResolvedValue('approval-required');
});

describe('v2_1 BootNotification handler', () => {
  it('publishes ocpp.BootNotification with normalized station fields', async () => {
    const { handleBootNotification } = bootNotificationHandlerModule;
    const { ctx, publishMock } = makeCtx(bootPayload);
    await handleBootNotification(ctx);

    expect(publishMock).toHaveBeenCalledWith({
      eventType: 'ocpp.BootNotification',
      aggregateType: 'ChargingStation',
      aggregateId: 'CS-001',
      payload: {
        stationDbId: null,
        vendorName: 'EVtivity',
        model: 'Model-X',
        serialNumber: 'SN-123',
        firmwareVersion: '1.2.3',
        iccid: 'ICC-1',
        imsi: 'IMSI-1',
        reason: 'PowerUp',
      },
    });
  });

  it('accepts and returns the configured heartbeat interval when stationDbId is null', async () => {
    getHeartbeatIntervalSecondsMock.mockResolvedValue(120);
    const { handleBootNotification } = bootNotificationHandlerModule;
    const { ctx } = makeCtx(bootPayload);
    const response = await handleBootNotification(ctx);

    expect(response).toMatchObject({ status: 'Accepted', interval: 120 });
    expect(typeof response['currentTime']).toBe('string');
    expect(ctx.session.bootStatus).toBe('Accepted');
    // No DB lookup when stationDbId is null
    expect(selectFn).not.toHaveBeenCalled();
  });

  it("answers the heartbeat of the station's data plan and records the plan on the session", async () => {
    whereResult = [{ onboardingStatus: 'accepted' }];
    readStationDataPlansMock.mockResolvedValueOnce(new Map([['sta_9', { plan: 'cellular' }]]));
    getHeartbeatIntervalSecondsMock.mockImplementation((plan: string) =>
      Promise.resolve(plan === 'cellular' ? 3600 : 900),
    );
    const { handleBootNotification } = bootNotificationHandlerModule;
    const { ctx } = makeCtx(bootPayload, 'sta_9');
    const response = await handleBootNotification(ctx);
    expect(response).toMatchObject({ interval: 3600 });
    expect(ctx.session.dataPlan).toBe('cellular');
  });

  it('keeps the current plan when the plan read fails', async () => {
    whereResult = [{ onboardingStatus: 'accepted' }];
    readStationDataPlansMock.mockRejectedValueOnce(new Error('db down'));
    getHeartbeatIntervalSecondsMock.mockImplementation((plan: string) =>
      Promise.resolve(plan === 'cellular' ? 3600 : 900),
    );
    const { handleBootNotification } = bootNotificationHandlerModule;
    const { ctx } = makeCtx(bootPayload, 'sta_9');
    ctx.session.dataPlan = 'cellular';
    const response = await handleBootNotification(ctx);
    expect(response).toMatchObject({ interval: 3600 });
  });

  it('handles a boot payload with no modem (iccid/imsi undefined)', async () => {
    const { handleBootNotification } = bootNotificationHandlerModule;
    const { ctx, publishMock } = makeCtx({
      reason: 'PowerUp',
      chargingStation: { vendorName: 'V', model: 'M' },
    });
    await handleBootNotification(ctx);

    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ iccid: undefined, imsi: undefined }) as unknown,
      }),
    );
  });

  it('accepts an onboarded station (status not blocked/pending)', async () => {
    whereResult = [{ onboardingStatus: 'accepted' }];
    const { handleBootNotification } = bootNotificationHandlerModule;
    const { ctx } = makeCtx(bootPayload, 'sta_1');
    const response = await handleBootNotification(ctx);

    expect(response).toMatchObject({ status: 'Accepted' });
    expect(ctx.session.bootStatus).toBe('Accepted');
    expect(selectFn).toHaveBeenCalled();
  });

  it('rejects a blocked station', async () => {
    whereResult = [{ onboardingStatus: 'blocked' }];
    const { handleBootNotification } = bootNotificationHandlerModule;
    const { ctx } = makeCtx(bootPayload, 'sta_2');
    const response = await handleBootNotification(ctx);

    expect(response).toMatchObject({ status: 'Rejected', interval: 300 });
    expect(ctx.session.bootStatus).toBe('Rejected');
    expect(getRegistrationPolicyMock).not.toHaveBeenCalled();
  });

  it('returns Pending for a pending station when policy is approval-required', async () => {
    whereResult = [{ onboardingStatus: 'pending' }];
    getRegistrationPolicyMock.mockResolvedValue('approval-required');
    const { handleBootNotification } = bootNotificationHandlerModule;
    const { ctx } = makeCtx(bootPayload, 'sta_3');
    const response = await handleBootNotification(ctx);

    expect(response).toMatchObject({ status: 'Pending' });
    expect(ctx.session.bootStatus).toBe('Pending');
  });

  it('accepts a pending station and marks it accepted when the policy is open', async () => {
    whereResult = [{ onboardingStatus: 'pending' }];
    getRegistrationPolicyMock.mockResolvedValue('open');
    const { handleBootNotification } = bootNotificationHandlerModule;
    const { ctx, publishMock } = makeCtx(bootPayload, 'sta_4');
    const response = await handleBootNotification(ctx);

    expect(response).toMatchObject({ status: 'Accepted' });
    expect(ctx.session.bootStatus).toBe('Accepted');
    // The onboarding status changes before the event is published, so the
    // boot projection runs the accepted-station path.
    expect(setFn.mock.calls[0]?.[0]).toMatchObject({ onboardingStatus: 'accepted' });
    expect(returningFn.mock.invocationCallOrder[0]).toBeLessThan(
      publishMock.mock.invocationCallOrder[0] ?? 0,
    );
    expect(writeAuditMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        entityId: 'sta_4',
        action: 'onboarding_status_changed',
        actor: 'ocpp',
        before: { onboardingStatus: 'pending' },
        after: { onboardingStatus: 'accepted' },
      }),
      undefined,
      expect.anything(),
    );
  });

  it('answers Pending when the station left pending while it booted (open policy)', async () => {
    whereResult = [{ onboardingStatus: 'pending' }];
    updateResult = [];
    getRegistrationPolicyMock.mockResolvedValue('open');
    const { handleBootNotification } = bootNotificationHandlerModule;
    const { ctx } = makeCtx(bootPayload, 'sta_4');
    const response = await handleBootNotification(ctx);

    expect(response).toMatchObject({ status: 'Pending' });
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it('never changes the onboarding status when approval is required', async () => {
    whereResult = [{ onboardingStatus: 'pending' }];
    const { handleBootNotification } = bootNotificationHandlerModule;
    const { ctx } = makeCtx(bootPayload, 'sta_3');
    await handleBootNotification(ctx);

    expect(updateFn).not.toHaveBeenCalled();
  });

  it('accepts when the station row is not found (undefined onboardingStatus)', async () => {
    whereResult = [];
    const { handleBootNotification } = bootNotificationHandlerModule;
    const { ctx } = makeCtx(bootPayload, 'sta_missing');
    const response = await handleBootNotification(ctx);

    expect(response).toMatchObject({ status: 'Accepted' });
    expect(ctx.session.bootStatus).toBe('Accepted');
  });

  it('fails closed to Pending when the onboarding lookup throws', async () => {
    whereResult = new Error('db unreachable');
    const { handleBootNotification } = bootNotificationHandlerModule;
    const { ctx } = makeCtx(bootPayload, 'sta_5');
    const response = await handleBootNotification(ctx);

    expect(response).toMatchObject({ status: 'Pending', interval: 300 });
    expect(ctx.session.bootStatus).toBe('Pending');
  });

  it('fails closed to Pending when the lookup rejects with a non-Error value', async () => {
    whereFn.mockRejectedValueOnce('string failure');
    const { handleBootNotification } = bootNotificationHandlerModule;
    const { ctx } = makeCtx(bootPayload, 'sta_6');
    const response = await handleBootNotification(ctx);

    expect(response).toMatchObject({ status: 'Pending' });
    expect(ctx.session.bootStatus).toBe('Pending');
  });
});
