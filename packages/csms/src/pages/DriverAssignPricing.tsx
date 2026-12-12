// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { Navigate, useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { Card, CardContent } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PricingGroupPickList } from '@/components/pricing/PricingGroupPickList';
import { api } from '@/lib/api';
import { useHasCompanyWidePermission } from '@/lib/auth';
import type { PricingGroup } from '@/lib/types';
import { SaveError } from '@/components/ui/field-error';

export function DriverAssignPricing(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const canEdit = useHasCompanyWidePermission('drivers:write');

  const [pendingGroup, setPendingGroup] = useState<{ id: string; name: string } | null>(null);

  const { data: currentGroup } = useQuery({
    queryKey: ['drivers', id, 'pricing-group'],
    queryFn: () => api.get<PricingGroup | null>(`/v1/drivers/${id ?? ''}/pricing-groups`),
  });

  const assignMutation = useMutation({
    mutationFn: (pricingGroupId: string) =>
      api.post(`/v1/drivers/${id ?? ''}/pricing-groups`, { pricingGroupId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['drivers', id, 'pricing-group'] });
      void navigate(`/drivers/${id ?? ''}?tab=pricing`);
    },
  });

  if (!canEdit) return <Navigate to={`/drivers/${id ?? ''}?tab=pricing`} replace />;

  return (
    <DetailPage backTo={`/drivers/${id ?? ''}?tab=pricing`} title={t('drivers.assignPricingGroup')}>
      <Card>
        <CardContent className="pt-6">
          {assignMutation.isError && <SaveError error={assignMutation.error} className="mb-4" />}

          <PricingGroupPickList
            currentGroup={currentGroup}
            isPending={assignMutation.isPending}
            actionLabel={t('drivers.assignPricingGroup')}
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
        title={t('drivers.assignPricingGroup')}
        description={t('drivers.confirmAssignPricing', { name: pendingGroup?.name ?? '' })}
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
