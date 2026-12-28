// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { statusLabelKey } from '@evtivity/lib/charger-status';
import { sessionPausedBy } from '@evtivity/lib/record-status';

/** The words of a session's status: the stored status, or who paused a running session. */
export function operatorSessionLabel(
  t: TFunction,
  session: Parameters<typeof sessionPausedBy>[0],
): string {
  const paused = sessionPausedBy(session);
  if (paused === 'charger') return t(statusLabelKey('suspended_evse'));
  if (paused === 'vehicle') return t('status.idle');
  return t(`status.${session.status}`, { defaultValue: session.status });
}
