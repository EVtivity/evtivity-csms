// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useMemo } from 'react';
import { useLoadedValues, useSavedBaseline } from '@/hooks/use-loaded-values';
import { useTranslation } from 'react-i18next';
import { useTab } from '@/hooks/use-tab';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { SaveButton } from '@/components/save-button';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ConfirmToggle } from '@/components/ui/confirm-toggle';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/api';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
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
import { InvoiceSettings } from './InvoiceSettings';
import { InvoiceSellerSettings } from './InvoiceSellerSettings';
import { InvoicePaymentSettings } from './InvoicePaymentSettings';
import { PaymentProviderSettings } from './PaymentProviderSettings';
import { InvoiceTemplatesCard } from '@/components/invoice-template/InvoiceTemplatesCard';
import { SitePayoutAccountCard } from './SitePayoutAccountCard';
import { StripePaymentMethodDomainCard } from './StripePaymentMethodDomainCard';
import { StripeWebhookCard } from './StripeWebhookCard';
import { StoredSecretInput } from './StoredSecretInput';
import { ButtonSpinner } from '@/components/ui/button-spinner';
import { SavedMessage } from '@/components/saved-message';
import { secretChange, type StoredSecret } from './stored-secret';

/**
 * `GET /v1/settings/stripe`: secrets are returned decrypted only to users who
 * also hold `settings.system:read`; everyone gets the `*Configured` flags.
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
  const canWriteProvider = useHasPermission('settings.payment:write');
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

  const [paymentSubTab, setPaymentSubTab] = useTab(
    hasAllSiteAccess ? 'general' : canReadSystemSettings ? 'prepaid' : 'siteConfigs',
    'sub',
  );

  const { currency } = useCompanyCurrency();
  const [selectedSiteId, setSelectedSiteId] = useState<string | null>(null);
  const [siteHasSubmitted, setSiteHasSubmitted] = useState(false);

  const { data: stripeSettings } = useQuery({
    queryKey: ['stripe-settings'],
    queryFn: () => api.get<StripeSettings>('/v1/settings/stripe'),
    staleTime: 30_000,
    enabled: hasAllSiteAccess,
  });

  const { data: siteList } = useQuery({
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

  const { data: allPaymentConfigs } = useQuery({
    queryKey: ['all-payment-configs'],
    queryFn: () => api.get<SitePaymentConfig[]>('/v1/sites/payment-configs'),
  });

  const paymentConfigMap = useMemo(() => {
    const map = new Map<string, SitePaymentConfig>();
    if (allPaymentConfigs != null) {
      for (const c of allPaymentConfigs) {
        map.set(c.siteId, c);
      }
    }
    return map;
  }, [allPaymentConfigs]);

  const { data: selectedSiteConfig, refetch: refetchSiteConfig } = useQuery({
    queryKey: ['sites', selectedSiteId, 'payment-config'],
    queryFn: () =>
      api
        .get<SitePaymentConfig>(`/v1/sites/${selectedSiteId ?? ''}/payment-config`)
        .catch(() => null),
    enabled: selectedSiteId != null,
  });

  // The site form follows the selected site. A reload of the same site
  // replaces it only while it has no unsaved edits; another site replaces it.
  const siteLoaded = useMemo<SiteForm>(
    () => ({
      siteId: selectedSiteId,
      connectedAccountId: selectedSiteConfig?.payoutAccountId ?? '',
      preAuthAmount: centsToMajorInput(selectedSiteConfig?.preAuthAmountCents ?? 5000),
      platformFee: selectedSiteConfig?.platformFeePercent ?? '',
    }),
    [selectedSiteConfig, selectedSiteId],
  );
  const [siteForm, setSiteForm, takeNextSiteLoad] = useLoadedValues<SiteForm>(siteLoaded, () => {
    setSiteHasSubmitted(false);
  });
  if (siteForm.siteId !== siteLoaded.siteId) {
    setSiteForm(siteLoaded);
    setSiteHasSubmitted(false);
  }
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
      payoutAccountId: string | null;
      preAuthAmountCents: number;
      platformFeePercent: number | null;
      isEnabled: boolean;
    }) =>
      api.put<{ holdBelowSessionFee?: boolean; sessionFeeCents?: number }>(
        `/v1/sites/${vals.siteId}/payment-config`,
        {
          payoutAccountId: vals.payoutAccountId,
          preAuthAmountCents: vals.preAuthAmountCents,
          platformFeePercent: vals.platformFeePercent,
          isEnabled: vals.isEnabled,
        },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['all-payment-configs'] });
      void refetchSiteConfig();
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
    sitePaymentSaveMutation.mutate(
      {
        siteId: selectedSiteId,
        payoutAccountId: siteConnectedAccountId !== '' ? siteConnectedAccountId : null,
        preAuthAmountCents: parseMajorInputToCents(sitePreAuthAmount) ?? 0,
        platformFeePercent: sitePlatformFee !== '' ? Number(sitePlatformFee) : null,
        isEnabled: paymentConfigMap.get(selectedSiteId)?.isEnabled ?? true,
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
    mutationFn: (vals: { siteId: string; isEnabled: boolean }) =>
      api.put(`/v1/sites/${vals.siteId}/payment-config`, { isEnabled: vals.isEnabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['all-payment-configs'] });
      void refetchSiteConfig();
    },
  });

  return (
    <Tabs value={paymentSubTab} onValueChange={setPaymentSubTab}>
      <TabsList>
        {hasAllSiteAccess && (
          <TabsTrigger value="general">{t('paymentProviders.general.tab')}</TabsTrigger>
        )}
        {canReadSystemSettings && (
          <TabsTrigger value="prepaid">{t('settings.prepaidSettings')}</TabsTrigger>
        )}
        {showInvoicesTab && (
          <TabsTrigger value="invoices">{t('settings.invoiceSettings')}</TabsTrigger>
        )}
        {hasAllSiteAccess && (
          <TabsTrigger value="stripe">{t('settings.paymentSubTabStripe')}</TabsTrigger>
        )}
        {hasAllSiteAccess && (
          <TabsTrigger value="adyen">{t('settings.paymentSubTabAdyen')}</TabsTrigger>
        )}
        {hasAllSiteAccess && (
          <TabsTrigger value="terminals">{t('settings.paymentSubTabTerminals')}</TabsTrigger>
        )}
        <TabsTrigger value="siteConfigs">{t('settings.paymentSubTabSiteConfigs')}</TabsTrigger>
      </TabsList>
      {hasAllSiteAccess && (
        <TabsContent value="general" className="mt-4 space-y-6">
          <PaymentProviderSettings />
        </TabsContent>
      )}
      {canReadSystemSettings && (
        <TabsContent value="prepaid" className="mt-4 space-y-6">
          <PrepaidSettings settings={settings} readOnly={systemSettingsReadOnly} />
        </TabsContent>
      )}
      {showInvoicesTab && (
        <TabsContent value="invoices" className="mt-4 space-y-6">
          <InvoiceTemplatesCard />
          {canReadSystemSettings && (
            <InvoiceSettings settings={settings} readOnly={systemSettingsReadOnly} />
          )}
          {showInvoiceCompanyCards && <InvoiceSellerSettings settings={settings} />}
          {showInvoiceCompanyCards && <InvoicePaymentSettings settings={settings} />}
        </TabsContent>
      )}
      {hasAllSiteAccess && (
        <TabsContent value="stripe" className="mt-4 space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>{t('settings.paymentSubTabStripe')}</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleStripeSubmit} noValidate className="space-y-4">
                <p className="text-sm text-muted-foreground">{t('settings.stripeDescription')}</p>

                <div className="grid gap-4 sm:grid-cols-2 items-start">
                  <div className="space-y-2">
                    <Label htmlFor="stripe-secret-key" className="leading-6">
                      {t('settings.stripeSecretKey')}
                    </Label>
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
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="stripe-publishable-key" className="leading-6">
                      {t('settings.stripePublishableKey')}
                    </Label>
                    <Input
                      id="stripe-publishable-key"
                      value={stripePublishableKey}
                      disabled={!canWriteProvider}
                      onChange={(e) => {
                        setStripePublishableKey(e.target.value);
                        markStripeChanged();
                      }}
                    />
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="stripe-webhook-secret" className="leading-6">
                      {t('settings.stripeWebhookSecret')}
                    </Label>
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
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="stripe-connect-webhook-secret" className="leading-6">
                      {t('settings.stripeConnectWebhookSecret')}
                    </Label>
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
                  </div>
                </div>

                {canWriteProvider && (
                  <div className="flex items-center justify-end gap-2">
                    {stripeHasUnsavedChanges && (
                      <p className="text-sm text-muted-foreground">
                        {t('settings.unsavedChanges')}
                      </p>
                    )}
                    <SaveButton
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
                      {stripeTestMutation.isPending && (
                        <div className="absolute inset-0 flex items-center justify-center">
                          <ButtonSpinner />
                        </div>
                      )}
                      <span className={stripeTestMutation.isPending ? 'invisible' : ''}>
                        {t('settings.stripeTestConnection')}
                      </span>
                    </Button>
                  </div>
                )}
                {stripeSaveMutation.isSuccess && !stripeHasUnsavedChanges && (
                  <SavedMessage>{t('settings.stripeSaved')}</SavedMessage>
                )}
                {stripeSaveMutation.isError && (
                  <p className="text-sm text-destructive">{t('settings.stripeSaveFailed')}</p>
                )}
                {stripeTestMutation.isSuccess && (
                  <p className="text-sm text-success">{t('settings.stripeTestSuccess')}</p>
                )}
                {stripeTestMutation.isError && (
                  <p className="text-sm text-destructive">{t('settings.stripeTestFailed')}</p>
                )}
              </form>
            </CardContent>
          </Card>
          <StripeWebhookCard
            canWrite={canWriteProvider}
            secretKeyConfigured={stripeSettings?.secretKeyConfigured}
          />
          <StripePaymentMethodDomainCard
            canWrite={canWriteProvider}
            secretKeyConfigured={stripeSettings?.secretKeyConfigured}
          />
        </TabsContent>
      )}
      {hasAllSiteAccess && (
        <TabsContent value="adyen" className="mt-4">
          <AdyenSettings />
        </TabsContent>
      )}
      {hasAllSiteAccess && (
        <TabsContent value="terminals" className="mt-4">
          <PaymentTerminalSettings />
        </TabsContent>
      )}
      <TabsContent value="siteConfigs" className="mt-4">
        <div className="grid gap-6 lg:grid-cols-[300px_1fr]">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t('settings.paymentSubTabSiteConfigs')}</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <div className="max-h-[400px] md:max-h-[600px] space-y-1 overflow-y-auto px-4 pb-4">
                {siteList?.data != null && siteList.data.length > 0 ? (
                  siteList.data.map((site) => {
                    const config = paymentConfigMap.get(site.id);
                    const enabled = config?.isEnabled ?? false;
                    const isSelected = selectedSiteId === site.id;
                    return (
                      <div
                        key={site.id}
                        className={`flex cursor-pointer items-center justify-between rounded-sm p-2 ${
                          isSelected ? 'bg-accent' : 'hover:bg-muted'
                        }`}
                        onClick={() => {
                          setSelectedSiteId(site.id);
                        }}
                      >
                        <span className="mr-2 truncate text-sm">{site.name}</span>
                        <span
                          onClick={(e) => {
                            e.stopPropagation();
                          }}
                        >
                          <ConfirmToggle
                            checked={enabled}
                            disabled={!canWrite}
                            aria-label={t('settings.sitePaymentsEnabled', { site: site.name })}
                            label={t('settings.sitePaymentsEnabled', { site: site.name })}
                            onCheckedChange={(checked) => {
                              sitePaymentToggleMutation.mutate({
                                siteId: site.id,
                                isEnabled: checked,
                              });
                            }}
                          />
                        </span>
                      </div>
                    );
                  })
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
                  paymentsEnabled={paymentConfigMap.get(selectedSiteId)?.isEnabled ?? false}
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

                      <div className="grid gap-4 sm:grid-cols-2 items-start">
                        <div className="space-y-2">
                          <Label htmlFor="site-connected-account" className="leading-6">
                            {t('payments.connectedAccountId')}
                          </Label>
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
                          <p className="text-xs text-muted-foreground">
                            {t('payments.connectedAccountHelpManual')}
                          </p>
                        </div>

                        <div className="space-y-2">
                          <Label htmlFor="site-pre-auth" className="leading-6">
                            {t('settings.stripePreAuthAmount', { currency: currency ?? '...' })}
                          </Label>
                          <Input
                            id="site-pre-auth"
                            disabled={!canWrite}
                            type="number"
                            min={0}
                            step="0.01"
                            value={sitePreAuthAmount}
                            onChange={(e) => {
                              setSitePreAuthAmount(e.target.value);
                              markSiteChanged();
                            }}
                            className={
                              siteHasSubmitted && siteErrors.preAuthAmountCents
                                ? 'border-destructive'
                                : ''
                            }
                          />
                          {siteHasSubmitted && siteErrors.preAuthAmountCents && (
                            <p className="text-sm text-destructive">
                              {siteErrors.preAuthAmountCents}
                            </p>
                          )}
                          <p className="text-xs text-muted-foreground">
                            {t('settings.stripePreAuthHint')}
                          </p>
                        </div>

                        <div className="space-y-2">
                          <Label htmlFor="site-platform-fee" className="leading-6">
                            {t('settings.sitePlatformFeeOverride')}
                          </Label>
                          <DecimalInput
                            id="site-platform-fee"
                            disabled={!canWrite || !hasAllSiteAccess}
                            value={sitePlatformFee}
                            onChange={(value) => {
                              setSitePlatformFee(value);
                              markSiteChanged();
                            }}
                            className={
                              siteHasSubmitted && siteErrors.platformFeePercent
                                ? 'border-destructive'
                                : ''
                            }
                          />
                          {siteHasSubmitted && siteErrors.platformFeePercent && (
                            <p className="text-sm text-destructive">
                              {siteErrors.platformFeePercent}
                            </p>
                          )}
                          <p className="text-xs text-muted-foreground">
                            {t(
                              hasAllSiteAccess
                                ? 'settings.sitePlatformFeeHint'
                                : 'settings.sitePlatformFeeAllSitesOnly',
                            )}
                          </p>
                        </div>
                      </div>

                      {canWrite && (
                        <div className="flex items-center gap-2">
                          <SaveButton
                            isPending={sitePaymentSaveMutation.isPending}
                            disabled={!siteHasUnsavedChanges || sitePaymentSaveMutation.isPending}
                          />
                          {siteHasUnsavedChanges && (
                            <p className="text-sm text-muted-foreground">
                              {t('settings.unsavedChanges')}
                            </p>
                          )}
                        </div>
                      )}
                      {sitePaymentSaveMutation.isSuccess && !siteHasUnsavedChanges && (
                        <SavedMessage>{t('settings.stripeSaved')}</SavedMessage>
                      )}
                      {sitePaymentSaveMutation.data?.holdBelowSessionFee === true &&
                        currency != null &&
                        !siteHasUnsavedChanges && (
                          <p role="alert" className="text-sm text-warning-text">
                            {t('settings.holdBelowSessionFee', {
                              fee: formatCurrencyAmount(
                                sitePaymentSaveMutation.data.sessionFeeCents ?? 0,
                                currency,
                              ),
                            })}
                          </p>
                        )}
                      {sitePaymentSaveMutation.isError && (
                        <p className="text-sm text-destructive">{t('settings.stripeSaveFailed')}</p>
                      )}
                    </form>
                  </CardContent>
                </Card>
              </div>
            )}
          </div>
        </div>
      </TabsContent>
    </Tabs>
  );
}
