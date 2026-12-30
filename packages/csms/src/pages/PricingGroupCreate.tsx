// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { SaveError } from '@/components/ui/field-error';
import { useFormErrors } from '@/hooks/use-form-errors';
import { api } from '@/lib/api';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { useCreatedToast } from '@/components/saved-message';
import type { PricingGroup } from '@/lib/types';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { FormField } from '@/components/ui/form-field';

export function PricingGroupCreate(): React.JSX.Element {
  const { t } = useTranslation();
  const createdToast = useCreatedToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canWrite = useHasCompanyWidePermission('pricing:write');

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const createMutation = useCreateMutation({
    mutationFn: (body: { name: string; description?: string; isDefault?: boolean }) =>
      api.post<PricingGroup>('/v1/pricing-groups', body),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['pricing-groups'] });
      createdToast();
      void navigate(`/pricing/${created.id}`);
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!name.trim()) errors.name = t('validation.required');
    return errors;
  }

  const clientErrors = getValidationErrors();
  const { errors, saveError } = useFormErrors(createMutation, clientErrors, {
    name,
    description,
    isDefault,
  });

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    const body: { name: string; description?: string; isDefault?: boolean } = { name };
    if (description.trim() !== '') body.description = description;
    if (isDefault) body.isDefault = true;
    createMutation.mutate(body);
  }

  // Pricing writes are company-wide: the API answers 404 to a site-restricted user.
  if (!canWrite) return <Navigate to="/pricing" replace />;

  return (
    <DetailPage backTo="/pricing" title={t('pricing.createPricingGroup')}>
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <FormField id="group-name" label={t('common.name')} error={hasSubmitted && errors.name}>
              <Input
                id="group-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </FormField>
            <FormField
              id="group-description"
              label={t('common.description')}
              error={hasSubmitted && errors.description}
            >
              <Input
                id="group-description"
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                }}
              />
            </FormField>
            <CheckboxField
              id="group-default"
              label={t('common.default')}
              checked={isDefault}
              onChange={(e) => {
                setIsDefault(e.target.checked);
              }}
            />
            {createMutation.isError && <SaveError error={saveError} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  void navigate('/pricing');
                }}
              />
              <CreateButton
                access="pricing:write"
                label={t('common.create')}
                type="submit"
                disabled={createMutation.isPending}
              />
            </div>
          </form>
        </CardContent>
      </Card>
    </DetailPage>
  );
}
