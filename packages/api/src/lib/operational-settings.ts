// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { assertTemplateAllowed } from '@evtivity/lib';
import {
  LIST_PAGE_SIZE_DEVICES,
  LIST_PAGE_SIZE_MAX,
  LIST_PAGE_SIZE_MIN,
  LIST_PAGE_SIZE_SETTING_KEYS,
} from '@evtivity/lib/list-page-size';
import {
  isValidWebPaymentSetting,
  isWebPaymentSettingKey,
  webPaymentSettingError,
} from '@evtivity/lib/web-payment-settings';

// Settings the CSMS edits through the generic settings routes that the readers
// accept in one form only: a value of another form reads as the default.
export const OFFLINE_COMMAND_TTL_HOURS_KEY = 'ocpp.offlineCommandTtlHours';
export const MAINTENANCE_MESSAGE_TEMPLATE_KEY = 'maintenance.defaultMessageTemplate';
export const PORTAL_REGISTRATION_KEY = 'portal.registrationEnabled';
export const ISO15118_ENABLED_KEY = 'smartCharging.iso15118Enabled';
export const DEFAULT_MAX_POWER_W_KEY = 'smartCharging.defaultMaxPowerW';

export const OFFLINE_COMMAND_TTL_HOURS_RANGE = { min: 1, max: 8760 } as const;
export const DEFAULT_MAX_POWER_W_RANGE = { min: 1, max: 10_000_000 } as const;
// The length a site maintenance event's own message may have.
export const MAINTENANCE_MESSAGE_TEMPLATE_MAX_LENGTH = 2000;

const BOOLEAN_KEYS = new Set([PORTAL_REGISTRATION_KEY, ISO15118_ENABLED_KEY]);
const WHOLE_NUMBER_KEYS: ReadonlyMap<string, { min: number; max: number }> = new Map<
  string,
  { min: number; max: number }
>([
  [OFFLINE_COMMAND_TTL_HOURS_KEY, OFFLINE_COMMAND_TTL_HOURS_RANGE],
  [DEFAULT_MAX_POWER_W_KEY, DEFAULT_MAX_POWER_W_RANGE],
  // Rows per page of the CSMS and portal lists, one key per device class.
  ...LIST_PAGE_SIZE_DEVICES.map(
    (device) =>
      [
        LIST_PAGE_SIZE_SETTING_KEYS[device],
        { min: LIST_PAGE_SIZE_MIN, max: LIST_PAGE_SIZE_MAX },
      ] as const,
  ),
]);

export function isOperationalSettingKey(key: string): boolean {
  return (
    BOOLEAN_KEYS.has(key) ||
    WHOLE_NUMBER_KEYS.has(key) ||
    key === MAINTENANCE_MESSAGE_TEMPLATE_KEY ||
    isWebPaymentSettingKey(key)
  );
}

function maintenanceTemplateAllowed(value: unknown): value is string {
  // An empty template would show stations an empty message.
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.length > MAINTENANCE_MESSAGE_TEMPLATE_MAX_LENGTH
  ) {
    return false;
  }
  try {
    assertTemplateAllowed(value);
    return true;
  } catch {
    // fail-open: an invalid template is operator input, the caller answers 400.
    return false;
  }
}

/** The stored form of an operational setting, or null when the value is refused. */
export function normalizeOperationalSetting(
  key: string,
  value: unknown,
): { value: unknown } | null {
  if (BOOLEAN_KEYS.has(key)) return typeof value === 'boolean' ? { value } : null;
  // Dynamic QR code settings: the EVSE hold and the defaults of a new setup.
  if (isWebPaymentSettingKey(key)) {
    return isValidWebPaymentSetting(key, value) ? { value } : null;
  }
  const range = WHOLE_NUMBER_KEYS.get(key);
  if (range != null) {
    return typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= range.min &&
      value <= range.max
      ? { value }
      : null;
  }
  if (key === MAINTENANCE_MESSAGE_TEMPLATE_KEY) {
    return maintenanceTemplateAllowed(value) ? { value } : null;
  }
  return null;
}

/** The 400 message for a refused operational setting value. */
export function operationalSettingError(key: string): string {
  if (BOOLEAN_KEYS.has(key)) return `${key} must be true or false`;
  if (isWebPaymentSettingKey(key)) return webPaymentSettingError(key);
  const range = WHOLE_NUMBER_KEYS.get(key);
  if (range != null) {
    return `${key} must be a whole number from ${String(range.min)} to ${String(range.max)}`;
  }
  return `${key} must be text of 1 to ${String(MAINTENANCE_MESSAGE_TEMPLATE_MAX_LENGTH)} characters using only {{variable}}, {{#if}} and {{#unless}} placeholders`;
}
