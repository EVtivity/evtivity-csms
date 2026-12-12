// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { PasswordInput } from '@/components/ui/password-input';
import { api, getApiErrorCode } from '@/lib/api';
import { passwordRulesMessage } from '@/lib/password-rules';
import { usePasswordPolicy, useWeakPasswordReply } from '@/hooks/use-password-policy';
import { PasswordRequirements } from '@/components/PasswordRequirements';
import type { PasswordRule } from '@evtivity/lib/password-policy';
import { StatusMessage } from '@/components/saved-message';
import { FieldError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

export function ProfilePassword(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const passwordPolicy = usePasswordPolicy();
  const weakPasswordReply = useWeakPasswordReply();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState(false);
  const [hasSubmittedPassword, setHasSubmittedPassword] = useState(false);
  // The rules a WEAK_PASSWORD reply named. Translated at render, cleared on edit.
  const [serverMissing, setServerMissing] = useState<PasswordRule[] | null>(null);

  const changePasswordMutation = useMutation({
    mutationFn: (body: { currentPassword: string; newPassword: string }) =>
      api.post('/v1/users/me/change-password', body),
    onSuccess: () => {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordError('');
      setHasSubmittedPassword(false);
      setPasswordSuccess(true);
      setTimeout(() => {
        setPasswordSuccess(false);
      }, 3000);
    },
    onError: (err: unknown) => {
      if (getApiErrorCode(err) === 'WEAK_PASSWORD') {
        setServerMissing(weakPasswordReply(err) ?? []);
      } else if (err != null && typeof err === 'object' && 'body' in err) {
        const body = (err as { body: { error?: string } }).body;
        setPasswordError(body.error ?? t('profile.passwordChangeFailed'));
      } else {
        setPasswordError(t('profile.passwordChangeFailed'));
      }
    },
  });

  function getPasswordValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (currentPassword.trim() === '') {
      errors.currentPassword = t('validation.required');
    }
    if (newPassword.trim() === '') {
      errors.newPassword = t('validation.required');
    } else {
      const rulesError = passwordRulesMessage(
        newPassword,
        passwordPolicy,
        t,
        i18n.language,
        serverMissing,
      );
      if (rulesError != null) errors.newPassword = rulesError;
    }
    if (confirmPassword.trim() === '') {
      errors.confirmPassword = t('validation.required');
    } else if (newPassword !== confirmPassword) {
      errors.confirmPassword = t('validation.passwordMismatch');
    }
    return errors;
  }

  const passwordValidationErrors = getPasswordValidationErrors();

  function handleChangePassword(e: React.SyntheticEvent): void {
    e.preventDefault();
    setPasswordError('');
    setPasswordSuccess(false);
    setHasSubmittedPassword(true);
    if (Object.keys(passwordValidationErrors).length > 0) return;

    changePasswordMutation.mutate({ currentPassword, newPassword });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('profile.changePassword')}</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleChangePassword} noValidate className="space-y-4 max-w-md">
          {passwordError !== '' && <FieldError>{passwordError}</FieldError>}
          {passwordSuccess && (
            <StatusMessage tone="success">{t('profile.passwordChanged')}</StatusMessage>
          )}
          <FormField
            id="current-password"
            label={t('profile.currentPassword')}
            error={hasSubmittedPassword && passwordValidationErrors.currentPassword}
          >
            <PasswordInput
              id="current-password"
              value={currentPassword}
              onChange={(e) => {
                setCurrentPassword(e.target.value);
              }}
              autoComplete="current-password"
            />
          </FormField>
          <FormField id="new-password" label={t('profile.newPassword')} as="custom">
            <PasswordInput
              id="new-password"
              value={newPassword}
              aria-invalid={
                hasSubmittedPassword && passwordValidationErrors.newPassword ? true : undefined
              }
              aria-describedby={
                hasSubmittedPassword && passwordValidationErrors.newPassword
                  ? 'new-password-error new-password-requirements'
                  : 'new-password-requirements'
              }
              onChange={(e) => {
                setNewPassword(e.target.value);
                setServerMissing(null);
              }}
              autoComplete="new-password"
              invalid={hasSubmittedPassword && passwordValidationErrors.newPassword != null}
            />
            {hasSubmittedPassword && passwordValidationErrors.newPassword && (
              <FieldError id="new-password-error">
                {passwordValidationErrors.newPassword}
              </FieldError>
            )}
            <PasswordRequirements
              policy={passwordPolicy}
              serverMissing={serverMissing}
              id="new-password-requirements"
              password={newPassword}
              showUnmet={hasSubmittedPassword}
            />
          </FormField>
          <FormField
            id="confirm-password"
            label={t('profile.confirmPassword')}
            error={hasSubmittedPassword && passwordValidationErrors.confirmPassword}
          >
            <PasswordInput
              id="confirm-password"
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
              }}
              autoComplete="new-password"
            />
          </FormField>
          <Button type="submit" disabled={changePasswordMutation.isPending}>
            {t('profile.changePassword')}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
