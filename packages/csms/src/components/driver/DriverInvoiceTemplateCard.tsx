// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { TemplateSelect } from '@/components/invoice-template/TemplateSelect';
import {
  templateName,
  useTemplateOptions,
} from '@/components/invoice-template/use-template-options';
import { SaveButton } from '@/components/save-button';
import { SavedMessage } from '@/components/saved-message';
import { TabPanel } from '@/components/ui/tab-panel';
import { api } from '@/lib/api';
import { useHasCompanyWidePermission, useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { SaveError } from '@/components/ui/field-error';

interface Props {
  driver: { id: string; invoiceTemplateId?: string | null; erasedAt?: string | null };
}

/**
 * The invoice template of the driver's invoices. Shown with
 * `settings.invoiceTemplates:read`; changed with `payments:write` too, as the API.
 */
export function DriverInvoiceTemplateCard({ driver }: Props): React.JSX.Element | null {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { canAssign, templates } = useTemplateOptions();
  const canPay = useHasCompanyWidePermission('payments:write');
  const canWriteDriver = useHasPermission('drivers:write');
  const canWrite = canPay && canWriteDriver && driver.erasedAt == null;
  const stored = driver.invoiceTemplateId ?? '';
  const [{ value }, setForm, takeNextLoad] = useLoadedValues({ value: stored }, undefined, {
    recordId: driver.id,
  });

  const save = useMutation({
    mutationFn: (invoiceTemplateId: string | null) =>
      api.patch(`/v1/drivers/${driver.id}`, { invoiceTemplateId }),
    onSuccess: () => {
      takeNextLoad({ value });
      void queryClient.invalidateQueries({ queryKey: ['drivers', driver.id] });
    },
  });

  if (!canAssign) return null;
  const dirty = value !== stored;

  return (
    <TabPanel
      data-testid="driver-invoice-template"
      title={t('invoiceTemplates.assignment.label')}
      bodyClassName="text-sm"
    >
      {canWrite ? (
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(value === '' ? null : value);
          }}
        >
          <TemplateSelect
            id="driver-invoice-template-select"
            value={value}
            templates={templates}
            help={t('invoiceTemplates.assignment.driverHelp')}
            onChange={(v) => {
              setForm({ value: v });
              save.reset();
            }}
          />
          <div className="flex flex-wrap items-center gap-3">
            <SaveButton
              access={canWrite}
              isPending={save.isPending}
              disabled={!dirty || save.isPending}
            />
            {save.isSuccess && !dirty && <SavedMessage />}
          </div>
          {save.isError && (
            <SaveError>
              {getErrorMessage(save.error, t, 'invoiceTemplates.assignment.saveFailed')}
            </SaveError>
          )}
        </form>
      ) : (
        <p className="font-medium">
          {templateName(templates, driver.invoiceTemplateId) ??
            t('invoiceTemplates.assignment.default')}
        </p>
      )}
    </TabPanel>
  );
}
