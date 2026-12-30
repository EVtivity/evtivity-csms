// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Card, CardContent } from '@/components/ui/card';
import { useFormErrors } from '@/hooks/use-form-errors';
import { api } from '@/lib/api';
import { useCreatedToast } from '@/components/saved-message';
import { OCPP_ID_TOKEN_TYPES } from '@evtivity/lib/id-token-types';
import { tokenValueError } from '@/lib/token-value-error';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { driverTokensKey } from '@/lib/list-query-keys';

interface DriverToken {
  id: string;
  driverId: string;
  idToken: string;
  tokenType: string;
  isActive: boolean;
  createdAt: string;
}

export function DriverTokenCreate(): React.JSX.Element {
  const { t } = useTranslation();
  const createdToast = useCreatedToast();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [idToken, setIdToken] = useState('');
  const [tokenType, setTokenType] = useState('ISO14443');
  const [label, setLabel] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const createMutation = useCreateMutation({
    mutationFn: (body: { idToken: string; tokenType: string; label?: string }) =>
      api.post<DriverToken>(`/v1/drivers/${id ?? ''}/tokens`, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: driverTokensKey(id ?? '') });
      createdToast();
      void navigate(`/drivers/${id ?? ''}?tab=tokens`);
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    const valueError = tokenValueError(tokenType, idToken);
    if (valueError != null) errors.idToken = t(valueError);
    if (!tokenType.trim()) errors.tokenType = t('validation.required');
    return errors;
  }

  const clientErrors = getValidationErrors();
  const { errors, saveError } = useFormErrors(createMutation, clientErrors, {
    idToken,
    tokenType,
    label,
  });

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    createMutation.mutate({
      idToken,
      tokenType,
      ...(label.trim() !== '' ? { label: label.trim() } : {}),
    });
  }

  return (
    <DetailPage backTo={`/drivers/${id ?? ''}?tab=tokens`} title={t('tokens.createToken')}>
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <FormField
              id="idToken"
              label={t('tokens.idToken')}
              error={hasSubmitted && errors.idToken}
            >
              <Input
                id="idToken"
                value={idToken}
                onChange={(e) => {
                  setIdToken(e.target.value);
                }}
              />
            </FormField>
            <FormField
              id="label"
              label={t('tokens.label')}
              as="custom"
              error={hasSubmitted && errors.label}
            >
              <Input
                id="label"
                value={label}
                maxLength={100}
                onChange={(e) => {
                  setLabel(e.target.value);
                }}
              />
              <p className="text-sm text-muted-foreground">{t('tokens.labelHint')}</p>
            </FormField>
            <FormField
              id="tokenType"
              label={t('tokens.type')}
              error={hasSubmitted && errors.tokenType}
            >
              <Select
                id="tokenType"
                value={tokenType}
                onChange={(e) => {
                  setTokenType(e.target.value);
                }}
              >
                {OCPP_ID_TOKEN_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </Select>
            </FormField>
            {createMutation.isError && <SaveError error={saveError} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  void navigate(`/drivers/${id ?? ''}?tab=tokens`);
                }}
              />
              <CreateButton
                label={t('common.create')}
                access={['tokens:write', 'drivers:write']}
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
