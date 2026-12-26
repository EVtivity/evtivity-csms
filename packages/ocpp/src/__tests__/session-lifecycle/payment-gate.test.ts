// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FleetCreditCheck, SessionBilling, TariffPriceSnapshot } from '@evtivity/database';
import type { HoldOutcome } from '@evtivity/payments';
import type { ProjectionDeps } from '../../server/projection-support/context.js';
import {
  decideAfterHold,
  planPaymentGate,
  runPaymentGate,
} from '../../server/session-lifecycle/payment-gate.js';
import type {
  PaymentGateDecision,
  PaymentGateInput,
} from '../../server/session-lifecycle/payment-gate.js';

const {
  calls,
  mockAuthorizeSessionHold,
  mockDriverPayment,
  mockStopSessionForPayment,
  mockDispatchDriverNotification,
  mockDispatchSystemNotification,
  mockStampSessionBilling,
  mockStampFleetCardBilling,
  mockCheckFleetCreditLimit,
  mockDispatchFleetCreditLimitNotices,
  mockSessionGroupHasPaidTariff,
  mockCheckUsageLimits,
  mockLoadCardChargePlace,
  mockLoadMemberChargePlace,
  mockStartUnderLimits,
  mockDispatchUsageLimitNotices,
  mockDispatchTooLittleLeftNotice,
} = vi.hoisted(() => ({
  mockLoadMemberChargePlace: vi.fn(),
  mockCheckUsageLimits: vi.fn(),
  mockLoadCardChargePlace: vi.fn(),
  mockStartUnderLimits: vi.fn(),
  mockDispatchUsageLimitNotices: vi.fn(),
  mockDispatchTooLittleLeftNotice: vi.fn(),
  calls: [] as string[],
  mockAuthorizeSessionHold: vi.fn(),
  mockDriverPayment: vi.fn(),
  mockStopSessionForPayment: vi.fn(),
  mockDispatchDriverNotification: vi.fn(),
  mockDispatchSystemNotification: vi.fn(),
  mockStampSessionBilling: vi.fn(),
  mockStampFleetCardBilling: vi.fn(),
  mockCheckFleetCreditLimit: vi.fn(),
  mockDispatchFleetCreditLimitNotices: vi.fn(),
  mockSessionGroupHasPaidTariff: vi.fn(),
}));

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  writeCsmsSessionAudit: vi.fn().mockResolvedValue(undefined),
  stampSessionBilling: mockStampSessionBilling,
  stampFleetCardBilling: mockStampFleetCardBilling,
  checkFleetCreditLimit: mockCheckFleetCreditLimit,
  sessionGroupHasPaidTariff: mockSessionGroupHasPaidTariff,
  checkUsageLimits: mockCheckUsageLimits,
  loadCardChargePlace: mockLoadCardChargePlace,
  loadMemberChargePlace: mockLoadMemberChargePlace,
  startUnderLimits: mockStartUnderLimits,
}));

vi.mock('@evtivity/payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/payments')>()),
  authorizeSessionHold: mockAuthorizeSessionHold,
  dispatchFleetCreditLimitNotices: mockDispatchFleetCreditLimitNotices,
  dispatchUsageLimitNotices: mockDispatchUsageLimitNotices,
  dispatchTooLittleLeftNotice: mockDispatchTooLittleLeftNotice,
}));

vi.mock('../../lib/payments.js', () => ({
  driverPayment: mockDriverPayment,
}));

vi.mock('../../server/session-lifecycle/payment-stop.js', () => ({
  stopSessionForPayment: mockStopSessionForPayment,
}));

vi.mock('../../server/notification-dispatcher.js', () => ({
  dispatchDriverNotification: mockDispatchDriverNotification,
  dispatchSystemNotification: mockDispatchSystemNotification,
  ALL_TEMPLATES_DIRS: [],
}));

const freeTariff: TariffPriceSnapshot = {
  id: 'tariff-free',
  pricePerKwh: '0',
  pricePerMinute: null,
  pricePerSession: '0.00',
  idleFeePricePerMinute: null,
  reservationFeePerMinute: null,
  taxRate: null,
  maxCurrentA: null,
  loadPriority: null,
};

const pricedTariff: TariffPriceSnapshot = {
  ...freeTariff,
  id: 'tariff-priced',
  pricePerKwh: '0.35',
};

const reservationFeeTariff: TariffPriceSnapshot = {
  ...freeTariff,
  id: 'tariff-reservation-fee',
  reservationFeePerMinute: '0.10',
};

const input: PaymentGateInput = {
  sessionId: 'sess-1',
  transactionId: 'tx-1',
  driverId: null,
  stationDbId: 'station-uuid',
  ocppStationId: 'CS-1',
  siteId: 'site-1',
  isRoaming: false,
  idToken: 'TOKEN123456',
  guestStatus: null,
  guestEmail: null,
  prepaidBalanceCents: null,
  reserved: false,
  sessionTariff: pricedTariff,
};

beforeEach(() => {
  mockLoadMemberChargePlace.mockReset().mockResolvedValue(null);
});

describe('planPaymentGate', () => {
  it.each<[string, Partial<PaymentGateInput>, PaymentGateDecision]>([
    [
      'roaming, even with a driver and a priced tariff',
      { isRoaming: true, driverId: 'drv-1' },
      { kind: 'allow', why: 'roaming' },
    ],
    [
      'prepaid with credit',
      { driverId: 'drv-1', prepaidBalanceCents: 500 },
      { kind: 'allow', why: 'prepaid_funded' },
    ],
    [
      'prepaid with a zero balance',
      { driverId: 'drv-1', prepaidBalanceCents: 0 },
      { kind: 'stop', why: 'prepaid_no_credit', reason: 'PaymentFailed', notice: null },
    ],
    [
      'prepaid with a zero balance on a free tariff',
      { driverId: 'drv-1', prepaidBalanceCents: 0, sessionTariff: freeTariff },
      { kind: 'stop', why: 'prepaid_no_credit', reason: 'PaymentFailed', notice: null },
    ],
    [
      'card driver on a free tariff',
      { driverId: 'drv-1', sessionTariff: freeTariff },
      { kind: 'allow', why: 'free_tariff' },
    ],
    [
      'card driver without a tariff',
      { driverId: 'drv-1', sessionTariff: null },
      { kind: 'allow', why: 'free_tariff' },
    ],
    ['card driver on a priced tariff', { driverId: 'drv-1' }, { kind: 'hold', driverId: 'drv-1' }],
    [
      'card driver with a reservation fee, not reserved',
      { driverId: 'drv-1', sessionTariff: reservationFeeTariff },
      { kind: 'allow', why: 'free_tariff' },
    ],
    [
      'card driver with a reservation fee, reserved',
      { driverId: 'drv-1', sessionTariff: reservationFeeTariff, reserved: true },
      { kind: 'hold', driverId: 'drv-1' },
    ],
    [
      'card driver who also matches a guest session',
      { driverId: 'drv-1', guestStatus: 'pending_payment', guestEmail: 'g@example.com' },
      { kind: 'hold', driverId: 'drv-1' },
    ],
    [
      'guest authorized at checkout',
      { guestStatus: 'payment_authorized', guestHasHold: true, guestEmail: 'g@example.com' },
      { kind: 'allow', why: 'guest_authorized' },
    ],
    [
      'guest who checked out free, on a free tariff',
      { guestStatus: 'payment_authorized', guestHasHold: false, sessionTariff: freeTariff },
      { kind: 'allow', why: 'guest_authorized' },
    ],
    [
      // The tariff turned paid between the free checkout and Started.
      'guest who checked out free, on a priced tariff',
      { guestStatus: 'payment_authorized', guestHasHold: false, guestEmail: 'g@example.com' },
      {
        kind: 'stop',
        why: 'guest_not_authorized',
        reason: 'GuestPaymentNotAuthorized',
        notice: { kind: 'guestPreAuthFailed', email: 'g@example.com' },
        unheld: true,
      },
    ],
    [
      'guest without the hold flag, on a priced tariff',
      { guestStatus: 'payment_authorized' },
      {
        kind: 'stop',
        why: 'guest_not_authorized',
        reason: 'GuestPaymentNotAuthorized',
        notice: null,
        unheld: true,
      },
    ],
    [
      'guest not authorized, with an email',
      { guestStatus: 'pending_payment', guestEmail: 'g@example.com' },
      {
        kind: 'stop',
        why: 'guest_not_authorized',
        reason: 'GuestPaymentNotAuthorized',
        notice: { kind: 'guestPreAuthFailed', email: 'g@example.com' },
      },
    ],
    [
      'guest not authorized, with an email and a checkout language',
      { guestStatus: 'pending_payment', guestEmail: 'g@example.com', guestLanguage: 'es' },
      {
        kind: 'stop',
        why: 'guest_not_authorized',
        reason: 'GuestPaymentNotAuthorized',
        notice: { kind: 'guestPreAuthFailed', email: 'g@example.com', language: 'es' },
      },
    ],
    [
      'guest not authorized, without an email',
      { guestStatus: 'pending_payment' },
      {
        kind: 'stop',
        why: 'guest_not_authorized',
        reason: 'GuestPaymentNotAuthorized',
        notice: null,
      },
    ],
    [
      'guest not authorized on a free tariff',
      { guestStatus: 'expired', sessionTariff: freeTariff },
      {
        kind: 'stop',
        why: 'guest_not_authorized',
        reason: 'GuestPaymentNotAuthorized',
        notice: null,
      },
    ],
    [
      'no driver, no guest session, no roaming',
      {},
      { kind: 'stop', why: 'anonymous', reason: 'AnonymousSession', notice: null },
    ],
    [
      'no driver on a free tariff',
      { sessionTariff: freeTariff },
      { kind: 'stop', why: 'anonymous', reason: 'AnonymousSession', notice: null },
    ],
  ])('plans %s', (_name, overrides, expected) => {
    expect(planPaymentGate({ ...input, ...overrides })).toEqual(expected);
  });

  const account: SessionBilling = { mode: 'account', fleetId: 'flt-1', fleetName: 'Acme' };
  const card: SessionBilling = { mode: 'card', fleetId: null, fleetName: null };

  it.each<[string, Partial<PaymentGateInput>, SessionBilling, PaymentGateDecision]>([
    [
      'an account driver on a priced tariff (no hold)',
      { driverId: 'drv-1' },
      account,
      { kind: 'allow', why: 'account' },
    ],
    [
      'an account driver on a free tariff',
      { driverId: 'drv-1', sessionTariff: freeTariff },
      account,
      { kind: 'allow', why: 'account' },
    ],
    [
      'a prepaid token of an account driver (prepaid wins)',
      { driverId: 'drv-1', prepaidBalanceCents: 500 },
      account,
      { kind: 'allow', why: 'prepaid_funded' },
    ],
    [
      'a roaming session with an account stamp (roaming wins)',
      { driverId: 'drv-1', isRoaming: true },
      account,
      { kind: 'allow', why: 'roaming' },
    ],
    [
      'a card stamp on a priced tariff',
      { driverId: 'drv-1' },
      card,
      { kind: 'hold', driverId: 'drv-1' },
    ],
    [
      'an account stamp without a driver (anonymous)',
      {},
      account,
      { kind: 'stop', why: 'anonymous', reason: 'AnonymousSession', notice: null },
    ],
  ])('plans %s', (_name, overrides, billing, expected) => {
    expect(planPaymentGate({ ...input, ...overrides }, billing)).toEqual(expected);
  });

  it.each<[FleetCreditCheck['level'], PaymentGateDecision]>([
    ['ok', { kind: 'allow', why: 'account' }],
    ['warning', { kind: 'allow', why: 'account' }],
    [
      'reached',
      {
        kind: 'stop',
        why: 'account_credit_limit',
        reason: 'AccountCreditLimit',
        fleetId: 'flt-1',
        notice: null,
      },
    ],
  ])('plans an account start with the fleet credit %s', (level, expected) => {
    expect(
      planPaymentGate({ ...input, driverId: 'drv-1' }, account, {
        fleetId: 'flt-1',
        level,
      }),
    ).toEqual(expected);
  });

  describe('a fleet card with a monthly spending limit', () => {
    const memberCard = { ...input, driverId: 'drv-1', tokenId: 'dtk-1' };

    it('stops a session the card limit leaves no ceiling, whoever holds the card', () => {
      const stop = {
        kind: 'stop',
        why: 'card_monthly_limit',
        reason: 'CardMonthlyLimit',
        tokenId: 'dtk-1',
        notice: null,
      };
      expect(planPaymentGate(memberCard, card, null, null, null, 'card_spend')).toEqual(stop);
      expect(planPaymentGate(memberCard, account, null, null, null, 'card_spend')).toEqual(stop);
      expect(
        planPaymentGate(
          { ...input, driverId: null, fleetCardFleetId: 'flt-1', tokenId: 'dtk-1' },
          account,
          null,
          null,
          null,
          'card_spend',
        ),
      ).toEqual(stop);
    });

    it('lets a session with limit left go on to the usual decision', () => {
      expect(planPaymentGate(memberCard, account)).toEqual({ kind: 'allow', why: 'account' });
    });
  });

  describe('a fleet card no member holds', () => {
    const fleetCard = { ...input, driverId: null, fleetCardFleetId: 'flt-1' };

    it('runs on account to its fleet, whatever the tariff', () => {
      expect(planPaymentGate(fleetCard, account)).toEqual({ kind: 'allow', why: 'account' });
    });

    it('stops at the fleet credit limit like an account session', () => {
      expect(
        planPaymentGate(fleetCard, account, {
          fleetId: 'flt-1',
          level: 'reached',
        }),
      ).toMatchObject({ kind: 'stop', why: 'account_credit_limit', fleetId: 'flt-1' });
    });

    it('stops with MissingPaymentMethod when the fleet cannot bill it (no stamp)', () => {
      expect(planPaymentGate(fleetCard, null)).toEqual({
        kind: 'stop',
        why: 'fleet_card_not_billable',
        reason: 'MissingPaymentMethod',
        fleetId: 'flt-1',
        notice: null,
      });
    });

    it('keeps prepaid first: a funded prepaid fleet card is allowed', () => {
      expect(planPaymentGate({ ...fleetCard, prepaidBalanceCents: 500 }, null)).toEqual({
        kind: 'allow',
        why: 'prepaid_funded',
      });
    });
  });

  it('stops an account start the credit leaves too little for, below the limit', () => {
    const plan = (refusedBy: 'fleet_credit' | null) =>
      planPaymentGate(
        { ...input, driverId: 'drv-1' },
        account,
        { fleetId: 'flt-1', level: 'ok' },
        null,
        null,
        refusedBy,
      );
    expect(plan('fleet_credit')).toEqual({
      kind: 'stop',
      why: 'account_credit_limit',
      reason: 'AccountCreditLimit',
      fleetId: 'flt-1',
      notice: null,
    });
    expect(plan(null)).toEqual({ kind: 'allow', why: 'account' });
  });

  it('ignores the credit check for a prepaid token of an account driver', () => {
    expect(
      planPaymentGate({ ...input, driverId: 'drv-1', prepaidBalanceCents: 500 }, account, {
        fleetId: 'flt-1',
        level: 'reached',
      }),
    ).toEqual({ kind: 'allow', why: 'prepaid_funded' });
  });
});

describe('decideAfterHold', () => {
  it.each<[HoldOutcome, PaymentGateDecision]>([
    [
      { outcome: 'authorized', paymentRecordId: 1, paymentId: 'pi_1' },
      { kind: 'allow', why: 'hold_authorized' },
    ],
    [
      { outcome: 'exists', paymentRecordId: 1, status: 'pre_authorized' },
      { kind: 'allow', why: 'hold_exists' },
    ],
    [
      { outcome: 'exists', paymentRecordId: 1, status: 'pending' },
      { kind: 'allow', why: 'hold_exists' },
    ],
    [
      { outcome: 'exists', paymentRecordId: 1, status: 'captured' },
      { kind: 'allow', why: 'hold_exists' },
    ],
    [
      { outcome: 'exists', paymentRecordId: 1, status: 'failed' },
      {
        kind: 'stop',
        why: 'hold_terminal',
        reason: 'PaymentFailed',
        status: 'failed',
        notice: null,
      },
    ],
    [
      { outcome: 'exists', paymentRecordId: 1, status: 'cancelled' },
      {
        kind: 'stop',
        why: 'hold_terminal',
        reason: 'PaymentFailed',
        status: 'cancelled',
        notice: null,
      },
    ],
    [
      // The hold runs only while a provider is
      // active, so a card saved with a provider that is gone stops the
      // session and asks for a card.
      { outcome: 'not_configured', providerId: 'adyen' },
      {
        kind: 'stop',
        why: 'no_payment_method',
        reason: 'MissingPaymentMethod',
        notice: { kind: 'missingPaymentMethod', driverId: 'drv-1' },
      },
    ],
    [
      { outcome: 'no_method' },
      {
        kind: 'stop',
        why: 'no_payment_method',
        reason: 'MissingPaymentMethod',
        notice: { kind: 'missingPaymentMethod', driverId: 'drv-1' },
      },
    ],
    [
      { outcome: 'declined', reason: 'card_declined', paymentRecordId: 7, failure: 'declined' },
      {
        kind: 'stop',
        why: 'hold_declined',
        reason: 'PaymentFailed',
        failure: 'declined',
        notice: { kind: 'preAuthFailed', driverId: 'drv-1', reason: 'card_declined' },
      },
    ],
    [
      {
        outcome: 'declined',
        reason: 'provider unreachable',
        paymentRecordId: 7,
        failure: 'provider_error',
      },
      {
        kind: 'stop',
        why: 'hold_declined',
        reason: 'PaymentFailed',
        failure: 'provider_error',
        notice: { kind: 'preAuthFailed', driverId: 'drv-1', reason: 'provider unreachable' },
      },
    ],
    [
      {
        outcome: 'declined',
        reason: 'Payout account not ready',
        paymentRecordId: null,
        failure: 'declined',
        code: 'payout_account_not_ready',
      },
      {
        kind: 'stop',
        why: 'hold_declined',
        reason: 'PaymentFailed',
        failure: 'declined',
        notice: { kind: 'preAuthFailed', driverId: 'drv-1', reason: 'Payout account not ready' },
      },
    ],
    [
      { outcome: 'record_failed', reason: 'insert failed' },
      {
        kind: 'stop',
        why: 'hold_record_failed',
        reason: 'PaymentFailed',
        notice: {
          kind: 'preAuthFailed',
          driverId: 'drv-1',
          reason: 'Payment recording failed. Please contact support.',
        },
      },
    ],
  ])('decides $outcome', (outcome, expected) => {
    expect(decideAfterHold(outcome, 'drv-1')).toEqual(expected);
  });

  it('throws on an unknown outcome instead of returning no decision', () => {
    const unknown = { outcome: 'surprise' } as unknown as HoldOutcome;
    expect(() => decideAfterHold(unknown, 'drv-1')).toThrow('Unknown hold outcome: surprise');
  });
});

describe('runPaymentGate', () => {
  let logger: {
    warn: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
    debug: ReturnType<typeof vi.fn>;
  };
  let deps: ProjectionDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    calls.length = 0;
    mockDriverPayment.mockResolvedValue({ kind: 'ready' });
    mockStopSessionForPayment.mockImplementation(() => {
      calls.push('stop');
      return Promise.resolve();
    });
    mockDispatchDriverNotification.mockResolvedValue(undefined);
    mockDispatchSystemNotification.mockResolvedValue(undefined);
    mockStampSessionBilling.mockResolvedValue({ mode: 'card', fleetId: null, fleetName: null });
    mockCheckFleetCreditLimit.mockResolvedValue(null);
    mockDispatchFleetCreditLimitNotices.mockResolvedValue(null);
    mockSessionGroupHasPaidTariff.mockResolvedValue(false);
    mockCheckUsageLimits.mockResolvedValue(null);
    mockLoadCardChargePlace.mockResolvedValue(null);
    mockStartUnderLimits.mockResolvedValue(null);
    mockDispatchUsageLimitNotices.mockResolvedValue(undefined);
    logger = {
      warn: vi.fn(() => calls.push('log')),
      error: vi.fn(() => calls.push('log')),
      debug: vi.fn(),
    };
    deps = {
      // No booked reservation terms unless a test queues them.
      sql: vi.fn(() => Promise.resolve([])),
      eventBus: { track: vi.fn(() => calls.push('track')) },
      pubsub: {
        publish: vi.fn(() => {
          calls.push('publish');
          return Promise.resolve();
        }),
      },
      logger,
      payments: {},
      // The refresh event names the session's station and site.
      lookups: {
        resolveStationUuid: vi.fn(() => Promise.resolve('sta_1')),
        resolveSiteId: vi.fn(() => Promise.resolve('sit_1')),
      },
      notify: {},
    } as unknown as ProjectionDeps;
  });

  it.each<[string, Partial<PaymentGateInput>]>([
    ['a card driver on a priced tariff', { driverId: 'drv-1' }],
    [
      'a reserved card driver on a reservation fee tariff',
      { driverId: 'drv-1', sessionTariff: reservationFeeTariff, reserved: true },
    ],
  ])(
    'skips the hold with a warning when no payment provider is active, for %s',
    async (_name, overrides) => {
      mockDriverPayment.mockResolvedValue({ kind: 'off' });

      const decision = await runPaymentGate(deps, { ...input, ...overrides });

      expect(decision).toEqual({ kind: 'allow', why: 'payments_off' });
      expect(mockDriverPayment).toHaveBeenCalledWith('drv-1', logger);
      expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
      expect(mockStopSessionForPayment).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        { sessionId: 'sess-1' },
        'No active payment provider; session not pre-authorized',
      );
      expect(logger.error).not.toHaveBeenCalled();
    },
  );

  it('stamps a fleet card session on account to its fleet and reserves its credit', async () => {
    mockStampFleetCardBilling.mockResolvedValue({
      mode: 'account',
      fleetId: 'flt-1',
      fleetName: 'Acme',
    });
    mockCheckFleetCreditLimit.mockResolvedValue(null);

    const decision = await runPaymentGate(deps, { ...input, fleetCardFleetId: 'flt-1' });

    expect(decision).toEqual({ kind: 'allow', why: 'account' });
    expect(mockStampFleetCardBilling).toHaveBeenCalledWith(deps.sql, 'sess-1', 'flt-1');
    expect(mockStampSessionBilling).not.toHaveBeenCalled();
    expect(mockCheckFleetCreditLimit).toHaveBeenCalledWith(deps.sql, 'flt-1', {
      excludeSessionId: 'sess-1',
    });
    expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
  });

  it('stops a fleet card session whose fleet cannot bill it as MissingPaymentMethod', async () => {
    mockStampFleetCardBilling.mockResolvedValue(null);

    const decision = await runPaymentGate(deps, { ...input, fleetCardFleetId: 'flt-1' });

    expect(decision).toMatchObject({ kind: 'stop', why: 'fleet_card_not_billable' });
    expect(mockStopSessionForPayment).toHaveBeenCalledWith(
      deps,
      expect.objectContaining({ sessionId: 'sess-1' }),
      'MissingPaymentMethod',
      expect.anything(),
    );
    expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
  });

  it("stamps a member's fleet card session on account to the card's fleet, never by the member's billing", async () => {
    mockStampFleetCardBilling.mockResolvedValue({
      mode: 'account',
      fleetId: 'flt-card',
      fleetName: 'Card Fleet',
    });
    mockCheckFleetCreditLimit.mockResolvedValue(null);

    const decision = await runPaymentGate(deps, {
      ...input,
      driverId: 'drv-1',
      fleetCardFleetId: 'flt-card',
    });

    expect(decision).toEqual({ kind: 'allow', why: 'account' });
    expect(mockStampFleetCardBilling).toHaveBeenCalledWith(deps.sql, 'sess-1', 'flt-card');
    expect(mockStampSessionBilling).not.toHaveBeenCalled();
    expect(mockCheckFleetCreditLimit).toHaveBeenCalledWith(deps.sql, 'flt-card', {
      excludeSessionId: 'sess-1',
    });
    expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
  });

  it("stops a member's fleet card session while its fleet does not bill on account, never charging the member", async () => {
    mockStampFleetCardBilling.mockResolvedValue(null);

    const decision = await runPaymentGate(deps, {
      ...input,
      driverId: 'drv-1',
      fleetCardFleetId: 'flt-card',
    });

    expect(decision).toMatchObject({
      kind: 'stop',
      why: 'fleet_card_not_billable',
      reason: 'MissingPaymentMethod',
    });
    expect(mockStampSessionBilling).not.toHaveBeenCalled();
    expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
  });

  it('never stamps a prepaid fleet card session', async () => {
    const decision = await runPaymentGate(deps, {
      ...input,
      fleetCardFleetId: 'flt-1',
      prepaidBalanceCents: 500,
    });
    expect(decision).toEqual({ kind: 'allow', why: 'prepaid_funded' });
    expect(mockStampFleetCardBilling).not.toHaveBeenCalled();
  });

  it('stops the session unbilled when the selected provider is not usable in this process', async () => {
    mockDriverPayment.mockResolvedValue({ kind: 'provider_unavailable', providerId: 'stripe' });

    const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });

    expect(decision).toEqual({
      kind: 'stop',
      why: 'provider_unavailable',
      reason: 'PaymentFailed',
      providerId: 'stripe',
      notice: null,
    });
    expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
    expect(mockStopSessionForPayment).toHaveBeenCalledTimes(1);
    expect(mockStopSessionForPayment.mock.calls[0]?.[2]).toBe('PaymentFailed');
    expect(logger.error).toHaveBeenCalledWith(
      { sessionId: 'sess-1', providerId: 'stripe' },
      'Selected payment provider is not usable in this process, stopping session unbilled',
    );
  });

  it('stops with the notice before any provider call when the driver has no payment method', async () => {
    mockDriverPayment.mockResolvedValue({ kind: 'no_payment_method' });
    const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });
    expect(decision).toMatchObject({
      kind: 'stop',
      why: 'no_payment_method',
      notice: { kind: 'missingPaymentMethod', driverId: 'drv-1' },
    });
    expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
  });

  it('logs at warn, stops, then tracks the notice, then publishes, for a declined hold', async () => {
    mockAuthorizeSessionHold.mockResolvedValue({
      outcome: 'declined',
      reason: 'card_declined',
      paymentRecordId: 7,
      failure: 'declined',
    });

    const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });

    expect(decision).toMatchObject({ kind: 'stop', why: 'hold_declined' });
    expect(calls).toEqual(['log', 'stop', 'track', 'publish']);
    // Ids and the site only: the decline reason stays off the operator stream.
    expect(vi.mocked(deps.pubsub.publish).mock.calls).toEqual([
      [
        'csms_events',
        JSON.stringify({
          eventType: 'payment.preAuthFailed',
          stationId: 'sta_1',
          siteId: 'sit_1',
          sessionId: 'sess-1',
        }),
      ],
    ]);
    expect(logger.warn).toHaveBeenCalledWith(
      { sessionId: 'sess-1', reason: 'card_declined' },
      'Auto pre-auth declined, stopping session',
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs at error and stops when the provider call failed', async () => {
    mockAuthorizeSessionHold.mockResolvedValue({
      outcome: 'declined',
      reason: 'provider unreachable',
      paymentRecordId: 7,
      failure: 'provider_error',
    });

    const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });

    expect(decision).toMatchObject({ kind: 'stop', why: 'hold_declined' });
    expect(calls).toEqual(['log', 'stop', 'track', 'publish']);
    expect(logger.error).toHaveBeenCalledWith(
      { sessionId: 'sess-1', reason: 'provider unreachable' },
      'Auto pre-auth failed, stopping session',
    );
  });

  it.each(['failed', 'cancelled'] as const)(
    'logs at warn and stops with PaymentFailed, without a notice, when the hold record is %s',
    async (status) => {
      mockAuthorizeSessionHold.mockResolvedValue({
        outcome: 'exists',
        paymentRecordId: 3,
        status,
      });

      const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });

      expect(decision).toEqual({
        kind: 'stop',
        why: 'hold_terminal',
        reason: 'PaymentFailed',
        status,
        notice: null,
      });
      expect(calls).toEqual(['log', 'stop']);
      expect(mockStopSessionForPayment).toHaveBeenCalledWith(
        deps,
        expect.objectContaining({ sessionId: 'sess-1' }),
        'PaymentFailed',
        { transactionEnded: false, startRefused: false },
      );
      expect(logger.warn).toHaveBeenCalledWith(
        { sessionId: 'sess-1', status },
        'Session hold record is not valid, stopping session',
      );
    },
  );

  it('allows the session when the existing hold record is pre-authorized', async () => {
    mockAuthorizeSessionHold.mockResolvedValue({
      outcome: 'exists',
      paymentRecordId: 3,
      status: 'pre_authorized',
    });

    const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });

    expect(decision).toEqual({ kind: 'allow', why: 'hold_exists' });
    expect(mockStopSessionForPayment).not.toHaveBeenCalled();
  });

  it('logs, stops, then tracks the notice, for a guest without an authorized payment', async () => {
    const decision = await runPaymentGate(deps, {
      ...input,
      guestStatus: 'pending_payment',
      guestEmail: 'g@example.com',
    });

    expect(decision).toMatchObject({ kind: 'stop', why: 'guest_not_authorized' });
    // The guest notice has no csms_events publish.
    expect(calls).toEqual(['log', 'stop', 'track']);
    expect(mockDispatchSystemNotification).toHaveBeenCalledTimes(1);
  });

  it("emails the guest notice in the guest's checkout language", async () => {
    mockDispatchSystemNotification.mockClear();
    await runPaymentGate(deps, {
      ...input,
      guestStatus: 'pending_payment',
      guestEmail: 'g@example.com',
      guestLanguage: 'zh-TW',
    });

    expect(mockDispatchSystemNotification).toHaveBeenCalledWith(
      expect.anything(),
      'payment.PreAuthFailed',
      { email: 'g@example.com', language: 'zh-TW' },
      expect.anything(),
      expect.anything(),
    );
  });

  it.each<[string, Partial<PaymentGateInput>, PaymentGateDecision['kind']]>([
    ['a guest without an authorized payment', { guestStatus: 'pending_payment' }, 'stop'],
    ['an authorized guest', { guestStatus: 'payment_authorized', guestHasHold: true }, 'allow'],
    ['an anonymous session', {}, 'stop'],
    ['a roaming session', { isRoaming: true, driverId: 'drv-1' }, 'allow'],
    ['a funded prepaid token', { driverId: 'drv-1', prepaidBalanceCents: 500 }, 'allow'],
    ['a prepaid token without credit', { driverId: 'drv-1', prepaidBalanceCents: 0 }, 'stop'],
    ['a card driver on a free tariff', { driverId: 'drv-1', sessionTariff: freeTariff }, 'allow'],
  ])('never reads the active provider for %s', async (_name, overrides, kind) => {
    const decision = await runPaymentGate(deps, { ...input, ...overrides });

    expect(decision.kind).toBe(kind);
    expect(mockDriverPayment).not.toHaveBeenCalled();
    expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
  });

  it('places the hold when a payment provider is active', async () => {
    mockAuthorizeSessionHold.mockResolvedValue({
      outcome: 'authorized',
      paymentRecordId: 1,
      paymentId: 'pi_1',
    });

    const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });

    expect(decision).toEqual({ kind: 'allow', why: 'hold_authorized' });
    expect(mockDriverPayment).toHaveBeenCalledWith('drv-1', logger);
    expect(mockAuthorizeSessionHold).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('stamps an account driver and allows the session without a provider or a hold', async () => {
    mockStampSessionBilling.mockResolvedValue({
      mode: 'account',
      fleetId: 'flt-1',
      fleetName: 'Acme',
    });
    mockDriverPayment.mockResolvedValue({ kind: 'off' });

    const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });

    expect(decision).toEqual({ kind: 'allow', why: 'account' });
    expect(mockStampSessionBilling).toHaveBeenCalledWith(deps.sql, 'sess-1', 'drv-1');
    expect(mockDriverPayment).not.toHaveBeenCalled();
    expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
    expect(mockStopSessionForPayment).not.toHaveBeenCalled();
  });

  function usageCheck(kind: string, scope: string, limit: number, used: number): unknown {
    const state = { kind, scope, limit, used };
    return {
      states: [state],
      reached: used >= limit ? state : null,
      alertPercent: 80,
      energyLimitWh: null,
    };
  }

  describe('fleet usage limits and charge scope', () => {
    beforeEach(() => {
      mockStampSessionBilling.mockResolvedValue({
        mode: 'account',
        fleetId: 'flt-1',
        fleetName: 'Acme',
      });
    });

    it.each([
      ['daily_sessions', 'fleet'],
      ['concurrent_sessions', 'fleet'],
      ['energy', 'fleet'],
      ['pool_spend', 'fleet'],
      ['member_spend', 'member'],
    ])('stops an account start at a reached %s limit as UsageLimit', async (kind, scope) => {
      mockCheckUsageLimits.mockResolvedValue(usageCheck(kind, scope, 10, 10));

      const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });

      expect(decision).toEqual({
        kind: 'stop',
        why: 'usage_limit',
        reason: 'UsageLimit',
        limitKind: kind,
        limitScope: scope,
        notice: null,
      });
      expect(mockCheckUsageLimits).toHaveBeenCalledWith(
        deps.sql,
        { tokenId: null, fleetId: 'flt-1', driverId: 'drv-1' },
        { reserveForSessionId: 'sess-1' },
      );
      expect(mockStopSessionForPayment).toHaveBeenCalledWith(
        deps,
        expect.objectContaining({ sessionId: 'sess-1' }),
        'UsageLimit',
        { transactionEnded: false, startRefused: false },
      );
      expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
    });

    it('passes a refused 1.6 start to the stop for a usage limit', async () => {
      mockCheckUsageLimits.mockResolvedValue(usageCheck('daily_sessions', 'fleet', 1, 1));
      await runPaymentGate(deps, { ...input, driverId: 'drv-1', startRefused: true });
      expect(mockStopSessionForPayment).toHaveBeenCalledWith(
        deps,
        expect.anything(),
        'UsageLimit',
        { transactionEnded: false, startRefused: true },
      );
    });

    it('allows below the limits and sends the usage alerts', async () => {
      const check = usageCheck('pool_spend', 'fleet', 10_000, 8_500);
      mockCheckUsageLimits.mockResolvedValue(check);

      const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });

      expect(decision).toEqual({ kind: 'allow', why: 'account' });
      expect(mockDispatchUsageLimitNotices).toHaveBeenCalledWith(
        check,
        { tokenId: null, fleetId: 'flt-1', driverId: 'drv-1', cardFleetId: null },
        { templatesDirs: [] },
        logger,
      );
      expect(mockStopSessionForPayment).not.toHaveBeenCalled();
    });

    it('fails the gate when the usage check fails (P9: critical)', async () => {
      mockCheckUsageLimits.mockRejectedValue(new Error('db down'));
      await expect(runPaymentGate(deps, { ...input, driverId: 'drv-1' })).rejects.toThrow(
        'db down',
      );
      expect(mockStopSessionForPayment).not.toHaveBeenCalled();
      expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
    });

    it("checks a fleet card's own limits under its fleet, never the member's", async () => {
      mockStampFleetCardBilling.mockResolvedValue({
        mode: 'account',
        fleetId: 'flt-card',
        fleetName: 'Card Fleet',
      });
      mockLoadCardChargePlace.mockResolvedValue({ allowed: true });
      await runPaymentGate(deps, {
        ...input,
        driverId: 'drv-1',
        tokenId: 'tok-1',
        fleetCardFleetId: 'flt-card',
      });
      expect(mockStampSessionBilling).not.toHaveBeenCalled();
      expect(mockCheckUsageLimits).toHaveBeenCalledWith(
        deps.sql,
        { tokenId: 'tok-1', fleetId: 'flt-card', driverId: 'drv-1' },
        { reserveForSessionId: 'sess-1' },
      );
    });

    it('stops a fleet card outside its charge scope without checking usage', async () => {
      mockStampFleetCardBilling.mockResolvedValue({
        mode: 'account',
        fleetId: 'flt-card',
        fleetName: 'Card Fleet',
      });
      mockLoadCardChargePlace.mockResolvedValue({ allowed: false });

      const decision = await runPaymentGate(deps, {
        ...input,
        tokenId: 'tok-1',
        fleetCardFleetId: 'flt-card',
      });

      expect(decision).toEqual({
        kind: 'stop',
        why: 'card_charge_scope',
        reason: 'CardChargeScope',
        tokenId: 'tok-1',
        notice: null,
      });
      expect(mockLoadCardChargePlace).toHaveBeenCalledWith(deps.sql, 'tok-1', 'station-uuid');
      expect(mockCheckUsageLimits).not.toHaveBeenCalled();
      expect(mockStopSessionForPayment).toHaveBeenCalledWith(
        deps,
        expect.anything(),
        'CardChargeScope',
        expect.anything(),
      );
    });

    it("stops a member's account start outside the scope of its fleet cards (I1)", async () => {
      mockLoadMemberChargePlace.mockResolvedValue({ allowed: false });

      const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });

      expect(decision).toEqual({
        kind: 'stop',
        why: 'card_charge_scope',
        reason: 'CardChargeScope',
        tokenId: null,
        notice: null,
      });
      expect(mockLoadMemberChargePlace).toHaveBeenCalledWith(
        deps.sql,
        'drv-1',
        'flt-1',
        'station-uuid',
      );
      expect(mockCheckUsageLimits).not.toHaveBeenCalled();
      expect(mockStopSessionForPayment).toHaveBeenCalledWith(
        deps,
        expect.anything(),
        'CardChargeScope',
        expect.anything(),
      );
    });

    it("allows a member's account start inside the scope of its fleet cards", async () => {
      mockLoadMemberChargePlace.mockResolvedValue({ allowed: true });
      mockCheckUsageLimits.mockResolvedValue(null);
      const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });
      expect(decision).toEqual({ kind: 'allow', why: 'account' });
    });

    it('never reads the member scope for a fleet card session or a card-paid one', async () => {
      mockStampFleetCardBilling.mockResolvedValue({
        mode: 'account',
        fleetId: 'flt-card',
        fleetName: 'Card Fleet',
      });
      mockLoadCardChargePlace.mockResolvedValue({ allowed: true });
      await runPaymentGate(deps, {
        ...input,
        driverId: 'drv-1',
        tokenId: 'tok-1',
        fleetCardFleetId: 'flt-card',
      });
      mockStampSessionBilling.mockResolvedValue({ mode: 'card' });
      await runPaymentGate(deps, { ...input, driverId: 'drv-1' });
      expect(mockLoadMemberChargePlace).not.toHaveBeenCalled();
    });

    it('fails the gate when the member scope read fails (critical)', async () => {
      mockLoadMemberChargePlace.mockRejectedValue(new Error('db down'));
      await expect(runPaymentGate(deps, { ...input, driverId: 'drv-1' })).rejects.toThrow(
        'db down',
      );
      expect(mockStopSessionForPayment).not.toHaveBeenCalled();
    });

    it('fails the gate when the charge scope read fails (critical)', async () => {
      mockStampFleetCardBilling.mockResolvedValue({
        mode: 'account',
        fleetId: 'flt-card',
        fleetName: 'Card Fleet',
      });
      mockLoadCardChargePlace.mockRejectedValue(new Error('db down'));
      await expect(
        runPaymentGate(deps, { ...input, tokenId: 'tok-1', fleetCardFleetId: 'flt-card' }),
      ).rejects.toThrow('db down');
      expect(mockStopSessionForPayment).not.toHaveBeenCalled();
    });

    it.each<[string, Partial<PaymentGateInput>]>([
      ['roaming', { isRoaming: true }],
      ['prepaid', { prepaidBalanceCents: 500 }],
    ])('checks no usage limit for a %s session', async (_label, extra) => {
      await runPaymentGate(deps, { ...input, driverId: 'drv-1', ...extra });
      expect(mockCheckUsageLimits).not.toHaveBeenCalled();
    });

    it('checks no usage limit for a card-paid driver without a fleet card', async () => {
      mockStampSessionBilling.mockResolvedValue({ mode: 'card', fleetId: null, fleetName: null });
      mockAuthorizeSessionHold.mockResolvedValue({ outcome: 'authorized' });
      await runPaymentGate(deps, { ...input, driverId: 'drv-1' });
      expect(mockCheckUsageLimits).not.toHaveBeenCalled();
    });
  });

  function creditCheck(level: FleetCreditCheck['level'], totalCents: number): FleetCreditCheck {
    return {
      fleetId: 'flt-1',
      fleetName: 'Acme',
      limitCents: 10_000,
      warningPercent: 80,
      exposure: {
        unbilledCents: totalCents,
        invoicedCents: 0,
        runningCents: 0,
        totalCents,
        currency: 'EUR',
      },
      level,
      remainingCents: Math.max(10_000 - totalCents, 0),
    };
  }

  it('reads the billing fleet credit without the session and starts it under its limits', async () => {
    mockStampSessionBilling.mockResolvedValue({
      mode: 'account',
      fleetId: 'flt-1',
      fleetName: 'Acme',
    });
    mockCheckFleetCreditLimit.mockResolvedValue(creditCheck('ok', 1000));

    const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });

    expect(decision).toEqual({ kind: 'allow', why: 'account' });
    expect(mockCheckFleetCreditLimit).toHaveBeenCalledWith(deps.sql, 'flt-1', {
      excludeSessionId: 'sess-1',
    });
    expect(mockStartUnderLimits).toHaveBeenCalledWith(deps.sql, 'sess-1');
    expect(mockDispatchFleetCreditLimitNotices).not.toHaveBeenCalled();
  });

  it('stops a start a money limit leaves too little for, under the name of the limit', async () => {
    mockStampSessionBilling.mockResolvedValue({
      mode: 'account',
      fleetId: 'flt-1',
      fleetName: 'Acme',
    });
    mockCheckFleetCreditLimit.mockResolvedValue(creditCheck('ok', 1000));
    mockCheckUsageLimits.mockResolvedValue({
      states: [{ kind: 'pool_spend', scope: 'fleet', limit: 1000, used: 990 }],
      reached: null,
      alertPercent: 80,
      energyLimitWh: null,
    });
    const refused = async (refusedBy: string) => {
      mockStartUnderLimits.mockResolvedValue({
        ceilingCents: 0,
        refusal: { kind: refusedBy, limitCents: 1000, usedCents: 990 },
      });
      return runPaymentGate(deps, { ...input, driverId: 'drv-1', tokenId: 'tok-1' });
    };
    expect(await refused('fleet_credit')).toMatchObject({ reason: 'AccountCreditLimit' });
    expect(await refused('fleet_spend')).toMatchObject({
      reason: 'UsageLimit',
      limitKind: 'pool_spend',
      limitScope: 'fleet',
    });
    expect(await refused('card_spend')).toMatchObject({ reason: 'CardMonthlyLimit' });
    // The fleet is told that too little is left for another car.
    expect(mockDispatchTooLittleLeftNotice).toHaveBeenCalledTimes(3);
    expect(mockDispatchTooLittleLeftNotice).toHaveBeenCalledWith(
      { kind: 'fleet_credit', limitCents: 1000, usedCents: 990 },
      { tokenId: null, fleetId: 'flt-1', driverId: 'drv-1', cardFleetId: null },
      { templatesDirs: [] },
      logger,
    );
    expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
  });

  it('takes nothing from the other sessions for a start something else stops', async () => {
    mockStampSessionBilling.mockResolvedValue({
      mode: 'account',
      fleetId: 'flt-1',
      fleetName: 'Acme',
    });
    mockCheckFleetCreditLimit.mockResolvedValue(creditCheck('reached', 10_000));
    await runPaymentGate(deps, { ...input, driverId: 'drv-1' });
    mockCheckFleetCreditLimit.mockResolvedValue(null);
    mockCheckUsageLimits.mockResolvedValue(usageCheck('daily_sessions', 'fleet', 1, 1));
    await runPaymentGate(deps, { ...input, driverId: 'drv-1' });
    expect(mockStartUnderLimits).not.toHaveBeenCalled();
  });

  it('fails the gate when the limits cannot be read (P9: critical)', async () => {
    mockStampSessionBilling.mockResolvedValue({
      mode: 'account',
      fleetId: 'flt-1',
      fleetName: 'Acme',
    });
    mockStartUnderLimits.mockRejectedValue(new Error('db down'));
    await expect(runPaymentGate(deps, { ...input, driverId: 'drv-1' })).rejects.toThrow('db down');
    expect(mockStopSessionForPayment).not.toHaveBeenCalled();
  });

  it('allows an account start at the warning percent and notifies the fleet', async () => {
    mockStampSessionBilling.mockResolvedValue({
      mode: 'account',
      fleetId: 'flt-1',
      fleetName: 'Acme',
    });
    const check = creditCheck('warning', 8500);
    mockCheckFleetCreditLimit.mockResolvedValue(check);

    const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });

    expect(decision).toEqual({ kind: 'allow', why: 'account' });
    expect(mockDispatchFleetCreditLimitNotices).toHaveBeenCalledWith(
      check,
      { templatesDirs: [] },
      logger,
    );
    expect(mockStopSessionForPayment).not.toHaveBeenCalled();
  });

  it('passes a refused start to the stop only for a credit limit stop', async () => {
    mockStampSessionBilling.mockResolvedValue({
      mode: 'account',
      fleetId: 'flt-1',
      fleetName: 'Acme',
    });
    mockCheckFleetCreditLimit.mockResolvedValue(creditCheck('reached', 10_000));

    await runPaymentGate(deps, { ...input, driverId: 'drv-1', startRefused: true });

    expect(mockStopSessionForPayment).toHaveBeenCalledWith(
      deps,
      expect.objectContaining({ sessionId: 'sess-1' }),
      'AccountCreditLimit',
      { transactionEnded: false, startRefused: true },
    );
  });

  it('stops an account start at the credit limit and notifies the fleet', async () => {
    mockStampSessionBilling.mockResolvedValue({
      mode: 'account',
      fleetId: 'flt-1',
      fleetName: 'Acme',
    });
    const check = creditCheck('reached', 10_000);
    mockCheckFleetCreditLimit.mockResolvedValue(check);

    const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });

    expect(decision).toEqual({
      kind: 'stop',
      why: 'account_credit_limit',
      reason: 'AccountCreditLimit',
      fleetId: 'flt-1',
      notice: null,
    });
    expect(mockStopSessionForPayment).toHaveBeenCalledWith(
      deps,
      {
        sessionId: 'sess-1',
        transactionId: 'tx-1',
        ocppStationId: 'CS-1',
        stationDbId: 'station-uuid',
      },
      'AccountCreditLimit',
      { transactionEnded: false, startRefused: false },
    );
    expect(mockDispatchFleetCreditLimitNotices).toHaveBeenCalledWith(
      check,
      { templatesDirs: [] },
      logger,
    );
    expect(logger.warn).toHaveBeenCalledWith(
      { sessionId: 'sess-1', fleetId: 'flt-1' },
      'Fleet credit limit reached, stopping account session',
    );
    expect(mockDispatchDriverNotification).not.toHaveBeenCalled();
    expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
  });

  it('fails the gate when the credit check fails (P9)', async () => {
    mockStampSessionBilling.mockResolvedValue({
      mode: 'account',
      fleetId: 'flt-1',
      fleetName: 'Acme',
    });
    mockCheckFleetCreditLimit.mockRejectedValue(new Error('db down'));

    await expect(runPaymentGate(deps, { ...input, driverId: 'drv-1' })).rejects.toThrow('db down');
    expect(mockStopSessionForPayment).not.toHaveBeenCalled();
  });

  it('checks no credit limit for a card driver', async () => {
    mockAuthorizeSessionHold.mockResolvedValue({
      outcome: 'authorized',
      paymentRecordId: 1,
      paymentId: 'pi_1',
    });
    await runPaymentGate(deps, { ...input, driverId: 'drv-1' });
    expect(mockCheckFleetCreditLimit).not.toHaveBeenCalled();
  });

  it('stamps a card driver before the hold', async () => {
    mockAuthorizeSessionHold.mockResolvedValue({
      outcome: 'authorized',
      paymentRecordId: 1,
      paymentId: 'pi_1',
    });

    const decision = await runPaymentGate(deps, { ...input, driverId: 'drv-1' });

    expect(decision).toEqual({ kind: 'allow', why: 'hold_authorized' });
    expect(mockStampSessionBilling).toHaveBeenCalledTimes(1);
    expect(mockStampSessionBilling.mock.invocationCallOrder[0]).toBeLessThan(
      mockAuthorizeSessionHold.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it.each<[string, Partial<PaymentGateInput>]>([
    ['a prepaid token', { driverId: 'drv-1', prepaidBalanceCents: 500 }],
    ['a roaming session', { driverId: 'drv-1', isRoaming: true }],
    ['a session without a driver', { guestStatus: 'payment_authorized', guestHasHold: true }],
  ])('writes no billing stamp for %s', async (_name, overrides) => {
    await runPaymentGate(deps, { ...input, ...overrides });
    expect(mockStampSessionBilling).not.toHaveBeenCalled();
  });
});

describe('paid tariff ahead under split billing (B3)', () => {
  it('plans a hold for a card driver on a free start tariff with a paid tariff ahead (TC-T3-08)', () => {
    const base = { ...input, driverId: 'drv-1', sessionTariff: freeTariff };
    expect(planPaymentGate(base)).toEqual({ kind: 'allow', why: 'free_tariff' });
    expect(planPaymentGate({ ...base, paidAhead: true })).toEqual({
      kind: 'hold',
      driverId: 'drv-1',
    });
  });

  it('stops a guest who started free when a paid tariff is ahead', () => {
    const decision = planPaymentGate({
      ...input,
      guestStatus: 'free_start',
      guestEmail: 'g@example.com',
      sessionTariff: pricedTariff,
      paidAhead: true,
    });
    expect(decision).toMatchObject({ kind: 'stop', why: 'guest_not_authorized' });
  });

  it('reads paidAhead from the session group when the start tariff is free', async () => {
    vi.clearAllMocks();
    mockStampSessionBilling.mockResolvedValue({ mode: 'card', fleetId: null, fleetName: null });
    mockCheckFleetCreditLimit.mockResolvedValue(null);
    mockDriverPayment.mockResolvedValue({ kind: 'ready' });
    mockAuthorizeSessionHold.mockResolvedValue({ outcome: 'authorized' });
    mockSessionGroupHasPaidTariff.mockResolvedValue(true);
    const deps = {
      sql: vi.fn(),
      eventBus: { track: vi.fn() },
      pubsub: { publish: vi.fn(() => Promise.resolve()) },
      logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
      payments: {},
      lookups: {},
      notify: {},
    } as unknown as ProjectionDeps;

    const decision = await runPaymentGate(deps, {
      ...input,
      driverId: 'drv-1',
      sessionTariff: freeTariff,
    });

    expect(mockSessionGroupHasPaidTariff).toHaveBeenCalledWith(deps.sql, 'sess-1');
    expect(mockAuthorizeSessionHold).toHaveBeenCalledTimes(1);
    expect(decision).toEqual({ kind: 'allow', why: 'hold_authorized' });
  });

  it('does not read the group for a priced start tariff', async () => {
    vi.clearAllMocks();
    mockStampSessionBilling.mockResolvedValue({ mode: 'card', fleetId: null, fleetName: null });
    mockCheckFleetCreditLimit.mockResolvedValue(null);
    mockDriverPayment.mockResolvedValue({ kind: 'off' });
    const deps = {
      sql: vi.fn(),
      eventBus: { track: vi.fn() },
      pubsub: { publish: vi.fn(() => Promise.resolve()) },
      logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
      payments: {},
      lookups: {},
      notify: {},
    } as unknown as ProjectionDeps;
    await runPaymentGate(deps, { ...input, driverId: 'drv-1' });
    expect(mockSessionGroupHasPaidTariff).not.toHaveBeenCalled();
  });
});
