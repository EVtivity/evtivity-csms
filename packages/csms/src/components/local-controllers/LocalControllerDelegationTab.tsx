// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TabPanel } from '@/components/ui/tab-panel';
import { FormField } from '@/components/ui/form-field';
import { Select } from '@/components/ui/select';
import { SaveError } from '@/components/ui/field-error';
import { InfoNote } from '@/components/ui/info-note';
import { SaveButton } from '@/components/save-button';
import { SavedMessage } from '@/components/saved-message';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { LOCAL_CONTROLLERS_KEY, type LocalControllerDetail } from './local-controller-types';

interface PanelOption {
  id: string;
  name: string;
}

/**
 * The panel whose subtree the controller manages (plan D4): one panel per
 * controller, every station under it a member, the site on Equal Share or
 * station priority (D6).
 */
export function LocalControllerDelegationTab({
  controller,
}: {
  controller: LocalControllerDetail;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const canWriteLoadManagement = useHasPermission('loadManagement:write');
  const canWriteStations = useHasPermission('stations:write');
  const canWrite = canWriteLoadManagement && canWriteStations;
  const [{ panelId }, setForm, takeNextLoad] = useLoadedValues(
    { panelId: controller.delegatedPanelId ?? '' },
    undefined,
    { recordId: controller.id },
  );

  const panels = useQuery({
    queryKey: ['sites', controller.siteId, 'panels'],
    queryFn: () => api.get<PanelOption[]>(`/v1/sites/${controller.siteId}/panels`),
  });

  const save = useMutation({
    mutationFn: () =>
      api.put(`/v1/local-controllers/${controller.id}/delegation`, {
        panelId: panelId === '' ? null : panelId,
      }),
    onSuccess: () => {
      takeNextLoad({ panelId });
      void queryClient.invalidateQueries({ queryKey: LOCAL_CONTROLLERS_KEY });
    },
  });
  const changed = panelId !== (controller.delegatedPanelId ?? '');

  return (
    <TabPanel
      title={t('localControllers.detail.tabs.loadManagement')}
      description={t('localControllers.delegation.description')}
      isLoading={panels.isLoading}
      isError={panels.isLoadingError}
      onRetry={() => {
        void panels.refetch();
      }}
    >
      <form
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <FormField
          id="lc-delegated-panel"
          label={t('localControllers.delegation.panel')}
          help={t('localControllers.delegation.help')}
          className="sm:max-w-md"
        >
          <Select
            id="lc-delegated-panel"
            value={panelId}
            disabled={!canWrite}
            onChange={(e) => {
              setForm({ panelId: e.target.value });
              save.reset();
            }}
          >
            <option value="">{t('localControllers.delegation.none')}</option>
            {(panels.data ?? []).map((panel) => (
              <option key={panel.id} value={panel.id}>
                {panel.name}
              </option>
            ))}
          </Select>
        </FormField>
        {controller.extension !== 'evtivity' && (
          <InfoNote tone="warning">
            {controller.delegatedPanelId != null
              ? t('localControllers.delegation.extensionLost')
              : t('localControllers.delegation.extensionRequired')}
          </InfoNote>
        )}
        {save.isError && <SaveError error={save.error} />}
        <div className="flex items-center gap-3">
          <SaveButton
            access={['loadManagement:write', 'stations:write']}
            isPending={save.isPending}
            disabled={!changed}
          />
          {save.isSuccess && !changed && <SavedMessage />}
        </div>
      </form>
    </TabPanel>
  );
}
