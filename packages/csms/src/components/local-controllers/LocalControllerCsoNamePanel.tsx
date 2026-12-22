// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  STATION_CERTIFICATE_ORGANIZATION_MAX_LENGTH,
  normalizeStationCertificateOrganization,
  stationCertificateOrganizationOf,
} from '@evtivity/lib/local-controller-cso-name';
import { TabPanel } from '@/components/ui/tab-panel';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { InfoNote } from '@/components/ui/info-note';
import { SaveError } from '@/components/ui/field-error';
import { EditButton } from '@/components/edit-button';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { LOCAL_CONTROLLERS_KEY, type LocalControllerDetail } from './local-controller-types';

type CsoNameDelivery = 'accepted' | 'rejected' | 'unreachable';

/**
 * The station certificate organization the CSMS sets on the controller and
 * what it reported (OCPP A00.FR.404). Only the reported value says the check
 * runs: a value the controller has not confirmed shows a warning.
 */
export function LocalControllerCsoNamePanel({
  controller,
}: {
  controller: LocalControllerDetail;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const configured = stationCertificateOrganizationOf(controller.configuredCsoName);
  const reported = controller.csoName;
  const show = (name: string): string => (name === '' ? t('localControllers.csoName.none') : name);
  const notConfirmed = reported == null && configured !== '';
  const differs = reported != null && reported !== configured;
  const normalized = normalizeStationCertificateOrganization(value);

  const save = useMutation({
    mutationFn: (csoName: string) =>
      api.put<{ csoName: string | null; delivery: CsoNameDelivery | null }>(
        `/v1/local-controllers/${controller.id}/station-certificate-organization`,
        { csoName },
      ),
    onSuccess: (result) => {
      setEditing(false);
      void queryClient.invalidateQueries({ queryKey: LOCAL_CONTROLLERS_KEY });
      toast({
        title: t(`localControllers.csoName.${result.delivery ?? 'offline'}`),
        variant:
          result.delivery == null || result.delivery === 'accepted' ? 'success' : 'destructive',
      });
    },
  });

  return (
    <TabPanel
      title={t('localControllers.csoName.title')}
      description={t('localControllers.csoName.description')}
      actions={
        <EditButton
          access={['stations:write', 'settings.stationConfig:write']}
          label={t('localControllers.csoName.edit')}
          onClick={() => {
            save.reset();
            setSubmitted(false);
            setValue(configured);
            setEditing(true);
          }}
        />
      }
    >
      <DescriptionList layout="grid" columns={2}>
        <DescriptionItem label={t('localControllers.csoName.configured')}>
          {show(configured)}
        </DescriptionItem>
        <DescriptionItem label={t('localControllers.csoName.reported')}>
          {reported == null ? t('localControllers.csoName.notReported') : show(reported)}
        </DescriptionItem>
      </DescriptionList>
      {notConfirmed && (
        <InfoNote tone="warning" className="mt-4">
          {t('localControllers.csoName.notConfirmed')}
        </InfoNote>
      )}
      {differs && (
        <InfoNote tone="warning" className="mt-4">
          {t('localControllers.csoName.differs')}
        </InfoNote>
      )}

      <ConfirmDialog
        open={editing}
        onOpenChange={setEditing}
        title={t('localControllers.csoName.editTitle')}
        description={t('localControllers.csoName.editDescription')}
        confirmLabel={t('common.save')}
        variant="default"
        isPending={save.isPending}
        asForm
        onConfirm={() => {
          setSubmitted(true);
          if (normalized != null) save.mutate(normalized);
          return false;
        }}
      >
        <FormField
          id="lc-cso-name"
          label={t('localControllers.csoName.label')}
          help={t('localControllers.csoName.help')}
          error={submitted && normalized == null ? t('localControllers.csoName.invalid') : null}
        >
          <Input
            id="lc-cso-name"
            value={value}
            maxLength={STATION_CERTIFICATE_ORGANIZATION_MAX_LENGTH}
            onChange={(e) => {
              setValue(e.target.value);
              save.reset();
            }}
          />
        </FormField>
        {save.isError && <SaveError error={save.error} />}
      </ConfirmDialog>
    </TabPanel>
  );
}
