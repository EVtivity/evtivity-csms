// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { BackButton } from '@/components/back-button';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Card, CardContent } from '@/components/ui/card';
import { DriverCombobox } from '@/components/driver-combobox';
import { TokenFleetSelect } from '@/components/token/TokenFleetSelect';
import {
  TokenSessionsAtOnceField,
  parseSessionsAtOnceInput,
} from '@/components/token/TokenSessionsAtOnceField';
import { api, getApiErrorFieldDetails } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { useCreatedToast } from '@/components/saved-message';
import { OCPP_ID_TOKEN_TYPES } from '@evtivity/lib/id-token-types';

interface Token {
  id: string;
  idToken: string;
  tokenType: string;
}

export function TokenCreate(): React.JSX.Element {
  const { t } = useTranslation();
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

  const createMutation = useMutation({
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
    if (!idToken.trim()) errors.idToken = t('validation.required');
    if (parseSessionsAtOnceInput(sessionsAtOnce) === undefined) {
      errors.sessionsAtOnce = t('tokens.sessionsAtOnceInvalid');
    }
    return errors;
  }

  const errors = { ...getValidationErrors(), ...getApiErrorFieldDetails(createMutation.error) };

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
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
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <BackButton to="/tokens" />
        <h1 className="text-2xl md:text-3xl font-bold">{t('tokens.createToken')}</h1>
      </div>

      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="idToken" className="leading-6">
                {t('tokens.token')}
              </Label>
              <Input
                id="idToken"
                value={idToken}
                onChange={(e) => {
                  setIdToken(e.target.value);
                }}
                className={hasSubmitted && errors.idToken ? 'border-destructive' : ''}
              />
              {hasSubmitted && errors.idToken && (
                <p className="text-sm text-destructive">{errors.idToken}</p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="label" className="leading-6">
                {t('tokens.label')}
              </Label>
              <Input
                id="label"
                value={label}
                maxLength={100}
                onChange={(e) => {
                  setLabel(e.target.value);
                }}
              />
              <p className="text-sm text-muted-foreground">{t('tokens.labelHint')}</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="tokenType" className="leading-6">
                {t('tokens.type')}
              </Label>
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
            </div>
            <div className="space-y-2">
              <Label className="leading-6">{t('tokens.driver')}</Label>
              <DriverCombobox value={selectedDriver} onSelect={setSelectedDriver} />
            </div>
            <TokenFleetSelect id="fleetId" value={fleetId} onChange={setFleetId} />
            <TokenSessionsAtOnceField
              id="sessionsAtOnce"
              value={sessionsAtOnce}
              onChange={setSessionsAtOnce}
              error={hasSubmitted ? errors.sessionsAtOnce : undefined}
            />
            {createMutation.isError && (
              <p className="text-sm text-destructive">{getErrorMessage(createMutation.error, t)}</p>
            )}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  void navigate('/tokens');
                }}
              />
              <CreateButton
                label={t('common.create')}
                type="submit"
                disabled={createMutation.isPending}
              />
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
