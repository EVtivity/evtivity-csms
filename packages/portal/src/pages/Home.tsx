// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { LucideIcon } from 'lucide-react';
import { Zap, Pause } from 'lucide-react';
import { CardContent } from '@/components/ui/card';
import { LinkCard } from '@/components/ui/link-card';
import { buttonVariants } from '@/components/ui/button';
import { useAuth } from '@/lib/auth';
import { api } from '@/lib/api';
import { usePortalFeatures } from '@/hooks/use-portal-features';
import { costContainsTax } from '@evtivity/lib/price-display';
import { formatCents, formatEnergy, formatDate } from '@/lib/utils';
import { useDriverTimezone } from '@/lib/timezone';
import { useHomeCards } from '@/lib/home-cards-store';
import { HOME_CARDS, type HomeCardId } from '@/lib/home-cards';
import { isUnchargedSession, sessionDisplayCostCents } from '@evtivity/lib/session-cost';
import { FleetInvitationsNotice } from '@/components/fleet/FleetInvitationsNotice';

interface Session {
  id: string;
  status: string;
  startedAt: string | null;
  energyDeliveredWh: string | null;
  finalCostCents: number | null;
  currentCostCents?: number | null;
  taxCents: number | null;
  currency: string;
  stationName: string | null;
  siteName: string | null;
}

interface SessionsResponse {
  data: Session[];
  total: number;
}

interface ActiveSession {
  siteName?: string | null;
  id: string;
  stationId: string;
  stationName: string | null;
  transactionId: string;
  startedAt: string | null;
  energyDeliveredWh: string | null;
  currentCostCents: number | null;
  currency: string;
  /** Who paused it, null while it charges. */
  pausedBy?: 'vehicle' | 'charger' | null;
}

interface ActiveSessionsResponse {
  data: ActiveSession[];
}

function QuickActionCard({
  to,
  icon: Icon,
  label,
}: {
  to: string;
  icon: LucideIcon;
  label: string;
}): React.JSX.Element {
  return (
    <LinkCard to={to}>
      <CardContent className="flex flex-col items-center gap-2 p-4">
        <Icon className="h-8 w-8 text-link" />
        <span className="text-sm font-medium">{label}</span>
      </CardContent>
    </LinkCard>
  );
}

export function Home(): React.JSX.Element {
  const { t } = useTranslation();
  const driver = useAuth((s) => s.driver);
  const timezone = useDriverTimezone();

  const { data: sessions } = useQuery({
    queryKey: ['portal-sessions-recent'],
    queryFn: () => api.get<SessionsResponse>('/v1/portal/sessions?limit=3'),
    refetchInterval: 30000,
  });

  const { data: activeSessionsResponse } = useQuery({
    queryKey: ['portal-active-sessions'],
    queryFn: () => api.get<ActiveSessionsResponse>('/v1/portal/chargers/sessions/active'),
    refetchInterval: 5000,
  });

  const active = activeSessionsResponse?.data[0];
  const pausedBy = active?.pausedBy ?? null;

  // Public feature flags drive whether the Support quick-action is rendered.
  // Default to enabled while loading so the card doesn't flash in/out on
  // page mount. Cached for a minute; toggling the system setting is rare.
  const { data: features } = usePortalFeatures();
  const supportEnabled = features?.supportEnabled ?? true;

  // Driver-chosen quick-action cards. Drop Support when the operator has it off,
  // then pad three cards with a placeholder so the 2x2 grid keeps its shape; two
  // cards render as a single row and Recent sessions moves up beneath them.
  const homeCards = useHomeCards((s) => s.cards);
  const visibleCards = homeCards.filter((id) => id !== 'support' || supportEnabled);
  const cardSlots: (HomeCardId | null)[] =
    visibleCards.length === 3 ? [...visibleCards, null] : visibleCards;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">
          {t('home.greeting', { name: driver?.firstName ?? 'Driver' })}
        </h1>
        <p className="text-muted-foreground">{t('home.readyToCharge')}</p>
      </div>

      <FleetInvitationsNotice />

      {activeSessionsResponse != null && activeSessionsResponse.data.length > 0 && (
        <LinkCard
          to={`/sessions/${activeSessionsResponse.data[0]?.id ?? ''}`}
          className={
            pausedBy == null
              ? 'border-success bg-success/5 animate-border-pulse'
              : 'border-warning bg-warning/5'
          }
        >
          <CardContent className="flex items-center gap-3 p-3">
            {pausedBy == null ? (
              <Zap className="h-5 w-5 text-success animate-pulse" />
            ) : (
              <Pause className="h-5 w-5 text-warning-text" />
            )}
            <div>
              <p className="text-sm font-bold">
                {t(
                  pausedBy == null
                    ? 'home.activeSession'
                    : pausedBy === 'charger'
                      ? 'status.suspended_evse'
                      : 'status.suspended_ev',
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                {[
                  activeSessionsResponse.data[0]?.siteName,
                  activeSessionsResponse.data[0]?.stationName ?? t('home.unknownStation'),
                ]
                  .filter((part) => part != null && part !== '')
                  .join(', ')}
                {' - '}
                {formatEnergy(activeSessionsResponse.data[0]?.energyDeliveredWh)}
                {active?.currentCostCents != null &&
                  ` - ${formatCents(active.currentCostCents, active.currency)}`}
              </p>
            </div>
          </CardContent>
        </LinkCard>
      )}

      {/* Quick actions */}
      <div className="grid grid-cols-2 gap-3">
        {cardSlots.map((id, i) =>
          id == null ? (
            <div
              key={`home-card-placeholder-${String(i)}`}
              aria-hidden="true"
              className="rounded-lg border border-dashed border-border bg-muted/30"
            />
          ) : (
            <QuickActionCard
              key={id}
              to={HOME_CARDS[id].to}
              icon={HOME_CARDS[id].icon}
              label={t(HOME_CARDS[id].labelKey)}
            />
          ),
        )}
      </div>

      {/* Recent sessions */}
      {sessions != null && sessions.data.length > 0 && (
        <div>
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">{t('home.recentSessions')}</h2>
            <Link
              to="/activity"
              className={buttonVariants({ variant: 'link', size: 'sm' })}
              data-testid="home-sessions-view-all"
            >
              {t('home.viewAllSessions')}
            </Link>
          </div>
          <div className="space-y-2">
            {sessions.data.map((session) => (
              <LinkCard key={session.id} to={`/sessions/${session.id}`}>
                <CardContent className="flex items-center justify-between p-3">
                  <div>
                    <p className="text-sm font-medium">
                      {session.stationName ?? t('home.unknownStation')}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatDate(session.startedAt, timezone)}
                    </p>
                  </div>
                  <div className="text-right">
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
                  </div>
                </CardContent>
              </LinkCard>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
