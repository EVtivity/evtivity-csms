// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DATA_PLANS, isDataPlan } from '@evtivity/lib/station-data-plan';
import type { ChargingKind, DataPlan, DataPlanSource } from '@evtivity/lib/station-data-plan';
import { SaveButton } from '@/components/save-button';
import { TabPanel } from '@/components/ui/tab-panel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { useSavedToast } from '@/components/saved-message';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

export interface StationDataPlanState {
  id: string;
  /** The station's own choice, null when it uses the SIM, site or default rule. */
  dataPlan: DataPlan | null;
  effectiveDataPlan: DataPlan;
  dataPlanSource: DataPlanSource;
  chargingKind: ChargingKind;
}

interface Props {
  station: StationDataPlanState;
}

/** Station detail > Configurations: the data plan the station runs and its own choice. */
export function StationDataPlanCard({ station }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('stations:write');
  const current = station.dataPlan ?? '';
  const [{ choice }, setForm, takeNextLoad] = useLoadedValues({ choice: current }, undefined, {
    recordId: station.id,
  });
  const [confirmOpen, setConfirmOpen] = useState(false);

  const saveMutation = useMutation({
    mutationFn: (dataPlan: DataPlan | null) =>
      api.patch(`/v1/stations/${station.id}`, { dataPlan }),
    onSuccess: () => {
      takeNextLoad({ choice });
      savedToast();
      setConfirmOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['stations', station.id] });
      void queryClient.invalidateQueries({ queryKey: ['audit'] });
    },
  });

  return (
    <>
      <TabPanel
        title={t('dataPlan.title')}
        description={t('dataPlan.station.description')}
        bodyClassName="space-y-4"
      >
        <DescriptionList layout="grid" columns={3}>
          <DescriptionItem label={t('dataPlan.planLabel')}>
            {t(`dataPlan.plans.${station.effectiveDataPlan}`)}
          </DescriptionItem>
          <DescriptionItem label={t('dataPlan.sourceLabel')}>
            {t(`dataPlan.sources.${station.dataPlanSource}`)}
          </DescriptionItem>
          <DescriptionItem label={t('dataPlan.kindLabel')}>
            {t(`dataPlan.kinds.${station.chargingKind}`)}
          </DescriptionItem>
        </DescriptionList>
        {canWrite && (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <FormField
              id="station-data-plan"
              label={t('dataPlan.station.choice')}
              className="sm:w-72"
            >
              <Select
                id="station-data-plan"
                value={choice}
                onChange={(e) => {
                  setForm({ choice: e.target.value });
                }}
              >
                {DATA_PLANS.map((plan) => (
                  <option key={plan} value={plan}>
                    {t(`dataPlan.plans.${plan}`)}
                  </option>
                ))}
                <option value="">{t('dataPlan.useSitePlan')}</option>
              </Select>
            </FormField>
            <SaveButton
              access="stations:write"
              type="button"
              isPending={saveMutation.isPending}
              disabled={choice === current || saveMutation.isPending}
              onClick={() => {
                saveMutation.reset();
                setConfirmOpen(true);
              }}
            />
          </div>
        )}
      </TabPanel>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          setConfirmOpen(open);
          // Cancelled: the field shows the saved plan again.
          if (!open) setForm({ choice: current });
        }}
        title={t('dataPlan.confirmTitle')}
        description={t('dataPlan.station.confirmDescription')}
        confirmLabel={t('common.save')}
        variant="default"
        isPending={saveMutation.isPending}
        onConfirm={() => {
          saveMutation.mutate(isDataPlan(choice) ? choice : null);
          return false;
        }}
      >
        {saveMutation.isError && <SaveError error={saveMutation.error} />}
      </ConfirmDialog>
    </>
  );
}
