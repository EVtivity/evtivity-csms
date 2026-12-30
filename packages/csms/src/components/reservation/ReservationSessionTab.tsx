// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { operatorSessionLabel } from '@/lib/session-status-label';
import { operatorTone } from '@evtivity/lib/record-status';
import { useTranslation } from 'react-i18next';
import { EntityLink } from '@/components/entity-link';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { TabPanel } from '@/components/ui/tab-panel';
import { api } from '@/lib/api';
import { formatCents, formatDuration, formatNumber } from '@/lib/formatting';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';

function formatSessionEnergy(wh: string | null): string {
  if (wh == null) return '-';
  const kwh = Number(wh) / 1000;
  return `${formatNumber(kwh, 2)} kWh`;
}

export interface ReservationSessionTabProps {
  sessionId: string;
  sessionStatus: string | null;
  sessionEnergyWh: string | null;
  sessionCostCents: number | null;
  sessionStartedAt: string | null;
  sessionEndedAt: string | null;
}

export function ReservationSessionTab({
  sessionId,
  sessionStatus,
  sessionEnergyWh,
  sessionCostCents,
  sessionStartedAt,
  sessionEndedAt,
}: ReservationSessionTabProps): React.JSX.Element {
  const { t } = useTranslation();

  // The reservation carries the final cost without its currency. The session has the currency
  // and, while it runs, the cost so far (shares the SessionDetail cache key).
  const { data: session } = useQuery({
    queryKey: ['sessions', sessionId],
    queryFn: () =>
      api.get<{ currency: string; currentCostCents: number | null }>(`/v1/sessions/${sessionId}`),
  });

  return (
    <TabPanel title={t('reservations.sessionTab')}>
      <DescriptionList layout="grid">
        <DescriptionItem label={t('common.status')}>
          <Badge variant={operatorTone('session', sessionStatus ?? '')}>
            {sessionStatus != null ? operatorSessionLabel(t, { status: sessionStatus }) : '-'}
          </Badge>
        </DescriptionItem>
        <DescriptionItem label={t('sessions.energy')}>
          {formatSessionEnergy(sessionEnergyWh)}
        </DescriptionItem>
        <DescriptionItem label={t('sessions.cost')} valueClassName="text-success">
          {session != null
            ? formatCents(sessionCostCents ?? session.currentCostCents, session.currency)
            : '-'}
        </DescriptionItem>
        <DescriptionItem label={t('sessions.duration')}>
          {formatDuration(sessionStartedAt, sessionEndedAt)}
        </DescriptionItem>
      </DescriptionList>
      <div className="mt-4">
        <EntityLink fallback={null} to={`/sessions/${sessionId}`}>
          <Button variant="outline" size="sm">
            {t('reservations.viewSession')}
          </Button>
        </EntityLink>
      </div>
    </TabPanel>
  );
}
