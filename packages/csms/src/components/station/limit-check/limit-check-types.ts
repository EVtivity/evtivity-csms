// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type {
  LimitCheckIncompleteReason,
  LimitCheckResult,
  LimitCheckStep,
  LimitCheckStepState,
  LimitMethodStatus,
} from '@evtivity/lib/charging-limit-check';
import type { LoadLimitMethod } from '@evtivity/load-rules/load-allocation';
import { LIMIT_CHECK_STEP_STATES } from '@evtivity/lib/charging-limit-check';

export interface LimitCheckView {
  id: string;
  stationId: string;
  status: 'running' | 'completed' | 'incomplete' | 'cancelled';
  incompleteReason: LimitCheckIncompleteReason | null;
  ocppProtocol: string | null;
  firmwareVersion: string | null;
  startedBy: string | null;
  startedAt: string;
  finishedAt: string | null;
  steps: LimitCheckStep[];
  awaitingConfirmation: boolean;
  /** Cancelled while a step sends: the step still ends. Absent in an older reply. */
  cancelRequested?: boolean | undefined;
  pendingClears: Array<{ evseId: number; profileId: number }>;
  result: LimitCheckResult | null;
  switchOver?: LimitSwitchOverView | null;
  appliedMethod: LoadLimitMethod | null;
  appliedBy: string | null;
  appliedAt: string | null;
  followState: string;
}

export interface LimitSwitchOverView {
  managed: boolean;
  method: LoadLimitMethod | null;
  newLimits: {
    kind: 'evse_defaults' | 'station_limit';
    inForce: number;
    total: number;
    problems: Array<{ evseId: number; reason: 'refused' | 'no_answer' }>;
  } | null;
  oldLimitsWaiting: number;
  done: boolean;
}

export interface LimitMethodStatusView {
  status: LimitMethodStatus;
  method: LoadLimitMethod | null;
  checkId: string | null;
  appliedAt: string | null;
  appliedBy: string | null;
  followState: string | null;
  runningCheckId: string | null;
  pendingClears: number;
  loadManagement: {
    enabled: boolean;
    onCircuit: boolean;
    siteId: string | null;
    siteName: string | null;
    circuitName: string | null;
  };
}

export const METHOD_STATUS_VARIANT: Record<
  LimitMethodStatus,
  'success' | 'warning' | 'destructive'
> = {
  confirmed: 'success',
  out_of_date: 'warning',
  failed: 'destructive',
  not_confirmed: 'warning',
  // D1: a station never checked warns that no method is confirmed.
  not_checked: 'warning',
};

/** False for a state no current release writes (a step of a run started before the one confirmation). */
export function isStepState(state: string): state is LimitCheckStepState {
  return (LIMIT_CHECK_STEP_STATES as readonly string[]).includes(state);
}

const SUMMARY_CODES = [
  'pending',
  'pending_b6',
  'settings_read',
  'settings_unavailable',
  'profiles_known',
  'profiles_unreadable',
  'profiles_outside',
  'profiles_unchecked',
  'conflict',
  'accepted_all',
  'replaced_all',
  'replaced_with_conflicts',
  'rejected',
  'no_answer',
  'error',
  'composite_mismatch',
  'composite_unavailable',
  'not_replaced',
  'unrated',
  'pause_accepted',
  'pause_refused',
  'skipped_no_ac',
  'skipped_by_operator',
  'skipped_unsupported_purpose',
  'skipped_not_accepted',
  'unsupported_purpose',
  'skipped_earlier_shape',
  'skipped_not_passed',
  'existing_default_applied',
  'skipped_lm_holds_slot',
  'skipped_check_ended',
] as const;
type LimitCheckSummaryCode = (typeof SUMMARY_CODES)[number];

const PROBLEMS = [
  'rejected',
  'no_answer',
  'error',
  'composite_mismatch',
  'composite_unavailable',
  'not_replaced',
  'unrated',
] as const;
type LimitCheckProblem = (typeof PROBLEMS)[number];

export function isSummaryCode(code: string): code is LimitCheckSummaryCode {
  return (SUMMARY_CODES as readonly string[]).includes(code);
}

export function isProblem(problem: string): problem is LimitCheckProblem {
  return (PROBLEMS as readonly string[]).includes(problem);
}

/** The section's anchor. */
export const LIMIT_CHECK_ANCHOR = 'charging-limit-check';

/** The station's row on its site Load Management tab, where its Charging Limit Check opens. */
export function limitCheckPath(siteId: string, stationId: string): string {
  return `/sites/${siteId}?tab=load-management&station=${encodeURIComponent(stationId)}&check=1`;
}
