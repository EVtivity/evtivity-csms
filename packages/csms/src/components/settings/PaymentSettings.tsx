// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useMemo } from 'react';
import { changedFields, useLoadedValues, useSavedBaseline } from '@/hooks/use-loaded-values';
import { useTranslation } from 'react-i18next';
import { useTab } from '@/hooks/use-tab';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { SaveButton } from '@/components/save-button';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { ConfirmToggle } from '@/components/ui/confirm-toggle';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api, getApiErrorCode } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import { useRoleCeilingAllows } from '@/lib/permission-ceiling';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import {
  centsToMajorInput,
  formatCurrencyAmount,
  parseMajorInputToCents,
} from '@evtivity/lib/currency';
import { AdyenSettings } from './AdyenSettings';
import { PaymentTerminalSettings } from './PaymentTerminalSettings';
import { percentError, preAuthAmountError } from './payment-amount-validation';
import { PRE_AUTH_AMOUNT_MAX_CENTS, PRE_AUTH_AMOUNT_MIN_CENTS } from '@evtivity/lib/currency';
import { PrepaidSettings } from './PrepaidSettings';
import { WebPaymentSettings } from './WebPaymentSettings';
import { InvoiceSettings } from './InvoiceSettings';
import { InvoiceSellerSettings } from './InvoiceSellerSettings';
import { InvoicePaymentSettings } from './InvoicePaymentSettings';
import { PaymentProviderSettings } from './PaymentProviderSettings';
import { InvoiceTemplatesCard } from '@/components/invoice-template/InvoiceTemplatesCard';
import { SitePayoutAccountCard } from './SitePayoutAccountCard';
import { StripePaymentMethodDomainCard } from './StripePaymentMethodDomainCard';
import { StripeWebhookCard } from './StripeWebhookCard';
import { providerErrorMessage } from './payment-provider-errors';
import { StoredSecretInput } from './StoredSecretInput';
import { SavedMessage, StatusMessage } from '@/components/saved-message';
import { secretChange, type StoredSecret } from './stored-secret';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { SideList } from '@/components/ui/side-list';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { InfoNote } from '@/components/ui/info-note';
import { SaveError } from '@/components/ui/field-error';
import { FieldLock } from '@/components/ui/field-lock';
import { FormField } from '@/components/ui/form-field';

/**
 * `GET /v1/settings/stripe`: secrets are never returned (null, security case
 * 759); the `*Configured` flags say whether each is stored.
 */
interface StripeSettings {
  publishableKey: string | null;
  secretKey: string | null;
  secretKeyConfigured: boolean;
  webhookSecret: string | null;
  webhookSecretConfigured: boolean;
  connectWebhookSecret: string | null;
  connectWebhookSecretConfigured: boolean;
}

type StripeSecretField = 'secretKey' | 'webhookSecret' | 'connectWebhookSecret';

const NO_STRIPE_REMOVALS: Record<StripeSecretField, boolean> = {
  secretKey: false,
  webhookSecret: false,
  connectWebhookSecret: false,
};

function stripeSecret(
  settings: StripeSettings | undefined,
  field: StripeSecretField,
): StoredSecret {
  if (settings == null) return { value: null, configured: false };
  return { value: settings[field], configured: settings[`${field}Configured`] };
}

interface StripeSettingsBody {
  secretKey?: string;
  publishableKey?: string;
  webhookSecret?: string;
  connectWebhookSecret?: string;
}

interface SiteListItem {
  id: string;
  name: string;
}

interface SitePaymentConfig {
  id: number;
  siteId: string;
  payoutAccountId: string | null;
  preAuthAmountCents: number;
  platformFeePercent: string | null;
  isEnabled: boolean;
}

interface StripeForm {
  publishableKey: string;
  secretKey: string;
  webhookSecret: string;
  connectWebhookSecret: string;
  removing: Record<StripeSecretField, boolean>;
}

interface SiteForm {
  siteId: string | null;
  connectedAccountId: string;
  preAuthAmount: string;
  platformFee: string;
}

/** A stored hold amount, or null when there is none to read. */
function holdCents(value: unknown): number | null {
  const cents = value == null || value === '' ? NaN : Number(value);
  return Number.isInteger(cents) && cents > 0 ? cents : null;
}

/** The site form as the fields of the route. */
function siteConfigBody(form: SiteForm) {
  return {
    payoutAccountId: form.connectedAccountId !== '' ? form.connectedAccountId : null,
    preAuthAmountCents: parseMajorInputToCents(form.preAuthAmount) ?? 0,
    platformFeePercent: form.platformFee !== '' ? Number(form.platformFee) : null,
  };
}

interface PaymentSettingsProps {
  /** The generic settings (GET /v1/settings), for the prepaid card settings. */
  settings?: Record<string, unknown> | undefined;
}

export function PaymentSettings({ settings }: PaymentSettingsProps = {}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // Site payment configs need payments:write. The provider settings (Stripe,
  // Adyen, provider selection) need settings.payment:write, as their routes do.
  const canWrite = useHasPermission('payments:write');
  // Site payment configs use authorizeSiteSettings('payments:write'): the role
  // ceiling must also reach sites:write.
  const ceilingReachesSites = useRoleCeilingAllows('sites:write');
  const canWriteSiteConfig = canWrite && ceilingReachesSites;
  const canWriteProvider = useHasPermission('settings.payment:write');
  const canReadProvider = useHasPermission('settings.payment:read');
  // The site list and the payment configs of the sites have their own read permissions.
  const canReadPayments = useHasPermission('payments:read');
  const canReadSites = useHasPermission('sites:read');
  const canReadSiteConfigs = canReadPayments && canReadSites;
  // The prepaid and invoice settings are generic settings (settings.system:*).
  const canReadSystemSettings = useHasPermission('settings.system:read');
  const canWriteSystemSettings = useHasPermission('settings.system:write');
  // The payment provider settings (provider, Stripe, Adyen) are company-wide:
  // their routes answer 404 to a site-restricted user. The prepaid and invoice
  // settings are company-wide too: a restricted user reads them only, on their own tabs.
  const hasAllSiteAccess = useHasAllSiteAccess();
  const canReadInvoiceTemplates = useHasPermission('settings.invoiceTemplates:read');
  const showInvoicesTab = canReadSystemSettings || (canReadInvoiceTemplates && hasAllSiteAccess);
  const systemSettingsReadOnly = !(hasAllSiteAccess && canWriteSystemSettings);
  // The invoice seller and payment details are company-wide settings
  // (settings.system:*) that a site-restricted user never reads: shown with
  // settings.system:read and all-site access, editable with settings.system:write.
  const showInvoiceCompanyCards = canReadSystemSettings && hasAllSiteAccess;

  // The page also opens with settings.invoiceTemplates:read, for the Invoices tab alone.
  const showProviderTabs = hasAllSiteAccess && canReadProvider;

  const [paymentSubTab, setPaymentSubTab] = useTab(
    showProviderTabs
      ? 'general'
      : canReadSystemSettings
        ? 'prepaid'
        : showInvoicesTab
          ? 'invoices'
          : 'siteConfigs',
    'sub',
  );

  const { currency } = useCompanyCurrency();
  const [selectedSiteId, setSelectedSiteId] = useState<string | null>(null);
  const [siteHasSubmitted, setSiteHasSubmitted] = useState(false);

  const { data: stripeSettings } = useQuery({
    queryKey: ['stripe-settings'],
    queryFn: () => api.get<StripeSettings>('/v1/settings/stripe'),
    staleTime: 30_000,
    enabled: showProviderTabs,
  });
  // What the Stripe provider needs (stripeProviderFactory) and is not stored, by its label.
  const missingStripeKeys =
    stripeSettings == null
      ? undefined
      : [
          ...(stripeSettings.secretKeyConfigured ? [] : [t('settings.stripeSecretKey')]),
          ...((stripeSettings.publishableKey ?? '') === ''
            ? [t('settings.stripePublishableKey')]
            : []),
        ];

  const siteListQuery = useQuery({
    enabled: canReadSiteConfigs,
    queryKey: ['sites-list-for-payment'],
    queryFn: async () => {
      const first = await api.get<{ data: SiteListItem[]; total: number }>('/v1/sites?limit=100');
      if (first.total <= 100) return first;
      const remaining = Math.ceil((first.total - 100) / 100);
      const pages = await Promise.all(
        Array.from({ length: remaining }, (_, i) =>
          api.get<{ data: SiteListItem[]; total: number }>(
            `/v1/sites?limit=100&page=${String(i + 2)}`,
          ),
        ),
      );
      return {
        data: [...first.data, ...pages.flatMap((p) => p.data)],
        total: first.total,
      };
    },
  });

  const siteList = siteListQuery.data;

  const paymentConfigsQuery = useQuery({
    queryKey: ['all-payment-configs'],
    queryFn: () => api.get<SitePaymentConfig[]>('/v1/sites/payment-configs'),
    enabled: canReadSiteConfigs,
  });

  const allPaymentConfigs = paymentConfigsQuery.data;

  const paymentConfigMap = useMemo(() => {
    const map = new Map<string, SitePaymentConfig>();
    if (allPaymentConfigs != null) {
      for (const c of allPaymentConfigs) {
        map.set(c.siteId, c);
      }
    }
    return map;
  }, [allPaymentConfigs]);

  // Read from the list, which a site can be picked from only once it has answered: a site it
  // does not hold has no settings, never a read that failed.
  const selectedSiteConfig =
    selectedSiteId != null ? paymentConfigMap.get(selectedSiteId) : undefined;

  // A site without settings of its own starts with the hold of the company, as the server
  // creates them (companyPreAuthAmountCents). Who can read it nowhere types the amount.
  const { data: companyPayments } = useQuery({
    queryKey: ['payment-settings'],
    queryFn: () => api.get<{ preAuthAmountCents: number }>('/v1/settings/payments'),
    staleTime: 60_000,
    enabled: showProviderTabs,
  });
  const companyHoldCents = holdCents(
    companyPayments?.preAuthAmountCents ?? settings?.['payments.preAuthAmountCents'],
  );
  const startHoldCents =
    allPaymentConfigs == null ? null : (selectedSiteConfig?.preAuthAmountCents ?? companyHoldCents);

  // The site form follows the selected site. A reload of the same site
  // replaces it only while it has no unsaved edits; another site replaces it.
  const siteLoaded = useMemo<SiteForm>(
    () => ({
      siteId: selectedSiteId,
      connectedAccountId: selectedSiteConfig?.payoutAccountId ?? '',
      preAuthAmount: startHoldCents != null ? centsToMajorInput(startHoldCents) : '',
      platformFee: selectedSiteConfig?.platformFeePercent ?? '',
    }),
    [selectedSiteConfig, selectedSiteId, startHoldCents],
  );
  const [siteForm, setSiteForm, takeNextSiteLoad, siteBase] = useLoadedValues<SiteForm>(
    siteLoaded,
    () => {
      setSiteHasSubmitted(false);
    },
    { recordId: selectedSiteId ?? '' },
  );
  const [siteBaseline, markSiteSaved] = useSavedBaseline(siteLoaded);
  const siteHasUnsavedChanges =
    siteForm.siteId === siteLoaded.siteId &&
    JSON.stringify(siteForm) !== JSON.stringify(siteBaseline);
  const {
    connectedAccountId: siteConnectedAccountId,
    preAuthAmount: sitePreAuthAmount,
    platformFee: sitePlatformFee,
  } = siteForm;
  function setSiteConnectedAccountId(value: string): void {
    setSiteForm((f) => ({ ...f, connectedAccountId: value }));
  }
  function setSitePreAuthAmount(value: string): void {
    setSiteForm((f) => ({ ...f, preAuthAmount: value }));
  }
  function setSitePlatformFee(value: string): void {
    setSiteForm((f) => ({ ...f, platformFee: value }));
  }

  // A reload replaces the Stripe form only while it has no unsaved edits.
  const stripeLoaded = useMemo<StripeForm>(
    () => ({
      publishableKey:
        typeof stripeSettings?.publishableKey === 'string' ? stripeSettings.publishableKey : '',
      secretKey: stripeSettings?.secretKey ?? '',
      webhookSecret: stripeSettings?.webhookSecret ?? '',
      connectWebhookSecret: stripeSettings?.connectWebhookSecret ?? '',
      removing: NO_STRIPE_REMOVALS,
    }),
    [stripeSettings],
  );
  const [stripeForm, setStripeForm, takeNextStripeLoad, stripeTaken] =
    useLoadedValues<StripeForm>(stripeLoaded);
  const [stripeBaseline, markStripeSaved] = useSavedBaseline(stripeLoaded);
  const stripeHasUnsavedChanges = JSON.stringify(stripeForm) !== JSON.stringify(stripeBaseline);
  const {
    publishableKey: stripePublishableKey,
    secretKey: stripeSecretKey,
    webhookSecret: stripeWebhookSecret,
    connectWebhookSecret: stripeConnectWebhookSecret,
    removing: stripeRemoving,
  } = stripeForm;
  function setStripeField(
    field: 'publishableKey' | 'secretKey' | 'webhookSecret' | 'connectWebhookSecret',
    value: string,
  ): void {
    setStripeForm((f) => ({ ...f, [field]: value }));
  }
  function setStripeSecretKey(value: string): void {
    setStripeField('secretKey', value);
  }
  function setStripePublishableKey(value: string): void {
    setStripeField('publishableKey', value);
  }
  function setStripeWebhookSecret(value: string): void {
    setStripeField('webhookSecret', value);
  }
  function setStripeConnectWebhookSecret(value: string): void {
    setStripeField('connectWebhookSecret', value);
  }
  function setStripeRemoving(
    change: (current: Record<StripeSecretField, boolean>) => Record<StripeSecretField, boolean>,
  ): void {
    setStripeForm((f) => ({ ...f, removing: change(f.removing) }));
  }

  const stripeSaveMutation = useMutation({
    mutationFn: (vals: StripeSettingsBody) => api.put('/v1/settings/stripe', vals),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['stripe-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['stripe-webhook'] });
      void queryClient.invalidateQueries({ queryKey: ['payment-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const stripeTestMutation = useMutation({
    mutationFn: () => api.post('/v1/settings/stripe/test', {}),
  });

  const sitePaymentSaveMutation = useMutation({
    mutationFn: (vals: {
      siteId: string;
      /** The edited fields; all of them for the first save. */
      body: Partial<ReturnType<typeof siteConfigBody>>;
      /** The site had no settings of its own: this save turns them on. */
      first: boolean;
    }) =>
      api.put<{ holdBelowSessionFee?: boolean; sessionFeeCents?: number }>(
        `/v1/sites/${vals.siteId}/payment-config`,
        // The whole form goes out: it must only create, never replace what another person saved.
        vals.first ? { create: true, ...vals.body } : vals.body,
      ),
    onSuccess: (_saved, { siteId }) => {
      void queryClient.invalidateQueries({ queryKey: ['all-payment-configs'] });
      // The Payout Account card shows the account of this save.
      void queryClient.invalidateQueries({ queryKey: ['sites', siteId, 'payout-account'] });
    },
    onError: (err, { siteId }) => {
      if (getApiErrorCode(err) !== 'SITE_PAYMENT_CONFIG_EXISTS') return;
      // Another person saved first: read theirs. The form keeps what was typed.
      void queryClient.invalidateQueries({ queryKey: ['all-payment-configs'] });
      void queryClient.invalidateQueries({ queryKey: ['sites', siteId, 'payout-account'] });
    },
  });

  function markStripeChanged(): void {
    stripeSaveMutation.reset();
    stripeTestMutation.reset();
  }

  function markSiteChanged(): void {
    sitePaymentSaveMutation.reset();
  }

  function getSiteValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    const preAuth = preAuthAmountError(sitePreAuthAmount, t, {
      minCents: PRE_AUTH_AMOUNT_MIN_CENTS,
      maxCents: PRE_AUTH_AMOUNT_MAX_CENTS,
    });
    if (preAuth != null) errors.preAuthAmountCents = preAuth;
    const fee = percentError(sitePlatformFee, t, false);
    if (fee != null) errors.platformFeePercent = fee;
    return errors;
  }

  const siteErrors = getSiteValidationErrors();

  function handleStripeSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    const vals: StripeSettingsBody = {};
    // Send only the secrets the user edited, so an unchanged secret is not
    // re-encrypted and audited, and a rotated one is not put back. A shown secret emptied by the user clears; a
    // hidden one clears only through its explicit remove (see secretChange).
    const secrets: Array<[StripeSecretField, string]> = [
      ['secretKey', stripeSecretKey],
      ['webhookSecret', stripeWebhookSecret],
      ['connectWebhookSecret', stripeConnectWebhookSecret],
    ];
    for (const [key, value] of secrets) {
      const change = secretChange(
        value,
        stripeSecret(stripeSettings, key),
        stripeRemoving[key],
        stripeTaken[key],
      );
      if (change !== undefined) vals[key] = change;
    }
    // Send the publishable key when it changed; emptying a stored key clears it.
    const storedPublishableKey =
      typeof stripeSettings?.publishableKey === 'string' ? stripeSettings.publishableKey : '';
    if (stripePublishableKey.trim() !== storedPublishableKey) {
      vals.publishableKey = stripePublishableKey.trim();
    }
    const sent = stripeForm;
    stripeSaveMutation.mutate(vals, {
      onSuccess: () => {
        markStripeSaved(sent);
        takeNextStripeLoad(sent);
      },
    });
  }

  function handleSiteSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    if (selectedSiteId == null) return;
    setSiteHasSubmitted(true);
    if (Object.keys(siteErrors).length > 0) return;
    const sent = siteForm;
    const first = allPaymentConfigs != null && !paymentConfigMap.has(selectedSiteId);
    const whole = siteConfigBody(sent);
    sitePaymentSaveMutation.mutate(
      {
        siteId: selectedSiteId,
        // A payout account, hold or fee another person changed stays.
        body: first ? whole : changedFields(whole, siteConfigBody(siteBase)),
        first,
      },
      {
        onSuccess: () => {
          markSiteSaved(sent);
          takeNextSiteLoad(sent);
        },
      },
    );
  }

  const sitePaymentToggleMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (vals: { siteId: string; isEnabled: boolean }) =>
      api.put(`/v1/sites/${vals.siteId}/payment-config`, { isEnabled: vals.isEnabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['all-payment-configs'] });
    },
  });

  // A user with access to some sites and no permission of the tabs that are left.
  if (!hasAllSiteAccess && !canReadSystemSettings && !canReadSiteConfigs) {
    return (
      <Card>
        <CardContent className="p-6">
          <EmptyState>{t('settings.paymentNothingToRead')}</EmptyState>
        </CardContent>
      </Card>
    );
  }

  return (
    <Tabs value={paymentSubTab} onValueChange={setPaymentSubTab}>
      <TabsList>
        {showProviderTabs && (
          <TabsTrigger value="general">{t('paymentProviders.general.tab')}</TabsTrigger>
        )}
        {canReadSystemSettings && (
          <TabsTrigger value="prepaid">{t('settings.prepaidSettings')}</TabsTrigger>
        )}
        {showInvoiceCompanyCards && (
          <TabsTrigger value="dynamicQr">{t('settings.webPayments.tab')}</TabsTrigger>
        )}
        {showInvoicesTab && (
          <TabsTrigger value="invoices">{t('settings.invoiceSettings')}</TabsTrigger>
        )}
        {showProviderTabs && (
          <TabsTrigger value="stripe">{t('settings.paymentSubTabStripe')}</TabsTrigger>
        )}
        {showProviderTabs && (
          <TabsTrigger value="adyen">{t('settings.paymentSubTabAdyen')}</TabsTrigger>
        )}
        {showProviderTabs && (
          <TabsTrigger value="terminals">{t('settings.paymentSubTabTerminals')}</TabsTrigger>
        )}
        {canReadSiteConfigs && (
          <TabsTrigger value="siteConfigs">{t('settings.paymentSubTabSiteConfigs')}</TabsTrigger>
        )}
      </TabsList>
      {showProviderTabs && (
        <FieldLock locked={!canWriteProvider}>
          <TabsContent value="general" className="mt-4 space-y-6">
            <PaymentProviderSettings />
          </TabsContent>
        </FieldLock>
      )}
      {canReadSystemSettings && (
        <FieldLock locked={systemSettingsReadOnly}>
          <TabsContent value="prepaid" className="mt-4 space-y-6">
            <PrepaidSettings settings={settings} readOnly={systemSettingsReadOnly} />
          </TabsContent>
        </FieldLock>
      )}
      {showInvoiceCompanyCards && (
        <FieldLock locked={systemSettingsReadOnly}>
          <TabsContent value="dynamicQr" className="mt-4 space-y-6">
            <WebPaymentSettings settings={settings} readOnly={systemSettingsReadOnly} />
          </TabsContent>
        </FieldLock>
      )}
      {showInvoicesTab && (
        <FieldLock locked={systemSettingsReadOnly}>
          <TabsContent value="invoices" className="mt-4 space-y-6">
            <InvoiceTemplatesCard />
            {canReadSystemSettings && (
              <InvoiceSettings settings={settings} readOnly={systemSettingsReadOnly} />
            )}
            {showInvoiceCompanyCards && <InvoiceSellerSettings settings={settings} />}
            {showInvoiceCompanyCards && <InvoicePaymentSettings settings={settings} />}
          </TabsContent>
        </FieldLock>
      )}
      {showProviderTabs && (
        <FieldLock locked={!canWriteProvider}>
          <TabsContent value="stripe" className="mt-4 space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>{t('settings.paymentSubTabStripe')}</CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleStripeSubmit} noValidate className="space-y-4">
                  <p className="text-sm text-muted-foreground">{t('settings.stripeDescription')}</p>

                  <div className="grid gap-4 sm:grid-cols-2 items-start">
                    <FormField id="stripe-secret-key" label={t('settings.stripeSecretKey')}>
                      <StoredSecretInput
                        id="stripe-secret-key"
                        value={stripeSecretKey}
                        onChange={(value) => {
                          setStripeSecretKey(value);
                          markStripeChanged();
                        }}
                        secret={stripeSecret(stripeSettings, 'secretKey')}
                        removing={stripeRemoving.secretKey}
                        onRemovingChange={(removing) => {
                          setStripeRemoving((current) => ({ ...current, secretKey: removing }));
                          markStripeChanged();
                        }}
                        canWrite={canWriteProvider}
                        hint={t('settings.stripeSecretKeyHint')}
                      />
                    </FormField>

                    <FormField
                      id="stripe-publishable-key"
                      label={t('settings.stripePublishableKey')}
                    >
                      <Input
                        id="stripe-publishable-key"
                        value={stripePublishableKey}
                        disabled={!canWriteProvider}
                        onChange={(e) => {
                          setStripePublishableKey(e.target.value);
                          markStripeChanged();
                        }}
                      />
                    </FormField>

                    <FormField id="stripe-webhook-secret" label={t('settings.stripeWebhookSecret')}>
                      <StoredSecretInput
                        id="stripe-webhook-secret"
                        value={stripeWebhookSecret}
                        onChange={(value) => {
                          setStripeWebhookSecret(value);
                          markStripeChanged();
                        }}
                        secret={stripeSecret(stripeSettings, 'webhookSecret')}
                        removing={stripeRemoving.webhookSecret}
                        onRemovingChange={(removing) => {
                          setStripeRemoving((current) => ({ ...current, webhookSecret: removing }));
                          markStripeChanged();
                        }}
                        canWrite={canWriteProvider}
                        hint={t('settings.stripeWebhookSecretHint')}
                      />
                    </FormField>

                    <FormField
                      id="stripe-connect-webhook-secret"
                      label={t('settings.stripeConnectWebhookSecret')}
                    >
                      <StoredSecretInput
                        id="stripe-connect-webhook-secret"
                        value={stripeConnectWebhookSecret}
                        onChange={(value) => {
                          setStripeConnectWebhookSecret(value);
                          markStripeChanged();
                        }}
                        secret={stripeSecret(stripeSettings, 'connectWebhookSecret')}
                        removing={stripeRemoving.connectWebhookSecret}
                        onRemovingChange={(removing) => {
                          setStripeRemoving((current) => ({
                            ...current,
                            connectWebhookSecret: removing,
                          }));
                          markStripeChanged();
                        }}
                        canWrite={canWriteProvider}
                        hint={t('settings.stripeConnectWebhookSecretHint')}
                      />
                    </FormField>
                  </div>

                  {canWriteProvider && (
                    <div className="flex items-center justify-end gap-2">
                      {stripeHasUnsavedChanges && (
                        <p className="text-sm text-muted-foreground">
                          {t('settings.unsavedChanges')}
                        </p>
                      )}
                      <SaveButton
                        access={canWriteProvider}
                        isPending={stripeSaveMutation.isPending}
                        disabled={!stripeHasUnsavedChanges || stripeSaveMutation.isPending}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        className="relative"
                        onClick={() => {
                          stripeTestMutation.mutate();
                        }}
                        disabled={stripeTestMutation.isPending}
                      >
                        <ButtonPendingLabel pending={stripeTestMutation.isPending}>
                          {t('settings.stripeTestConnection')}
                        </ButtonPendingLabel>
                      </Button>
                    </div>
                  )}
                  {stripeSaveMutation.isSuccess && !stripeHasUnsavedChanges && (
                    <SavedMessage>{t('settings.stripeSaved')}</SavedMessage>
                  )}
                  {stripeSaveMutation.isError && (
                    <SaveError>
                      {t('settings.stripeSaveFailed')}{' '}
                      {getErrorMessage(stripeSaveMutation.error, t)}
                    </SaveError>
                  )}
                  {stripeTestMutation.isSuccess && (
                    <StatusMessage tone="success">{t('settings.stripeTestSuccess')}</StatusMessage>
                  )}
                  {stripeTestMutation.isError && (
                    <SaveError>{providerErrorMessage(stripeTestMutation.error, t)}</SaveError>
                  )}
                </form>
              </CardContent>
            </Card>
            <StripeWebhookCard canWrite={canWriteProvider} missingKeys={missingStripeKeys} />
            <StripePaymentMethodDomainCard
              canWrite={canWriteProvider}
              missingKeys={missingStripeKeys}
            />
          </TabsContent>
        </FieldLock>
      )}
      {showProviderTabs && (
        <FieldLock locked={!canWriteProvider}>
          <TabsContent value="adyen" className="mt-4">
            <AdyenSettings />
          </TabsContent>
        </FieldLock>
      )}
      {showProviderTabs && (
        <FieldLock locked={!canWriteProvider}>
          <TabsContent value="terminals" className="mt-4">
            <PaymentTerminalSettings />
          </TabsContent>
        </FieldLock>
      )}
      {canReadSiteConfigs && (
        <FieldLock locked={!canWriteSiteConfig}>
          <TabsContent value="siteConfigs" className="mt-4">
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-[300px_1fr]">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">
                    {t('settings.paymentSubTabSiteConfigs')}
                  </CardTitle>
                  <CardDescription>{t('settings.siteOwnPaymentsHelp')}</CardDescription>
                </CardHeader>
                <CardContent className="p-0">
                  <div className="max-h-[400px] overflow-y-auto px-4 pb-4 md:max-h-[600px]">
                    {siteListQuery.isLoading || paymentConfigsQuery.isLoading ? (
                      <LoadingState />
                    ) : siteListQuery.isLoadingError || paymentConfigsQuery.isLoadingError ? (
                      // The switches show the configurations, so the list needs both.
                      <ErrorState
                        onRetry={() => {
                          for (const query of [siteListQuery, paymentConfigsQuery]) {
                            if (query.isLoadingError) void query.refetch();
                          }
                        }}
                      />
                    ) : siteList?.data != null && siteList.data.length > 0 ? (
                      <SideList
                        aria-label={t('settings.paymentSubTabSiteConfigs')}
                        value={selectedSiteId ?? ''}
                        onChange={setSelectedSiteId}
                        items={siteList.data.map((site) => ({
                          value: site.id,
                          label: site.name,
                          trailing: (
                            <ConfirmToggle
                              checked={paymentConfigMap.get(site.id)?.isEnabled ?? false}
                              disabled={!canWriteSiteConfig}
                              aria-label={t('settings.sitePaymentsEnabled', { site: site.name })}
                              label={t('settings.sitePaymentsEnabled', { site: site.name })}
                              offDescription={t('settings.siteOwnPaymentsOffEffect')}
                              onCheckedChange={
                                canWriteSiteConfig
                                  ? (checked) => {
                                      sitePaymentToggleMutation.mutate({
                                        siteId: site.id,
                                        isEnabled: checked,
                                      });
                                    }
                                  : undefined
                              }
                            />
                          ),
                        }))}
                      />
                    ) : (
                      <p className="px-2 py-4 text-center text-sm text-muted-foreground">
                        {t('settings.siteConfigsNoSites')}
                      </p>
                    )}
                  </div>
                </CardContent>
              </Card>

              <div>
                {selectedSiteId == null ? (
                  <Card>
                    <CardContent className="p-6 text-center text-muted-foreground">
                      {t('settings.siteConfigsEmpty')}
                    </CardContent>
                  </Card>
                ) : (
                  <div className="space-y-6">
                    <SitePayoutAccountCard
                      siteId={selectedSiteId}
                      usesOwnSettings={
                        allPaymentConfigs == null
                          ? undefined
                          : (paymentConfigMap.get(selectedSiteId)?.isEnabled ?? false)
                      }
                    />
                    <Card>
                      <CardHeader>
                        <CardTitle className="text-base">
                          {siteList?.data.find((s) => s.id === selectedSiteId)?.name ?? ''}
                        </CardTitle>
                      </CardHeader>
                      <CardContent>
                        <form onSubmit={handleSiteSubmit} noValidate className="space-y-4">
                          <p className="text-sm text-muted-foreground">
                            {t('settings.siteConfigsDescription')}
                          </p>
                          {allPaymentConfigs != null &&
                            paymentConfigMap.get(selectedSiteId)?.isEnabled !== true && (
                              <InfoNote>
                                {t(
                                  paymentConfigMap.has(selectedSiteId)
                                    ? 'settings.siteOwnPaymentsOff'
                                    : 'settings.siteOwnPaymentsNone',
                                )}
                              </InfoNote>
                            )}

                          <div className="grid gap-4 sm:grid-cols-2 items-start">
                            <FormField
                              id="site-connected-account"
                              label={t('payments.connectedAccountId')}
                              help={t('payments.connectedAccountHelpManual')}
                            >
                              <Input
                                id="site-connected-account"
                                disabled={!canWrite}
                                value={siteConnectedAccountId}
                                onChange={(e) => {
                                  setSiteConnectedAccountId(e.target.value);
                                  markSiteChanged();
                                }}
                                placeholder="acct_..."
                              />
                            </FormField>

                            <FormField
                              id="site-pre-auth"
                              label={t('settings.stripePreAuthAmount', {
                                currency: currency ?? '...',
                              })}
                              help={t('settings.stripePreAuthHint')}
                              error={siteHasSubmitted && siteErrors.preAuthAmountCents}
                            >
                              <DecimalInput
                                id="site-pre-auth"
                                disabled={!canWrite}
                                decimalScale={2}
                                value={sitePreAuthAmount}
                                onChange={(value) => {
                                  setSitePreAuthAmount(value);
                                  markSiteChanged();
                                }}
                              />
                            </FormField>

                            <FormField
                              id="site-platform-fee"
                              label={t('settings.sitePlatformFeeOverride')}
                              help={t(
                                hasAllSiteAccess
                                  ? 'settings.sitePlatformFeeHint'
                                  : 'settings.sitePlatformFeeAllSitesOnly',
                              )}
                              error={siteHasSubmitted && siteErrors.platformFeePercent}
                            >
                              <DecimalInput
                                id="site-platform-fee"
                                disabled={!canWrite || !hasAllSiteAccess}
                                value={sitePlatformFee}
                                onChange={(value) => {
                                  setSitePlatformFee(value);
                                  markSiteChanged();
                                }}
                              />
                            </FormField>
                          </div>

                          {canWrite && (
                            <div className="flex items-center gap-2">
                              <SaveButton
                                access={canWriteSiteConfig}
                                isPending={sitePaymentSaveMutation.isPending}
                                disabled={
                                  !siteHasUnsavedChanges || sitePaymentSaveMutation.isPending
                                }
                              />
                              {siteHasUnsavedChanges && (
                                <p className="text-sm text-muted-foreground">
                                  {t('settings.unsavedChanges')}
                                </p>
                              )}
                            </div>
                          )}
                          {sitePaymentSaveMutation.isSuccess && !siteHasUnsavedChanges && (
                            <SavedMessage>
                              {t(
                                sitePaymentSaveMutation.variables.first
                                  ? 'settings.siteOwnPaymentsStarted'
                                  : 'settings.siteOwnPaymentsSaved',
                              )}
                            </SavedMessage>
                          )}
                          {sitePaymentSaveMutation.data?.holdBelowSessionFee === true &&
                            currency != null &&
                            !siteHasUnsavedChanges && (
                              <InfoNote tone="warning" role="alert">
                                {t('settings.holdBelowSessionFee', {
                                  fee: formatCurrencyAmount(
                                    sitePaymentSaveMutation.data.sessionFeeCents ?? 0,
                                    currency,
                                  ),
                                })}
                              </InfoNote>
                            )}
                          {sitePaymentSaveMutation.isError && (
                            <SaveError>
                              {/* This refusal says itself that nothing was saved. */}
                              {getApiErrorCode(sitePaymentSaveMutation.error) !==
                                'SITE_PAYMENT_CONFIG_EXISTS' &&
                                `${t('settings.siteOwnPaymentsSaveFailed')} `}
                              {getErrorMessage(sitePaymentSaveMutation.error, t)}
                            </SaveError>
                          )}
                        </form>
                      </CardContent>
                    </Card>
                  </div>
                )}
              </div>
            </div>
          </TabsContent>
        </FieldLock>
      )}
    </Tabs>
  );
}
