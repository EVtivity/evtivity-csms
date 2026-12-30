// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useEffect } from 'react';
import { Navigate, useParams, useNavigate, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PricingDisplay, type PricingInfo } from '@/components/PricingDisplay';
import { usePriceDisplay } from '@/hooks/use-price-display';
import { EmailField } from '@/components/EmailField';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { ErrorCard } from '@/components/ui/error-card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { EvPlugAnimation } from '@/components/EvPlugAnimation';
import { AuthBranding, AuthFooter, useAuthBranding } from '@/components/AuthBranding';
import { api, ApiError } from '@/lib/api';
import { isEmailAddress } from '@evtivity/lib/email-address';
import { getErrorMessage } from '@/lib/error-message';
import { checkGuestConnectorStatus, qrTransactionLimits } from '@/lib/charger-utils';
import { guestStartExtras } from '@/lib/guest-start';
import { useGuestStart, useOwnGuestSession } from '@/hooks/use-guest-start';
import { legalAcceptancesFor } from '@/lib/legal';
import {
  GuestLegalConsent,
  guestLegalReady,
  useGuestLegalState,
  type GuestLegalState,
} from '@/components/legal/GuestLegalConsent';
import { useBackOrTo } from '@/hooks/use-back-to-parent';
import { useCableCheck } from '@/hooks/use-cable-check';
import { ProviderHost } from '@/payments/ProviderHost';
import type { GuestStartResponse } from '@/payments/api';
import type { ClientConfig, GuestPayResult, ShopperBrowser } from '@/payments/types';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { FormField } from '@/components/ui/form-field';
import { SaveError } from '@/components/ui/field-error';

interface ChargerConfig {
  /** What the guest can be charged; null when no tariff is assigned. */
  pricing?: PricingInfo | null;
  isFree: boolean;
  isSimulator?: boolean;
  /** Client config of the active payment provider; null when payments are off. */
  paymentProvider?: ClientConfig | null;
  currency?: string;
  /** Company country; Adyen Web needs it. */
  countryCode?: string | null;
  preAuthAmountCents?: number;
  /** The unit (charger box) of the EVSE on a station with units, null otherwise. */
  unitName?: string | null;
  /** The type of the EVSE's first connector, for the plug-in animation. */
  connectorType?: string | null;
}

/** The paid checkout terms: present only when a provider and its hold terms are. */
interface PaidCheckout {
  provider: ClientConfig;
  currency: string;
  countryCode: string | null;
  preAuthAmountCents: number;
}

function paidCheckout(config: ChargerConfig): PaidCheckout | null {
  if (config.paymentProvider == null || config.currency == null) return null;
  if (config.preAuthAmountCents == null) return null;
  return {
    provider: config.paymentProvider,
    currency: config.currency,
    countryCode: config.countryCode ?? null,
    preAuthAmountCents: config.preAuthAmountCents,
  };
}

/**
 * The payout account (Stripe on_behalf_of) the provider's card form was built
 * for, sent back on the start so the API can tell when it changed since the
 * page loaded (409 PAYMENT_SETUP_CHANGED). Empty for a provider without one.
 */
function paymentSetupFields(provider: ClientConfig): { onBehalfOf?: string | null } {
  if (!('onBehalfOf' in provider)) return {};
  const value = provider['onBehalfOf'];
  return { onBehalfOf: typeof value === 'string' && value !== '' ? value : null };
}

/**
 * Identity of the payment form: a provider builds its form once from these terms
 * (Stripe Elements cannot change on_behalf_of after it mounts), so a reload that
 * changes them mounts a new form.
 */
function paymentFormKey(checkout: PaidCheckout): string {
  const onBehalfOf = checkout.provider['onBehalfOf'];
  return [
    checkout.provider.provider,
    typeof onBehalfOf === 'string' ? onBehalfOf : '',
    checkout.currency,
    String(checkout.preAuthAmountCents),
  ].join('|');
}

function isSetupChanged(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.status !== 409) return false;
  const body = err.body as { code?: unknown } | null;
  return body != null && typeof body === 'object' && body.code === 'PAYMENT_SETUP_CHANGED';
}

function FreeStartForm({
  stationId,
  evseId,
  isSimulator,
  connectorType,
  legal,
}: {
  stationId: string;
  evseId: string;
  isSimulator: boolean;
  connectorType: string | null;
  legal: GuestLegalState;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const { isCheckingStatus, showEvWarning, setShowEvWarning, runWithCableCheck } = useCableCheck();
  const guestStart = useGuestStart(stationId, evseId, false);

  async function doStart(): Promise<void> {
    setLoading(true);
    setError('');
    try {
      const extras = await guestStartExtras(stationId, evseId, i18n.language);
      const result = await guestStart.start({
        ...qrTransactionLimits(searchParams),
        ...extras,
        legalAcceptances: legalAcceptancesFor(legal.owed),
      });
      if (result != null) void navigate(`/guest-session/${result.sessionToken}`);
    } catch (err: unknown) {
      setError(getErrorMessage(err, t, 'guest.paymentFailed'));
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit(e: React.SyntheticEvent): Promise<void> {
    e.preventDefault();
    if (!guestLegalReady(legal)) return;
    await runWithCableCheck(
      () => checkGuestConnectorStatus(stationId, evseId),
      () => doStart(),
      setError,
    );
  }

  return (
    <form noValidate onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
      {error !== '' && <SaveError>{error}</SaveError>}
      {guestStart.notice}
      <p className="text-sm text-muted-foreground">{t('charger.freeCharging')}</p>
      <GuestLegalConsent legal={legal} />
      <Button
        type="submit"
        className="relative w-full"
        size="lg"
        disabled={loading || isCheckingStatus}
      >
        <ButtonPendingLabel pending={isCheckingStatus || loading}>
          {t('charger.startCharging')}
        </ButtonPendingLabel>
      </Button>
      <ConfirmDialog
        open={showEvWarning}
        onOpenChange={setShowEvWarning}
        title={t('charger.evNotDetectedTitle')}
        description={t('charger.evNotDetectedDescription')}
        confirmLabel={t('common.ok')}
        hideCancel
        onConfirm={() => undefined}
      >
        {isSimulator && (
          <Alert variant="info" className="mb-4">
            <Info className="h-4 w-4" />
            <AlertDescription>{t('charger.simulatorPlugInHint')}</AlertDescription>
          </Alert>
        )}
        <EvPlugAnimation connectorType={connectorType} />
      </ConfirmDialog>
    </form>
  );
}

function CheckoutForm({
  stationId,
  evseId,
  checkout,
  isSimulator,
  connectorType,
  onSetupChanged,
  legal,
}: {
  stationId: string;
  evseId: string;
  checkout: PaidCheckout;
  isSimulator: boolean;
  connectorType: string | null;
  legal: GuestLegalState;
  /** Loads charger-config again after the start answered PAYMENT_SETUP_CHANGED. */
  onSetupChanged: () => void;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState('');
  const [error, setError] = useState('');
  const { isCheckingStatus, showEvWarning, setShowEvWarning, runWithCableCheck } = useCableCheck();
  const guestStart = useGuestStart(stationId, evseId, true);

  function validateEmail(): boolean {
    if (email.trim() === '') {
      setEmailError(t('guest.emailRequired'));
      return false;
    }
    if (!isEmailAddress(email)) {
      setEmailError(t('guest.emailInvalid'));
      return false;
    }
    setEmailError('');
    return true;
  }

  /** The email and the legal checkbox, both checked before any payment. */
  function canPay(): boolean {
    const emailOk = validateEmail();
    return guestLegalReady(legal) && emailOk;
  }

  /** Navigates to the session once charging started, or hands the 3D Secure action back. */
  function guestOutcome(result: GuestStartResponse | null): GuestPayResult {
    // The notice above the form says the rest.
    if (result == null) return { status: 'done' };
    if (result.status === 'action_required' && result.action != null) {
      return {
        status: 'action_required',
        sessionToken: result.sessionToken,
        action: result.action,
      };
    }
    void navigate(`/guest-session/${result.sessionToken}`);
    return { status: 'done' };
  }

  /**
   * GuestPaymentProps.pay: resolves when this host handled the outcome (navigation,
   * email field error, cable check) or with a 3D Secure action, rejects with the start
   * error for the module to show.
   */
  async function pay(payload: unknown, browser?: ShopperBrowser): Promise<GuestPayResult> {
    if (!canPay()) return { status: 'done' };
    // runWithCableCheck reports its own errors; a start error goes back to the module.
    const start: { failed: boolean; error: unknown; result: GuestPayResult } = {
      failed: false,
      error: null,
      result: { status: 'done' },
    };
    await runWithCableCheck(
      () => checkGuestConnectorStatus(stationId, evseId),
      async () => {
        try {
          const extras = await guestStartExtras(stationId, evseId, i18n.language);
          const result = await guestStart.start({
            paymentMethod: {
              provider: checkout.provider.provider,
              payload,
              ...(browser != null ? { browser } : {}),
            },
            ...paymentSetupFields(checkout.provider),
            guestEmail: email.trim(),
            ...qrTransactionLimits(searchParams),
            ...extras,
            legalAcceptances: legalAcceptancesFor(legal.owed),
          });
          start.result = guestOutcome(result);
        } catch (err: unknown) {
          if (isSetupChanged(err)) {
            // No hold was placed: show why on the page and build a new payment
            // form from the current charger-config.
            setError(getErrorMessage(err, t, 'guest.paymentFailed'));
            onSetupChanged();
            return;
          }
          start.failed = true;
          start.error = err;
        }
      },
      setError,
    );
    if (start.failed) throw start.error;
    return start.result;
  }

  /** GuestPaymentProps.payDetails: the 3D Secure result of a started guest session. */
  async function payDetails(sessionToken: string, details: unknown): Promise<GuestPayResult> {
    return guestOutcome(await guestStart.confirm(sessionToken, details));
  }

  return (
    <div className="space-y-4">
      {error !== '' && <SaveError>{error}</SaveError>}
      {guestStart.notice}
      <FormField id="guestEmail" label={t('guest.emailForReceipt')} as="custom">
        <EmailField
          id="guestEmail"
          value={email}
          error={emailError}
          onChange={(value) => {
            setEmail(value);
            if (emailError !== '') setEmailError('');
          }}
        />
      </FormField>
      <GuestLegalConsent legal={legal} />
      <ProviderHost
        key={paymentFormKey(checkout)}
        provider={checkout.provider.provider}
        component="GuestPayment"
        props={{
          config: checkout.provider,
          amountCents: checkout.preAuthAmountCents,
          currency: checkout.currency,
          ...(checkout.countryCode != null ? { countryCode: checkout.countryCode } : {}),
          disabled: isCheckingStatus,
          pay,
          payDetails,
          canPay,
        }}
      />
      {isCheckingStatus && (
        <p className="text-sm text-muted-foreground">{t('charger.checkingStatus')}</p>
      )}
      <ConfirmDialog
        open={showEvWarning}
        onOpenChange={setShowEvWarning}
        title={t('charger.evNotDetectedTitle')}
        description={t('charger.evNotDetectedDescription')}
        confirmLabel={t('common.ok')}
        hideCancel
        onConfirm={() => undefined}
      >
        {isSimulator && (
          <Alert variant="info" className="mb-4">
            <Info className="h-4 w-4" />
            <AlertDescription>{t('charger.simulatorPlugInHint')}</AlertDescription>
          </Alert>
        )}
        <EvPlugAnimation connectorType={connectorType} />
      </ConfirmDialog>
    </div>
  );
}

export function GuestCheckout(): React.JSX.Element {
  const { t } = useTranslation();
  const { stationId, evseId } = useParams<{ stationId: string; evseId: string }>();
  const goBack = useBackOrTo(`/charge/${stationId ?? ''}/${evseId ?? ''}`);
  const navigate = useNavigate();
  const { companyName, companyLogo, branding } = useAuthBranding();
  const [config, setConfig] = useState<ChargerConfig | null>(null);
  const priceDisplay = usePriceDisplay();
  const [reloadCount, setReloadCount] = useState(0);
  const [error, setError] = useState('');
  const { legal, query: legalVersions } = useGuestLegalState();
  // The code scanned again, or the page opened again: back to the running session.
  const own = useOwnGuestSession(stationId, evseId);

  useEffect(() => {
    if (stationId == null || evseId == null) return;

    api
      .get<ChargerConfig>(`/v1/portal/guest/charger-config/${stationId}/${evseId}`)
      .then((data) => {
        if (!data.isFree && paidCheckout(data) == null) {
          // No guest payment here: the charger page offers sign-in instead.
          void navigate(`/charge/${stationId}/${evseId}`, { replace: true });
          return;
        }
        setConfig(data);
      })
      .catch((err: unknown) => {
        setError(getErrorMessage(err, t, 'charger.notFound'));
      });
  }, [stationId, evseId, t, navigate, reloadCount]);

  if (own.sessionToken != null) {
    return <Navigate to={`/guest-session/${own.sessionToken}`} replace />;
  }

  if (error !== '') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center p-4">
        <AuthBranding companyName={companyName} companyLogo={companyLogo} />
        <ErrorCard message={error} />
        <AuthFooter companyName={companyName} branding={branding} />
      </div>
    );
  }

  if (legalVersions.isLoadingError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center p-4">
        <AuthBranding companyName={companyName} companyLogo={companyLogo} />
        <ErrorCard
          message={getErrorMessage(legalVersions.error, t, 'errors.LEGAL_ACCEPTANCE_UNAVAILABLE')}
        />
        <AuthFooter companyName={companyName} branding={branding} />
      </div>
    );
  }

  const checkout = config != null && !config.isFree ? paidCheckout(config) : null;
  if (
    own.checking ||
    config == null ||
    legalVersions.isLoading ||
    (!config.isFree && checkout == null)
  ) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <p className="text-muted-foreground">{t('guest.loadingPayment')}</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center p-4">
      <AuthBranding companyName={companyName} companyLogo={companyLogo} />
      <Card className="w-full max-w-sm">
        <CardHeader>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="icon" aria-label={t('common.back')} onClick={goBack}>
              <ArrowLeft className="h-5 w-5" />
            </Button>
            <div>
              <CardTitle>{t('guest.checkoutTitle')}</CardTitle>
              {config.unitName != null && (
                <p className="text-sm font-medium" data-testid="guest-unit-name">
                  {config.unitName}
                </p>
              )}
              <CardDescription>{t('guest.stationPort', { stationId, evseId })}</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {own.notice}
          {config.pricing != null && priceDisplay != null && (
            // The page before showed all of it.
            <PricingDisplay pricing={config.pricing} priceDisplay={priceDisplay} summary />
          )}
          {config.isFree ? (
            <FreeStartForm
              stationId={stationId ?? ''}
              evseId={evseId ?? ''}
              isSimulator={config.isSimulator === true}
              connectorType={config.connectorType ?? null}
              legal={legal}
            />
          ) : checkout != null ? (
            <CheckoutForm
              stationId={stationId ?? ''}
              evseId={evseId ?? ''}
              checkout={checkout}
              isSimulator={config.isSimulator === true}
              connectorType={config.connectorType ?? null}
              onSetupChanged={() => {
                setReloadCount((count) => count + 1);
              }}
              legal={legal}
            />
          ) : null}
        </CardContent>
      </Card>
      <AuthFooter companyName={companyName} branding={branding} />
    </div>
  );
}
