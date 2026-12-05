// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { toUiLanguage } from '@evtivity/lib/languages';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { CardContent, CardHeader } from '@/components/ui/card';
import { AuthLayout } from '@/components/AuthLayout';
import { useAuth } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { getApiErrorCode, getApiErrorFieldDetails } from '@/lib/api';
import { useRecaptchaToken } from '@/hooks/use-recaptcha-token';
import { usePhoneInput } from '@/hooks/use-phone-input';
import { useRegistrationStatus } from '@/hooks/use-registration-enabled';
import { ErrorState, LoadingState } from '@/components/ui/content-state';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { passwordRulesMessage } from '@/lib/password-rules';
import { usePasswordPolicy, useWeakPasswordReply } from '@/hooks/use-password-policy';
import { PasswordRequirements } from '@/components/PasswordRequirements';
import type { PasswordRule } from '@evtivity/lib/password-policy';
import { AvatarField, type GeneratedAvatarChoice } from '@/components/account/AvatarEditor';
import { LegalConsentCheckboxes } from '@/components/legal/LegalConsentCheckboxes';
import { legalAcceptancesFor, useCurrentLegalVersions } from '@/lib/legal';

const NAME_MAX_LENGTH = 100;
const EMAIL_MAX_LENGTH = 255;

/**
 * The field errors of a VALIDATION_ERROR reply that names a register field
 * (`details.phone`, or the field of a schema refusal), in the portal's words,
 * so a refusal shows under its field instead of the bare generic text.
 */
function registerFieldErrors(err: unknown, t: TFunction): Record<string, string> {
  const details = getApiErrorFieldDetails(err);
  const errors: Record<string, string> = {};
  if (details['phone'] != null) errors['phone'] = t('validation.phone');
  if (details['email'] != null) errors['email'] = t('validation.email');
  for (const name of ['firstName', 'lastName']) {
    if (details[name] != null) errors[name] = t('validation.maxLength', { max: NAME_MAX_LENGTH });
  }
  return errors;
}

export function Register(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const passwordPolicy = usePasswordPolicy();
  const weakPasswordReply = useWeakPasswordReply();
  const navigate = useNavigate();
  const register = useAuth((s) => s.register);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const phone = usePhoneInput('');
  // A generated avatar chosen here is stored with the new account; a photo needs a sign-in.
  const [avatar, setAvatar] = useState<GeneratedAvatarChoice | null>(null);
  const [error, setError] = useState('');
  // Fields the API refused (VALIDATION_ERROR details), shown under each field until an edit.
  const [serverFieldErrors, setServerFieldErrors] = useState<Record<string, string>>({});
  const clearServerError = (field: string): void => {
    setServerFieldErrors((prev) => {
      if (prev[field] == null) return prev;
      return Object.fromEntries(Object.entries(prev).filter(([key]) => key !== field));
    });
  };
  const [loading, setLoading] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  // The rules a WEAK_PASSWORD reply named. Translated at render, cleared on edit.
  const [serverMissing, setServerMissing] = useState<PasswordRule[] | null>(null);
  // Set once the API accepted the request: the page then asks to check the inbox.
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);

  const { configPending: recaptchaConfigPending, getToken: getRecaptchaToken } =
    useRecaptchaToken();
  const registration = useRegistrationStatus();
  // The documents a new account must accept or acknowledge, each with its own unchecked box.
  // Ticks are held by version id, so a newer version shows unchecked (LA-L4).
  const { query: legalVersions, owed: owedLegal } = useCurrentLegalVersions();
  const [legalChecked, setLegalChecked] = useState<ReadonlySet<string>>(new Set());

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = { ...serverFieldErrors };
    if (firstName.trim() === '') errors['firstName'] = t('validation.required');
    else if (firstName.length > NAME_MAX_LENGTH) {
      errors['firstName'] = t('validation.maxLength', { max: NAME_MAX_LENGTH });
    }
    if (lastName.trim() === '') errors['lastName'] = t('validation.required');
    else if (lastName.length > NAME_MAX_LENGTH) {
      errors['lastName'] = t('validation.maxLength', { max: NAME_MAX_LENGTH });
    }
    if (email.trim() === '') errors['email'] = t('validation.required');
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors['email'] = t('validation.email');
    else if (email.length > EMAIL_MAX_LENGTH) {
      errors['email'] = t('validation.maxLength', { max: EMAIL_MAX_LENGTH });
    }
    // The API's rule (a valid number, sent in E.164), with the company country for a national number.
    if (phone.invalid) errors['phone'] = t('validation.phone');
    if (password === '') errors['password'] = t('validation.required');
    else {
      const rulesError = passwordRulesMessage(
        password,
        passwordPolicy,
        t,
        i18n.language,
        serverMissing,
      );
      if (rulesError != null) errors['password'] = rulesError;
    }
    for (const doc of owedLegal) {
      if (!legalChecked.has(doc.versionId)) errors[`legal-${doc.key}`] = t('validation.required');
    }
    return errors;
  }

  const validationErrors = getValidationErrors();
  const hasErrors = Object.keys(validationErrors).length > 0;

  // eslint-disable-next-line @typescript-eslint/no-deprecated
  async function handleSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setHasSubmitted(true);
    if (hasErrors) return;
    setError('');
    setLoading(true);
    try {
      const recaptchaToken = await getRecaptchaToken('register');
      await register({
        firstName,
        lastName,
        email,
        password,
        ...(phone.toSend !== '' ? { phone: phone.toSend } : {}),
        // The new account keeps the language the visitor uses in the portal.
        language: toUiLanguage(i18n.language),
        ...(avatar != null ? { avatar } : {}),
        ...(recaptchaToken != null ? { recaptchaToken } : {}),
        legalAcceptances: legalAcceptancesFor(owedLegal),
      });
      setSubmittedEmail(email);
    } catch (err: unknown) {
      const code = getApiErrorCode(err);
      const fieldErrors = code === 'VALIDATION_ERROR' ? registerFieldErrors(err, t) : {};
      if (Object.keys(fieldErrors).length > 0) setServerFieldErrors(fieldErrors);
      else if (code === 'WEAK_PASSWORD') setServerMissing(weakPasswordReply(err) ?? []);
      else if (code === 'LEGAL_ACCEPTANCE_REQUIRED' || code === 'LEGAL_DOCUMENT_VERSION_STALE') {
        // A version was published while the form was open (400 before the insert, 409 when
        // the publish won the race, LA-L6): show the new documents unchecked.
        setLegalChecked(new Set());
        void legalVersions.refetch();
        setError(getErrorMessage(err, t, 'auth.registrationFailed'));
      } else setError(getErrorMessage(err, t, 'auth.registrationFailed'));
    } finally {
      setLoading(false);
    }
  }

  if (submittedEmail != null) {
    return (
      <AuthLayout>
        <CardHeader className="text-center">
          <h2 className="text-2xl font-semibold">{t('auth.registerCheckEmailTitle')}</h2>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {t('auth.registerCheckEmail', { email: submittedEmail })}
          </p>
          <Button
            type="button"
            className="w-full"
            onClick={() => {
              void navigate('/login');
            }}
          >
            {t('auth.backToLogin')}
          </Button>
        </CardContent>
      </AuthLayout>
    );
  }

  // A closed portal sends a direct visit back to sign-in instead of a form the API refuses.
  // Checked after the confirmation above, so a driver who already registered keeps it.
  if (registration.state === 'closed') {
    return <Navigate to="/login" replace />;
  }

  // The form shows only once the features confirm registration is open, as the sign-in link,
  // and the legal documents to accept are known.
  if (registration.state !== 'open' || legalVersions.isLoading || legalVersions.isError) {
    return (
      <AuthLayout>
        <CardHeader className="text-center">
          <h2 className="text-2xl font-semibold">{t('auth.createAccount')}</h2>
        </CardHeader>
        <CardContent className="space-y-4">
          {registration.state === 'loading' || legalVersions.isLoading ? (
            <LoadingState />
          ) : (
            <ErrorState
              onRetry={() => {
                registration.retry();
                void legalVersions.refetch();
              }}
            />
          )}
          <p className="text-center text-sm text-muted-foreground">
            <Link to="/login" className="text-link hover:underline">
              {t('auth.backToLogin')}
            </Link>
          </p>
        </CardContent>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <CardHeader className="text-center">
        <h2 className="text-2xl font-semibold">{t('auth.createAccount')}</h2>
      </CardHeader>
      <CardContent>
        <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
          {error !== '' && <p className="text-sm text-destructive">{error}</p>}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
            <div className="space-y-2">
              <label htmlFor="firstName" className="block text-sm font-medium leading-6">
                {t('auth.firstName')}
              </label>
              <Input
                id="firstName"
                autoComplete="off"
                value={firstName}
                onChange={(e) => {
                  setFirstName(e.target.value);
                  clearServerError('firstName');
                }}
                className={
                  hasSubmitted && validationErrors['firstName'] ? 'border-destructive' : ''
                }
              />
              {hasSubmitted && validationErrors['firstName'] && (
                <p className="text-xs text-destructive">{validationErrors['firstName']}</p>
              )}
            </div>
            <div className="space-y-2">
              <label htmlFor="lastName" className="block text-sm font-medium leading-6">
                {t('auth.lastName')}
              </label>
              <Input
                id="lastName"
                autoComplete="off"
                value={lastName}
                onChange={(e) => {
                  setLastName(e.target.value);
                  clearServerError('lastName');
                }}
                className={hasSubmitted && validationErrors['lastName'] ? 'border-destructive' : ''}
              />
              {hasSubmitted && validationErrors['lastName'] && (
                <p className="text-xs text-destructive">{validationErrors['lastName']}</p>
              )}
            </div>
          </div>
          <div className="space-y-2">
            <label htmlFor="email" className="block text-sm font-medium leading-6">
              {t('auth.email')}
            </label>
            <Input
              id="email"
              type="email"
              autoComplete="off"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                clearServerError('email');
              }}
              className={hasSubmitted && validationErrors['email'] ? 'border-destructive' : ''}
            />
            {hasSubmitted && validationErrors['email'] && (
              <p className="text-xs text-destructive">{validationErrors['email']}</p>
            )}
          </div>
          <div className="space-y-2">
            <label htmlFor="phone" className="block text-sm font-medium leading-6">
              {t('auth.phoneOptional')}
            </label>
            <Input
              id="phone"
              type="tel"
              autoComplete="off"
              value={phone.value}
              aria-invalid={hasSubmitted && validationErrors['phone'] ? true : undefined}
              className={hasSubmitted && validationErrors['phone'] ? 'border-destructive' : ''}
              onChange={(e) => {
                phone.onChange(e.target.value);
                clearServerError('phone');
              }}
              onBlur={phone.onBlur}
            />
            {hasSubmitted && validationErrors['phone'] && (
              <p className="text-xs text-destructive">{validationErrors['phone']}</p>
            )}
          </div>
          <div className="space-y-2">
            <label htmlFor="password" className="block text-sm font-medium leading-6">
              {t('auth.password')}
            </label>
            <PasswordInput
              id="password"
              autoComplete="off"
              value={password}
              aria-invalid={hasSubmitted && validationErrors['password'] ? true : undefined}
              aria-describedby={
                hasSubmitted && validationErrors['password']
                  ? 'password-error password-requirements'
                  : 'password-requirements'
              }
              onChange={(e) => {
                setPassword(e.target.value);
                setServerMissing(null);
              }}
              className={hasSubmitted && validationErrors['password'] ? 'border-destructive' : ''}
            />
            {hasSubmitted && validationErrors['password'] && (
              <p id="password-error" className="text-xs text-destructive">
                {validationErrors['password']}
              </p>
            )}
            <PasswordRequirements
              policy={passwordPolicy}
              serverMissing={serverMissing}
              id="password-requirements"
              password={password}
              showUnmet={hasSubmitted}
            />
          </div>
          <AvatarField
            avatar={avatar == null ? null : { kind: 'generated', updatedAt: null, ...avatar }}
            firstName={firstName}
            lastName={lastName}
            mode="deferred"
            onChoose={setAvatar}
          />
          <LegalConsentCheckboxes
            owed={owedLegal}
            checked={legalChecked}
            showErrors={hasSubmitted}
            onChange={(versionId, value) => {
              const next = new Set(legalChecked);
              if (value) next.add(versionId);
              else next.delete(versionId);
              setLegalChecked(next);
            }}
          />
          <Button
            type="submit"
            className="relative w-full"
            size="lg"
            disabled={recaptchaConfigPending || loading}
          >
            <ButtonPendingLabel pending={recaptchaConfigPending}>
              {loading ? t('auth.creatingAccount') : t('auth.createAccount')}
            </ButtonPendingLabel>
          </Button>
        </form>
        <p className="mt-4 text-center text-sm text-muted-foreground">
          {t('auth.haveAccount')}{' '}
          <Link to="/login" className="text-link hover:underline">
            {t('auth.signIn')}
          </Link>
        </p>
      </CardContent>
    </AuthLayout>
  );
}
