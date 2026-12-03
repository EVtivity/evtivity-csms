// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { BackButton } from '@/components/back-button';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { useCreatedToast } from '@/components/saved-message';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { INVOICE_TEMPLATES_KEY, STANDARD_TEMPLATE_ID } from '@/lib/invoice-templates';
import type { InvoiceTemplateSummary } from '@/lib/invoice-templates';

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

  const create = useMutation({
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
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <BackButton to="/settings/invoice-templates" />
        <h1 className="text-2xl font-bold md:text-3xl">{t('invoiceTemplates.newTemplate')}</h1>
      </div>
      <form onSubmit={handleSubmit} noValidate className="space-y-6">
        <Card>
          <CardContent className="space-y-4 pt-6">
            <div className="space-y-2">
              <Label htmlFor="invoice-template-name">{t('invoiceTemplates.name')}</Label>
              <Input
                id="invoice-template-name"
                value={name}
                className={shown.name != null ? 'border-destructive' : ''}
                onChange={(e) => {
                  setName(e.target.value);
                  create.reset();
                }}
              />
              {shown.name != null && <p className="text-sm text-destructive">{shown.name}</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="invoice-template-from">{t('invoiceTemplates.startFrom')}</Label>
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
            </div>
          </CardContent>
        </Card>
        {create.isError && (
          <p className="text-sm text-destructive">{getErrorMessage(create.error, t)}</p>
        )}
        <div className="flex justify-end gap-2">
          <CancelButton
            onClick={() => {
              void navigate('/settings/invoice-templates');
            }}
          />
          <CreateButton
            label={t('invoiceTemplates.newTemplate')}
            type="submit"
            disabled={create.isPending}
          />
        </div>
      </form>
    </div>
  );
}
