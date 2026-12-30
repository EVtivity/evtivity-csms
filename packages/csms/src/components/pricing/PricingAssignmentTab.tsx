// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Plus, Trash2 } from 'lucide-react';
import { EditButton } from '@/components/edit-button';
import { RemoveButton } from '@/components/remove-button';
import { Button } from '@/components/ui/button';
import { TabPanel } from '@/components/ui/tab-panel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PricingScheduleCard } from '@/components/pricing-schedule-card';
import { api } from '@/lib/api';
import { useHasCompanyWidePermission, useHasPermission } from '@/lib/auth';
import type { PricingGroup } from '@/lib/types';
import { StatusDot } from '@/components/ui/status-dot';
import { Tooltip } from '@/components/ui/tooltip';

type ResourceType = 'station' | 'site' | 'driver' | 'fleet';

export interface PricingAssignmentTabProps {
  resourceType: ResourceType;
  resourceId: string;
  assignUrl: string;
  /** Timezone the schedule marks the current tariff in (default: the system timezone). */
  scheduleTimezone?: string | undefined;
}

const RESOURCE_PLURAL: Record<ResourceType, string> = {
  station: 'stations',
  site: 'sites',
  driver: 'drivers',
  fleet: 'fleets',
};

const I18N_KEYS = {
  station: {
    tab: 'stations.pricing' as const,
    description: 'stations.pricingDescription' as const,
    change: 'stations.changePricingGroup' as const,
    empty: 'stations.noPricingGroups' as const,
    assign: 'stations.assignPricingGroup' as const,
  },
  site: {
    tab: 'sites.pricing' as const,
    description: 'sites.pricingDescription' as const,
    change: 'sites.changePricingGroup' as const,
    empty: 'sites.noPricingGroups' as const,
    assign: 'sites.assignPricingGroup' as const,
  },
  driver: {
    tab: 'drivers.pricing' as const,
    description: 'drivers.pricingDescription' as const,
    change: 'drivers.changePricingGroup' as const,
    empty: 'drivers.noPricingGroups' as const,
    assign: 'drivers.assignPricingGroup' as const,
  },
  fleet: {
    tab: 'fleets.pricing' as const,
    description: 'fleets.pricingDescription' as const,
    change: 'fleets.changePricingGroup' as const,
    empty: 'fleets.noPricingGroups' as const,
    assign: 'fleets.assignPricingGroup' as const,
  },
};

export function PricingAssignmentTab({
  resourceType,
  resourceId,
  assignUrl,
  scheduleTimezone,
}: PricingAssignmentTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // The group the question is about: it stays the same while the page is read again, so a
  // confirmation never removes another group that somebody assigned meanwhile.
  const [groupToRemove, setGroupToRemove] = useState<string | null>(null);

  const plural = RESOURCE_PLURAL[resourceType];
  const keys = I18N_KEYS[resourceType];
  // A driver's or fleet's pricing group bills them at every site, so the API
  // lets only a user with access to all sites change it.
  // A site's or station's pricing group needs only its write permission.
  const companyWideWrite = useHasCompanyWidePermission(`${plural}:write`);
  const canWriteSites = useHasPermission('sites:write');
  const canWriteStations = useHasPermission('stations:write');
  const canEdit =
    resourceType === 'driver' || resourceType === 'fleet'
      ? companyWideWrite
      : resourceType === 'site'
        ? canWriteSites
        : canWriteStations;

  const {
    data: pricingGroup,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: [plural, resourceId, 'pricing-group'],
    queryFn: () => api.get<PricingGroup | null>(`/v1/${plural}/${resourceId}/pricing-groups`),
  });

  const removePricingGroupMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (pricingGroupId: string) =>
      api.delete(`/v1/${plural}/${resourceId}/pricing-groups/${pricingGroupId}`),
    // Also after a refusal: another person may have taken the group away.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: [plural, resourceId, 'pricing-group'] });
    },
  });

  return (
    <>
      <TabPanel
        title={t(keys.tab)}
        description={t(keys.description)}
        isLoading={isLoading}
        isError={isError}
        onRetry={() => {
          void refetch();
        }}
        actions={
          pricingGroup != null && canEdit ? (
            <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
              <EditButton
                access={canEdit}
                label={t(keys.change)}
                onClick={() => {
                  void navigate(assignUrl);
                }}
              />
              <RemoveButton
                access={canEdit}
                label={t('pricing.removeGroup')}
                onClick={() => {
                  setGroupToRemove(pricingGroup.id);
                }}
              />
            </div>
          ) : undefined
        }
      >
        {pricingGroup != null ? (
          <div className="space-y-1">
            <p className="flex items-center gap-2 text-lg font-semibold">
              {pricingGroup.name}
              {pricingGroup.isDefault && (
                <Tooltip content={t('common.default')}>
                  <StatusDot tone="primary" size="xs" label={t('common.default')} />
                </Tooltip>
              )}
            </p>
            {pricingGroup.description && (
              <p className="text-sm text-muted-foreground">{pricingGroup.description}</p>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-4 py-6">
            <p data-testid="empty-state" className="text-center text-sm text-muted-foreground">
              {t(keys.empty)}
            </p>
            {canEdit && (
              <Button
                onClick={() => {
                  void navigate(assignUrl);
                }}
              >
                <Plus className="h-4 w-4" />
                {t(keys.assign)}
              </Button>
            )}
          </div>
        )}
      </TabPanel>
      {pricingGroup != null && (
        <PricingScheduleCard groupId={pricingGroup.id} timezone={scheduleTimezone} />
      )}

      <ConfirmDialog
        open={groupToRemove != null}
        onOpenChange={(open) => {
          if (!open) setGroupToRemove(null);
        }}
        title={t('pricing.confirmRemoveGroup')}
        description={t('pricing.confirmRemoveGroupDesc')}
        confirmLabel={t('pricing.removeGroup')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        isPending={removePricingGroupMutation.isPending}
        onConfirm={() => {
          if (groupToRemove != null) removePricingGroupMutation.mutate(groupToRemove);
        }}
      />
    </>
  );
}
