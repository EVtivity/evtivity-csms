// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { ApiError } from '@/lib/api';
import { rateLimitedMessage } from '@/lib/error-message';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { CancelButton } from '@/components/cancel-button';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

export const MFA_METHOD_LABELS: Record<string, string> = {
  email: 'profile.mfaMethodEmail',
  totp: 'profile.mfaMethodTotp',
  sms: 'profile.mfaMethodSms',
};

/** POST /v1/portal/driver/mfa/setup: the TOTP secret and QR code, or the email or SMS challenge. */
export interface MfaSetupResponse {
  qrDataUri?: string;
  secret?: string;
  challengeId?: string | number;
  /** The email address or phone number the code went to, shortened. */
  sentTo?: string;
}

export interface MfaConfirmBody {
  method: string;
  code: string;
  challengeId?: string;
}

function isInvalidPassword(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  const body = err.body as { code?: unknown } | null;
  return body != null && typeof body === 'object' && body.code === 'INVALID_PASSWORD';
}

/**
 * Method choice, then the QR code or the sent code, then the 6-digit check, for
 * the MFA setup a required MFA sign-in opens; the caller decides which
 * credentials the calls use.
 */
export function MfaSetupForm<T>({
  availableMethods,
  setup,
  confirm,
  onConfirmed,
  proofReady = true,
  onProofMissing,
  children,
}: {
  availableMethods: string[];
  setup: (method: string) => Promise<MfaSetupResponse>;
  confirm: (body: MfaConfirmBody) => Promise<T>;
  onConfirmed: (data: T) => void;
  /** False while a proof field above it is incomplete: Set Up then sends nothing. */
  proofReady?: boolean;
  /** Set Up was clicked without the proof, so the proof field can say so. */
  onProofMissing?: () => void;
  /** Shown above the method choice, such as the status badge. */
  children?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [method, setMethod] = useState(
    availableMethods.length === 1 ? (availableMethods[0] ?? '') : '',
  );
  const [setupData, setSetupData] = useState<MfaSetupResponse | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [codeSubmitted, setCodeSubmitted] = useState(false);
  const [resent, setResent] = useState(false);
  const methodError = method === '' ? t('validation.selectRequired') : null;
  const codeError = /^\d{6}$/.test(code) ? null : t('profile.mfaEnterCode');

  const setupMutation = useMutation({
    mutationFn: (selected: string) => setup(selected),
    onSuccess: (data) => {
      // A second one while the first is open is the answer to Resend.
      setResent(setupData != null);
      setSetupData(data);
      setCode('');
      setError('');
    },
    onError: (err) => {
      setError(rateLimitedMessage(err, t) ?? t('profile.mfaSetupFailed'));
    },
  });

  const confirmMutation = useMutation({
    mutationFn: (body: MfaConfirmBody) => confirm(body),
    onSuccess: (data) => {
      setSetupData(null);
      setCode('');
      setMethod('');
      setError('');
      onConfirmed(data);
    },
    onError: (err) => {
      setError(
        rateLimitedMessage(err, t) ??
          (isInvalidPassword(err) ? t('errors.INVALID_PASSWORD') : t('profile.mfaVerifyFailed')),
      );
    },
  });

  if (setupData == null) {
    return (
      <form
        noValidate
        className="space-y-4 max-w-md"
        onSubmit={(e) => {
          e.preventDefault();
          setHasSubmitted(true);
          if (!proofReady) onProofMissing?.();
          if (methodError != null || !proofReady) return;
          setError('');
          setupMutation.mutate(method);
        }}
      >
        {children}
        {error !== '' && <SaveError>{error}</SaveError>}
        <FormField
          id="mfa-method-select"
          label={t('profile.mfaSelectMethod')}
          error={hasSubmitted && methodError != null ? methodError : undefined}
        >
          <Select
            id="mfa-method-select"
            value={method}
            onChange={(e) => {
              setMethod(e.target.value);
            }}
          >
            <option value="">{t('profile.mfaSelectMethod')}</option>
            {availableMethods.map((m) => (
              <option key={m} value={m}>
                {t((MFA_METHOD_LABELS[m] ?? m) as never)}
              </option>
            ))}
          </Select>
        </FormField>
        <Button type="submit" disabled={setupMutation.isPending} className="relative">
          <ButtonPendingLabel pending={setupMutation.isPending}>
            {t('profile.mfaSetUp')}
          </ButtonPendingLabel>
        </Button>
      </form>
    );
  }

  return (
    <form
      noValidate
      className="space-y-4 max-w-md"
      onSubmit={(e) => {
        e.preventDefault();
        setCodeSubmitted(true);
        if (codeError != null) return;
        setError('');
        confirmMutation.mutate({
          method,
          code,
          ...(setupData.challengeId != null ? { challengeId: String(setupData.challengeId) } : {}),
        });
      }}
    >
      {error !== '' && <SaveError>{error}</SaveError>}
      {setupData.sentTo != null && (
        <p className="text-sm text-muted-foreground" role="status">
          {t(resent ? 'auth.mfaCodeResentTo' : 'auth.mfaCodeSent', { sentTo: setupData.sentTo })}
        </p>
      )}
      {setupData.qrDataUri != null && (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">{t('profile.mfaScanQr')}</p>
          <img
            src={setupData.qrDataUri}
            alt={t('profile.mfaQrCode')}
            className="rounded-sm border p-2"
            width={200}
            height={200}
          />
          {setupData.secret != null && (
            <div className="space-y-1">
              <p className="text-sm text-muted-foreground">{t('profile.mfaManualEntry')}</p>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 rounded-sm bg-muted px-3 py-2 text-sm select-all wrap-anywhere">
                  {setupData.secret}
                </code>
                <CopyButton value={setupData.secret} size="icon" />
              </div>
            </div>
          )}
        </div>
      )}
      <FormField
        id="mfa-verify-code"
        label={t('profile.mfaEnterCode')}
        error={codeSubmitted && codeError != null ? codeError : undefined}
      >
        <Input
          id="mfa-verify-code"
          value={code}
          onChange={(e) => {
            setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
          }}
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="000000"
          className="max-w-[200px]"
        />
      </FormField>
      <div className="grid grid-cols-2 gap-2 [&>*:last-child:nth-child(odd)]:col-span-2 sm:flex">
        <Button type="submit" disabled={confirmMutation.isPending} className="relative">
          <ButtonPendingLabel pending={confirmMutation.isPending}>
            {t('profile.mfaVerify')}
          </ButtonPendingLabel>
        </Button>
        {setupData.qrDataUri == null && (
          <Button
            type="button"
            variant="outline"
            className="relative"
            disabled={setupMutation.isPending}
            onClick={() => {
              setCodeSubmitted(false);
              setupMutation.mutate(method);
            }}
          >
            <ButtonPendingLabel pending={setupMutation.isPending}>
              {t('auth.mfaResend')}
            </ButtonPendingLabel>
          </Button>
        )}
        <CancelButton
          onClick={() => {
            setSetupData(null);
            setCode('');
            setError('');
            setCodeSubmitted(false);
          }}
        />
      </div>
    </form>
  );
}
