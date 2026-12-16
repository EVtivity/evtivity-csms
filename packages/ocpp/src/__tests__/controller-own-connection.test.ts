// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import { OcppError } from '@evtivity/lib';
import {
  CONTROLLER_ALLOWED_ACTIONS,
  controllerOwnConnectionGuard,
} from '../server/middleware/controller-own-connection.js';
import { MessageRouter } from '../server/message-router.js';
import { registerHandlers } from '../handlers/handler-registry.js';
import type { HandlerContext } from '../server/middleware/pipeline.js';

function makeCtx(
  action: string,
  localController: boolean,
  payload: Record<string, unknown> = {},
): HandlerContext {
  return {
    stationId: 'LC-1',
    stationDbId: 'st_lc',
    session: {
      stationId: 'LC-1',
      stationDbId: 'st_lc',
      ocppProtocol: 'ocpp2.1',
      connectedAt: new Date(),
      lastHeartbeat: new Date(),
      authenticated: true,
      pendingMessages: new Map(),
      bootStatus: 'Accepted',
      readyAnnounced: false,
      dataPlan: 'wifi_or_wired',
      lastInboundAt: new Date(),
      answeredPing: false,
      ...(localController ? { localController: true } : {}),
    },
    protocolVersion: 'ocpp2.1',
    messageId: 'msg-lc',
    action,
    payload,
    logger: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    } as unknown as HandlerContext['logger'],
    eventBus: { publish: vi.fn(), subscribe: vi.fn(), drain: vi.fn(), track: vi.fn() },
    correlator: {} as unknown as HandlerContext['correlator'],
    dispatcher: {} as unknown as HandlerContext['dispatcher'],
  };
}

async function guardResult(ctx: HandlerContext): Promise<'passed' | 'refused'> {
  const next = vi.fn().mockResolvedValue(undefined);
  const err = await controllerOwnConnectionGuard(ctx, next).catch((e: unknown) => e);
  if (err === undefined) {
    expect(next).toHaveBeenCalledOnce();
    return 'passed';
  }
  expect(err).toBeInstanceOf(OcppError);
  expect((err as OcppError).errorCode).toBe('SecurityError');
  expect(next).not.toHaveBeenCalled();
  expect(ctx.logger.warn).toHaveBeenCalledOnce();
  return 'refused';
}

/**
 * Every registered station action, classified on purpose. A new handler fails
 * this test until it is classified here, and the guard refuses it on a
 * controller connection until it joins CONTROLLER_ALLOWED_ACTIONS.
 */
const CLASSIFIED: Record<string, 'allowed' | 'refused'> = {
  BootNotification: 'allowed',
  Heartbeat: 'allowed',
  NotifyReport: 'allowed',
  NotifyEvent: 'allowed',
  DataTransfer: 'allowed',
  SignCertificate: 'allowed',
  SecurityEventNotification: 'allowed',
  FirmwareStatusNotification: 'allowed',
  PublishFirmwareStatusNotification: 'allowed',
  LogStatusNotification: 'allowed',
  StatusNotification: 'refused',
  Authorize: 'refused',
  TransactionEvent: 'refused',
  MeterValues: 'refused',
  GetTransactionStatus: 'refused',
  Get15118EVCertificate: 'refused',
  GetCertificateStatus: 'refused',
  GetCertificateChainStatus: 'refused',
  NotifyMonitoringReport: 'refused',
  NotifyCustomerInformation: 'refused',
  ReportChargingProfiles: 'refused',
  ClearedChargingLimit: 'refused',
  NotifyChargingLimit: 'refused',
  NotifyEVChargingNeeds: 'refused',
  NotifyEVChargingSchedule: 'refused',
  NotifyPriorityCharging: 'refused',
  PullDynamicScheduleUpdate: 'refused',
  ReservationStatusUpdate: 'refused',
  NotifyDisplayMessages: 'refused',
  NotifySettlement: 'refused',
  VatNumberValidation: 'refused',
  NotifyAllowedEnergyTransfer: 'refused',
  BatterySwap: 'refused',
  NotifyDERAlarm: 'refused',
  NotifyDERStartStop: 'refused',
  ReportDERControl: 'refused',
  NotifyPeriodicEventStream: 'refused',
  OpenPeriodicEventStream: 'refused',
  ClosePeriodicEventStream: 'refused',
  StartTransaction: 'refused',
  StopTransaction: 'refused',
  DiagnosticsStatusNotification: 'refused',
  SignedFirmwareStatusNotification: 'refused',
};

describe('controllerOwnConnectionGuard (CSMS review L2, security review AUTH-L3)', () => {
  it('classifies every registered handler and enforces the class on a controller', async () => {
    const router = new MessageRouter({
      debug: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      error: vi.fn(),
    } as unknown as ConstructorParameters<typeof MessageRouter>[0]);
    registerHandlers(router);
    const registered = router.registeredActions();
    expect(registered.length).toBeGreaterThan(40);
    const unclassified = registered.filter((a) => CLASSIFIED[a] === undefined);
    expect(unclassified).toEqual([]);
    for (const action of registered) {
      const payload = action === 'DataTransfer' ? { vendorId: 'com.evtivity.lc' } : {};
      expect([action, await guardResult(makeCtx(action, true, payload))]).toEqual([
        action,
        CLASSIFIED[action] === 'allowed' ? 'passed' : 'refused',
      ]);
    }
    expect([...CONTROLLER_ALLOWED_ACTIONS].sort()).toEqual(
      Object.keys(CLASSIFIED)
        .filter((a) => CLASSIFIED[a] === 'allowed')
        .sort(),
    );
  });

  it('refuses an unregistered or future action on a controller connection', async () => {
    expect(await guardResult(makeCtx('SomeFutureAction', true))).toBe('refused');
  });

  it('refuses a DataTransfer of another vendor on a controller connection', async () => {
    expect(await guardResult(makeCtx('DataTransfer', true, { vendorId: 'com.other' }))).toBe(
      'refused',
    );
    expect(await guardResult(makeCtx('DataTransfer', true, {}))).toBe('refused');
  });

  it("passes every station's messages", async () => {
    for (const action of ['StatusNotification', 'TransactionEvent', 'Get15118EVCertificate']) {
      expect(await guardResult(makeCtx(action, false))).toBe('passed');
    }
    expect(await guardResult(makeCtx('DataTransfer', false, { vendorId: 'com.other' }))).toBe(
      'passed',
    );
  });
});
