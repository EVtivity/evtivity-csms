// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Card, CardContent } from '@/components/ui/card';
import { DriverCombobox } from '@/components/driver-combobox';
import { TokenFleetSelect } from '@/components/token/TokenFleetSelect';
import {
  TokenSessionsAtOnceField,
  parseSessionsAtOnceInput,
} from '@/components/token/TokenSessionsAtOnceField';
import { useFormErrors } from '@/hooks/use-form-errors';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { useCreatedToast } from '@/components/saved-message';
import { OCPP_ID_TOKEN_TYPES } from '@evtivity/lib/id-token-types';
import { tokenValueError } from '@/lib/token-value-error';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface Token {
  id: string;
  idToken: string;
  tokenType: string;
}

export function TokenCreate(): React.JSX.Element {
  const { t } = useTranslation();
  // Linking the new card to a driver also needs drivers:write.
  const canWriteDrivers = useHasPermission('drivers:write');
  const createdToast = useCreatedToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [idToken, setIdToken] = useState('');
  const [tokenType, setTokenType] = useState('ISO14443');
  const [label, setLabel] = useState('');
  const [selectedDriver, setSelectedDriver] = useState<{ id: string; name: string } | null>(null);
  const [fleetId, setFleetId] = useState('');
  const [sessionsAtOnce, setSessionsAtOnce] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const createMutation = useCreateMutation({
    mutationFn: (body: {
      idToken: string;
      tokenType: string;
      driverId?: string;
      label?: string;
      fleetId?: string;
      concurrentSessionLimit?: number;
    }) => api.post<Token>('/v1/tokens', body),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['tokens'] });
      createdToast();
      void navigate(`/tokens/${created.id}`);
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    const valueError = tokenValueError(tokenType, idToken);
    if (valueError != null) errors.idToken = t(valueError);
    if (parseSessionsAtOnceInput(sessionsAtOnce) === undefined) {
      errors.sessionsAtOnce = t('tokens.sessionsAtOnceInvalid');
    }
    return errors;
  }

  const clientErrors = getValidationErrors();
  const { errors, saveError } = useFormErrors(createMutation, clientErrors, {
    idToken,
    tokenType,
    label,
    driverId: selectedDriver?.id,
    fleetId,
    concurrentSessionLimit: sessionsAtOnce,
  });

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    const sessionsValue = parseSessionsAtOnceInput(sessionsAtOnce);
    createMutation.mutate({
      idToken,
      tokenType,
      ...(label.trim() !== '' ? { label: label.trim() } : {}),
      ...(selectedDriver ? { driverId: selectedDriver.id } : {}),
      ...(fleetId !== '' ? { fleetId } : {}),
      ...(sessionsValue != null ? { concurrentSessionLimit: sessionsValue } : {}),
    });
  }

  return (
    <DetailPage backTo="/tokens" title={t('tokens.createToken')}>
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <FormField
              id="idToken"
              label={t('tokens.token')}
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
            <FormField
              id="tokens-driver"
              label={t('tokens.driver')}
              help={canWriteDrivers ? undefined : t('tokens.driverNeedsDriversWrite')}
            >
              <DriverCombobox
                id="tokens-driver"
                value={selectedDriver}
                onSelect={setSelectedDriver}
                disabled={!canWriteDrivers}
              />
            </FormField>
            <TokenFleetSelect id="fleetId" value={fleetId} onChange={setFleetId} />
            <TokenSessionsAtOnceField
              id="sessionsAtOnce"
              value={sessionsAtOnce}
              onChange={setSessionsAtOnce}
              error={hasSubmitted ? errors.sessionsAtOnce : undefined}
            />
            {createMutation.isError && <SaveError error={saveError} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  void navigate('/tokens');
                }}
              />
              <CreateButton
                access="tokens:write"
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
