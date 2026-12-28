// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState, useCallback } from 'react';
import { useSearchParams, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Mail, CheckCircle, AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CancelButton } from '@/components/cancel-button';
import { EmailField } from '@/components/EmailField';
import { FormField } from '@/components/ui/form-field';
import { PasswordInput } from '@/components/ui/password-input';
import { useToast } from '@/components/ui/toast';
import { Card, CardContent } from '@/components/ui/card';
import { AuthCardHeader } from '@/components/ui/auth-card-header';
import { Spinner } from '@/components/ui/spinner';
import { AuthLayout } from '@/components/AuthLayout';
import { useAuth } from '@/lib/auth';
import { api, ApiError, getApiErrorCode } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { StatusMessage } from '@/components/saved-message';
import { FieldError, SaveError } from '@/components/ui/field-error';

// The API allows one verification email a minute (and five a day) per driver.
const RESEND_COOLDOWN_SECONDS = 60;

function retryAfterSeconds(err: unknown): number | null {
  if (!(err instanceof ApiError)) return null;
  const body = err.body as { retryAfterSeconds?: unknown } | null;
  const value = body?.retryAfterSeconds;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.ceil(value) : null;
}

export function VerifyEmail(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');
  const driver = useAuth((s) => s.driver);
  const refreshDriver = useAuth((s) => s.refreshDriver);
  const logout = useAuth((s) => s.logout);
  const [correcting, setCorrecting] = useState(false);

  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [verifyError, setVerifyError] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendLoading, setResendLoading] = useState(false);
  const [resendSuccess, setResendSuccess] = useState(false);
  // Kept as the error, translated at render.
  const [resendError, setResendError] = useState<unknown>(null);

  // Token verification mode
  const verifyToken = useCallback(async () => {
    if (token == null) return;
    setStatus('loading');
    try {
      await api.post('/v1/portal/auth/verify-email', { token });
      setStatus('success');
      // This browser may be signed in: its driver still reads "not verified", which would
      // send the driver back to the waiting page.
      await refreshDriver();
      setTimeout(() => {
        void navigate('/', { replace: true });
      }, 2000);
    } catch (err) {
      // errors.INVALID_TOKEN names a reset link, so an invalid verification link keeps its own text.
      setVerifyError(
        getApiErrorCode(err) === 'INVALID_TOKEN'
          ? t('auth.verifyEmailFailed')
          : getErrorMessage(err, t, 'auth.verifyEmailFailed'),
      );
      setStatus('error');
    }
  }, [token, navigate, refreshDriver, t]);

  useEffect(() => {
    void verifyToken();
  }, [verifyToken]);

  // Resend cooldown timer
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setTimeout(() => {
      setResendCooldown((c) => c - 1);
    }, 1000);
    return () => {
      clearTimeout(timer);
    };
  }, [resendCooldown]);

  async function handleResend(): Promise<void> {
    setResendLoading(true);
    setResendSuccess(false);
    setResendError(null);
    try {
      await api.post('/v1/portal/auth/resend-verification', {});
      setResendSuccess(true);
      setResendCooldown(RESEND_COOLDOWN_SECONDS);
    } catch (err) {
      const code = getApiErrorCode(err);
      if (code === 'ALREADY_VERIFIED') {
        // Verified on another device: load the driver again, else Home leads back here.
        await refreshDriver();
        void navigate('/', { replace: true });
        return;
      }
      setResendError(err);
      if (code === 'VERIFICATION_RESEND_LIMITED' || code === 'RATE_LIMITED') {
        setResendCooldown(retryAfterSeconds(err) ?? RESEND_COOLDOWN_SECONDS);
      }
    } finally {
      setResendLoading(false);
    }
  }

  // If driver is already verified, redirect home
  useEffect(() => {
    if (driver?.emailVerified && token == null) {
      void navigate('/', { replace: true });
    }
  }, [driver, token, navigate]);

  // Token verification mode
  if (token != null) {
    return (
      <AuthLayout>
        <AuthCardHeader title={t('auth.verifyEmailTitle')} />
        <CardContent className="flex flex-col items-center gap-4">
          {status === 'loading' && (
            <>
              <Spinner className="h-8 w-8" />
              <p className="text-sm text-muted-foreground">{t('auth.verifyEmailChecking')}</p>
            </>
          )}
          {status === 'success' && (
            <>
              <CheckCircle className="h-8 w-8 text-success" />
              <StatusMessage tone="success">{t('auth.verifyEmailSuccess')}</StatusMessage>
            </>
          )}
          {status === 'error' && (
            <>
              <AlertCircle className="h-8 w-8 text-destructive" />
              <FieldError>{verifyError}</FieldError>
            </>
          )}
        </CardContent>
      </AuthLayout>
    );
  }

  // Check your email mode. Rendered inside the app Layout, whose <main> is a flex column between
  // the header and the bottom nav: flex-1 fills it, so the card centers in the visible area
  // (min-h-screen here overflowed <main> and pushed the card below the middle).
  return (
    <div
      className="flex flex-1 flex-col items-center justify-center"
      data-testid="verify-email-pending"
    >
      <Card className="w-full max-w-sm">
        <AuthCardHeader
          title={t('auth.verifyEmailTitle')}
          subtitle={t('auth.verifyEmailSubtitle', {
            email: driver?.pendingEmail ?? driver?.email ?? '',
          })}
        />
        <CardContent className="flex flex-col items-center gap-4">
          <Mail className="h-12 w-12 text-muted-foreground" />
          {resendSuccess && (
            <StatusMessage tone="success">{t('auth.resendVerificationSuccess')}</StatusMessage>
          )}
          {resendError != null && <SaveError error={resendError} />}
          <Button
            variant="outline"
            className="w-full"
            disabled={resendLoading || resendCooldown > 0}
            onClick={() => {
              void handleResend();
            }}
          >
            {resendLoading
              ? t('auth.resendingVerification')
              : resendCooldown > 0 && resendCooldown <= RESEND_COOLDOWN_SECONDS
                ? t('auth.resendVerificationCooldown', { seconds: resendCooldown })
                : t('auth.resendVerification')}
          </Button>
          {correcting ? (
            <CorrectEmailForm
              waitSeconds={resendCooldown}
              onWait={setResendCooldown}
              onDone={() => {
                setCorrecting(false);
                setResendSuccess(false);
                setResendError(null);
                setResendCooldown(RESEND_COOLDOWN_SECONDS);
              }}
              onCancel={() => {
                setCorrecting(false);
              }}
            />
          ) : (
            <Button
              variant="link"
              size="inline"
              onClick={() => {
                setCorrecting(true);
              }}
            >
              {t('auth.correctEmail')}
            </Button>
          )}
          <Button
            variant="ghost"
            className="w-full"
            onClick={() => {
              void logout().then(() => navigate('/login', { replace: true }));
            }}
          >
            {t('profile.signOut')}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

/** Another address for an account nobody verified yet; the API emails a new link there. */
function CorrectEmailForm({
  waitSeconds,
  onWait,
  onDone,
  onCancel,
}: {
  /** Seconds until the next verification email may go out, 0 when it may now. */
  waitSeconds: number;
  onWait: (seconds: number) => void;
  onDone: () => void;
  onCancel: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const refreshDriver = useAuth((s) => s.refreshDriver);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  async function save(e: React.SyntheticEvent): Promise<void> {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await api.post('/v1/portal/auth/correct-email', { email: email.trim(), password });
      await refreshDriver();
      toast({ variant: 'success', title: t('auth.correctEmailSent', { email: email.trim() }) });
      onDone();
    } catch (err) {
      setError(err);
      const code = getApiErrorCode(err);
      if (code === 'VERIFICATION_RESEND_LIMITED' || code === 'RATE_LIMITED') {
        onWait(retryAfterSeconds(err) ?? RESEND_COOLDOWN_SECONDS);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form noValidate className="w-full space-y-3" onSubmit={(e) => void save(e)}>
      {error != null && <SaveError error={error} />}
      <FormField id="correct-email" label={t('auth.email')} as="custom">
        <EmailField id="correct-email" value={email} onChange={setEmail} />
      </FormField>
      <FormField id="correct-email-password" label={t('auth.password')} as="custom">
        <PasswordInput
          id="correct-email-password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
          }}
        />
      </FormField>
      <div className="flex gap-2">
        <CancelButton className="flex-1" disabled={saving} onClick={onCancel} />
        <Button
          type="submit"
          className="flex-1"
          disabled={saving || waitSeconds > 0 || email.trim() === '' || password === ''}
        >
          {waitSeconds > 0 && waitSeconds <= RESEND_COOLDOWN_SECONDS
            ? t('auth.sendLinkIn', { seconds: waitSeconds })
            : t('auth.sendLink')}
        </Button>
      </div>
    </form>
  );
}
