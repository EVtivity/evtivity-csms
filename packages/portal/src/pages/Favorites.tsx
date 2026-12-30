// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { PageHeader } from '@/components/PageHeader';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { chargerUnitQuery } from '@/lib/station-units';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { StatusDot } from '@/components/ui/status-dot';
import { LinkCard } from '@/components/ui/link-card';

interface FavoriteStation {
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

export function Favorites(): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [removeTarget, setRemoveTarget] = useState<FavoriteStation | null>(null);

  const {
    data: favorites,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['portal-favorites'],
    queryFn: () => api.get<FavoriteStation[]>('/v1/portal/favorites'),
  });

  const removeMutation = useMutation({
    mutationFn: (id: number) => api.delete(`/v1/portal/favorites/${String(id)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['portal-favorites'] });
      void queryClient.invalidateQueries({ queryKey: ['favorite-check'] });
      setRemoveTarget(null);
      toast({ variant: 'success', title: t('favorites.removed') });
    },
    onError: (err: unknown) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t, 'favorites.removeFailed') });
      setRemoveTarget(null);
    },
  });

  return (
    <div className="space-y-4">
      <PageHeader title={t('favorites.title')} fallbackTo="/account" />

      {isLoading && <LoadingState />}

      {isError && (
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      )}

      {!isLoading && !isError && (favorites == null || favorites.length === 0) && (
        <EmptyState>{t('favorites.noFavorites')}</EmptyState>
      )}

      <div className="space-y-3">
        {favorites?.map((fav) => (
          <LinkCard
            key={fav.id}
            to={`/start/${fav.stationId}${chargerUnitQuery(fav.unitId)}`}
            className="justify-between p-4"
            action={
              <RemoveIconButton
                title={t('favorites.removeFromFavorites')}
                onClick={() => {
                  setRemoveTarget(fav);
                }}
              />
            }
          >
            <div className="space-y-1 min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold truncate" data-testid="charger-row-title">
                  {fav.unitName ?? fav.stationId}
                </span>
                <StatusDot
                  tone={fav.isOnline ? 'success' : 'muted'}
                  label={fav.isOnline ? t('charger.online') : t('charger.offline')}
                />
              </div>
              {fav.unitName != null && (
                <p
                  className="text-xs text-muted-foreground truncate"
                  data-testid="charger-row-station"
                >
                  {fav.stationId}
                </p>
              )}
              {fav.siteName != null && (
                <p className="text-xs text-muted-foreground truncate">{fav.siteName}</p>
              )}
              {fav.siteAddress != null && (
                <div className="flex items-center gap-1 text-xs text-muted-foreground">
                  <MapPin className="h-3 w-3 shrink-0" />
                  <span className="truncate">
                    {fav.siteAddress}
                    {fav.siteCity != null && `, ${fav.siteCity}`}
                    {fav.siteState != null && `, ${fav.siteState}`}
                  </span>
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                {t('favorites.connectors', {
                  available: fav.availableCount,
                  total: fav.evseCount,
                })}
              </p>
            </div>
          </LinkCard>
        ))}
      </div>

      <ConfirmDialog
        open={removeTarget != null}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null);
        }}
        title={t('favorites.confirmRemoveTitle')}
        description={t('favorites.confirmRemoveDescription')}
        confirmLabel={t('favorites.removeFromFavorites')}
        variant="destructive"
        onConfirm={() => {
          if (removeTarget != null) {
            removeMutation.mutate(removeTarget.id);
          }
        }}
        isPending={removeMutation.isPending}
      />
    </div>
  );
}
