// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { useCreatedToast } from '@/components/saved-message';
import { Card, CardContent } from '@/components/ui/card';
import { DetailPage } from '@/components/ui/detail-page';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api';
import { INVOICE_TEMPLATES_KEY, STANDARD_TEMPLATE_ID } from '@/lib/invoice-templates';
import type { InvoiceTemplateSummary } from '@/lib/invoice-templates';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

/** New invoice template: a name and the template it starts from. */
export function InvoiceTemplateNew(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const createdToast = useCreatedToast();
  const [name, setName] = useState('');
  const [from, setFrom] = useState(STANDARD_TEMPLATE_ID);
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const templates = useQuery({
    queryKey: [...INVOICE_TEMPLATES_KEY, { includeArchived: false }],
    queryFn: () => api.get<InvoiceTemplateSummary[]>('/v1/invoice-templates'),
  });

  const create = useCreateMutation({
    mutationFn: () =>
      api.post<InvoiceTemplateSummary>('/v1/invoice-templates', {
        name: name.trim(),
        fromTemplateId: from,
      }),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: INVOICE_TEMPLATES_KEY });
      createdToast();
      void navigate(`/settings/invoice-templates/${created.id}`);
    },
  });

  const errors: Record<string, string> = {};
  if (name.trim() === '') errors.name = t('invoiceTemplates.nameRequired');
  else if (name.trim().length > 100) errors.name = t('validation.maxLength', { max: 100 });
  const shown = hasSubmitted ? errors : {};

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    create.mutate();
  }

  return (
    <DetailPage backTo="/settings/invoice-templates" title={t('invoiceTemplates.newTemplate')}>
      <form onSubmit={handleSubmit} noValidate className="space-y-6">
        <Card>
          <CardContent className="space-y-4 pt-6">
            <FormField
              id="invoice-template-name"
              label={t('invoiceTemplates.name')}
              error={shown.name != null ? shown.name : undefined}
            >
              <Input
                id="invoice-template-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  create.reset();
                }}
              />
            </FormField>
            <FormField id="invoice-template-from" label={t('invoiceTemplates.startFrom')}>
              <Select
                id="invoice-template-from"
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value);
                }}
              >
                {(templates.data ?? [{ id: STANDARD_TEMPLATE_ID, name: 'Standard' }]).map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.name}
                  </option>
                ))}
              </Select>
            </FormField>
          </CardContent>
        </Card>
        {create.isError && <SaveError error={create.error} />}
        <div className="flex justify-end gap-2">
          <CancelButton
            onClick={() => {
              void navigate('/settings/invoice-templates');
            }}
          />
          <CreateButton
            label={t('invoiceTemplates.newTemplate')}
            access="settings.invoiceTemplates:write"
            type="submit"
            disabled={create.isPending}
          />
        </div>
      </form>
    </DetailPage>
  );
}
