// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  startAuthentication,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { Info } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CardContent } from '@/components/ui/card';
import { AuthCardHeader } from '@/components/ui/auth-card-header';
import { useToast } from '@/components/ui/toast';
import { AuthLayout } from '@/components/AuthLayout';
import { LiveStatus } from '@/components/LiveStatus';
import { usePrefetchedOptions } from '@/hooks/use-prefetched-options';
import { useAuth } from '@/lib/auth';
import { api, getApiErrorCode } from '@/lib/api';
import { rateLimitedMessage } from '@/lib/error-message';
import {
  normalizeRecoveryCode,
  offersPasskey,
  offersPrimaryMethod,
  offersRecoveryCode,
  RECOVERY_CODE_LENGTH,
} from '@/lib/mfa-pending';
import {
  isMfaEnrollmentReply,
  mfaEnrollmentFromReply,
  type MfaEnrollmentReply,
} from '@/lib/mfa-enrollment';
import { passkeyErrorText, webauthnUnavailableReason } from '@/lib/webauthn';
import { passkeyUnavailableKey, signInPasskeyContext } from '@/lib/passkey-unavailable';
import type { Theme } from '@/lib/theme';
import type { PriceDisplay } from '@evtivity/lib/price-display';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { FormField } from '@/components/ui/form-field';
import { FieldError, SaveError } from '@/components/ui/field-error';

interface PortalMfaVerifyResponse {
  driver: {
    id: string;
    firstName: string;
    lastName: string;
    email: string | null;
    phone: string | null;
    language: string;
    timezone: string;
    themePreference: Theme;
    distanceUnit: 'miles' | 'km';
    priceDisplay: PriceDisplay | null;
    isActive: boolean;
    emailVerified: boolean;
    createdAt: string;
  };
  recoveryCodesRemaining?: number;
}

/** At or below this count the sign-in warns that recovery codes run out. */
const FEW_RECOVERY_CODES = 2;

type ChallengeMode = 'code' | 'recovery' | 'passkey';

export function MfaChallenge(): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const mfaPending = useAuth((s) => s.mfaPending);
  const completeMfaLogin = useAuth((s) => s.completeMfaLogin);
  const clearMfaPending = useAuth((s) => s.clearMfaPending);
  const setMfaEnrollment = useAuth((s) => s.setMfaEnrollment);

  const recoveryOffered = mfaPending != null && offersRecoveryCode(mfaPending);
  const primaryOffered = mfaPending == null || offersPrimaryMethod(mfaPending);
  // A passkey needs a secure page and a browser with WebAuthn. When the account has one and
  // this page cannot use it, the challenge says why instead of hiding it.
  const passkeyAccepted = mfaPending != null && offersPasskey(mfaPending);
  const passkeyUnavailable = passkeyAccepted ? webauthnUnavailableReason() : null;
  const passkeyOffered = passkeyAccepted && passkeyUnavailable == null;
  const unavailableKey =
    passkeyUnavailable == null
      ? null
      : passkeyUnavailableKey(
          passkeyUnavailable,
          signInPasskeyContext(primaryOffered, recoveryOffered),
        );
  // A passkey-only account on such a page: no input here can succeed.
  const noFactorHere = passkeyUnavailable != null && !primaryOffered && !recoveryOffered;

  const [mode, setMode] = useState<ChallengeMode>(
    primaryOffered ? 'code' : passkeyOffered ? 'passkey' : recoveryOffered ? 'recovery' : 'code',
  );
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [resending, setResending] = useState(false);
  const [challengeId, setChallengeId] = useState(mfaPending?.challengeId);
  const passkeyPrompt = usePrefetchedOptions(
    () =>
      api.post<PublicKeyCredentialRequestOptionsJSON>('/v1/portal/auth/webauthn/options', {
        mfaToken: mfaPending?.mfaToken,
      }),
    passkeyOffered && !loading,
  );

  const recovery = mode === 'recovery';
  const passkey = mode === 'passkey';
  const normalizedRecoveryCode = normalizeRecoveryCode(recoveryCode);
  // The button stays enabled: a click on an incomplete code shows why and sends nothing.
  const inputError = passkey
    ? null
    : recovery
      ? normalizedRecoveryCode.length === RECOVERY_CODE_LENGTH
        ? null
        : t('auth.recoveryCodeIncomplete')
      : /^\d{6}$/.test(code)
        ? null
        : t('profile.mfaEnterCode');
  const showInputError = hasSubmitted && inputError != null;

  async function finish(data: PortalMfaVerifyResponse | MfaEnrollmentReply): Promise<void> {
    // The factor used was switched off and was the only one: no session, set up another.
    if (isMfaEnrollmentReply(data)) {
      setMfaEnrollment(mfaEnrollmentFromReply(data));
      return;
    }
    await completeMfaLogin(data.driver);
    if (data.recoveryCodesRemaining != null) {
      const remaining = data.recoveryCodesRemaining;
      toast({
        variant: remaining <= FEW_RECOVERY_CODES ? 'warning' : 'info',
        title: t('auth.recoveryCodesLeft', { count: remaining }),
        ...(remaining <= FEW_RECOVERY_CODES ? { description: t('auth.recoveryCodesLowHint') } : {}),
      });
    }
  }

  async function verifyPasskey(): Promise<void> {
    if (mfaPending == null) return;
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      // Prefetched options start the prompt inside the click (Safari needs that).
      const optionsJSON = passkeyPrompt.take() ?? (await passkeyPrompt.load());
      const credential = await startAuthentication({ optionsJSON });
      const data = await api.post<PortalMfaVerifyResponse | MfaEnrollmentReply>(
        '/v1/portal/auth/webauthn/verify',
        {
          mfaToken: mfaPending.mfaToken,
          credential,
        },
      );
      await finish(data);
    } catch (err) {
      const text = passkeyErrorText(err, t, 'auth.passkeyFailed');
      if (text.quiet) setNotice(text.message);
      else setError(text.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleVerify(e: React.SyntheticEvent): Promise<void> {
    e.preventDefault();
    if (mfaPending == null) return;
    if (passkey) {
      await verifyPasskey();
      return;
    }
    setHasSubmitted(true);
    if (inputError != null) return;
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const data = await api.post<PortalMfaVerifyResponse | MfaEnrollmentReply>(
        '/v1/portal/auth/mfa/verify',
        recovery
          ? { mfaToken: mfaPending.mfaToken, recoveryCode: normalizedRecoveryCode }
          : { mfaToken: mfaPending.mfaToken, code, challengeId },
      );
      await finish(data);
    } catch (err) {
      setError(
        finalMessage(err) ?? (recovery ? t('auth.recoveryCodeInvalid') : t('auth.mfaInvalidCode')),
      );
    } finally {
      setLoading(false);
    }
  }

  /** What another code does not help with: too many tries, or a sign-in that took too long. */
  function finalMessage(err: unknown): string | null {
    if (getApiErrorCode(err) === 'MFA_TOKEN_EXPIRED') return t('errors.MFA_TOKEN_EXPIRED');
    return rateLimitedMessage(err, t);
  }

  async function handleResend(): Promise<void> {
    if (mfaPending == null) return;
    setNotice(null);
    setResending(true);
    try {
      const data = await api.post<{ challengeId: string }>('/v1/portal/auth/mfa/resend', {
        mfaToken: mfaPending.mfaToken,
      });
      setChallengeId(data.challengeId);
      setError(null);
      setNotice(
        mfaPending.sentTo != null
          ? t('auth.mfaCodeResentTo', { sentTo: mfaPending.sentTo })
          : t('auth.mfaCodeResent'),
      );
    } catch (err) {
      setError(finalMessage(err) ?? t('auth.mfaResendFailed'));
    } finally {
      setResending(false);
    }
  }

  function switchMode(next: ChallengeMode): void {
    setMode(next);
    setHasSubmitted(false);
    setError(null);
    setNotice(null);
  }

  const methodLabel =
    mfaPending?.mfaMethod === 'totp'
      ? t('auth.mfaMethodTotp')
      : mfaPending?.mfaMethod === 'sms'
        ? t('auth.mfaMethodSms')
        : t('auth.mfaMethodEmail');

  const canResend = mode === 'code' && mfaPending?.mfaMethod !== 'totp';

  return (
    <AuthLayout>
      <AuthCardHeader
        title={t('auth.mfaTitle')}
        subtitle={
          noFactorHere
            ? null
            : passkey
              ? t('auth.passkeySubtitle')
              : recovery
                ? t('auth.recoveryCodeSubtitle')
                : mfaPending?.sentTo != null
                  ? t('auth.mfaCodeSent', { sentTo: mfaPending.sentTo })
                  : t('auth.mfaSubtitle', { method: methodLabel })
        }
      >
        {recovery && mfaPending?.mfaMethodDisabled === true && (
          <p className="mt-2 text-sm text-muted-foreground">
            {t('auth.mfaMethodSwitchedOff', { method: methodLabel })}
          </p>
        )}
        {error != null && <SaveError className="mt-2">{error}</SaveError>}
        <LiveStatus message={notice} className="mt-2" />
      </AuthCardHeader>
      <CardContent className="space-y-4">
        {unavailableKey != null && (
          <Alert variant="info" data-testid="passkey-unavailable">
            <Info className="h-4 w-4" />
            <AlertDescription>{t(unavailableKey)}</AlertDescription>
          </Alert>
        )}
        {noFactorHere ? (
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="w-full"
            onClick={clearMfaPending}
          >
            {t('auth.backToLogin')}
          </Button>
        ) : (
          <form
            onSubmit={(e) => {
              void handleVerify(e);
            }}
            noValidate
            className="space-y-4"
          >
            {passkey ? null : recovery ? (
              <FormField
                id="mfaRecoveryCode"
                label={t('auth.recoveryCodeLabel')}
                as="custom"
                labelClassName="sr-only"
              >
                <Input
                  id="mfaRecoveryCode"
                  value={recoveryCode}
                  onChange={(e) => {
                    setRecoveryCode(e.target.value);
                  }}
                  placeholder="xxxxx-xxxxx"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoFocus
                  aria-invalid={showInputError}
                  aria-describedby={showInputError ? 'mfaInputError' : undefined}
                  className="text-center text-lg tracking-widest"
                  invalid={showInputError}
                />
                {showInputError && <FieldError id="mfaInputError">{inputError}</FieldError>}
              </FormField>
            ) : (
              <FormField
                id="mfaCode"
                label={t('auth.mfaCodeLabel')}
                as="custom"
                labelClassName="sr-only"
              >
                <Input
                  id="mfaCode"
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                  }}
                  placeholder="000000"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  aria-invalid={showInputError}
                  aria-describedby={showInputError ? 'mfaInputError' : undefined}
                  className="text-center text-2xl tracking-widest"
                  invalid={showInputError}
                />
                {showInputError && <FieldError id="mfaInputError">{inputError}</FieldError>}
              </FormField>
            )}
            <Button type="submit" size="lg" className="relative w-full" disabled={loading}>
              <ButtonPendingLabel pending={loading}>
                {passkey ? t('auth.usePasskey') : t('auth.mfaVerify')}
              </ButtonPendingLabel>
            </Button>
            <div className="flex flex-col items-center gap-2">
              {primaryOffered && mode !== 'code' && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  onClick={() => {
                    switchMode('code');
                  }}
                >
                  {t('auth.useVerificationCode')}
                </Button>
              )}
              {passkeyOffered && !passkey && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  onClick={() => {
                    switchMode('passkey');
                    // The prompt opens in this click: a second click would be one too many.
                    void verifyPasskey();
                  }}
                >
                  {t('auth.usePasskey')}
                </Button>
              )}
              {recoveryOffered && !recovery && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  onClick={() => {
                    switchMode('recovery');
                  }}
                >
                  {t('auth.useRecoveryCode')}
                </Button>
              )}
            </div>
            {canResend && (
              <div className="flex justify-center">
                <Button
                  className="relative"
                  type="button"
                  variant="link"
                  size="sm"
                  onClick={() => void handleResend()}
                  disabled={resending}
                >
                  <ButtonPendingLabel pending={resending}>{t('auth.mfaResend')}</ButtonPendingLabel>
                </Button>
              </div>
            )}
            <div className="flex justify-center">
              <Button type="button" variant="link" size="sm" onClick={clearMfaPending}>
                {t('auth.backToLogin')}
              </Button>
            </div>
          </form>
        )}
      </CardContent>
    </AuthLayout>
  );
}
