// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Info } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { Select } from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { CopyButton } from '@/components/ui/copy-button';
import {
  FactorProofField,
  proofRejection,
  type FactorProof,
  type ProofRejection,
} from '@/components/FactorProofField';
import { api, getApiErrorCode } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { passwordRulesMessage } from '@/lib/password-rules';
import { usePasswordPolicy, useWeakPasswordReply } from '@/hooks/use-password-policy';
import { PasswordRequirements } from '@/components/PasswordRequirements';
import type { PasswordRule } from '@evtivity/lib/password-policy';
import { MFA_STATUS_KEY, PASSKEYS_KEY, type PortalMfaStatus } from '@/lib/mfa-status';
import { AccountRecoveryCodes } from './AccountRecoveryCodes';
import { AccountPasskeys } from './AccountPasskeys';
import { RecoveryCodesDisplay } from './RecoveryCodesDisplay';
import { LiveStatus } from '@/components/LiveStatus';
import { CancelButton } from '@/components/cancel-button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { SectionHeading } from '@/components/ui/section-heading';
import { StatusMessage } from '@/components/saved-message';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

function methodLabelKey(method: string | null): string {
  if (method === 'totp') return 'profile.mfaMethodTotp';
  if (method === 'email') return 'profile.mfaMethodEmail';
  if (method === 'sms') return 'profile.mfaMethodSms';
  return 'profile.mfaMethodPasskey';
}

export function AccountSecurity(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const passwordPolicy = usePasswordPolicy();
  const weakPasswordReply = useWeakPasswordReply();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [passwordChanged, setPasswordChanged] = useState(false);
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [hasSubmittedPassword, setHasSubmittedPassword] = useState(false);
  // The rules a WEAK_PASSWORD reply named. Translated at render, cleared on edit.
  const [serverMissing, setServerMissing] = useState<PasswordRule[] | null>(null);

  const queryClient = useQueryClient();
  const {
    data: mfaStatus,
    isLoadingError: mfaLoadFailed,
    refetch: refetchMfa,
  } = useQuery({
    queryKey: MFA_STATUS_KEY,
    queryFn: () => api.get<PortalMfaStatus>('/v1/portal/driver/mfa'),
  });
  const mfaEnabled = mfaStatus?.mfaEnabled === true;
  const mfaMethod = mfaStatus?.mfaMethod ?? null;
  const availableMethods = mfaStatus?.availableMethods ?? [];
  const passkeyCount = mfaStatus?.passkeyCount ?? 0;
  const passkeysOnly = !mfaEnabled && passkeyCount > 0;
  const requiredByPolicy = mfaStatus?.requiredByPolicy === true;
  // Adding a factor needs a fresh proof: the driver's current factor, else its password.
  const proofKinds = mfaStatus?.factorProofKinds ?? [];
  const [chosenMfaMethod, setSelectedMfaMethod] = useState('');
  const selectedMfaMethod = chosenMfaMethod !== '' ? chosenMfaMethod : (availableMethods[0] ?? '');
  const [setupProof, setSetupProof] = useState<FactorProof | null>(null);
  const [proofAsked, setProofAsked] = useState(false);
  const [mfaSetupData, setMfaSetupData] = useState<{
    qrDataUri?: string;
    secret?: string;
    challengeId?: string;
    /** Where the code went, masked. */
    sentTo?: string;
  } | null>(null);
  const [codeResent, setCodeResent] = useState(false);
  // The confirm step asks for the proof again when the first one was refused or is used up.
  const [setupRejection, setSetupRejection] = useState<ProofRejection | null>(null);
  const [reproof, setReproof] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaMsg, setMfaMsg] = useState('');
  const [mfaLoading, setMfaLoading] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);
  const [disableProof, setDisableProof] = useState<FactorProof | null>(null);
  const [disableRejection, setDisableRejection] = useState<ProofRejection | null>(null);
  const [disableSubmitted, setDisableSubmitted] = useState(false);
  const [disablePending, setDisablePending] = useState(false);
  const [disableError, setDisableError] = useState('');
  const [hasSubmittedMfa, setHasSubmittedMfa] = useState(false);
  const [newRecoveryCodes, setNewRecoveryCodes] = useState<string[] | null>(null);
  const recoveryCodesRemaining = mfaStatus?.recoveryCodesRemaining ?? 0;
  const recoveryCodesUsedUp = mfaStatus?.recoveryCodesUsedUp === true;

  function refreshStatus(): void {
    void queryClient.invalidateQueries({ queryKey: MFA_STATUS_KEY });
  }

  function showNewRecoveryCodes(codes: string[]): void {
    setNewRecoveryCodes(codes);
    refreshStatus();
  }

  function getPasswordErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (currentPassword === '') errors.currentPassword = t('validation.required');
    if (newPassword === '') errors.newPassword = t('validation.required');
    else if (newPassword === currentPassword) errors.newPassword = t('profile.passwordUnchanged');
    else {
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

  const passwordErrors = getPasswordErrors();

  function getMfaErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!mfaEnabled && mfaSetupData != null) {
      if (mfaCode.trim() === '') errors.mfaCode = t('validation.required');
      else if (!/^\d{6}$/.test(mfaCode.trim())) errors.mfaCode = t('profile.mfaEnterCode');
    }
    return errors;
  }

  const mfaErrors = getMfaErrors();

  // eslint-disable-next-line @typescript-eslint/no-deprecated
  async function handlePasswordChange(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setHasSubmittedPassword(true);
    if (Object.keys(passwordErrors).length > 0) return;
    setPasswordError('');
    setPasswordChanged(false);
    setPasswordLoading(true);
    try {
      await api.patch('/v1/portal/driver/password', { currentPassword, newPassword });
      setPasswordChanged(true);
      setCurrentPassword('');
      setNewPassword('');
      setHasSubmittedPassword(false);
    } catch (err) {
      if (getApiErrorCode(err) === 'WEAK_PASSWORD') setServerMissing(weakPasswordReply(err) ?? []);
      else setPasswordError(getErrorMessage(err, t, 'profile.passwordChangeFailed'));
    } finally {
      setPasswordLoading(false);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-deprecated
  async function handleMfaSetup(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setHasSubmittedMfa(false);
    if (proofKinds.length > 0 && setupProof == null) {
      setProofAsked(true);
      return;
    }
    await sendMfaSetup();
  }

  /** Shows the QR code or sends a code by email or SMS; again while the setup is open (Resend). */
  async function sendMfaSetup(): Promise<void> {
    setMfaMsg('');
    setCodeResent(false);
    setMfaLoading(true);
    try {
      const data = await api.post<NonNullable<typeof mfaSetupData>>('/v1/portal/driver/mfa/setup', {
        method: selectedMfaMethod,
        // A wrong password shows now, not after the QR code was scanned.
        ...(setupProof?.kind === 'password' ? { proof: setupProof } : {}),
      });
      setCodeResent(mfaSetupData != null);
      setMfaSetupData(data);
    } catch (err) {
      setMfaMsg(getErrorMessage(err, t, 'profile.mfaSetupFailed'));
    } finally {
      setMfaLoading(false);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-deprecated
  async function handleMfaConfirm(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setHasSubmittedMfa(true);
    if (Object.keys(mfaErrors).length > 0) return;
    if (reproof && setupProof == null) {
      setProofAsked(true);
      return;
    }
    setMfaMsg('');
    setMfaLoading(true);
    try {
      const data = await api.post<{ success: true; recoveryCodes?: string[] }>(
        '/v1/portal/driver/mfa/confirm',
        {
          method: selectedMfaMethod,
          code: mfaCode.trim(),
          challengeId: mfaSetupData?.challengeId,
          ...(proofKinds.length > 0 && setupProof != null ? { proof: setupProof } : {}),
        },
      );
      if (data.recoveryCodes != null && data.recoveryCodes.length > 0) {
        showNewRecoveryCodes(data.recoveryCodes);
      } else {
        refreshStatus();
      }
      resetMfaSetup();
    } catch (err) {
      setMfaMsg(getErrorMessage(err, t, 'profile.mfaVerifyFailed'));
      setMfaCode('');
      setHasSubmittedMfa(false);
      const rejection = proofRejection(err);
      // The setup stays open for the next code. A password that was accepted is good again;
      // any other proof works once, so this step asks for a fresh one.
      const passwordStillGood =
        setupProof?.kind === 'password' && rejection.code === 'MFA_CODE_INVALID';
      if (proofKinds.length > 0 && !passwordStillGood) {
        setSetupProof(null);
        setSetupRejection(rejection);
        setProofAsked(false);
        setReproof(true);
      }
    } finally {
      setMfaLoading(false);
    }
  }

  function resetMfaSetup(): void {
    setMfaSetupData(null);
    setCodeResent(false);
    setMfaCode('');
    setSetupProof(null);
    setProofAsked(false);
    setReproof(false);
    setSetupRejection(null);
    setHasSubmittedMfa(false);
  }

  async function handleMfaDisable(): Promise<void> {
    if (disableProof == null) return;
    setDisableError('');
    setDisablePending(true);
    try {
      await api.delete('/v1/portal/driver/mfa', { proof: disableProof });
      refreshStatus();
      // Turning MFA off removes the passkeys too.
      void queryClient.invalidateQueries({ queryKey: PASSKEYS_KEY });
      setDisableOpen(false);
      setDisableProof(null);
    } catch (err) {
      // Each proof works once: the field asks for what the failure used up.
      setDisableRejection(proofRejection(err));
      setDisableError(getErrorMessage(err, t, 'profile.mfaDisableFailed'));
    } finally {
      setDisablePending(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Password change */}
      <form onSubmit={(e) => void handlePasswordChange(e)} noValidate className="space-y-4">
        <SectionHeading title={t('profile.changePassword')} />
        {passwordChanged && (
          <StatusMessage tone="success">{t('profile.passwordChanged')}</StatusMessage>
        )}
        {passwordError !== '' && <SaveError>{passwordError}</SaveError>}
        <FormField
          id="secCurrentPw"
          label={t('profile.currentPassword')}
          error={hasSubmittedPassword && passwordErrors.currentPassword}
        >
          <PasswordInput
            id="secCurrentPw"
            value={currentPassword}
            onChange={(e) => {
              setCurrentPassword(e.target.value);
              setPasswordChanged(false);
            }}
          />
        </FormField>
        <FormField id="secNewPw" label={t('profile.newPassword')} as="custom">
          <PasswordInput
            id="secNewPw"
            value={newPassword}
            aria-invalid={hasSubmittedPassword && passwordErrors.newPassword ? true : undefined}
            aria-describedby={
              hasSubmittedPassword && passwordErrors.newPassword
                ? 'sec-new-password-error sec-password-requirements'
                : 'sec-password-requirements'
            }
            onChange={(e) => {
              setNewPassword(e.target.value);
              setServerMissing(null);
              setPasswordChanged(false);
            }}
            invalid={hasSubmittedPassword && passwordErrors.newPassword != null}
          />
          {hasSubmittedPassword && passwordErrors.newPassword && (
            <FieldError id="sec-new-password-error">{passwordErrors.newPassword}</FieldError>
          )}
          <PasswordRequirements
            policy={passwordPolicy}
            serverMissing={serverMissing}
            id="sec-password-requirements"
            password={newPassword}
            showUnmet={hasSubmittedPassword}
          />
        </FormField>
        <Button type="submit" className="relative w-full" disabled={passwordLoading}>
          <ButtonPendingLabel pending={passwordLoading}>
            {t('profile.changePassword')}
          </ButtonPendingLabel>
        </Button>
      </form>

      {/* MFA */}
      {mfaStatus == null && mfaLoadFailed && (
        <div className="flex flex-col items-center gap-3" data-testid="mfa-load-error">
          <FieldError align="center">{t('profile.mfaLoadError')}</FieldError>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              void refetchMfa();
            }}
          >
            {t('errors.retry')}
          </Button>
        </div>
      )}
      {mfaStatus != null && (mfaEnabled || passkeysOnly || availableMethods.length > 0) && (
        <div className="space-y-4">
          <SectionHeading title={t('profile.mfaSecurity')} />
          {mfaMsg !== '' && <SaveError>{mfaMsg}</SaveError>}

          {newRecoveryCodes != null ? (
            <RecoveryCodesDisplay
              codes={newRecoveryCodes}
              onDone={() => {
                setNewRecoveryCodes(null);
              }}
            />
          ) : mfaEnabled ? (
            <div className="space-y-4">
              <p className="text-sm">
                {t('profile.mfaCurrentMethod')}:{' '}
                <span className="font-medium">{t(methodLabelKey(mfaMethod))}</span> (
                {t('profile.mfaEnabled')})
              </p>
              {requiredByPolicy ? (
                <Alert variant="info">
                  <Info className="h-4 w-4" />
                  <AlertDescription>{t('profile.mfaRequiredByPolicy')}</AlertDescription>
                </Alert>
              ) : (
                <>
                  <Button
                    type="button"
                    variant="destructive"
                    className="w-full"
                    onClick={() => {
                      setDisableProof(null);
                      setDisableRejection(null);
                      setDisableSubmitted(false);
                      setDisableError('');
                      setDisableOpen(true);
                    }}
                  >
                    {t('profile.mfaDisable')}
                  </Button>
                  <ConfirmDialog
                    open={disableOpen}
                    onOpenChange={setDisableOpen}
                    title={t('profile.mfaDisable')}
                    description={t('profile.mfaDisableConfirm')}
                    confirmLabel={t('profile.mfaDisable')}
                    variant="destructive"
                    isPending={disablePending}
                    asForm
                    onConfirm={() => {
                      setDisableSubmitted(true);
                      if (disableProof == null) return false;
                      void handleMfaDisable();
                      return false;
                    }}
                  >
                    <FactorProofField
                      idPrefix="mfa-disable-proof"
                      kinds={mfaStatus.lastFactorProofKinds ?? []}
                      codeMethod={mfaMethod}
                      onChange={setDisableProof}
                      rejection={disableRejection}
                      showMissing={disableSubmitted}
                    />
                    {disableError !== '' && <SaveError>{disableError}</SaveError>}
                  </ConfirmDialog>
                </>
              )}
              <AccountRecoveryCodes
                method={mfaMethod}
                remaining={recoveryCodesRemaining}
                usedUp={recoveryCodesUsedUp}
                passkeyCount={passkeyCount}
                onCodes={showNewRecoveryCodes}
              />
            </div>
          ) : mfaSetupData == null ? (
            <div className="space-y-4">
              <form onSubmit={(e) => void handleMfaSetup(e)} noValidate className="space-y-4">
                {passkeysOnly ? (
                  <>
                    <p className="text-sm">
                      {t('profile.mfaCurrentMethod')}:{' '}
                      <span className="font-medium">{t('profile.mfaMethodPasskey')}</span> (
                      {t('profile.mfaEnabled')})
                    </p>
                    {availableMethods.length > 0 && (
                      <p className="text-sm text-muted-foreground">
                        {t('profile.mfaAddMethodHint')}
                      </p>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">{t('profile.mfaDisabled')}</p>
                )}
                {availableMethods.length > 0 && proofKinds.length > 0 && (
                  <FactorProofField
                    idPrefix="mfa-setup-proof"
                    kinds={proofKinds}
                    codeMethod={mfaMethod}
                    description={
                      proofKinds.length === 1 && proofKinds[0] === 'password'
                        ? t('profile.mfaSetupPasswordHint')
                        : t('factorProof.addFactorHint')
                    }
                    onChange={setSetupProof}
                    showMissing={proofAsked}
                  />
                )}
                {availableMethods.length > 0 && (
                  <>
                    <FormField id="secMfaMethod" label={t('profile.mfaSelectMethod')}>
                      <Select
                        id="secMfaMethod"
                        value={selectedMfaMethod}
                        onChange={(e) => {
                          setSelectedMfaMethod(e.target.value);
                        }}
                      >
                        {availableMethods.map((m) => (
                          <option key={m} value={m}>
                            {t(methodLabelKey(m))}
                          </option>
                        ))}
                      </Select>
                    </FormField>
                    <Button type="submit" className="relative w-full" disabled={mfaLoading}>
                      <ButtonPendingLabel pending={mfaLoading}>
                        {t('profile.mfaSetUp')}
                      </ButtonPendingLabel>
                    </Button>
                  </>
                )}
              </form>
              {passkeysOnly && (
                <AccountRecoveryCodes
                  method={null}
                  remaining={recoveryCodesRemaining}
                  usedUp={recoveryCodesUsedUp}
                  passkeyCount={passkeyCount}
                  onCodes={showNewRecoveryCodes}
                />
              )}
            </div>
          ) : (
            <form onSubmit={(e) => void handleMfaConfirm(e)} noValidate className="space-y-4">
              {selectedMfaMethod === 'totp' && mfaSetupData.qrDataUri != null && (
                <div className="space-y-3">
                  <p className="text-sm font-medium">{t('profile.mfaScanQr')}</p>
                  <img
                    src={mfaSetupData.qrDataUri}
                    alt={t('profile.mfaQrCode')}
                    className="mx-auto"
                  />
                  {mfaSetupData.secret != null && (
                    <div className="space-y-1">
                      <p className="text-sm text-muted-foreground">{t('profile.mfaManualEntry')}</p>
                      <div className="flex items-center gap-2">
                        <code className="min-w-0 flex-1 rounded-sm bg-muted px-3 py-2 text-center text-sm select-all wrap-anywhere">
                          {mfaSetupData.secret}
                        </code>
                        <CopyButton value={mfaSetupData.secret} />
                      </div>
                    </div>
                  )}
                </div>
              )}
              {selectedMfaMethod !== 'totp' && (
                <LiveStatus
                  message={
                    mfaSetupData.sentTo != null
                      ? t(codeResent ? 'auth.mfaCodeResentTo' : 'auth.mfaCodeSent', {
                          sentTo: mfaSetupData.sentTo,
                        })
                      : codeResent
                        ? t('auth.mfaCodeResent')
                        : null
                  }
                />
              )}
              <FormField id="secMfaCode" label={t('profile.mfaEnterCode')} as="custom">
                <Input
                  id="secMfaCode"
                  value={mfaCode}
                  onChange={(e) => {
                    // A code typed as "123 456" is the same code.
                    setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                  }}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  aria-invalid={hasSubmittedMfa && mfaErrors.mfaCode ? true : undefined}
                  aria-describedby={
                    hasSubmittedMfa && mfaErrors.mfaCode ? 'sec-mfa-code-error' : undefined
                  }
                  invalid={hasSubmittedMfa && mfaErrors.mfaCode != null}
                />
                {hasSubmittedMfa && mfaErrors.mfaCode && (
                  <FieldError id="sec-mfa-code-error">{mfaErrors.mfaCode}</FieldError>
                )}
              </FormField>
              {reproof && (
                <FactorProofField
                  idPrefix="mfa-confirm-proof"
                  kinds={proofKinds}
                  codeMethod={mfaMethod}
                  description={t('profile.mfaProofAgain')}
                  onChange={setSetupProof}
                  rejection={setupRejection}
                  showMissing={proofAsked}
                />
              )}
              <Button type="submit" className="relative w-full" disabled={mfaLoading}>
                <ButtonPendingLabel pending={mfaLoading}>
                  {t('profile.mfaVerify')}
                </ButtonPendingLabel>
              </Button>
              {selectedMfaMethod !== 'totp' && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  disabled={mfaLoading}
                  onClick={() => void sendMfaSetup()}
                >
                  {t('auth.mfaResend')}
                </Button>
              )}
              <CancelButton
                className="w-full"
                disabled={mfaLoading}
                onClick={() => {
                  resetMfaSetup();
                  setMfaMsg('');
                }}
              />
            </form>
          )}
        </div>
      )}
      {mfaStatus != null && <AccountPasskeys status={mfaStatus} />}
    </div>
  );
}
