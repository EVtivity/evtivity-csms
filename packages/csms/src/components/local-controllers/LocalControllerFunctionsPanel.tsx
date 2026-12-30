// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  LOCAL_CONTROLLER_FUNCTIONS,
  localControllerFunctionsValue,
  parseLocalControllerFunctions,
} from '@evtivity/lib/local-controller-functions';
import { TabPanel } from '@/components/ui/tab-panel';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { CheckboxList } from '@/components/ui/checkbox-list';
import { InfoNote } from '@/components/ui/info-note';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { EditButton } from '@/components/edit-button';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { LOCAL_CONTROLLERS_KEY, type LocalControllerDetail } from './local-controller-types';

type FunctionsDelivery = 'accepted' | 'rejected' | 'unreachable';

/** The functions the CSMS sets on the controller and what it reported (F69). */
export function LocalControllerFunctionsPanel({
  controller,
}: {
  controller: LocalControllerDetail;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [selected, setSelected, , base] = useLoadedValues<string[]>(
    parseLocalControllerFunctions(controller.configuredFunctions),
    undefined,
    { recordId: editing ? controller.id : 'closed' },
  );
  const [submitted, setSubmitted] = useState(false);
  const label = (value: string | null): string =>
    value == null
      ? t('common.na')
      : parseLocalControllerFunctions(value)
          .map((fn) => t(`localControllers.functions.names.${fn}`))
          .join(', ');
  const reported =
    controller.functions == null
      ? null
      : localControllerFunctionsValue(parseLocalControllerFunctions(controller.functions));
  const differs = controller.functions != null && reported !== controller.configuredFunctions;
  const valid = localControllerFunctionsValue(selected) != null;

  const save = useMutation({
    mutationFn: (functions: string[]) =>
      api.put<{ functions: string; delivery: FunctionsDelivery | null }>(
        `/v1/local-controllers/${controller.id}/functions`,
        { functions, base: { functions: base } },
      ),
    onSuccess: (result) => {
      setEditing(false);
      void queryClient.invalidateQueries({ queryKey: LOCAL_CONTROLLERS_KEY });
      toast({
        title: t(`localControllers.functions.${result.delivery ?? 'offline'}`),
        variant:
          result.delivery == null || result.delivery === 'accepted' ? 'success' : 'destructive',
      });
    },
  });

  return (
    <TabPanel
      title={t('localControllers.functions.title')}
      description={t('localControllers.functions.description')}
      actions={
        <EditButton
          access={['stations:write', 'settings.stationConfig:write']}
          label={t('localControllers.functions.edit')}
          onClick={() => {
            save.reset();
            setSubmitted(false);
            setEditing(true);
          }}
        />
      }
    >
      <DescriptionList layout="grid" columns={2}>
        <DescriptionItem label={t('localControllers.functions.configured')}>
          {label(controller.configuredFunctions)}
        </DescriptionItem>
        <DescriptionItem label={t('localControllers.functions.reported')}>
          {label(controller.functions)}
        </DescriptionItem>
      </DescriptionList>
      {differs && (
        <InfoNote tone="warning" className="mt-4">
          {t('localControllers.functions.differs')}
        </InfoNote>
      )}

      <ConfirmDialog
        open={editing}
        onOpenChange={setEditing}
        title={t('localControllers.functions.editTitle')}
        description={t('localControllers.functions.editDescription')}
        confirmLabel={t('common.save')}
        variant="default"
        isPending={save.isPending}
        asForm
        onConfirm={() => {
          setSubmitted(true);
          if (valid) save.mutate(selected);
          return false;
        }}
      >
        <CheckboxList
          idPrefix="lc-function"
          aria-label={t('localControllers.functions.title')}
          items={LOCAL_CONTROLLER_FUNCTIONS.map((fn) => ({
            id: fn,
            label: t(`localControllers.functions.names.${fn}`),
          }))}
          value={selected}
          invalid={submitted && !valid}
          aria-describedby={submitted && !valid ? 'lc-function-error' : undefined}
          onChange={(ids) => {
            setSelected(ids);
            save.reset();
          }}
        />
        {submitted && !valid && (
          <FieldError id="lc-function-error">
            {t(
              selected.length === 0
                ? 'localControllers.functions.invalid'
                : 'localControllers.functions.proxyAlone',
            )}
          </FieldError>
        )}
        {save.isError && <SaveError error={save.error} />}
      </ConfirmDialog>
    </TabPanel>
  );
}
