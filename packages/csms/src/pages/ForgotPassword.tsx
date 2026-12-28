// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isEmailAddress } from '@evtivity/lib/email-address';
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CardContent } from '@/components/ui/card';
import { AuthCardHeader } from '@/components/ui/auth-card-header';
import { AuthLayout } from '@/components/AuthLayout';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { useRecaptchaToken } from '@/hooks/use-recaptcha-token';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { StatusMessage } from '@/components/saved-message';
import { InfoNote } from '@/components/ui/info-note';
import { FieldError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

export function ForgotPassword(): React.JSX.Element {
  const { t } = useTranslation();
  const location = useLocation();
  const redirectMessage = (location.state as { message?: string } | null)?.message ?? null;
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const { configPending: recaptchaConfigPending, getToken: getRecaptchaToken } =
    useRecaptchaToken();

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (email.trim() === '') {
      errors.email = t('validation.required');
    } else if (!isEmailAddress(email.trim())) {
      errors.email = t('validation.email');
    }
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
      const recaptchaToken = await getRecaptchaToken('login');
      await api.post('/v1/auth/forgot-password', { email, recaptchaToken });
      setSent(true);
    } catch (err) {
      setError(getErrorMessage(err, t));
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthLayout>
      <AuthCardHeader
        title={t('auth.forgotPasswordTitle')}
        subtitle={t('auth.forgotPasswordSubtitle')}
      >
        {redirectMessage != null && <InfoNote tone="warning">{redirectMessage}</InfoNote>}
        {sent && <StatusMessage tone="success">{t('auth.resetLinkSent')}</StatusMessage>}
        {error != null && <FieldError>{error}</FieldError>}
      </AuthCardHeader>
      <CardContent>
        <form
          onSubmit={(e) => {
            void handleSubmit(e);
          }}
          noValidate
          className="space-y-4"
        >
          <FormField
            id="email"
            label={t('auth.emailLabel')}
            error={hasSubmitted && validationErrors.email}
          >
            <Input
              id="email"
              type="email"
              autoComplete="off"
              value={email}
              disabled={sent}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
            />
          </FormField>
          <Button
            type="submit"
            className="relative w-full"
            disabled={recaptchaConfigPending || loading || sent}
          >
            <ButtonPendingLabel pending={recaptchaConfigPending || loading}>
              {t('auth.sendResetLink')}
            </ButtonPendingLabel>
          </Button>
          <Link
            to="/login"
            className="block text-center text-sm font-medium text-link hover:underline"
          >
            {t('auth.backToLogin')}
          </Link>
        </form>
      </CardContent>
    </AuthLayout>
  );
}
