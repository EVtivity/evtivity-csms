// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { formatDate } from '@/lib/utils';

interface SessionNotesProps {
  active: boolean;
  /** The limit the station reported reaching. */
  limitReached: 'cost' | 'energy' | 'time' | null | undefined;
  /** Who paused the session, null while it charges. */
  pausedBy: 'vehicle' | 'charger' | null | undefined;
  /** When the idle fee starts or started, null without one. */
  idleFeeStartsAt: string | null | undefined;
  timezone?: string | undefined;
}

/** Below the status of a session, for guests and drivers: why it stands and what that costs. */
export function SessionNotes({
  active,
  limitReached: reached,
  pausedBy,
  idleFeeStartsAt,
  timezone,
}: SessionNotesProps): React.JSX.Element | null {
  const { t } = useTranslation();
  // A limit that was raised since no longer pauses the car.
  const limitReached = active && pausedBy === null ? null : reached;
  const byCharger = active && pausedBy === 'charger' && limitReached == null;
  const idle =
    active && idleFeeStartsAt != null
      ? t(
          new Date(idleFeeStartsAt).getTime() > Date.now()
            ? 'sessionDetail.idleFeeFrom'
            : 'sessionDetail.idleFeeSince',
          { time: formatDate(idleFeeStartsAt, timezone) },
        )
      : null;
  if (limitReached == null && idle == null && !byCharger) return null;
  return (
    <div role="status" className="space-y-1 text-sm text-muted-foreground">
      {limitReached != null && (
        <p>{t(`sessionDetail.${active ? 'limitReached' : 'limitEnded'}.${limitReached}`)}</p>
      )}
      {byCharger && <p data-testid="paused-note">{t('sessionDetail.pausedByCharger')}</p>}
      {idle != null && <p data-testid="idle-fee-note">{idle}</p>}
    </div>
  );
}
