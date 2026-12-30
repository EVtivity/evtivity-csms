// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { StatusMessage } from '@/components/saved-message';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { PasswordInput } from '@/components/ui/password-input';
import { TabPanel } from '@/components/ui/tab-panel';
import { api, getApiErrorCode } from '@/lib/api';
import { explainUserRefusal, USER_NOT_CHANGEABLE } from '@/lib/user-write';
import { generateRandomPassword } from '@/lib/generate-password';
import { passwordRulesMessage } from '@/lib/password-rules';
import { usePasswordPolicy, useWeakPasswordReply } from '@/hooks/use-password-policy';
import { PasswordRequirements } from '@/components/PasswordRequirements';
import type { PasswordRule } from '@evtivity/lib/password-policy';
import {
  FactorProofField,
  proofRejection,
  type FactorProof,
  type ProofRejection,
} from '@/components/FactorProofField';
import { useMfaStatus } from '@/components/profile/mfa-status';

export interface UserSecurityTabProps {
  userId: string;
  /** The API no longer lets this person administer the user: the tab, and its error, may go away. */
  onRefused?: ((err: unknown) => void) | undefined;
}

export function UserSecurityTab({ userId, onRefused }: UserSecurityTabProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const passwordPolicy = usePasswordPolicy();
  const weakPasswordReply = useWeakPasswordReply();
  const [newPassword, setNewPassword] = useState('');
  const [hasSubmittedPassword, setHasSubmittedPassword] = useState(false);
  // The rules a WEAK_PASSWORD reply named. Translated at render, cleared on edit.
  const [serverMissing, setServerMissing] = useState<PasswordRule[] | null>(null);
  // Resetting another account's password takes a fresh proof of the signed-in account.
  const { data: mfaStatus } = useMfaStatus();
  const proofKinds = mfaStatus?.factorProofKinds ?? [];
  const [proof, setProof] = useState<FactorProof | null>(null);
  const [proofFailure, setProofFailure] = useState<ProofRejection | null>(null);
  const [proofRound, setProofRound] = useState(0);

  const resetPasswordMutation = useMutation({
    mutationFn: (body: { password: string; proof?: FactorProof }) => {
      const path = `/v1/users/${userId}/reset-password`;
      return api.post<{ success: boolean }>(path, body).catch(explainUserRefusal(path));
    },
    onSuccess: () => {
      // The reset also lifts the sign-in lock and ends the API keys.
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      setNewPassword('');
      setHasSubmittedPassword(false);
      setProof(null);
      setProofFailure(null);
      setProofRound((n) => n + 1);
    },
    onError: (err: unknown) => {
      if (getApiErrorCode(err) === USER_NOT_CHANGEABLE) onRefused?.(err);
      if (getApiErrorCode(err) === 'WEAK_PASSWORD') setServerMissing(weakPasswordReply(err) ?? []);
      else setProofFailure(proofRejection(err));
    },
  });

  function getPasswordValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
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
    return errors;
  }

  const passwordErrors = getPasswordValidationErrors();

  function handleResetPassword(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmittedPassword(true);
    if (Object.keys(passwordErrors).length > 0) return;
    if (proofKinds.length > 0 && proof == null) return;
    resetPasswordMutation.mutate({
      password: newPassword,
      ...(proof != null ? { proof } : {}),
    });
  }

  return (
    <TabPanel title={t('users.securityTab')} description={t('users.resetPasswordDescription')}>
      <form onSubmit={handleResetPassword} noValidate className="grid gap-6">
        <FormField id="new-password" label={t('users.newPassword')} as="custom">
          <div className="grid grid-cols-2 gap-2 [&>*:last-child:nth-child(odd)]:col-span-2 sm:flex">
            <PasswordInput
              id="new-password"
              value={newPassword}
              invalid={hasSubmittedPassword && Boolean(passwordErrors.newPassword)}
              aria-describedby={
                hasSubmittedPassword && passwordErrors.newPassword
                  ? 'new-password-error new-password-requirements'
                  : 'new-password-requirements'
              }
              onChange={(e) => {
                setNewPassword(e.target.value);
                setServerMissing(null);
                resetPasswordMutation.reset();
              }}
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setNewPassword(generateRandomPassword(passwordPolicy));
                setServerMissing(null);
                resetPasswordMutation.reset();
              }}
            >
              <RefreshCw className="h-4 w-4" />
              {t('users.generatePassword')}
            </Button>
          </div>
          {hasSubmittedPassword && passwordErrors.newPassword && (
            <FieldError id="new-password-error">{passwordErrors.newPassword}</FieldError>
          )}
          <PasswordRequirements
            policy={passwordPolicy}
            serverMissing={serverMissing}
            id="new-password-requirements"
            password={newPassword}
            showUnmet={hasSubmittedPassword}
          />
        </FormField>
        {proofKinds.length > 0 && (
          <FactorProofField
            key={`reset-${String(proofRound)}`}
            idPrefix="user-reset-proof"
            kinds={proofKinds}
            codeMethod={mfaStatus?.mfaMethod ?? null}
            description={t('users.resetProofHint')}
            onChange={setProof}
            rejection={proofFailure}
            showMissing={hasSubmittedPassword}
          />
        )}
        <Button type="submit" className="relative w-fit" disabled={resetPasswordMutation.isPending}>
          <ButtonPendingLabel pending={resetPasswordMutation.isPending}>
            {t('users.resetPassword')}
          </ButtonPendingLabel>
        </Button>
        {resetPasswordMutation.isError &&
          getApiErrorCode(resetPasswordMutation.error) !== 'WEAK_PASSWORD' && (
            <SaveError error={resetPasswordMutation.error} />
          )}
        {resetPasswordMutation.isSuccess && (
          <StatusMessage tone="success">{t('users.passwordResetSuccess')}</StatusMessage>
        )}
      </form>
    </TabPanel>
  );
}
