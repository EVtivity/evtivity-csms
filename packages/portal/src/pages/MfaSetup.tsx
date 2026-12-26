// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Info } from 'lucide-react';
import { CardContent } from '@/components/ui/card';
import { AuthCardHeader } from '@/components/ui/auth-card-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { AuthLayout } from '@/components/AuthLayout';
import { MfaSetupForm, type MfaSetupResponse } from '@/components/MfaSetupForm';
import { RecoveryCodesDisplay } from '@/components/account/RecoveryCodesDisplay';
import { LiveStatus } from '@/components/LiveStatus';
import { usePrefetchedOptions } from '@/hooks/use-prefetched-options';
import { passkeyUnavailableKey } from '@/lib/passkey-unavailable';
import {
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
} from '@simplewebauthn/browser';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api';
import { useAuth, type Driver } from '@/lib/auth';
import { enrollmentPost } from '@/lib/mfa-enrollment';
import {
  passkeyDefaultNameKey,
  passkeyErrorText,
  webauthnUnavailableReason,
  type PasskeyErrorText,
} from '@/lib/webauthn';
import { takeReturnPath } from '@/lib/return-path';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { SaveError } from '@/components/ui/field-error';

interface EnrollmentConfirmResponse {
  success: true;
  /** Absent for an account that still holds its recovery codes. */
  recoveryCodes?: string[];
  driver?: Driver;
}

/**
 * The MFA setup a portal sign-in requires before it issues a session (required
 * MFA for drivers). The enrollment token stays in the auth store (memory).
 * Confirming signs the driver in; the new recovery codes show once, then the
 * portal opens.
 */
export function MfaSetup(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const enrollment = useAuth((s) => s.mfaEnrollment);
  const clearMfaEnrollment = useAuth((s) => s.clearMfaEnrollment);
  const completeMfaLogin = useAuth((s) => s.completeMfaLogin);
  const [expired, setExpired] = useState(false);
  const [confirmed, setConfirmed] = useState<EnrollmentConfirmResponse | null>(null);
  const [passkeyPending, setPasskeyPending] = useState(false);
  const [passkeyMessage, setPasskeyMessage] = useState<PasskeyErrorText | null>(null);
  const passkeyEnabled = enrollment?.webauthnAvailable === true;
  // Passkeys are on but this page cannot use one: say why instead of hiding the option.
  const passkeyUnavailable = passkeyEnabled ? webauthnUnavailableReason() : null;
  const passkeyAvailable = passkeyEnabled && passkeyUnavailable == null;
  const passkeyPrompt = usePrefetchedOptions(
    () =>
      enrollmentPost<PublicKeyCredentialCreationOptionsJSON>(
        '/v1/portal/driver/webauthn/registration-options',
        enrollment?.enrollmentToken ?? '',
        {},
      ),
    passkeyAvailable && !expired && !passkeyPending,
  );

  if (enrollment == null && confirmed == null) return <Navigate to="/login" replace />;

  // A refused token (expired, used, or MFA set up elsewhere) needs a new sign-in.
  async function withToken<T>(call: (token: string) => Promise<T>): Promise<T> {
    try {
      return await call(enrollment?.enrollmentToken ?? '');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setExpired(true);
      throw err;
    }
  }

  // The passkey is the enrolled factor: registering it signs the user in.
  async function enrollPasskey(): Promise<void> {
    setPasskeyPending(true);
    setPasskeyMessage(null);
    try {
      // Prefetched options start the prompt inside the click (Safari needs that).
      const optionsJSON = passkeyPrompt.take() ?? (await withToken(() => passkeyPrompt.load()));
      const credential = await startRegistration({ optionsJSON });
      const data = await withToken((token) =>
        enrollmentPost<EnrollmentConfirmResponse>(
          '/v1/portal/driver/webauthn/registration',
          token,
          {
            credential,
            name: t(passkeyDefaultNameKey(credential)),
          },
        ),
      );
      await confirmedEnrollment(data);
    } catch (err) {
      setPasskeyMessage(passkeyErrorText(err, t));
    } finally {
      setPasskeyPending(false);
    }
  }

  async function finish(data: EnrollmentConfirmResponse): Promise<void> {
    if (data.driver != null) await completeMfaLogin(data.driver);
    clearMfaEnrollment();
    void navigate(takeReturnPath() ?? '/', { replace: true });
  }

  // An account that still holds recovery codes gets no new ones: there is nothing to show.
  async function confirmedEnrollment(data: EnrollmentConfirmResponse): Promise<void> {
    if ((data.recoveryCodes?.length ?? 0) > 0) setConfirmed(data);
    else await finish(data);
  }

  return (
    <AuthLayout width="md">
      <AuthCardHeader
        title={t('auth.mfaSetupTitle')}
        subtitle={confirmed == null ? t('auth.mfaSetupDescription') : null}
      />
      <CardContent>
        {confirmed?.recoveryCodes != null ? (
          <RecoveryCodesDisplay
            codes={confirmed.recoveryCodes}
            accountEmail={confirmed.driver?.email ?? null}
            onDone={() => {
              void finish(confirmed);
            }}
          />
        ) : expired ? (
          <div className="space-y-4">
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{t('auth.mfaSetupExpired')}</AlertDescription>
            </Alert>
            <div className="text-center">
              <Link
                to="/login"
                onClick={() => {
                  clearMfaEnrollment();
                }}
                className="text-sm text-link hover:underline"
              >
                {t('auth.backToLogin')}
              </Link>
            </div>
          </div>
        ) : enrollment != null &&
          enrollment.availableMethods.length === 0 &&
          passkeyUnavailable != null ? (
          <div className="space-y-4">
            <Alert variant="info" data-testid="passkey-unavailable">
              <Info className="h-4 w-4" />
              <AlertDescription>
                {t(passkeyUnavailableKey(passkeyUnavailable, 'setupOnly'))}
              </AlertDescription>
            </Alert>
            <div className="text-center">
              <Link
                to="/login"
                onClick={() => {
                  clearMfaEnrollment();
                }}
                className="text-sm font-medium text-link hover:underline"
              >
                {t('auth.backToLogin')}
              </Link>
            </div>
          </div>
        ) : enrollment == null ||
          (enrollment.availableMethods.length === 0 && !passkeyAvailable) ? (
          <p className="text-center text-sm text-muted-foreground">
            {t('profile.mfaNotAvailable')}
          </p>
        ) : (
          <div className="space-y-4">
            {passkeyUnavailable != null && (
              <Alert variant="info" data-testid="passkey-unavailable">
                <Info className="h-4 w-4" />
                <AlertDescription>
                  {t(passkeyUnavailableKey(passkeyUnavailable, 'setupOther'))}
                </AlertDescription>
              </Alert>
            )}
            {passkeyAvailable && (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">{t('auth.mfaSetupPasskeyHint')}</p>
                <Button
                  type="button"
                  className="relative w-full"
                  disabled={passkeyPending}
                  onClick={() => {
                    void enrollPasskey();
                  }}
                >
                  <ButtonPendingLabel pending={passkeyPending}>
                    {t('auth.mfaSetupUsePasskey')}
                  </ButtonPendingLabel>
                </Button>
                <LiveStatus
                  message={passkeyMessage?.quiet === true ? passkeyMessage.message : null}
                />
                {passkeyMessage != null && !passkeyMessage.quiet && (
                  <SaveError>{passkeyMessage.message}</SaveError>
                )}
              </div>
            )}
            {passkeyAvailable && enrollment.availableMethods.length > 0 && (
              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <span className="w-full border-t" />
                </div>
                <div className="relative flex justify-center text-xs uppercase">
                  <span className="bg-card px-2 text-muted-foreground">{t('auth.or')}</span>
                </div>
              </div>
            )}
            {enrollment.availableMethods.length > 0 && (
              <MfaSetupForm
                availableMethods={enrollment.availableMethods}
                setup={(method) =>
                  withToken((token) =>
                    enrollmentPost<MfaSetupResponse>('/v1/portal/driver/mfa/setup', token, {
                      method,
                    }),
                  )
                }
                confirm={(body) =>
                  withToken((token) =>
                    enrollmentPost<EnrollmentConfirmResponse>(
                      '/v1/portal/driver/mfa/confirm',
                      token,
                      body,
                    ),
                  )
                }
                onConfirmed={(data) => {
                  void confirmedEnrollment(data);
                }}
              />
            )}
          </div>
        )}
      </CardContent>
    </AuthLayout>
  );
}
