// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';

/**
 * Why an OCPP 2.0.1 station cannot take a command or a charging profile, in the user's language: the
 * part of OCPP 2.1 that 2.0.1 does not have, by name. The rules (`ocpp201-charging-profile.ts`, the
 * OCPP server) answer in English with the path of the part. Null for any other sentence.
 */
export function ocppVersionText(t: TFunction, message: string): string | null {
  if (message.includes('OCPP 2.0.1 has no discharging')) {
    return t('errors.OCPP_VERSION_MISMATCH_discharge');
  }
  const action = /^(\w+) cannot be sent to .+: the action is not defined in OCPP 2\.0\.1/.exec(
    message,
  )?.[1];
  if (action != null) return t('errors.OCPP_VERSION_MISMATCH_part', { name: action });

  const refused =
    /(?:^|\s)([\w.[\]]+)(?: ([\w-]+))? is not (?:defined|available) in OCPP 2\.0\.1/.exec(message);
  const field = refused?.[1]?.split('.').pop();
  if (refused == null || field == null) return null;
  const value = refused[2];
  if (value == null) return t('errors.OCPP_VERSION_MISMATCH_part', { name: field });
  if (field === 'chargingProfilePurpose') {
    const key = `smartCharging.purposes.${value}` as 'smartCharging.purposes.PriorityCharging';
    const label: string = t(key);
    return t('errors.OCPP_VERSION_MISMATCH_purpose', { name: label === key ? value : label });
  }
  if (field === 'chargingProfileKind') {
    return t('errors.OCPP_VERSION_MISMATCH_kind', { name: value });
  }
  return t('errors.OCPP_VERSION_MISMATCH_part', { name: `${field} ${value}` });
}
