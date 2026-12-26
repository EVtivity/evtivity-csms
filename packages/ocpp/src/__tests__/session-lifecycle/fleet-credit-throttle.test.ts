// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectionDeps } from '../../server/projection-support/context.js';

const {
  mockFleetCreditNoticesClaimed,
  mockReadFleetCreditLimit,
  mockDispatchFleetCreditLimitNotices,
} = vi.hoisted(() => ({
  mockFleetCreditNoticesClaimed: vi.fn(),
  mockReadFleetCreditLimit: vi.fn(),
  mockDispatchFleetCreditLimitNotices: vi.fn(),
}));

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  writeCsmsSessionAudit: vi.fn().mockResolvedValue(undefined),
  fleetCreditNoticesClaimed: mockFleetCreditNoticesClaimed,
  readFleetCreditLimit: mockReadFleetCreditLimit,
}));

vi.mock('@evtivity/payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/payments')>()),
  dispatchFleetCreditLimitNotices: mockDispatchFleetCreditLimitNotices,
}));

vi.mock('../../server/notification-dispatcher.js', () => ({
  dispatchDriverNotification: vi.fn(),
  dispatchSystemNotification: vi.fn(),
  ALL_TEMPLATES_DIRS: [],
}));

vi.mock('../../lib/payments.js', () => ({ driverPayment: vi.fn() }));
vi.mock('../../server/session-lifecycle/payment-stop.js', () => ({
  stopSessionForPayment: vi.fn(),
}));

const { trackRunningFleetCreditNotices } =
  await import('../../server/session-lifecycle/payment-gate.js');
const { FleetCreditThrottle } = await import('../../server/session-lifecycle/state.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const tracked: Array<Promise<unknown>> = [];
const deps = {
  sql: {},
  logger,
  eventBus: {
    track: (p: Promise<unknown>) => {
      tracked.push(p);
      return p;
    },
  },
} as unknown as ProjectionDeps;

beforeEach(() => {
  vi.clearAllMocks();
  tracked.length = 0;
  mockFleetCreditNoticesClaimed.mockResolvedValue(false);
  mockReadFleetCreditLimit.mockResolvedValue(null);
});

describe('FleetCreditThrottle', () => {
  it('is due once per interval per kind and fleet', () => {
    const throttle = new FleetCreditThrottle(60_000);
    expect(throttle.due('notices', 'flt_1', 1000)).toBe(true);
    throttle.mark('notices', 'flt_1', 1000);
    expect(throttle.due('notices', 'flt_1', 60_999)).toBe(false);
    expect(throttle.due('notices', 'flt_2', 60_999)).toBe(true);
    expect(throttle.due('usage', 'flt_1', 60_999)).toBe(true);
    expect(throttle.due('notices', 'flt_1', 61_000)).toBe(true);
  });
});

describe('trackRunningFleetCreditNotices', () => {
  const warning = { fleetId: 'flt_1', level: 'warning' };

  it('checks a fleet at most once per interval', async () => {
    mockReadFleetCreditLimit.mockResolvedValue(warning);
    const throttle = new FleetCreditThrottle(60_000);
    trackRunningFleetCreditNotices(deps, 'flt_1', throttle, 1000);
    trackRunningFleetCreditNotices(deps, 'flt_1', throttle, 2000);
    trackRunningFleetCreditNotices(deps, 'flt_2', throttle, 2000);
    await Promise.all(tracked);
    expect(mockReadFleetCreditLimit).toHaveBeenCalledTimes(2);
    expect(mockDispatchFleetCreditLimitNotices).toHaveBeenCalledTimes(2);

    trackRunningFleetCreditNotices(deps, 'flt_1', throttle, 61_000);
    await Promise.all(tracked);
    expect(mockReadFleetCreditLimit).toHaveBeenCalledTimes(3);
  });

  it('skips the exposure aggregate when both notices of the month are claimed', async () => {
    mockFleetCreditNoticesClaimed.mockResolvedValue(true);
    const throttle = new FleetCreditThrottle(60_000);
    trackRunningFleetCreditNotices(deps, 'flt_1', throttle, 1000);
    await Promise.all(tracked);
    expect(mockFleetCreditNoticesClaimed).toHaveBeenCalledWith({}, 'flt_1');
    expect(mockReadFleetCreditLimit).not.toHaveBeenCalled();
    expect(mockDispatchFleetCreditLimitNotices).not.toHaveBeenCalled();
  });

  it('sends nothing at the ok level and logs a failed check (fail-open)', async () => {
    mockReadFleetCreditLimit.mockResolvedValueOnce({ fleetId: 'flt_1', level: 'ok' });
    const throttle = new FleetCreditThrottle(60_000);
    trackRunningFleetCreditNotices(deps, 'flt_1', throttle, 1000);
    await Promise.all(tracked);
    expect(mockDispatchFleetCreditLimitNotices).not.toHaveBeenCalled();

    mockReadFleetCreditLimit.mockRejectedValueOnce(new Error('db down'));
    trackRunningFleetCreditNotices(deps, 'flt_2', throttle, 1000);
    await Promise.all(tracked);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
