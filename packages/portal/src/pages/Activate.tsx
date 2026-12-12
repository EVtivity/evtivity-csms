// Copyright (c) 2024-2026 EVtivity. All rights reserved.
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
import { getErrorMessage } from '@/lib/error-message';
import { passwordRulesMessage } from '@/lib/password-rules';
import { usePasswordPolicy, useWeakPasswordReply } from '@/hooks/use-password-policy';
import { PasswordRequirements } from '@/components/PasswordRequirements';
import type { PasswordRule } from '@evtivity/lib/password-policy';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { StatusMessage } from '@/components/saved-message';
import { FieldError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

function isInvalidLink(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  const body = err.body as { code?: string } | null;
  return body?.code === 'INVALID_TOKEN';
}

export function Activate(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const passwordPolicy = usePasswordPolicy();
  const weakPasswordReply = useWeakPasswordReply();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [linkInvalid, setLinkInvalid] = useState(token == null || token === '');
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
      await api.post('/v1/portal/auth/activate', { token, password });
      setSuccess(true);
    } catch (err) {
      if (isInvalidLink(err)) {
        setLinkInvalid(true);
      } else if (
        err instanceof ApiError &&
        (err.body as { code?: string } | null)?.code === 'WEAK_PASSWORD'
      ) {
        setServerMissing(weakPasswordReply(err) ?? []);
      } else {
        setError(getErrorMessage(err, t));
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthLayout>
      <AuthCardHeader
        title={t('auth.activateTitle')}
        subtitle={!success && !linkInvalid ? t('auth.activateSubtitle') : null}
      />
      <CardContent>
        {linkInvalid ? (
          <div className="space-y-4">
            <FieldError>{t('auth.invalidActivateLink')}</FieldError>
            <p className="text-sm text-muted-foreground">{t('auth.activateAskOperator')}</p>
            <Link
              to="/login"
              className="block text-center text-sm font-medium text-link hover:underline"
            >
              {t('auth.backToLogin')}
            </Link>
          </div>
        ) : success ? (
          <div className="space-y-4">
            <StatusMessage tone="success">{t('auth.activateSuccess')}</StatusMessage>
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
            {error != null && <FieldError>{error}</FieldError>}
            <Button type="submit" className="relative w-full" disabled={loading}>
              <ButtonPendingLabel pending={loading}>{t('auth.activateSubmit')}</ButtonPendingLabel>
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
