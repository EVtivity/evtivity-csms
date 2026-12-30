// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Info } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { ConfirmToggle } from '@/components/ui/confirm-toggle';
import { useToast } from '@/components/ui/toast';
import { SaveButton } from '@/components/save-button';
import { LoadingLogo } from '@/components/loading-logo';
import { api, getApiErrorCode } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { changedFields, useLoadedValues, useSavedBaseline } from '@/hooks/use-loaded-values';
import {
  OtherWebhookEndpoints,
  PaymentWebhookSetup,
  WebhookEndpointsTable,
  useWebhookUrl,
  webhookSetupPath,
  type WebhookEndpoint,
} from './PaymentWebhookSetup';
import { notConfiguredText, providerErrorMessage } from './payment-provider-errors';
import { StoredSecretInput } from './StoredSecretInput';
import { SavedMessage, StatusMessage } from '@/components/saved-message';
import { secretChange, type StoredSecret } from './stored-secret';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

export const ADYEN_WEBHOOK_PATH = '/v1/webhooks/payments/adyen';

const LIVE_REGIONS = ['eu', 'us', 'au', 'nea', 'in'] as const;
type LiveRegion = (typeof LIVE_REGIONS)[number];
const LIVE_URL_PREFIX = /^[a-z0-9]+-[A-Za-z0-9]+$/;
const HEX = /^[0-9A-Fa-f]+$/;

/**
 * `GET /v1/settings/adyen`: secrets are never returned (null, security case
 * 759); the `*Configured` flags say whether each is stored.
 */
export interface AdyenSettingsResponse {
  merchantAccount: string | null;
  environment: 'test' | 'live';
  liveUrlPrefix: string | null;
  liveRegion: LiveRegion;
  clientKey: string | null;
  webhookUsername: string | null;
  authorisationAdjustment: boolean;
  apiKey: string | null;
  apiKeyConfigured: boolean;
  hmacKey: string | null;
  hmacKeyConfigured: boolean;
  hmacKeyPreviousConfigured: boolean;
  webhookPassword: string | null;
  webhookPasswordConfigured: boolean;
  webhookUrlPath: string;
}

interface AdyenWebhookResponse {
  /** The webhook at this deployment's webhook URL. */
  endpoints: WebhookEndpoint[];
  /** EVtivity webhooks of other deployments sharing the merchant account. */
  otherEndpoints?: WebhookEndpoint[];
  hmacKeyConfigured: boolean;
  webhookPasswordConfigured: boolean;
  events: string[];
}

interface AdyenWebhookCreated {
  endpoints: WebhookEndpoint[];
  test: { status: string; responseCode: string | null };
}

interface AdyenTestResult {
  success: true;
  roles: string[];
  webhookRoleGranted: boolean;
}

/** The provider entry of `GET /v1/settings/payments`, which decides whether Adyen is selectable. */
interface PaymentProviderEntry {
  id: string;
  configured: boolean;
  selectable: boolean;
  reason: 'not_configured' | 'requires_upgrade' | null;
}

interface AdyenForm {
  merchantAccount: string;
  environment: 'test' | 'live';
  liveUrlPrefix: string;
  liveRegion: LiveRegion;
  clientKey: string;
  webhookUsername: string;
  authorisationAdjustment: boolean;
  apiKey: string;
  hmacKey: string;
  webhookPassword: string;
}

/** The secret fields of the form, sent only when changed (see `secretChange`). */
const SECRET_FIELDS = ['apiKey', 'hmacKey', 'webhookPassword'] as const;
type SecretField = (typeof SECRET_FIELDS)[number];

const NO_REMOVALS: Record<SecretField, boolean> = {
  apiKey: false,
  hmacKey: false,
  webhookPassword: false,
};

function storedSecret(data: AdyenSettingsResponse, field: SecretField): StoredSecret {
  return { value: data[field], configured: data[`${field}Configured`] };
}

interface AdyenFormState {
  form: AdyenForm | null;
  removing: Record<SecretField, boolean>;
}

function formFrom(data: AdyenSettingsResponse): AdyenForm {
  return {
    merchantAccount: data.merchantAccount ?? '',
    environment: data.environment,
    liveUrlPrefix: data.liveUrlPrefix ?? '',
    liveRegion: data.liveRegion,
    clientKey: data.clientKey ?? '',
    webhookUsername: data.webhookUsername ?? '',
    authorisationAdjustment: data.authorisationAdjustment,
    apiKey: data.apiKey ?? '',
    hmacKey: data.hmacKey ?? '',
    webhookPassword: data.webhookPassword ?? '',
  };
}

/** What the provider needs (adyenProviderFactory) and is not stored, by the labels of the form. */
function missingFields(data: AdyenSettingsResponse, t: TFunction): string[] {
  const missing: string[] = [];
  if (!data.apiKeyConfigured) missing.push(t('settings.adyenApiKey'));
  if ((data.merchantAccount ?? '') === '') missing.push(t('settings.adyenMerchantAccount'));
  if ((data.clientKey ?? '') === '') missing.push(t('settings.adyenClientKey'));
  if (data.environment === 'live' && (data.liveUrlPrefix ?? '') === '') {
    missing.push(t('settings.adyenLiveUrlPrefix'));
  }
  return missing;
}

/** The line under the Adyen title, driven by the provider catalog of the API. */
function AdyenAvailability({ missing }: { missing: readonly string[] }): React.JSX.Element | null {
  const { t } = useTranslation();
  const { data } = useQuery({
    queryKey: ['payment-settings'],
    queryFn: () => api.get<{ providers: PaymentProviderEntry[] }>('/v1/settings/payments'),
    staleTime: 60_000,
  });
  const adyen = data?.providers.find((p) => p.id === 'adyen');
  if (adyen == null || adyen.selectable) return null;
  return (
    <Alert variant="info">
      <Info className="h-4 w-4" />
      <AlertDescription>
        {adyen.reason === 'not_configured'
          ? notConfiguredText(t, 'settings.adyenNotConfiguredForPayments', missing)
          : t('settings.adyenNotSelectable')}
      </AlertDescription>
    </Alert>
  );
}

function AdyenWebhookCard({
  canWrite,
  missing,
}: {
  canWrite: boolean;
  /** The labels of the fields that are not stored, from GET /v1/settings/adyen. */
  missing: readonly string[];
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [lastTest, setLastTest] = useState<AdyenWebhookCreated['test'] | null>(null);

  const urlState = useWebhookUrl(ADYEN_WEBHOOK_PATH);

  const webhook = useQuery({
    queryKey: ['adyen-webhook', urlState.queryUrl],
    queryFn: () =>
      api.get<AdyenWebhookResponse>(
        webhookSetupPath('/v1/settings/adyen/webhook', urlState.queryUrl),
      ),
    // Without these fields the API answers 400 PAYMENT_PROVIDER_NOT_CONFIGURED,
    // so the card shows the not-configured state without asking.
    enabled: missing.length === 0,
    staleTime: 30_000,
    retry: false,
    placeholderData: keepPreviousData,
  });
  const notConfigured =
    missing.length > 0 || getApiErrorCode(webhook.error) === 'PAYMENT_PROVIDER_NOT_CONFIGURED';

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.adyenWebhookTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <p className="text-sm text-muted-foreground">{t('settings.adyenWebhookDescription')}</p>
        <PaymentWebhookSetup<AdyenWebhookCreated>
          idPrefix="adyen"
          urlState={urlState}
          path={ADYEN_WEBHOOK_PATH}
          urlLabel={t('settings.adyenWebhookUrl')}
          urlHint={t('settings.adyenWebhookUrlHint')}
          createLabel={t('settings.stripeWebhookCreate')}
          replaceTitle={t('settings.adyenWebhookReplaceTitle')}
          replaceBody={t('settings.adyenWebhookReplaceBody')}
          replaceConfirmLabel={t('settings.adyenWebhookUpdate')}
          canWrite={canWrite}
          create={(body) => api.post<AdyenWebhookCreated>('/v1/settings/adyen/webhook', body)}
          onCreated={(result) => {
            setLastTest(result.test);
            toast({ title: t('settings.adyenWebhookCreated'), variant: 'success' });
            void queryClient.invalidateQueries({ queryKey: ['adyen-webhook'] });
            void queryClient.invalidateQueries({ queryKey: ['adyen-settings'] });
          }}
        />
        {lastTest != null &&
          (lastTest.status === 'success' ? (
            <StatusMessage tone="success">
              {t('settings.adyenWebhookTestSuccess', { code: lastTest.responseCode ?? '-' })}
            </StatusMessage>
          ) : (
            <StatusMessage tone="error">
              {t('settings.adyenWebhookTestFailed', { code: lastTest.responseCode ?? '-' })}
            </StatusMessage>
          ))}
        <div className="space-y-3">
          {webhook.isLoading ? (
            <LoadingLogo size="inline" />
          ) : notConfigured ? (
            <p className="text-sm text-muted-foreground">
              {notConfiguredText(t, 'settings.adyenWebhookNotConfigured', missing)}
            </p>
          ) : webhook.isLoadingError ? (
            <FieldError>
              {t('settings.adyenWebhookLoadFailed')} {providerErrorMessage(webhook.error, t)}
            </FieldError>
          ) : webhook.data != null ? (
            <>
              <WebhookEndpointsTable
                endpoints={webhook.data.endpoints}
                emptyText={t('settings.adyenWebhookNoEndpoints')}
              />
              <OtherWebhookEndpoints endpoints={webhook.data.otherEndpoints} />
            </>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

/** The form as the fields of the route, without the secrets. */
function adyenBody(form: AdyenForm) {
  return {
    environment: form.environment,
    liveRegion: form.liveRegion,
    liveUrlPrefix: form.liveUrlPrefix.trim(),
    clientKey: form.clientKey.trim(),
    webhookUsername: form.webhookUsername.trim(),
    authorisationAdjustment: form.authorisationAdjustment,
    merchantAccount: form.merchantAccount.trim(),
  };
}

export function AdyenSettings(): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('settings.payment:write');

  const { data, isLoading } = useQuery({
    queryKey: ['adyen-settings'],
    queryFn: () => api.get<AdyenSettingsResponse>('/v1/settings/adyen'),
    staleTime: 30_000,
  });

  // A reload replaces the form only while it has no unsaved edits.
  const loaded = useMemo<AdyenFormState>(
    () => ({ form: data == null ? null : formFrom(data), removing: NO_REMOVALS }),
    [data],
  );
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [state, setState, takeNextLoad, taken] = useLoadedValues<AdyenFormState>(loaded, () => {
    setHasSubmitted(false);
  });
  const [baseline, markSaved] = useSavedBaseline(loaded);
  const { form, removing } = state;
  const hasUnsavedChanges = JSON.stringify(state) !== JSON.stringify(baseline);

  const saveMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.put('/v1/settings/adyen', body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['adyen-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['adyen-webhook'] });
      void queryClient.invalidateQueries({ queryKey: ['payment-settings'] });
    },
  });

  const testMutation = useMutation({
    mutationFn: () => api.post<AdyenTestResult>('/v1/settings/adyen/test', {}),
  });

  function markChanged(): void {
    saveMutation.reset();
    testMutation.reset();
  }

  function update(patch: Partial<AdyenForm>): void {
    setState((s) => (s.form == null ? s : { ...s, form: { ...s.form, ...patch } }));
    markChanged();
  }

  function setRemoving(
    change: (r: Record<SecretField, boolean>) => Record<SecretField, boolean>,
  ): void {
    setState((s) => ({ ...s, removing: change(s.removing) }));
  }

  if (isLoading || form == null || data == null) return <LoadingLogo size="inline" />;

  function getValidationErrors(values: AdyenForm): Record<string, string> {
    const errors: Record<string, string> = {};
    if (values.environment === 'live') {
      if (values.liveUrlPrefix.trim() === '') errors.liveUrlPrefix = t('validation.required');
      else if (!LIVE_URL_PREFIX.test(values.liveUrlPrefix.trim())) {
        errors.liveUrlPrefix = t('settings.adyenLiveUrlPrefixInvalid');
      }
    }
    // The API takes no empty merchant account, so a stored one can only be replaced.
    if (values.merchantAccount.trim() === '' && (taken.form?.merchantAccount ?? '') !== '') {
      errors.merchantAccount = t('settings.adyenMerchantAccountRequired');
    }
    if (values.hmacKey.trim() !== '' && !HEX.test(values.hmacKey.trim())) {
      errors.hmacKey = t('settings.adyenHmacKeyInvalid');
    }
    return errors;
  }

  const errors = getValidationErrors(form);
  const current = form;

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    // The edited fields only: the API keeps the others.
    const body: Record<string, unknown> = {
      ...changedFields(adyenBody(current), adyenBody(taken.form ?? current)),
    };
    // Send only the secrets that changed, so an unchanged secret is not
    // re-encrypted and audited. A shown secret emptied by the user clears; a
    // hidden one clears only through its explicit remove (see secretChange).
    if (data != null) {
      for (const key of SECRET_FIELDS) {
        const change = secretChange(
          current[key],
          storedSecret(data, key),
          removing[key],
          taken.form?.[key] ?? '',
        );
        if (change !== undefined) body[key] = change;
      }
    }
    const sent = state;
    saveMutation.mutate(body, {
      onSuccess: () => {
        markSaved(sent);
        takeNextLoad(sent);
      },
    });
  }

  const dirty = hasUnsavedChanges;
  const missing = missingFields(data, t);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{t('settings.paymentSubTabAdyen')}</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('settings.adyenDescription')}</p>
            <AdyenAvailability missing={missing} />

            <div className="grid gap-4 sm:grid-cols-2 items-start">
              <FormField
                id="adyen-merchant-account"
                label={t('settings.adyenMerchantAccount')}
                error={hasSubmitted && errors.merchantAccount}
              >
                <Input
                  id="adyen-merchant-account"
                  value={current.merchantAccount}
                  disabled={!canWrite}
                  onChange={(e) => {
                    update({ merchantAccount: e.target.value });
                  }}
                />
              </FormField>

              <FormField id="adyen-environment" label={t('settings.adyenEnvironment')}>
                <Select
                  id="adyen-environment"
                  value={current.environment}
                  disabled={!canWrite}
                  onChange={(e) => {
                    if (e.target.value === 'live') {
                      update({ environment: 'live' });
                      return;
                    }
                    // Test hides the prefix: a mistyped one goes back to the
                    // stored one instead of blocking the save out of sight.
                    update({
                      environment: 'test',
                      ...(LIVE_URL_PREFIX.test(current.liveUrlPrefix.trim())
                        ? {}
                        : { liveUrlPrefix: taken.form?.liveUrlPrefix ?? '' }),
                    });
                  }}
                >
                  <option value="test">{t('settings.adyenEnvironmentTest')}</option>
                  <option value="live">{t('settings.adyenEnvironmentLive')}</option>
                </Select>
              </FormField>

              {current.environment === 'live' && (
                <>
                  <FormField
                    id="adyen-live-url-prefix"
                    label={t('settings.adyenLiveUrlPrefix')}
                    help={t('settings.adyenLiveUrlPrefixHint')}
                    error={
                      hasSubmitted && errors.liveUrlPrefix != null
                        ? errors.liveUrlPrefix
                        : undefined
                    }
                  >
                    <Input
                      id="adyen-live-url-prefix"
                      value={current.liveUrlPrefix}
                      disabled={!canWrite}
                      onChange={(e) => {
                        update({ liveUrlPrefix: e.target.value });
                      }}
                    />
                  </FormField>
                  <FormField id="adyen-live-region" label={t('settings.adyenLiveRegion')}>
                    <Select
                      id="adyen-live-region"
                      value={current.liveRegion}
                      disabled={!canWrite}
                      onChange={(e) => {
                        const region = LIVE_REGIONS.find((r) => r === e.target.value);
                        if (region != null) update({ liveRegion: region });
                      }}
                    >
                      {LIVE_REGIONS.map((region) => (
                        <option key={region} value={region}>
                          {region.toUpperCase()}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                </>
              )}

              <FormField
                id="adyen-client-key"
                label={t('settings.adyenClientKey')}
                help={t('settings.adyenClientKeyHint')}
              >
                <Input
                  id="adyen-client-key"
                  value={current.clientKey}
                  disabled={!canWrite}
                  onChange={(e) => {
                    update({ clientKey: e.target.value });
                  }}
                />
              </FormField>

              <FormField id="adyen-api-key" label={t('settings.adyenApiKey')}>
                <StoredSecretInput
                  id="adyen-api-key"
                  value={current.apiKey}
                  onChange={(value) => {
                    update({ apiKey: value });
                  }}
                  secret={storedSecret(data, 'apiKey')}
                  removing={removing.apiKey}
                  onRemovingChange={(value) => {
                    setRemoving((r) => ({ ...r, apiKey: value }));
                    markChanged();
                  }}
                  canWrite={canWrite}
                  hint={t('settings.adyenApiKeyHint')}
                />
              </FormField>

              <FormField
                id="adyen-hmac-key"
                label={t('settings.adyenHmacKey')}
                error={hasSubmitted && errors.hmacKey != null ? errors.hmacKey : undefined}
              >
                <StoredSecretInput
                  id="adyen-hmac-key"
                  value={current.hmacKey}
                  invalid={hasSubmitted && errors.hmacKey != null}
                  onChange={(value) => {
                    update({ hmacKey: value });
                  }}
                  secret={storedSecret(data, 'hmacKey')}
                  removing={removing.hmacKey}
                  onRemovingChange={(value) => {
                    setRemoving((r) => ({ ...r, hmacKey: value }));
                    markChanged();
                  }}
                  canWrite={canWrite}
                  hint={t('settings.adyenHmacKeyHint')}
                />
              </FormField>

              <FormField
                id="adyen-webhook-username"
                label={t('settings.adyenWebhookUsername')}
                help={t('settings.adyenWebhookCredentialHint')}
              >
                <Input
                  id="adyen-webhook-username"
                  value={current.webhookUsername}
                  autoComplete="off"
                  disabled={!canWrite}
                  onChange={(e) => {
                    update({ webhookUsername: e.target.value });
                  }}
                />
              </FormField>

              <FormField id="adyen-webhook-password" label={t('settings.adyenWebhookPassword')}>
                <StoredSecretInput
                  id="adyen-webhook-password"
                  value={current.webhookPassword}
                  onChange={(value) => {
                    update({ webhookPassword: value });
                  }}
                  secret={storedSecret(data, 'webhookPassword')}
                  removing={removing.webhookPassword}
                  onRemovingChange={(value) => {
                    setRemoving((r) => ({ ...r, webhookPassword: value }));
                    markChanged();
                  }}
                  canWrite={canWrite}
                  hint={t('settings.adyenWebhookCredentialHint')}
                />
              </FormField>

              <div className="space-y-2 sm:col-span-2">
                <div className="flex items-center gap-3">
                  <ConfirmToggle
                    id="adyen-authorisation-adjustment"
                    checked={current.authorisationAdjustment}
                    disabled={!canWrite}
                    aria-label={t('settings.adyenAuthorisationAdjustment')}
                    label={t('settings.adyenAuthorisationAdjustment')}
                    onCheckedChange={(checked) => {
                      update({ authorisationAdjustment: checked });
                    }}
                  />
                  <Label htmlFor="adyen-authorisation-adjustment">
                    {t('settings.adyenAuthorisationAdjustment')}
                  </Label>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t('settings.adyenAuthorisationAdjustmentHint')}
                </p>
              </div>
            </div>

            {canWrite && (
              <div className="flex items-center justify-end gap-2">
                {dirty && (
                  <p className="text-sm text-muted-foreground">{t('settings.unsavedChanges')}</p>
                )}
                <SaveButton
                  access={canWrite}
                  isPending={saveMutation.isPending}
                  disabled={!dirty || saveMutation.isPending}
                />
                <Button
                  type="button"
                  variant="outline"
                  className="relative"
                  disabled={testMutation.isPending}
                  onClick={() => {
                    testMutation.mutate();
                  }}
                >
                  <ButtonPendingLabel pending={testMutation.isPending}>
                    {t('settings.adyenTestConnection')}
                  </ButtonPendingLabel>
                </Button>
              </div>
            )}
            {saveMutation.isSuccess && !dirty && (
              <SavedMessage>{t('settings.adyenSaved')}</SavedMessage>
            )}
            {saveMutation.isError && (
              <SaveError>
                {t('settings.adyenSaveFailed')} {providerErrorMessage(saveMutation.error, t)}
              </SaveError>
            )}
            {testMutation.isError && (
              <SaveError>{providerErrorMessage(testMutation.error, t)}</SaveError>
            )}
            {testMutation.data != null && (
              <div className="space-y-2">
                <StatusMessage tone="success">{t('settings.adyenTestSuccess')}</StatusMessage>
                <p className="text-sm text-muted-foreground">
                  {t('settings.adyenRoles', { roles: testMutation.data.roles.join(', ') })}
                </p>
                {!testMutation.data.webhookRoleGranted && (
                  <Alert variant="warning">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertDescription>{t('settings.adyenWebhookRoleMissing')}</AlertDescription>
                  </Alert>
                )}
              </div>
            )}
          </form>
        </CardContent>
      </Card>

      <AdyenWebhookCard canWrite={canWrite} missing={missing} />
    </div>
  );
}
