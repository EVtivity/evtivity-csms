// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import {
  CARD_CHARGE_SCOPE_REASON,
  FLEET_CARD_CHARGE_SCOPES,
  FLEET_CARD_CHARGE_SITES_MAX,
  USAGE_LIMIT_BOUNDS,
  USAGE_LIMIT_KINDS,
  USAGE_LIMIT_REASON,
  chargeScopeAllows,
  firstReachedLimit,
  isFleetCardChargeScope,
  usageAlertLevel,
  usageLimitAuthorizeStatus,
  usageRemaining,
} from '../fleet-usage-limits.js';
import type { UsageLimitKind, UsageLimitState } from '../fleet-usage-limits.js';

const BOTH = { fleetStation: true, inScopeSites: true };
const NONE = { fleetStation: false, inScopeSites: false };

function state(kind: UsageLimitKind, limit: number, used: number): UsageLimitState {
  return { kind, scope: 'fleet', limit, used };
}

describe('chargeScopeAllows', () => {
  it('network allows every station', () => {
    expect(chargeScopeAllows('network', NONE)).toBe(true);
    expect(chargeScopeAllows('network', BOTH)).toBe(true);
  });

  it('fleet_stations allows only the fleet stations, never by site', () => {
    expect(chargeScopeAllows('fleet_stations', { fleetStation: true, inScopeSites: false })).toBe(
      true,
    );
    expect(chargeScopeAllows('fleet_stations', { fleetStation: false, inScopeSites: true })).toBe(
      false,
    );
  });

  it('sites allows only stations on the card sites, never by fleet station', () => {
    expect(chargeScopeAllows('sites', { fleetStation: false, inScopeSites: true })).toBe(true);
    expect(chargeScopeAllows('sites', { fleetStation: true, inScopeSites: false })).toBe(false);
  });

  it('an unknown scope allows nothing (fail closed)', () => {
    for (const scope of ['', 'NETWORK', 'all', 'partner']) {
      expect(chargeScopeAllows(scope, BOTH)).toBe(false);
    }
  });
});

describe('isFleetCardChargeScope', () => {
  it('accepts the three scopes only', () => {
    for (const s of FLEET_CARD_CHARGE_SCOPES) expect(isFleetCardChargeScope(s)).toBe(true);
    expect(FLEET_CARD_CHARGE_SCOPES).toEqual(['network', 'fleet_stations', 'sites']);
    expect(isFleetCardChargeScope('partner')).toBe(false);
    expect(isFleetCardChargeScope(1)).toBe(false);
    expect(isFleetCardChargeScope(null)).toBe(false);
  });

  it('caps the sites of a card at 100', () => {
    expect(FLEET_CARD_CHARGE_SITES_MAX).toBe(100);
  });
});

describe('usageRemaining', () => {
  it('is the limit minus the use, never below 0', () => {
    expect(usageRemaining(state('energy', 10_000, 2_500))).toBe(7_500);
    expect(usageRemaining(state('energy', 10_000, 10_000))).toBe(0);
    expect(usageRemaining(state('pool_spend', 500, 900))).toBe(0);
  });

  it('a count limit leaves 0 when the count reached it', () => {
    expect(usageRemaining(state('daily_sessions', 3, 2))).toBe(1);
    expect(usageRemaining(state('daily_sessions', 3, 3))).toBe(0);
    expect(usageRemaining(state('concurrent_sessions', 1, 1))).toBe(0);
  });
});

describe('firstReachedLimit', () => {
  it('is the first state with nothing left, in list order', () => {
    const a = state('daily_sessions', 5, 1);
    const b = state('energy', 1000, 1000);
    const c = state('pool_spend', 100, 200);
    expect(firstReachedLimit([a, b, c])).toBe(b);
    expect(firstReachedLimit([c, b])).toBe(c);
  });

  it('is null when every limit has something left or there is none', () => {
    expect(firstReachedLimit([state('energy', 1000, 999)])).toBeNull();
    expect(firstReachedLimit([])).toBeNull();
  });
});

describe('usageAlertLevel', () => {
  it('is reached at or above the limit, for every kind', () => {
    for (const kind of USAGE_LIMIT_KINDS) {
      expect(usageAlertLevel(state(kind, 10, 10), 80)).toBe('reached');
      expect(usageAlertLevel(state(kind, 10, 11), 80)).toBe('reached');
    }
  });

  it('warns at the alert percent for energy and spending, with integer math', () => {
    for (const kind of ['energy', 'pool_spend', 'member_spend'] as const) {
      expect(usageAlertLevel(state(kind, 10_000, 8_000), 80)).toBe('warning');
      expect(usageAlertLevel(state(kind, 10_000, 7_999), 80)).toBeNull();
    }
    // 80 % of 1001 is 800.8: 800 is below, 801 reaches it.
    expect(usageAlertLevel(state('energy', 1001, 800), 80)).toBeNull();
    expect(usageAlertLevel(state('energy', 1001, 801), 80)).toBe('warning');
  });

  it('a count limit alerts only when reached', () => {
    expect(usageAlertLevel(state('daily_sessions', 10, 9), 80)).toBeNull();
    expect(usageAlertLevel(state('concurrent_sessions', 10, 9), 1)).toBeNull();
    expect(usageAlertLevel(state('daily_sessions', 10, 10), 80)).toBe('reached');
  });
});

describe('usageLimitAuthorizeStatus', () => {
  it('maps daily to not_at_this_time, concurrent to concurrent_tx, the rest to no_credit', () => {
    expect(usageLimitAuthorizeStatus('daily_sessions')).toBe('not_at_this_time');
    expect(usageLimitAuthorizeStatus('concurrent_sessions')).toBe('concurrent_tx');
    expect(usageLimitAuthorizeStatus('energy')).toBe('no_credit');
    expect(usageLimitAuthorizeStatus('pool_spend')).toBe('no_credit');
    expect(usageLimitAuthorizeStatus('member_spend')).toBe('no_credit');
  });
});

describe('USAGE_LIMIT_BOUNDS and reasons', () => {
  it('holds the documented bounds', () => {
    expect(USAGE_LIMIT_BOUNDS).toEqual({
      cardDailySessions: { min: 1, max: 1000 },
      cardConcurrentSessions: { min: 1, max: 100 },
      cardMonthlyEnergyKwh: { min: 1, max: 1_000_000 },
      fleetDailySessions: { min: 1, max: 100_000 },
      fleetConcurrentSessions: { min: 1, max: 10_000 },
      fleetMonthlyEnergyKwh: { min: 1, max: 100_000_000 },
      fleetMonthlySpendCents: { min: 1, max: 2_000_000_000 },
      memberMonthlySpendCents: { min: 1, max: 100_000_000 },
      alertPercent: { min: 1, max: 99 },
    });
  });

  it('keeps every max inside a Postgres integer', () => {
    for (const b of Object.values(USAGE_LIMIT_BOUNDS)) {
      expect(b.min).toBeGreaterThanOrEqual(1);
      expect(b.max).toBeLessThanOrEqual(2_147_483_647);
    }
  });

  it('names the authorization reasons', () => {
    expect(CARD_CHARGE_SCOPE_REASON).toBe('card_charge_scope');
    expect(USAGE_LIMIT_REASON).toBe('usage_limit');
  });
});
