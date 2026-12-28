// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { LoadingLogo } from '@/components/loading-logo';
import { PricingGroupPickList } from '@/components/pricing/PricingGroupPickList';
import { Card, CardContent } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState } from '@/components/ui/content-state';
import { DetailPage } from '@/components/ui/detail-page';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { api, ApiError } from '@/lib/api';
import type { PricingGroup } from '@/lib/types';

const NOT_FOUND = {
  sites: 'sites.siteNotFound',
  stations: 'stations.stationNotFound',
  drivers: 'drivers.driverNotFound',
  fleets: 'fleets.fleetNotFound',
} as const;

export interface AssignPricingGroupPageProps {
  /** What gets the pricing group: the API resource and the page path. */
  resource: keyof typeof NOT_FOUND;
  /** Whether the user may assign; without it the Pricing tab opens instead. */
  canAssign: boolean;
}

/**
 * The Assign Pricing Group page of a site, station, driver or fleet. The record is read
 * first, as on its detail page, so one that does not exist or that the user may not open
 * is named at once instead of after Confirm.
 */
export function AssignPricingGroupPage({
  resource,
  canAssign,
}: AssignPricingGroupPageProps): React.JSX.Element {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const [pendingGroup, setPendingGroup] = useState<{ id: string; name: string } | null>(null);
  const pricingTab = `/${resource}/${id}?tab=pricing`;
  const assignUrl = `/v1/${resource}/${id}/pricing-groups`;

  // The query of the detail page, so coming from there it is already loaded.
  const record = useQuery({
    queryKey: [resource, id],
    queryFn: () => api.get<{ id: string }>(`/v1/${resource}/${id}`),
    enabled: canAssign,
  });

  const { data: currentGroup } = useQuery({
    queryKey: [resource, id, 'pricing-group'],
    queryFn: () => api.get<PricingGroup | null>(assignUrl),
    enabled: record.data != null,
  });

  const assignMutation = useMutation({
    mutationFn: (pricingGroupId: string) => api.post(assignUrl, { pricingGroupId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [resource, id, 'pricing-group'] });
      void navigate(pricingTab);
    },
  });

  if (!canAssign) return <Navigate replace to={pricingTab} />;
  if (record.isLoading) return <LoadingLogo />;
  if (record.data == null) {
    const missing = record.error instanceof ApiError && record.error.status === 404;
    return missing || !record.isLoadingError ? (
      <FieldError>{t(NOT_FOUND[resource])}</FieldError>
    ) : (
      <ErrorState
        onRetry={() => {
          void record.refetch();
        }}
      />
    );
  }

  return (
    <DetailPage backTo={pricingTab} title={t(`${resource}.assignPricingGroup`)}>
      <Card>
        <CardContent className="pt-6">
          {assignMutation.isError && <SaveError error={assignMutation.error} className="mb-4" />}

          <PricingGroupPickList
            currentGroup={currentGroup}
            isPending={assignMutation.isPending}
            actionLabel={t(`${resource}.assignPricingGroup`)}
            onSelect={setPendingGroup}
          />
        </CardContent>
      </Card>

      <ConfirmDialog
        open={pendingGroup != null}
        onOpenChange={(open) => {
          if (!open) setPendingGroup(null);
        }}
        variant="default"
        title={t(`${resource}.assignPricingGroup`)}
        description={t(`${resource}.confirmAssignPricing`, { name: pendingGroup?.name ?? '' })}
        confirmLabel={t('common.confirm')}
        isPending={assignMutation.isPending}
        onConfirm={() => {
          if (pendingGroup != null) {
            assignMutation.mutate(pendingGroup.id);
            setPendingGroup(null);
          }
        }}
      />
    </DetailPage>
  );
}
