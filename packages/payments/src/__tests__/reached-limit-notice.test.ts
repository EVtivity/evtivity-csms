// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  readUsageLimits: vi.fn(),
  readFleetCreditLimit: vi.fn(),
  usageNotices: vi.fn(() => Promise.resolve()),
  creditNotices: vi.fn(() => Promise.resolve(null)),
}));
vi.mock('@evtivity/database', () => ({
  readUsageLimits: h.readUsageLimits,
  readFleetCreditLimit: h.readFleetCreditLimit,
}));
vi.mock('../fleet-usage-notices.js', () => ({ dispatchUsageLimitNotices: h.usageNotices }));
vi.mock('../fleet-credit-notices.js', () => ({
  dispatchFleetCreditLimitNotices: h.creditNotices,
}));

import {
  FLEET_CREDIT_THROTTLE_MS,
  FleetCreditThrottle,
  sendReachedLimitNotices,
} from '../reached-limit-notice.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const deps = { sql: {} as never, logger: logger as never, templatesDirs: ['/templates'] };
const subject = { tokenId: null, fleetId: 'flt_1', driverId: 'drv_1', cardFleetId: null };

const usage = { states: [{ kind: 'pool_spend' }], reached: { kind: 'pool_spend' } };
const credit = { fleetId: 'flt_1', level: 'reached' };
const NOW = Date.parse('2026-12-29T10:00:00Z');
let throttle: FleetCreditThrottle;
const send = (at = NOW, who = subject) => sendReachedLimitNotices(deps, who, throttle, at);

beforeEach(() => {
  vi.clearAllMocks();
  throttle = new FleetCreditThrottle(FLEET_CREDIT_THROTTLE_MS);
  h.readUsageLimits.mockResolvedValue(usage);
  h.readFleetCreditLimit.mockResolvedValue(credit);
});

describe('sendReachedLimitNotices', () => {
  it('reads the usage limits and the credit, whichever refused the start', async () => {
    await send();
    expect(h.readUsageLimits).toHaveBeenCalledWith(deps.sql, {
      tokenId: null,
      fleetId: 'flt_1',
      driverId: 'drv_1',
    });
    expect(h.usageNotices).toHaveBeenCalledExactlyOnceWith(
      usage,
      subject,
      { templatesDirs: ['/templates'] },
      logger,
    );
    expect(h.creditNotices).toHaveBeenCalledExactlyOnceWith(
      credit,
      { templatesDirs: ['/templates'] },
      logger,
    );
  });

  it('sends nothing when the limits were taken off meanwhile', async () => {
    h.readUsageLimits.mockResolvedValue(null);
    h.readFleetCreditLimit.mockResolvedValue(null);
    await send();
    expect(h.usageNotices).not.toHaveBeenCalled();
    expect(h.creditNotices).not.toHaveBeenCalled();
  });

  it('logs a failed read, sends the other notice and never throws', async () => {
    h.readUsageLimits.mockRejectedValue(new Error('database down'));
    await expect(send()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(h.creditNotices).toHaveBeenCalledOnce();
    h.readUsageLimits.mockResolvedValue(usage);
    h.readFleetCreditLimit.mockRejectedValue(new Error('database down'));
    await expect(send(NOW + 60_000)).resolves.toBeUndefined();
    expect(h.usageNotices).toHaveBeenCalledOnce();
  });

  it('reads at most once a minute per fleet, however many starts are refused', async () => {
    await Promise.all([send(), send(), send(NOW + 59_999)]);
    expect(h.readUsageLimits).toHaveBeenCalledOnce();
    expect(h.readFleetCreditLimit).toHaveBeenCalledOnce();
    await send(NOW + 1, { ...subject, fleetId: 'flt_2' });
    await send(NOW + 60_000);
    expect(h.readUsageLimits).toHaveBeenCalledTimes(3);
    expect(h.readFleetCreditLimit).toHaveBeenCalledTimes(3);
  });

  it('reads the usage limits of each member and RFID card, the credit once', async () => {
    await send();
    await send(NOW + 1, { ...subject, driverId: 'drv_2' });
    await send(NOW + 2, { ...subject, tokenId: 'dtk_2' as never });
    await send(NOW + 3, { ...subject, driverId: 'drv_2' });
    expect(h.readUsageLimits).toHaveBeenCalledTimes(3);
    expect(h.readFleetCreditLimit).toHaveBeenCalledOnce();
  });

  it('keeps one throttle for the whole process', async () => {
    const who = { ...subject, fleetId: 'flt_process' };
    await sendReachedLimitNotices(deps, who);
    await sendReachedLimitNotices(deps, who);
    expect(h.readUsageLimits).toHaveBeenCalledOnce();
  });
});
