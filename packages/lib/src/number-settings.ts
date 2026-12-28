// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AI_NUMBER_SETTINGS, isAiNumberSettingKey } from './ai-config.js';
import { PRE_AUTH_AMOUNT_MAX_CENTS, PRE_AUTH_AMOUNT_MIN_CENTS } from './currency.js';
import { DATA_RETENTION_SETTINGS, isDataRetentionSettingKey } from './data-retention.js';
import {
  LIST_PAGE_SIZE_DEFAULT,
  LIST_PAGE_SIZE_MAX,
  LIST_PAGE_SIZE_MIN,
  isListPageSizeSettingKey,
} from './list-page-size.js';
import {
  DEFAULT_PASSWORD_POLICY,
  PASSWORD_MIN_LENGTH_CEILING,
  PASSWORD_MIN_LENGTH_FLOOR,
} from './password-policy.js';
import { DEFAULT_SESSION_LIFETIMES, SESSION_LIFETIME_LIMITS } from './session-lifetimes.js';
import { SESSIONS_AT_ONCE_MAX } from './sessions-at-once.js';
import {
  SIM_FETCH_DAYS,
  SIM_RETENTION_DAYS,
  SIM_SIGNAL_DBM,
  SIM_SIGNAL_DEFAULTS,
} from './sim-settings.js';
import { dataPlanNumberRange } from './station-data-plan.js';
import {
  WEB_PAYMENT_HOLD_SECONDS_KEY,
  WEB_PAYMENT_HOLD_SECONDS_RANGE,
  WEB_PAYMENT_QR_LENGTH_KEY,
  WEB_PAYMENT_QR_LENGTH_RANGE,
  WEB_PAYMENT_QR_VALIDITY_KEY,
  WEB_PAYMENT_QR_VALIDITY_RANGE,
  WEB_PAYMENT_SETTING_DEFAULTS,
} from './web-payment-settings.js';

/** The longest payment terms of the company and of a fleet. */
export const INVOICE_PAYMENT_TERMS_MAX_DAYS = 365;

/** What a number setting takes. The page, the API and the seed read it here. */
export interface NumberSettingRule {
  min: number;
  max: number;
  /** Fractions are allowed; otherwise whole numbers only. */
  decimal?: true;
  /** 0 is allowed beside the range (keep forever, no reading). */
  orZero?: true;
  /** What the readers use without a stored value; null: off. */
  default: number | null;
}

/** The number settings without a rule of their own module. */
const RULES: Readonly<Record<string, NumberSettingRule>> = {
  'fleet.creditReservationCents': { min: 1, max: 100_000_000, default: 5000 },
  'fleet.invoiceRunDay': { min: 1, max: 28, default: 1 },
  'ftp.port': { min: 1, max: 65_535, default: 21 },
  'googleMaps.defaultLat': { min: -90, max: 90, decimal: true, default: 39.8283 },
  'googleMaps.defaultLng': { min: -180, max: 180, decimal: true, default: -98.5795 },
  'googleMaps.defaultZoom': { min: 1, max: 20, default: 4 },
  // 0: no limit.
  'guest.declinesPerIpPerHour': { min: 0, max: 10_000, default: 5 },
  'guest.startsPerIpPerHour': { min: 0, max: 10_000, default: 30 },
  // 0: idle fees start at once. At most one day.
  'idling.gracePeriodMinutes': { min: 0, max: 1440, default: 30 },
  'invoice.paymentTermsDays': { min: 0, max: INVOICE_PAYMENT_TERMS_MAX_DAYS, default: 30 },
  'ocpp.offlineCommandTtlHours': { min: 1, max: 8760, default: 24 },
  'payments.platformFeePercent': { min: 0, max: 100, decimal: true, default: 0 },
  'payments.preAuthAmountCents': {
    min: PRE_AUTH_AMOUNT_MIN_CENTS,
    max: PRE_AUTH_AMOUNT_MAX_CENTS,
    default: 5000,
  },
  'pnc.expirationCriticalDays': { min: 1, max: 90, default: 7 },
  'pnc.expirationWarningDays': { min: 1, max: 365, default: 30 },
  // 0: no notice.
  'prepaid.lowCreditThresholdCents': { min: 0, max: 100_000_000, default: 500 },
  // 0: a reservation starts whatever still charges.
  'reservation.activeSessionCheckHours': { min: 0, max: 168, default: 3 },
  'reservation.bufferMinutes': { min: 0, max: 1440, default: 0 },
  'reservation.cancellationFeeCents': { min: 0, max: 1_000_000, default: 0 },
  // At most 30 days.
  'reservation.cancellationWindowMinutes': { min: 0, max: 43_200, default: 0 },
  'reservation.maxHours': { min: 1, max: 168, default: 3 },
  'rfid.sessionsAtOncePerCard': { min: 1, max: SESSIONS_AT_ONCE_MAX, default: 1 },
  'security.recaptcha.threshold': { min: 0, max: 1, decimal: true, default: 0.5 },
  'session.evConnectionTimeoutSeconds': { min: 1, max: 3600, default: 180 },
  // 0: no cleanup.
  'session.staleTimeoutHours': { min: 0, max: 8760, default: 24 },
  'simulated.asyncDelaySeconds': { min: 0, max: 3600, decimal: true, default: 3 },
  'simulated.randomFailureRate': { min: 0, max: 1, decimal: true, default: 0.2 },
  'smartCharging.defaultMaxPowerW': { min: 1, max: 10_000_000, default: 22_000 },
  'smtp.port': { min: 1, max: 65_535, default: 587 },
  'stationMessage.charging.refreshSeconds': { min: 1, max: 3600, default: 30 },
  'stationMessage.eventMessageTtlSeconds': { min: 1, max: 3600, default: 30 },
  'sustainability.avgMpg': { min: 1, max: 200, decimal: true, default: 25.4 },
  'sustainability.evEfficiency': { min: 0.1, max: 20, decimal: true, default: 3.3 },
  'sustainability.gasolineEmissionFactor': { min: 0.1, max: 20, decimal: true, default: 8.887 },
  // 0: electricity without emissions.
  'sustainability.gridEmissionFactor': { min: 0, max: 5, decimal: true, default: 0.386 },
  'sim.sessions.fetchDays': SIM_FETCH_DAYS,
  'sim.sessions.retentionDays': SIM_RETENTION_DAYS,
  // Empty: no alert.
  'sim.signal.alertBelowDbm': { ...SIM_SIGNAL_DBM, default: null },
  'sim.signal.fairDbm': { ...SIM_SIGNAL_DBM, default: SIM_SIGNAL_DEFAULTS.fairDbm },
  'sim.signal.goodDbm': { ...SIM_SIGNAL_DBM, default: SIM_SIGNAL_DEFAULTS.goodDbm },
  'security.password.minLength': {
    min: PASSWORD_MIN_LENGTH_FLOOR,
    max: PASSWORD_MIN_LENGTH_CEILING,
    default: DEFAULT_PASSWORD_POLICY.minLength,
  },
  [WEB_PAYMENT_HOLD_SECONDS_KEY]: {
    ...WEB_PAYMENT_HOLD_SECONDS_RANGE,
    default: WEB_PAYMENT_SETTING_DEFAULTS.holdSeconds,
  },
  [WEB_PAYMENT_QR_LENGTH_KEY]: {
    ...WEB_PAYMENT_QR_LENGTH_RANGE,
    default: WEB_PAYMENT_SETTING_DEFAULTS.qrLength,
  },
  [WEB_PAYMENT_QR_VALIDITY_KEY]: {
    ...WEB_PAYMENT_QR_VALIDITY_RANGE,
    default: WEB_PAYMENT_SETTING_DEFAULTS.qrValiditySeconds,
  },
};

const SESSION_PREFIX = 'security.session.';

/** The rule of a number setting, null for any other key. */
export function numberSettingRule(key: string): NumberSettingRule | null {
  if (Object.hasOwn(RULES, key)) return RULES[key] ?? null;
  if (isAiNumberSettingKey(key)) {
    const { min, max, defaultValue } = AI_NUMBER_SETTINGS[key];
    return { min, max, default: defaultValue };
  }
  if (isDataRetentionSettingKey(key)) {
    const def: { min: number; max: number; keptMin?: number; defaultDays: number } =
      DATA_RETENTION_SETTINGS[key];
    return def.keptMin != null
      ? { min: def.keptMin, max: def.max, orZero: true, default: def.defaultDays }
      : { min: def.min, max: def.max, default: def.defaultDays };
  }
  if (isListPageSizeSettingKey(key)) {
    return { min: LIST_PAGE_SIZE_MIN, max: LIST_PAGE_SIZE_MAX, default: LIST_PAGE_SIZE_DEFAULT };
  }
  if (key.startsWith(SESSION_PREFIX)) {
    const field = key.slice(SESSION_PREFIX.length) as keyof typeof SESSION_LIFETIME_LIMITS;
    if (!Object.hasOwn(SESSION_LIFETIME_LIMITS, field)) return null;
    return { ...SESSION_LIFETIME_LIMITS[field], default: DEFAULT_SESSION_LIFETIMES[field] };
  }
  const interval = dataPlanNumberRange(key);
  if (interval == null) return null;
  return {
    min: interval.min,
    max: interval.max,
    ...(interval.zero ? { orZero: true as const } : {}),
    default: interval.default,
  };
}

/** The rule of a key that is a number setting (a mistyped key fails at once). */
export function requireNumberSettingRule(key: string): NumberSettingRule {
  const rule = numberSettingRule(key);
  if (rule == null) throw new Error(`${key} is not a number setting`);
  return rule;
}

export type NumberProblem = 'number' | 'whole' | 'min' | 'max';

/** Why a value breaks the rule, or null. Never rounds and never moves a value into the range. */
export function numberProblem(rule: NumberSettingRule, value: unknown): NumberProblem | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'number';
  if (rule.decimal !== true && !Number.isInteger(value)) return 'whole';
  if (rule.orZero === true && value === 0) return null;
  if (value < rule.min) return 'min';
  if (value > rule.max) return 'max';
  return null;
}

/** The number a text holds, NaN for an empty or other text. */
export function parseNumberText(text: string): number {
  return text.trim() === '' ? Number.NaN : Number(text);
}

/** The API message of a value a number setting refuses. */
export function numberSettingError(key: string, rule: NumberSettingRule): string {
  const kind = rule.decimal === true ? 'a number' : 'a whole number';
  return `${key} must be ${rule.orZero === true ? '0 or ' : ''}${kind} from ${String(rule.min)} to ${String(rule.max)}`;
}

/** A stored value as its reader takes it: a number (or its text) inside the rule, else the default. */
export function readNumberSetting(key: string, stored: unknown): number {
  const rule = requireNumberSettingRule(key);
  const value = typeof stored === 'string' ? parseNumberText(stored) : stored;
  return numberProblem(rule, value) == null ? (value as number) : (rule.default ?? 0);
}
