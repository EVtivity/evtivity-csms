// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import {
  driverSessionState,
  driverSessionTone,
  sessionPausedBy,
  type DriverSessionState,
  type DriverTone,
} from '@evtivity/lib/record-status';
import { endedByFault, sessionEndReason } from '@evtivity/lib/session-end-reason';

const STATE_I18N: Record<string, string> = {
  charging: 'sessionDetail.charging',
  paused_by_vehicle: 'sessionDetail.idle',
  paused_by_charger: 'status.suspended_evse',
  ended_by_fault: 'sessionDetail.endedByFault',
};

/** What a driver reads about a session and its color, the same in the list and on its page. */
export function sessionState(
  t: TFunction,
  session: Parameters<typeof sessionPausedBy>[0] & { stoppedReason?: string | null | undefined },
): { state: DriverSessionState; label: string; tone: DriverTone } {
  const fault = endedByFault(sessionEndReason(session.stoppedReason ?? null));
  const state = driverSessionState(session, fault);
  return {
    state,
    label: t(STATE_I18N[state] ?? `sessionStatus.${state}`, { defaultValue: state }),
    tone: driverSessionTone(state),
  };
}

/**
 * How long until a list of sessions is asked for again: its energy, cost and state move on while
 * one of them runs, and it ends without the driver doing anything.
 */
export function sessionListRefetch(
  sessions: readonly { status: string }[] | undefined,
): number | false {
  return sessions?.some((s) => s.status === 'active') === true ? 10_000 : false;
}
