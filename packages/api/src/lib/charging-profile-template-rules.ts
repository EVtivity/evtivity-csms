// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { TEMPLATE_SCHEDULE_PERIODS_MAX } from '@evtivity/lib/template-limits';

// OCPP 1.6 knows only the station maximum (ChargePointMaxProfile, sent as the
// 2.1 name and mapped by the command translation) and TxDefaultProfile.
const TEMPLATE_PROFILE_PURPOSES_16: ReadonlySet<string> = new Set([
  'ChargingStationMaxProfile',
  'TxDefaultProfile',
]);

/** The fields of a template that must agree with each other. */
export interface TemplateState {
  ocppVersion: string;
  profilePurpose: string;
  profileKind: string;
  recurrencyKind?: string | null | undefined;
  schedulePeriods: unknown;
  startSchedule?: Date | string | null | undefined;
  duration?: number | null | undefined;
  validFrom?: Date | string | null | undefined;
  validTo?: Date | string | null | undefined;
}

function toTime(value: Date | string | null | undefined): number | null {
  if (value == null || value === '') return null;
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

/** The first rule a template breaks and the field it is about. */
export interface TemplateStateProblem {
  field: keyof TemplateState;
  message: string;
}

/**
 * The first rule a template breaks, or null. Checked on create, on the merged
 * result of a PATCH and before a push, so no request can store or send a
 * profile the station must reject.
 */
export function templateStateProblem(state: TemplateState): TemplateStateProblem | null {
  if (state.ocppVersion === '1.6' && !TEMPLATE_PROFILE_PURPOSES_16.has(state.profilePurpose)) {
    return {
      field: 'profilePurpose',
      message: `profilePurpose ${state.profilePurpose} is not available in OCPP 1.6`,
    };
  }
  if (
    state.profileKind === 'Recurring' &&
    (state.recurrencyKind == null || state.recurrencyKind === '')
  ) {
    return {
      field: 'recurrencyKind',
      message: 'recurrencyKind is required when profileKind is Recurring',
    };
  }
  // K01.FR.40: an Absolute or Recurring profile carries startSchedule.
  if (toTime(state.startSchedule) == null) {
    return {
      field: 'startSchedule',
      message: `startSchedule is required when profileKind is ${state.profileKind}`,
    };
  }
  if (state.duration != null && state.duration < 0) {
    return {
      field: 'duration',
      message: 'duration must not be negative',
    };
  }
  const periods = Array.isArray(state.schedulePeriods)
    ? (state.schedulePeriods as Array<{ startPeriod?: unknown; limit?: unknown }>)
    : [];
  const wrongPeriods = (message: string): TemplateStateProblem => ({
    field: 'schedulePeriods',
    message,
  });
  if (periods.length === 0) return wrongPeriods('At least one schedule period is required');
  if (periods.length > TEMPLATE_SCHEDULE_PERIODS_MAX) {
    return wrongPeriods(
      `At most ${String(TEMPLATE_SCHEDULE_PERIODS_MAX)} schedule periods are allowed`,
    );
  }
  // K01.FR.31: the first period starts at 0. Later periods strictly ascend.
  if (periods[0]?.startPeriod !== 0) {
    return wrongPeriods('The first schedule period must start at 0');
  }
  for (let i = 1; i < periods.length; i++) {
    if (Number(periods[i]?.startPeriod) <= Number(periods[i - 1]?.startPeriod)) {
      return wrongPeriods('schedulePeriods must be ordered by strictly increasing startPeriod');
    }
  }
  // Only OCPP 2.1 has a limit below 0, for discharging.
  if (state.ocppVersion === '1.6' && periods.some((p) => Number(p.limit) < 0)) {
    return wrongPeriods('A limit below 0 is not available in OCPP 1.6');
  }
  const from = toTime(state.validFrom);
  const to = toTime(state.validTo);
  if (from != null && to != null && from >= to) {
    return {
      field: 'validTo',
      message: 'validFrom must be strictly before validTo',
    };
  }
  return null;
}

/** The 400 reply for a template that breaks a rule, with the field it is about. */
export function templateProblemReply(problem: TemplateStateProblem): {
  error: string;
  code: 'VALIDATION_ERROR';
  details: Record<string, string>;
} {
  return {
    error: problem.message,
    code: 'VALIDATION_ERROR',
    details: { [problem.field]: problem.message },
  };
}
