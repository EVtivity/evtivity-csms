// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Info } from 'lucide-react';
import {
  SIM_FETCH_DAYS,
  SIM_OCPP16_SIGNAL_KEYS_LIMITS,
  SIM_SIGNAL_DBM,
  isHologramOrgId,
  isOneNceClientId,
  parseOcpp16SignalKeys,
} from '@evtivity/lib/sim-settings';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ConfirmToggle } from '@/components/ui/confirm-toggle';
import { SaveButton } from '@/components/save-button';
import { LoadingLogo } from '@/components/loading-logo';
import { simErrorMessage } from '@/components/sim/sim-connectivity';
import { api } from '@/lib/api';
import { useHasAllSiteAccess, useHasCompanyWidePermission, useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { formatNumber } from '@/lib/formatting';
import { changedFields, useLoadedValues } from '@/hooks/use-loaded-values';
import { DataRetentionLink } from './DataRetentionSettings';
import { StoredSecretInput } from './StoredSecretInput';
import { SavedMessage, StatusMessage } from '@/components/saved-message';
import { secretChange, type StoredSecret } from './stored-secret';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { ErrorState } from '@/components/ui/content-state';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

export const SIM_PROVIDER_SETTINGS_KEY = ['sim-provider-settings'] as const;

/** `GET /v1/settings/sim-providers`. */
export interface SimProviderSettingsResponse {
  hologram: {
    enabled: boolean;
    orgId: string;
    /** Never returned: always null (security case 759). */
    apiKey: string | null;
    apiKeyConfigured: boolean;
  };
  '1nce': {
    enabled: boolean;
    clientId: string;
    /** Never returned: always null (security case 759). */
    clientSecret: string | null;
    clientSecretConfigured: boolean;
  };
  retentionDays: number;
  fetchDays: number;
  stationSignalEnabled: boolean;
  signalAlertBelowDbm: number | null;
  ocpp16SignalKeys: string[];
  signalGoodDbm: number;
  signalFairDbm: number;
}

interface TestConnectionResult {
  provider: string;
  deviceCount: number;
  otherOrganizations: Array<{ id: string; name: string; deviceCount: number }>;
}

/** An integer typed into a field, or null when the text is not one. */
function parseInteger(text: string): number | null {
  const value = text.trim();
  if (!/^-?\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

function inRange(text: string, range: { min: number; max: number }): number | null {
  const n = parseInteger(text);
  return n != null && n >= range.min && n <= range.max ? n : null;
}

/** The settings mutation every card shares; it also reloads the station Connectivity tab state. */
function useSaveSimSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api.put('/v1/settings/sim-providers', body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: SIM_PROVIDER_SETTINGS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['station-sim'] });
      // The SIM switches show or hide the station Connectivity tab through the feature flags.
      void queryClient.invalidateQueries({ queryKey: ['settings', 'features'] });
    },
  });
}

function SaveRow({
  dirty,
  isPending,
  isSuccess,
  error,
  children,
}: {
  dirty: boolean;
  isPending: boolean;
  isSuccess: boolean;
  error: unknown;
  children?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  // PUT /v1/settings/sim-providers: settings.integrations:write and every site.
  const canWrite = useHasCompanyWidePermission('settings.integrations:write');
  return (
    <>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {dirty && <p className="text-sm text-muted-foreground">{t('settings.unsavedChanges')}</p>}
        <SaveButton access={canWrite} isPending={isPending} disabled={!dirty || isPending} />
        {children}
      </div>
      {isSuccess && !dirty && <SavedMessage>{t('settings.sim.saved')}</SavedMessage>}
      {error != null && (
        <SaveError>{getErrorMessage(error, t, 'settings.sim.saveFailed')}</SaveError>
      )}
    </>
  );
}

function HologramCard({
  data,
  canWrite,
}: {
  data: SimProviderSettingsResponse;
  canWrite: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const save = useSaveSimSettings();
  const test = useMutation({
    mutationFn: () =>
      api.post<TestConnectionResult>('/v1/settings/sim-providers/hologram/test', {}),
  });
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [removing, setRemoving] = useState(false);
  const loaded = {
    enabled: data.hologram.enabled,
    orgId: data.hologram.orgId,
    apiKey: data.hologram.apiKey ?? '',
  };
  const [form, setForm, , taken] = useLoadedValues(loaded, () => {
    setHasSubmitted(false);
    setRemoving(false);
  });
  const secret: StoredSecret = {
    value: data.hologram.apiKey,
    configured: data.hologram.apiKeyConfigured,
  };
  const dirty = JSON.stringify(form) !== JSON.stringify(loaded) || removing;

  function update(patch: Partial<typeof form>): void {
    setForm((current) => ({ ...current, ...patch }));
    save.reset();
    test.reset();
  }

  const errors: Record<string, string> = {};
  const orgId = form.orgId.trim();
  if (orgId !== '' && !isHologramOrgId(orgId)) {
    errors.orgId = t('settings.sim.hologramOrgIdInvalid');
  } else if (form.enabled && orgId === '') {
    errors.orgId = t('validation.required');
  }

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    const hologram: Record<string, unknown> = changedFields(
      { enabled: form.enabled, orgId },
      { enabled: taken.enabled, orgId: taken.orgId.trim() },
    );
    const apiKey = secretChange(form.apiKey, secret, removing, taken.apiKey);
    if (apiKey !== undefined) hologram.apiKey = apiKey;
    save.mutate(
      { hologram },
      {
        onSuccess: () => {
          // The reload never returns the key (case 759): match what it will hold.
          setRemoving(false);
          setForm((current) => ({
            ...current,
            orgId,
            apiKey: '',
          }));
        },
      },
    );
  }

  const others = (test.data?.otherOrganizations ?? []).filter((o) => o.deviceCount > 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.sim.hologramTitle')}</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={handleSubmit}
          noValidate
          className="space-y-4"
          data-testid="sim-hologram-form"
        >
          <p className="text-sm text-muted-foreground">{t('settings.sim.hologramDescription')}</p>
          <div className="flex items-center gap-3">
            <ConfirmToggle
              id="sim-hologram-enabled"
              checked={form.enabled}
              disabled={!canWrite}
              aria-label={t('settings.sim.hologramEnabled')}
              label={t('settings.sim.hologramEnabled')}
              onCheckedChange={(checked) => {
                update({ enabled: checked });
              }}
            />
            <Label htmlFor="sim-hologram-enabled">{t('settings.sim.hologramEnabled')}</Label>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 items-start">
            <FormField
              id="sim-hologram-org-id"
              label={t('settings.sim.hologramOrgId')}
              help={t('settings.sim.hologramOrgIdHint')}
              error={hasSubmitted && errors.orgId != null ? errors.orgId : undefined}
            >
              <Input
                id="sim-hologram-org-id"
                value={form.orgId}
                inputMode="numeric"
                autoComplete="off"
                disabled={!canWrite}
                onChange={(e) => {
                  update({ orgId: e.target.value });
                }}
              />
            </FormField>
            <FormField id="sim-hologram-api-key" label={t('settings.sim.hologramApiKey')}>
              <StoredSecretInput
                id="sim-hologram-api-key"
                value={form.apiKey}
                onChange={(value) => {
                  update({ apiKey: value });
                }}
                secret={secret}
                removing={removing}
                onRemovingChange={(value) => {
                  setRemoving(value);
                  save.reset();
                  test.reset();
                }}
                canWrite={canWrite}
                hint={t('settings.sim.hologramApiKeyHint')}
              />
            </FormField>
          </div>

          {canWrite && (
            <SaveRow
              dirty={dirty}
              isPending={save.isPending}
              isSuccess={save.isSuccess}
              error={save.error}
            >
              <Button
                type="button"
                variant="outline"
                className="relative"
                disabled={test.isPending || dirty || !data.hologram.enabled}
                onClick={() => {
                  test.mutate();
                }}
              >
                <ButtonPendingLabel pending={test.isPending}>
                  {t('settings.sim.testConnection')}
                </ButtonPendingLabel>
              </Button>
            </SaveRow>
          )}
          {canWrite && dirty && (
            <p className="text-xs text-muted-foreground">{t('settings.sim.testSaveFirst')}</p>
          )}
          {canWrite && !dirty && !data.hologram.enabled && (
            <p className="text-xs text-muted-foreground">{t('settings.sim.testEnableFirst')}</p>
          )}
          {test.isError && (
            <SaveError>{simErrorMessage(test.error, t, 'settings.sim.testFailed')}</SaveError>
          )}
          {test.data != null && (
            <div className="space-y-2">
              <StatusMessage tone="success">
                {t('settings.sim.testSuccess', { count: test.data.deviceCount })}
              </StatusMessage>
              {test.data.deviceCount === 0 && others.length > 0 && (
                <Alert variant="warning">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription>
                    <p>{t('settings.sim.testOtherOrganizations')}</p>
                    <ul className="mt-1 list-disc pl-5">
                      {others.map((o) => (
                        <li
                          key={o.id}
                        >{`${o.name} (${o.id}): ${formatNumber(o.deviceCount, 0)}`}</li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              )}
            </div>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

function OneNceCard({
  data,
  canWrite,
}: {
  data: SimProviderSettingsResponse;
  canWrite: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const save = useSaveSimSettings();
  const test = useMutation({
    mutationFn: () => api.post<TestConnectionResult>('/v1/settings/sim-providers/1nce/test', {}),
  });
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [removing, setRemoving] = useState(false);
  const stored = data['1nce'];
  const loaded = {
    enabled: stored.enabled,
    clientId: stored.clientId,
    clientSecret: stored.clientSecret ?? '',
  };
  const [form, setForm, , taken] = useLoadedValues(loaded, () => {
    setHasSubmitted(false);
    setRemoving(false);
  });
  const secret: StoredSecret = {
    value: stored.clientSecret,
    configured: stored.clientSecretConfigured,
  };
  const dirty = JSON.stringify(form) !== JSON.stringify(loaded) || removing;

  function update(patch: Partial<typeof form>): void {
    setForm((current) => ({ ...current, ...patch }));
    save.reset();
    test.reset();
  }

  const errors: Record<string, string> = {};
  const clientId = form.clientId.trim();
  if (clientId !== '' && !isOneNceClientId(clientId)) {
    errors.clientId = t('settings.sim.oneNceClientIdInvalid');
  } else if (form.enabled && clientId === '') {
    errors.clientId = t('validation.required');
  }

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    const oneNce: Record<string, unknown> = changedFields(
      { enabled: form.enabled, clientId },
      { enabled: taken.enabled, clientId: taken.clientId.trim() },
    );
    const clientSecret = secretChange(form.clientSecret, secret, removing, taken.clientSecret);
    if (clientSecret !== undefined) oneNce.clientSecret = clientSecret;
    save.mutate(
      { '1nce': oneNce },
      {
        onSuccess: () => {
          // The reload never returns the secret (case 759): match what it will hold.
          setRemoving(false);
          setForm((current) => ({
            ...current,
            clientId,
            clientSecret: '',
          }));
        },
      },
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.sim.oneNceTitle')}</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} noValidate className="space-y-4" data-testid="sim-1nce-form">
          <p className="text-sm text-muted-foreground">{t('settings.sim.oneNceDescription')}</p>
          <div className="flex items-center gap-3">
            <ConfirmToggle
              id="sim-1nce-enabled"
              checked={form.enabled}
              disabled={!canWrite}
              aria-label={t('settings.sim.oneNceEnabled')}
              label={t('settings.sim.oneNceEnabled')}
              onCheckedChange={(checked) => {
                update({ enabled: checked });
              }}
            />
            <Label htmlFor="sim-1nce-enabled">{t('settings.sim.oneNceEnabled')}</Label>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 items-start">
            <FormField
              id="sim-1nce-client-id"
              label={t('settings.sim.oneNceClientId')}
              help={t('settings.sim.oneNceClientIdHint')}
              error={hasSubmitted && errors.clientId != null ? errors.clientId : undefined}
            >
              <Input
                id="sim-1nce-client-id"
                value={form.clientId}
                autoComplete="off"
                disabled={!canWrite}
                onChange={(e) => {
                  update({ clientId: e.target.value });
                }}
              />
            </FormField>
            <FormField id="sim-1nce-client-secret" label={t('settings.sim.oneNceClientSecret')}>
              <StoredSecretInput
                id="sim-1nce-client-secret"
                value={form.clientSecret}
                onChange={(value) => {
                  update({ clientSecret: value });
                }}
                secret={secret}
                removing={removing}
                onRemovingChange={(value) => {
                  setRemoving(value);
                  save.reset();
                  test.reset();
                }}
                canWrite={canWrite}
                hint={t('settings.sim.oneNceClientSecretHint')}
              />
            </FormField>
          </div>

          {canWrite && (
            <SaveRow
              dirty={dirty}
              isPending={save.isPending}
              isSuccess={save.isSuccess}
              error={save.error}
            >
              <Button
                type="button"
                variant="outline"
                className="relative"
                disabled={test.isPending || dirty || !stored.enabled}
                onClick={() => {
                  test.mutate();
                }}
              >
                <ButtonPendingLabel pending={test.isPending}>
                  {t('settings.sim.testConnection')}
                </ButtonPendingLabel>
              </Button>
            </SaveRow>
          )}
          {canWrite && dirty && (
            <p className="text-xs text-muted-foreground">{t('settings.sim.testSaveFirst')}</p>
          )}
          {canWrite && !dirty && !stored.enabled && (
            <p className="text-xs text-muted-foreground">
              {t('settings.sim.oneNceTestEnableFirst')}
            </p>
          )}
          {test.isError && (
            <SaveError>{simErrorMessage(test.error, t, 'settings.sim.testFailed')}</SaveError>
          )}
          {test.data != null && (
            <StatusMessage tone="success">
              {t('settings.sim.oneNceTestSuccess', { count: test.data.deviceCount })}
            </StatusMessage>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

function SessionHistoryCard({
  data,
  canWrite,
}: {
  data: SimProviderSettingsResponse;
  canWrite: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const save = useSaveSimSettings();
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const loaded = { fetchDays: String(data.fetchDays) };
  const [form, setForm] = useLoadedValues(loaded, () => {
    setHasSubmitted(false);
  });
  const dirty = JSON.stringify(form) !== JSON.stringify(loaded);

  function update(patch: Partial<typeof form>): void {
    setForm((current) => ({ ...current, ...patch }));
    save.reset();
  }

  const fetchDays = inRange(form.fetchDays, SIM_FETCH_DAYS);
  const errors: Record<string, string> = {};
  if (fetchDays == null) {
    errors.fetchDays = t('settings.sim.rangeError', {
      min: SIM_FETCH_DAYS.min,
      max: SIM_FETCH_DAYS.max,
    });
  }

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (fetchDays == null) return;
    save.mutate({ fetchDays });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.sim.sessionHistoryTitle')}</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={handleSubmit}
          noValidate
          className="space-y-4"
          data-testid="sim-history-form"
        >
          <Alert variant="info">
            <Info className="h-4 w-4" />
            <AlertDescription>{t('settings.sim.sessionHistoryNote')}</AlertDescription>
          </Alert>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              id="sim-fetch-days"
              label={t('settings.sim.fetchDays')}
              help={t('settings.sim.fetchDaysHint')}
              error={hasSubmitted && errors.fetchDays != null ? errors.fetchDays : undefined}
            >
              <Input
                id="sim-fetch-days"
                value={form.fetchDays}
                inputMode="numeric"
                disabled={!canWrite}
                onChange={(e) => {
                  update({ fetchDays: e.target.value });
                }}
              />
            </FormField>
          </div>
          <DataRetentionLink />
          {canWrite && (
            <SaveRow
              dirty={dirty}
              isPending={save.isPending}
              isSuccess={save.isSuccess}
              error={save.error}
            />
          )}
        </form>
      </CardContent>
    </Card>
  );
}

/** The signal form as the fields of the route. */
function signalBody(form: {
  enabled: boolean;
  alertBelowDbm: string;
  keys: string;
  goodDbm: string;
  fairDbm: string;
}) {
  return {
    stationSignalEnabled: form.enabled,
    signalAlertBelowDbm:
      form.alertBelowDbm.trim() === '' ? null : inRange(form.alertBelowDbm, SIM_SIGNAL_DBM),
    ocpp16SignalKeys: parseOcpp16SignalKeys(form.keys.split('\n')),
    signalGoodDbm: inRange(form.goodDbm, SIM_SIGNAL_DBM),
    signalFairDbm: inRange(form.fairDbm, SIM_SIGNAL_DBM),
  };
}

function StationSignalCard({
  data,
  canWrite,
}: {
  data: SimProviderSettingsResponse;
  canWrite: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const save = useSaveSimSettings();
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const loaded = {
    enabled: data.stationSignalEnabled,
    alertBelowDbm: data.signalAlertBelowDbm == null ? '' : String(data.signalAlertBelowDbm),
    keys: data.ocpp16SignalKeys.join('\n'),
    goodDbm: String(data.signalGoodDbm),
    fairDbm: String(data.signalFairDbm),
  };
  const [form, setForm, , base] = useLoadedValues(loaded, () => {
    setHasSubmitted(false);
  });
  const dirty = JSON.stringify(form) !== JSON.stringify(loaded);

  function update(patch: Partial<typeof form>): void {
    setForm((current) => ({ ...current, ...patch }));
    save.reset();
  }

  const dbmError = t('settings.sim.rangeError', {
    min: SIM_SIGNAL_DBM.min,
    max: SIM_SIGNAL_DBM.max,
  });
  const alertBelowDbm =
    form.alertBelowDbm.trim() === '' ? null : inRange(form.alertBelowDbm, SIM_SIGNAL_DBM);
  const goodDbm = inRange(form.goodDbm, SIM_SIGNAL_DBM);
  const fairDbm = inRange(form.fairDbm, SIM_SIGNAL_DBM);
  const keys = parseOcpp16SignalKeys(form.keys.split('\n'));
  const errors: Record<string, string> = {};
  if (form.alertBelowDbm.trim() !== '' && alertBelowDbm == null) errors.alertBelowDbm = dbmError;
  if (goodDbm == null) errors.goodDbm = dbmError;
  if (fairDbm == null) errors.fairDbm = dbmError;
  if (goodDbm != null && fairDbm != null && goodDbm <= fairDbm) {
    errors.goodDbm = t('settings.sim.signalOrderError');
  }
  if (keys == null) {
    errors.keys = t('settings.sim.ocpp16SignalKeysError', {
      maxKeys: SIM_OCPP16_SIGNAL_KEYS_LIMITS.maxKeys,
      maxLength: SIM_OCPP16_SIGNAL_KEYS_LIMITS.maxLength,
    });
  }

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    save.mutate(changedFields(signalBody(form), signalBody(base)));
  }

  function field(
    id: string,
    name: 'alertBelowDbm' | 'goodDbm' | 'fairDbm',
    label: string,
    hint: string,
  ): React.JSX.Element {
    const error = hasSubmitted ? errors[name] : undefined;
    return (
      <FormField id={id} label={label} help={hint} error={error != null ? error : undefined}>
        <Input
          id={id}
          value={form[name]}
          inputMode="numeric"
          disabled={!canWrite}
          onChange={(e) => {
            update({ [name]: e.target.value });
          }}
        />
      </FormField>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.sim.stationSignalTitle')}</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={handleSubmit}
          noValidate
          className="space-y-4"
          data-testid="sim-signal-form"
        >
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <ConfirmToggle
                id="sim-station-signal-enabled"
                checked={form.enabled}
                disabled={!canWrite}
                aria-label={t('settings.sim.stationSignalEnabled')}
                label={t('settings.sim.stationSignalEnabled')}
                onCheckedChange={(checked) => {
                  update({ enabled: checked });
                }}
              />
              <Label htmlFor="sim-station-signal-enabled">
                {t('settings.sim.stationSignalEnabled')}
              </Label>
            </div>
            <p className="text-xs text-muted-foreground">{t('settings.sim.stationSignalHint')}</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {field(
              'sim-signal-alert-below',
              'alertBelowDbm',
              t('settings.sim.signalAlertBelowDbm'),
              t('settings.sim.signalAlertBelowDbmHint'),
            )}
            <FormField
              id="sim-ocpp16-signal-keys"
              label={t('settings.sim.ocpp16SignalKeys')}
              help={t('settings.sim.ocpp16SignalKeysHint')}
              error={hasSubmitted && errors.keys != null ? errors.keys : undefined}
            >
              <Textarea
                id="sim-ocpp16-signal-keys"
                value={form.keys}
                rows={3}
                disabled={!canWrite}
                onChange={(e) => {
                  update({ keys: e.target.value });
                }}
              />
            </FormField>
            {field(
              'sim-signal-good',
              'goodDbm',
              t('settings.sim.signalGoodDbm'),
              t('settings.sim.signalGoodDbmHint'),
            )}
            {field(
              'sim-signal-fair',
              'fairDbm',
              t('settings.sim.signalFairDbm'),
              t('settings.sim.signalFairDbmHint'),
            )}
          </div>
          {canWrite && (
            <SaveRow
              dirty={dirty}
              isPending={save.isPending}
              isSuccess={save.isSuccess}
              error={save.error}
            />
          )}
        </form>
      </CardContent>
    </Card>
  );
}

/** Settings > Integrations & Features > SIM Providers: one card per provider, the session history and the station signal. */
export function SimProvidersSettings(): React.JSX.Element {
  const { t } = useTranslation();
  const allSites = useHasAllSiteAccess();
  const canReadSims = useHasPermission('sims:read');
  const canWrite = useHasCompanyWidePermission('settings.integrations:write');
  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: SIM_PROVIDER_SETTINGS_KEY,
    queryFn: () => api.get<SimProviderSettingsResponse>('/v1/settings/sim-providers'),
    enabled: allSites,
    staleTime: 30_000,
  });

  if (!allSites) {
    return (
      <Card>
        <CardContent className="pt-6">
          <p className="text-center text-sm text-muted-foreground">
            {t('settings.sim.allSitesOnly')}
          </p>
        </CardContent>
      </Card>
    );
  }
  if (isLoading) return <LoadingLogo size="inline" />;
  if (isError || data == null) {
    return (
      <ErrorState
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">{t('settings.sim.description')}</p>
      {canReadSims && (
        // The SIMs menu entry shows only once a SIM exists, so the first one is added from here.
        <p className="text-sm text-muted-foreground" data-testid="sim-cards-link">
          {t('settings.sim.simCardsNote')}{' '}
          <Link to="/sims" className="text-link hover:underline">
            {t('settings.sim.simCardsLink')}
          </Link>
        </p>
      )}
      <HologramCard data={data} canWrite={canWrite} />
      <OneNceCard data={data} canWrite={canWrite} />
      <SessionHistoryCard data={data} canWrite={canWrite} />
      <StationSignalCard data={data} canWrite={canWrite} />
    </div>
  );
}
