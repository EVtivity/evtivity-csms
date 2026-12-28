// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import type { LoadLimitMethod } from '@evtivity/load-rules/load-allocation';

/** What decides the OCPP profile names of a station's limit method. */
interface LimitMethodLabelContext {
  /** The station speaks OCPP 1.6, where the station profile is ChargePointMaxProfile. */
  ocpp16: boolean;
  /** The station is balanced per EVSE, so each session also gets a TxProfile. */
  perEvse: boolean;
}

/** The OCPP purpose of the whole-station limit in the station's protocol. */
export function stationMaxProfileName(ocpp16: boolean): string {
  return ocpp16 ? 'ChargePointMaxProfile' : 'ChargingStationMaxProfile';
}

/** The stack level of an EVSE default method, null for the whole-station limit. */
export function limitMethodStackLevel(method: LoadLimitMethod | null): 1 | 0 | null {
  if (method === 'evse_defaults_l1') return 1;
  if (method === 'evse_defaults_l0') return 0;
  return null;
}

/**
 * The label of a limit method by the OCPP profiles it sends:
 * "ChargingStationMaxProfile", "ChargePointMaxProfile + TxProfile per EVSE",
 * "TxDefaultProfile, Stack Level 1". The stored value stays the method id.
 */
export function limitMethodLabel(
  t: TFunction,
  method: LoadLimitMethod | null,
  ctx: LimitMethodLabelContext,
): string {
  const level = limitMethodStackLevel(method);
  if (level != null) return t('loadManagement.limitMethodTxDefault', { level });
  const profile = stationMaxProfileName(ctx.ocpp16);
  return ctx.perEvse ? t('loadManagement.limitMethodPerEvse', { profile }) : profile;
}

/** What a method sends, for the line under its field: Absolute (level 1), Relative (level 0) or station limits. */
export function limitMethodScheduleHint(
  t: TFunction,
  method: LoadLimitMethod | null,
  perEvse: boolean,
): string {
  const level = limitMethodStackLevel(method);
  if (level === 1) return t('loadManagement.limitMethodAbsoluteHint');
  if (level === 0) return t('loadManagement.limitMethodRelativeHint');
  return perEvse
    ? t('loadManagement.limitMethodStationPerEvseHint')
    : t('loadManagement.limitMethodStationHint');
}
