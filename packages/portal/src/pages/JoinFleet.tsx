// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { toUiLanguage } from '@evtivity/lib/languages';
import type { PasswordRule } from '@evtivity/lib/password-policy';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { CardContent, CardHeader } from '@/components/ui/card';
import { CreateButton } from '@/components/create-button';
import { AuthLayout } from '@/components/AuthLayout';
import { PasswordRequirements } from '@/components/PasswordRequirements';
import { FleetInvitationSummary } from '@/components/fleet/FleetInvitationSummary';
import { LoadingState } from '@/components/ui/content-state';
import { api, ApiError } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { passwordRulesMessage } from '@/lib/password-rules';
import { usePasswordPolicy, useWeakPasswordReply } from '@/hooks/use-password-policy';
import type { FleetInvitationView } from '@/lib/fleet-invitations';

interface TokenInvitation extends FleetInvitationView {
  email: string;
  accountExists: boolean;
}

const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

function errorCode(err: unknown): string | undefined {
  return err instanceof ApiError ? (err.body as { code?: string } | null)?.code : undefined;
}

/** The page of an emailed fleet invitation: register and join the fleet in one step. */
export function JoinFleet(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const passwordPolicy = usePasswordPolicy();
  const weakPasswordReply = useWeakPasswordReply();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('invitation') ?? '';
  const tokenValid = TOKEN_PATTERN.test(token);

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [accountExists, setAccountExists] = useState(false);
  const [linkInvalid, setLinkInvalid] = useState(!tokenValid);
  const [serverMissing, setServerMissing] = useState<PasswordRule[] | null>(null);

  const invitation = useQuery({
    queryKey: ['fleet-invitation-by-token', token],
    queryFn: () => api.post<TokenInvitation>('/v1/portal/auth/fleet-invitation', { token }),
    enabled: tokenValid,
    retry: false,
  });

  const errors: Record<string, string> = {};
  if (firstName.trim() === '') errors.firstName = t('fleetInvitations.firstNameRequired');
  if (lastName.trim() === '') errors.lastName = t('fleetInvitations.lastNameRequired');
  const rulesError = passwordRulesMessage(
    password,
    passwordPolicy,
    t,
    i18n.language,
    serverMissing,
  );
  if (rulesError != null) errors.password = rulesError;
  if (confirmPassword !== password) errors.confirmPassword = t('auth.passwordsMustMatch');
  const hasErrors = Object.keys(errors).length > 0;

  async function handleSubmit(e: React.SyntheticEvent): Promise<void> {
    e.preventDefault();
    setHasSubmitted(true);
    if (hasErrors) return;
    setError(null);
    setLoading(true);
    try {
      await api.post('/v1/portal/auth/register-invitation', {
        token,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        password,
        language: toUiLanguage(i18n.language),
      });
      setSuccess(true);
    } catch (err) {
      const code = errorCode(err);
      if (code === 'INVALID_TOKEN') setLinkInvalid(true);
      else if (code === 'FLEET_INVITATION_ACCOUNT_EXISTS') setAccountExists(true);
      else if (code === 'WEAK_PASSWORD') setServerMissing(weakPasswordReply(err) ?? []);
      else setError(getErrorMessage(err, t));
    } finally {
      setLoading(false);
    }
  }

  const invalid = linkInvalid || errorCode(invitation.error) === 'INVALID_TOKEN';
  const view = invitation.data;
  const signInInstead = accountExists || view?.accountExists === true;

  const backToLogin = (
    <Link to="/login" className="block text-center text-sm font-medium text-link hover:underline">
      {t('auth.backToLogin')}
    </Link>
  );

  function body(): React.JSX.Element {
    if (invalid) {
      return (
        <div className="space-y-4">
          <p className="text-sm text-destructive">{t('fleetInvitations.invalidLink')}</p>
          <p className="text-sm text-muted-foreground">{t('fleetInvitations.askAgain')}</p>
          {backToLogin}
        </div>
      );
    }
    if (invitation.isLoading) return <LoadingState />;
    if (invitation.isError || view == null) {
      return (
        <div className="space-y-4">
          <p className="text-sm text-destructive">
            {getErrorMessage(invitation.error, t, 'fleetInvitations.loadFailed')}
          </p>
          {backToLogin}
        </div>
      );
    }
    if (success) {
      return (
        <div className="space-y-4">
          <p className="text-sm text-success">
            {t('fleetInvitations.registered', { fleet: view.fleetName })}
          </p>
          {backToLogin}
        </div>
      );
    }
    if (signInInstead) {
      return (
        <div className="space-y-4">
          <FleetInvitationSummary invitation={view} />
          <p className="text-sm">{t('fleetInvitations.signInToAccept', { email: view.email })}</p>
          <Button
            className="w-full"
            onClick={() => {
              void navigate('/login');
            }}
          >
            {t('auth.signIn')}
          </Button>
        </div>
      );
    }
    return (
      <form
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        noValidate
        className="space-y-4"
      >
        <FleetInvitationSummary invitation={view} />
        <div className="space-y-2">
          <label htmlFor="join-email" className="block text-sm font-medium leading-6">
            {t('auth.email')}
          </label>
          <Input id="join-email" value={view.email} readOnly disabled />
        </div>
        <div className="grid grid-cols-2 items-start gap-3">
          <div className="space-y-2">
            <label htmlFor="join-first-name" className="block text-sm font-medium leading-6">
              {t('auth.firstName')}
            </label>
            <Input
              id="join-first-name"
              value={firstName}
              maxLength={100}
              autoComplete="given-name"
              onChange={(e) => {
                setFirstName(e.target.value);
              }}
              className={hasSubmitted && errors.firstName ? 'border-destructive' : ''}
            />
            {hasSubmitted && errors.firstName && (
              <p className="text-sm text-destructive">{errors.firstName}</p>
            )}
          </div>
          <div className="space-y-2">
            <label htmlFor="join-last-name" className="block text-sm font-medium leading-6">
              {t('auth.lastName')}
            </label>
            <Input
              id="join-last-name"
              value={lastName}
              maxLength={100}
              autoComplete="family-name"
              onChange={(e) => {
                setLastName(e.target.value);
              }}
              className={hasSubmitted && errors.lastName ? 'border-destructive' : ''}
            />
            {hasSubmitted && errors.lastName && (
              <p className="text-sm text-destructive">{errors.lastName}</p>
            )}
          </div>
        </div>
        <div className="space-y-2">
          <label htmlFor="join-password" className="block text-sm font-medium leading-6">
            {t('auth.password')}
          </label>
          <PasswordInput
            id="join-password"
            value={password}
            autoComplete="new-password"
            aria-describedby="join-password-requirements"
            onChange={(e) => {
              setPassword(e.target.value);
              setServerMissing(null);
            }}
            className={hasSubmitted && errors.password ? 'border-destructive' : ''}
          />
          {hasSubmitted && errors.password && (
            <p className="text-sm text-destructive">{errors.password}</p>
          )}
          <PasswordRequirements
            policy={passwordPolicy}
            serverMissing={serverMissing}
            id="join-password-requirements"
            password={password}
            showUnmet={hasSubmitted}
          />
        </div>
        <div className="space-y-2">
          <label htmlFor="join-confirm-password" className="block text-sm font-medium leading-6">
            {t('auth.confirmPassword')}
          </label>
          <PasswordInput
            id="join-confirm-password"
            value={confirmPassword}
            autoComplete="new-password"
            onChange={(e) => {
              setConfirmPassword(e.target.value);
            }}
            className={hasSubmitted && errors.confirmPassword ? 'border-destructive' : ''}
          />
          {hasSubmitted && errors.confirmPassword && (
            <p className="text-sm text-destructive">{errors.confirmPassword}</p>
          )}
        </div>
        {error != null && <p className="text-sm text-destructive">{error}</p>}
        <CreateButton
          type="submit"
          label={t('fleetInvitations.createAndJoin')}
          fullWidth
          pending={loading}
        />
        {backToLogin}
      </form>
    );
  }

  return (
    <AuthLayout>
      <CardHeader className="text-center">
        <h2 className="text-2xl font-semibold">{t('fleetInvitations.joinTitle')}</h2>
      </CardHeader>
      <CardContent>{body()}</CardContent>
    </AuthLayout>
  );
}
