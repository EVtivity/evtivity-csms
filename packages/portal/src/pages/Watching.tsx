// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { PageHeader } from '@/components/PageHeader';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import { getErrorMessage } from '@/lib/error-message';
import { api } from '@/lib/api';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { chargerUnitQuery } from '@/lib/station-units';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { StatusDot } from '@/components/ui/status-dot';
import { LinkCard } from '@/components/ui/link-card';

interface WatchStation {
  id: number;
  stationId: string;
  /** The unit (charger box) watched or favorited, null for the whole station. */
  unitId?: string | null;
  unitName?: string | null;
  siteName: string | null;
  siteAddress: string | null;
  siteCity: string | null;
  siteState: string | null;
  isOnline: boolean;
  evseCount: number;
  availableCount: number;
}

export function Watching(): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [pendingRemove, setPendingRemove] = useState<number | null>(null);

  const {
    data: watches,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['portal-station-watches'],
    queryFn: () => api.get<WatchStation[]>('/v1/portal/station-watches'),
  });

  const removeMutation = useMutation({
    mutationFn: (id: number) => api.delete(`/v1/portal/station-watches/${String(id)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['portal-station-watches'] });
      void queryClient.invalidateQueries({ queryKey: ['station-watch-check'] });
      toast({ variant: 'success', title: t('watch.removed') });
    },
    onError: (err: unknown) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  return (
    <div className="space-y-4">
      <PageHeader title={t('watch.title')} fallbackTo="/account" />

      {isLoading && <LoadingState />}

      {isError && (
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      )}

      {!isLoading && !isError && (watches == null || watches.length === 0) && (
        <EmptyState>{t('watch.empty')}</EmptyState>
      )}

      <div className="space-y-3">
        {watches?.map((w) => (
          <LinkCard
            key={w.id}
            to={`/start/${w.stationId}${chargerUnitQuery(w.unitId)}`}
            className="justify-between p-4"
            action={
              <RemoveIconButton
                title={t('common.remove')}
                disabled={removeMutation.isPending}
                onClick={() => {
                  setPendingRemove(w.id);
                }}
              />
            }
          >
            <div className="space-y-1 min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold truncate" data-testid="charger-row-title">
                  {w.unitName ?? w.stationId}
                </span>
                <StatusDot
                  tone={w.isOnline ? 'success' : 'muted'}
                  label={w.isOnline ? t('charger.online') : t('charger.offline')}
                />
              </div>
              {w.unitName != null && (
                <p
                  className="text-xs text-muted-foreground truncate"
                  data-testid="charger-row-station"
                >
                  {w.stationId}
                </p>
              )}
              {w.siteName != null && (
                <p className="text-xs text-muted-foreground truncate">{w.siteName}</p>
              )}
              {w.siteAddress != null && (
                <div className="flex items-center gap-1 text-xs text-muted-foreground">
                  <MapPin className="h-3 w-3 shrink-0" />
                  <span className="truncate">
                    {w.siteAddress}
                    {w.siteCity != null && `, ${w.siteCity}`}
                    {w.siteState != null && `, ${w.siteState}`}
                  </span>
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                {t('favorites.connectors', {
                  available: w.availableCount,
                  total: w.evseCount,
                })}
              </p>
            </div>
          </LinkCard>
        ))}
      </div>

      <ConfirmDialog
        open={pendingRemove != null}
        onOpenChange={(open) => {
          if (!open) setPendingRemove(null);
        }}
        title={t('watch.removeTitle')}
        description={t('watch.removeMessage')}
        confirmLabel={t('common.remove')}
        variant="destructive"
        isPending={removeMutation.isPending}
        onConfirm={() => {
          if (pendingRemove != null) removeMutation.mutate(pendingRemove);
          setPendingRemove(null);
        }}
      />
    </div>
  );
}
