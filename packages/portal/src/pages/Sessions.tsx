// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { PausedBy } from '@evtivity/lib/record-status';
import { sessionListRefetch, sessionState } from '@/lib/session-state';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CardContent } from '@/components/ui/card';
import { LinkCard } from '@/components/ui/link-card';
import { Badge } from '@/components/ui/badge';
import { api } from '@/lib/api';
import { costContainsTax } from '@evtivity/lib/price-display';
import { formatCents, formatEnergy, formatDate } from '@/lib/utils';
import { useDriverTimezone } from '@/lib/timezone';
import type { SessionAccountBilling } from '@/lib/fleet-billing';
import { isUnchargedSession, sessionDisplayCostCents } from '@evtivity/lib/session-cost';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { useChargingPointPath } from '@/hooks/use-charging-point-path';
import { Pagination } from '@/components/ui/pagination';
import { useListPage } from '@/hooks/use-list-page';

interface Session {
  id: string;
  transactionId: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  energyDeliveredWh: string | null;
  finalCostCents: number | null;
  taxCents: number | null;
  currency: string;
  stationName: string | null;
  siteName: string | null;
  unitName?: string | null;
  evseId?: number | null;
  connectorId?: number | null;
  connectorType?: string | null;
  /** Set when the session is billed to a fleet (charge on account). */
  accountBilling?: SessionAccountBilling | null;
  pausedBy?: PausedBy | null;
  stoppedReason?: string | null;
}

interface SessionsResponse {
  data: Session[];
  total: number;
}

/** Site / Station / Unit / EVSE / Connector type on one line, cut with an ellipsis. */
function SessionChargingPoint({ session }: { session: Session }): React.JSX.Element {
  const { t } = useTranslation();
  const chargingPointPath = useChargingPointPath();
  const path = chargingPointPath(session);
  return (
    <p
      className="truncate text-sm font-medium"
      title={path === '' ? undefined : path}
      data-testid="session-charging-point"
    >
      {path === '' ? t('sessions.unknownStation') : path}
    </p>
  );
}

function SessionStatusBadge({ session }: { session: Session }): React.JSX.Element {
  const { t } = useTranslation();
  const { tone, label } = sessionState(t, session);
  return <Badge variant={tone}>{label}</Badge>;
}

export function Sessions(): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useDriverTimezone();
  const { page, setPage, pageSize: limit, pageCount } = useListPage();

  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['portal-sessions', page, limit],
    queryFn: () =>
      api.get<SessionsResponse>(`/v1/portal/sessions?page=${String(page)}&limit=${String(limit)}`),
    refetchInterval: (q) => sessionListRefetch(q.state.data?.data),
  });

  const totalPages = pageCount(data?.total ?? 0);

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">{t('sessions.title')}</h1>

      {isLoading && <LoadingState />}

      {isError && (
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      )}

      {data != null && data.data.length === 0 && (
        <EmptyState>{t('sessions.noSessions')}</EmptyState>
      )}

      <div className="space-y-2">
        {data?.data.map((session) => (
          <LinkCard key={session.id} to={`/sessions/${session.id}`}>
            <CardContent className="p-3">
              <div className="flex items-center justify-between">
                <div className="min-w-0">
                  <SessionChargingPoint session={session} />
                  <p className="text-xs text-muted-foreground">
                    {formatDate(session.startedAt, timezone)}
                  </p>
                </div>
                <div className="text-right space-y-1">
                  <SessionStatusBadge session={session} />
                  <p className="text-sm font-medium">{formatEnergy(session.energyDeliveredWh)}</p>
                  <p className="text-xs text-muted-foreground">
                    {isUnchargedSession(session)
                      ? t('common.notCharged')
                      : costContainsTax(session.finalCostCents, session.taxCents)
                        ? t('common.amountInclTax', {
                            amount: formatCents(session.finalCostCents, session.currency),
                          })
                        : formatCents(sessionDisplayCostCents(session), session.currency)}
                  </p>
                  {session.accountBilling != null && session.accountBilling.fleetName != null && (
                    <p className="text-xs text-muted-foreground">
                      {session.accountBilling.invoicedTo === 'member'
                        ? t('fleetBilling.memberSessionLine', {
                            fleet: session.accountBilling.fleetName,
                            state: t(`fleetBilling.stateMember.${session.accountBilling.state}`),
                          })
                        : t('fleetBilling.sessionLine', {
                            fleet: session.accountBilling.fleetName,
                            state: t(`fleetBilling.state.${session.accountBilling.state}`),
                          })}
                    </p>
                  )}
                </div>
              </div>
            </CardContent>
          </LinkCard>
        ))}
      </div>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
