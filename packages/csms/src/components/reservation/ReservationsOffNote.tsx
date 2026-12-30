// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { InfoNote } from '@/components/ui/info-note';
import { useFeatureFlags } from '@/hooks/use-feature-flags';

/** Says that new reservations are turned off company-wide; nothing while they are on. */
export function ReservationsOffNote({
  className,
}: {
  className?: string;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const { reservationEnabled } = useFeatureFlags().flags;
  if (reservationEnabled) return null;
  return <InfoNote className={className ?? ''}>{t('reservations.newTurnedOff')}</InfoNote>;
}
