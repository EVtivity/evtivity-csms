// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Browser-safe: imported by the portal through `@evtivity/lib/session-end-reason`.

/**
 * Why a session ended, as a driver understands it. The portal has one sentence per
 * value (`sessionEndReason.<value>`), so a raw OCPP or CSMS reason never reaches a
 * driver.
 */
export const SESSION_END_REASONS = [
  'driver',
  'remote',
  'unplugged',
  'vehicle',
  'vehicle_full',
  'limit',
  'fleet_limit',
  'fleet_scope',
  'payment',
  'payment_refused',
  'payment_not_finished',
  'not_plugged_in',
  'not_started',
  'power_loss',
  'fault',
  'emergency_stop',
  'operator',
  'charger',
] as const;
export type SessionEndReason = (typeof SESSION_END_REASONS)[number];

/** The stop reasons a station can report: OCPP 1.6 `StopTransaction.reason`, 2.1 `ReasonEnumType`. */
export const OCPP_STOP_REASONS = [
  'DeAuthorized',
  'EmergencyStop',
  'EnergyLimitReached',
  'EVDisconnected',
  'GroundFault',
  'HardReset',
  'ImmediateReset',
  'Local',
  'LocalOutOfCredit',
  'MasterPass',
  'Other',
  'OvercurrentFault',
  'PowerLoss',
  'PowerQuality',
  'Reboot',
  'Remote',
  'ReqEnergyTransferRejected',
  'SOCLimitReached',
  'SoftReset',
  'StoppedByEV',
  'Timeout',
  'TimeLimitReached',
  'UnlockCommand',
] as const;

/**
 * The stop reasons the CSMS writes itself (`charging_sessions.stopped_reason`). Whoever writes
 * one is typed with `CsmsStopReason`, so a new one needs its place in `REASONS` below.
 */
export const CSMS_STOP_REASONS = [
  'AbnormalCondition',
  'AccountCreditLimit',
  'AnonymousSession',
  'CardChargeScope',
  'CardMonthlyLimit',
  'EndRequestFailed',
  'EVConnectTimeout',
  'GhostRecovered',
  'GuestHoldExhausted',
  'GuestPaymentNotAuthorized',
  'Maintenance',
  'MissingPaymentMethod',
  'OperatorEnded',
  'PaymentFailed',
  'PaymentProviderUnavailable',
  'PowerLoss',
  'PreAuthDeclined',
  'PreAuthRecordFailed',
  'PrepaidCreditExhausted',
  'RemoteStartRejected',
  'RemoteStartTimeout',
  'StaleSession',
  'Superseded',
  'UsageLimit',
] as const;
export type CsmsStopReason = (typeof CSMS_STOP_REASONS)[number];

type StopReason = CsmsStopReason | (typeof OCPP_STOP_REASONS)[number];

const REASONS: Readonly<Record<StopReason, SessionEndReason>> = {
  Local: 'driver',
  Remote: 'remote',
  EVDisconnected: 'unplugged',
  UnlockCommand: 'unplugged',
  StoppedByEV: 'vehicle',
  ReqEnergyTransferRejected: 'vehicle',
  SOCLimitReached: 'vehicle_full',
  EnergyLimitReached: 'limit',
  TimeLimitReached: 'limit',
  LocalOutOfCredit: 'limit',
  GuestHoldExhausted: 'limit',
  PrepaidCreditExhausted: 'limit',
  AccountCreditLimit: 'fleet_limit',
  CardMonthlyLimit: 'fleet_limit',
  UsageLimit: 'fleet_limit',
  CardChargeScope: 'fleet_scope',
  PaymentFailed: 'payment',
  PreAuthDeclined: 'payment',
  PreAuthRecordFailed: 'payment',
  PaymentProviderUnavailable: 'payment',
  MissingPaymentMethod: 'payment',
  GuestPaymentNotAuthorized: 'payment',
  EVConnectTimeout: 'not_plugged_in',
  Timeout: 'not_plugged_in',
  RemoteStartTimeout: 'not_started',
  RemoteStartRejected: 'not_started',
  DeAuthorized: 'not_started',
  AnonymousSession: 'not_started',
  PowerLoss: 'power_loss',
  PowerQuality: 'power_loss',
  GroundFault: 'fault',
  OvercurrentFault: 'fault',
  AbnormalCondition: 'fault',
  EmergencyStop: 'emergency_stop',
  MasterPass: 'operator',
  OperatorEnded: 'operator',
  Maintenance: 'operator',
  HardReset: 'charger',
  SoftReset: 'charger',
  ImmediateReset: 'charger',
  Reboot: 'charger',
  Other: 'charger',
  EndRequestFailed: 'charger',
  GhostRecovered: 'charger',
  StaleSession: 'charger',
  Superseded: 'charger',
};

/** The reason of an ended session; null without one. An unknown reason is the charger's. */
export function sessionEndReason(
  stoppedReason: string | null | undefined,
): SessionEndReason | null {
  if (stoppedReason == null || stoppedReason === '') return null;
  return (REASONS as Readonly<Record<string, SessionEndReason>>)[stoppedReason] ?? 'charger';
}

/** Something went wrong at the charger, so the car may not be charged. */
export function endedByFault(reason: SessionEndReason | null): boolean {
  return reason === 'fault' || reason === 'power_loss' || reason === 'emergency_stop';
}
