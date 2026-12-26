// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { PasswordInput } from '@/components/ui/password-input';
import { CardContent } from '@/components/ui/card';
import { AuthCardHeader } from '@/components/ui/auth-card-header';
import { AuthLayout } from '@/components/AuthLayout';
import { api, ApiError } from '@/lib/api';
import { passwordRulesMessage } from '@/lib/password-rules';
import { usePasswordPolicy, useWeakPasswordReply } from '@/hooks/use-password-policy';
import { PasswordRequirements } from '@/components/PasswordRequirements';
import { rateLimitedMessage } from '@/lib/error-message';
import type { PasswordRule } from '@evtivity/lib/password-policy';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { FieldError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

/** What to do with a used or expired link: ask for a new one, or for a new invitation. */
function LinkExpiredHelp(): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <p className="text-sm text-muted-foreground">
      <Link to="/forgot-password" className="font-medium text-link hover:underline">
        {t('auth.requestNewResetLink')}
      </Link>{' '}
      {t('auth.contactAdminForInvite')}
    </p>
  );
}

export function ResetPassword(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const passwordPolicy = usePasswordPolicy();
  const weakPasswordReply = useWeakPasswordReply();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  // The rules a WEAK_PASSWORD reply named. Translated at render, cleared on edit.
  const [serverMissing, setServerMissing] = useState<PasswordRule[] | null>(null);

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    const rulesError = passwordRulesMessage(
      password,
      passwordPolicy,
      t,
      i18n.language,
      serverMissing,
    );
    if (rulesError != null) errors.password = rulesError;
    if (confirmPassword !== password) errors.confirmPassword = t('auth.passwordsMustMatch');
    return errors;
  }

  const validationErrors = getValidationErrors();
  const hasErrors = Object.keys(validationErrors).length > 0;

  async function handleSubmit(e: React.SyntheticEvent): Promise<void> {
    e.preventDefault();
    setHasSubmitted(true);
    if (hasErrors) return;
    setError(null);
    setLoading(true);
    try {
      await api.post('/v1/auth/reset-password', { token, password });
      setSuccess(true);
    } catch (err) {
      const limited = rateLimitedMessage(err, t);
      if (limited != null) {
        setError(limited);
      } else if (err instanceof ApiError) {
        const body = err.body as { code?: string } | null;
        if (body?.code === 'INVALID_TOKEN') {
          setError(t('auth.invalidResetLink'));
        } else if (body?.code === 'WEAK_PASSWORD') {
          setServerMissing(weakPasswordReply(err) ?? []);
        } else {
          setError(t('errors.unknown'));
        }
      } else {
        setError(t('errors.unknown'));
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthLayout>
      <AuthCardHeader
        title={t('auth.resetPasswordTitle')}
        subtitle={!success && token != null ? t('auth.resetPasswordSubtitle') : null}
      />
      <CardContent>
        {token == null ? (
          <div className="space-y-4">
            <FieldError>{t('auth.invalidResetLink')}</FieldError>
            <LinkExpiredHelp />
          </div>
        ) : success ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('auth.passwordResetSuccess')}</p>
            <Link
              to="/login"
              className="block text-center text-sm font-medium text-link hover:underline"
            >
              {t('auth.backToLogin')}
            </Link>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              void handleSubmit(e);
            }}
            noValidate
            className="space-y-4"
          >
            <FormField id="password" label={t('auth.newPassword')} as="custom">
              <PasswordInput
                id="password"
                value={password}
                aria-invalid={hasSubmitted && validationErrors.password ? true : undefined}
                aria-describedby={
                  hasSubmitted && validationErrors.password
                    ? 'password-error password-requirements'
                    : 'password-requirements'
                }
                onChange={(e) => {
                  setPassword(e.target.value);
                  setServerMissing(null);
                }}
                invalid={hasSubmitted && validationErrors.password != null}
              />
              {hasSubmitted && validationErrors.password && (
                <FieldError id="password-error">{validationErrors.password}</FieldError>
              )}
              <PasswordRequirements
                policy={passwordPolicy}
                serverMissing={serverMissing}
                id="password-requirements"
                password={password}
                showUnmet={hasSubmitted}
              />
            </FormField>
            <FormField
              id="confirmPassword"
              label={t('auth.confirmPassword')}
              error={hasSubmitted && validationErrors.confirmPassword}
            >
              <PasswordInput
                id="confirmPassword"
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                }}
              />
            </FormField>
            {error != null && (
              <div className="space-y-2">
                <FieldError>{error}</FieldError>
                {error === t('auth.invalidResetLink') && <LinkExpiredHelp />}
              </div>
            )}
            <Button type="submit" className="relative w-full" disabled={loading}>
              <ButtonPendingLabel pending={loading}>{t('auth.resetPassword')}</ButtonPendingLabel>
            </Button>
            <Link
              to="/login"
              className="block text-center text-sm font-medium text-link hover:underline"
            >
              {t('auth.backToLogin')}
            </Link>
          </form>
        )}
      </CardContent>
    </AuthLayout>
  );
}
