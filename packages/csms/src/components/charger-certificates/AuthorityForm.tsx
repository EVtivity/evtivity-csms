// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CancelButton } from '@/components/cancel-button';
import { proofBody, useProofStep } from '@/components/depot-systems/use-proof-step';
import { Button } from '@/components/ui/button';
import { CheckList, type CheckListItem } from '@/components/ui/check-list';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SaveError } from '@/components/ui/field-error';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { certificateOnlyError } from '@/lib/field-checks';
import { formatDate, useUserTimezone } from '@/lib/timezone';
import { PemField } from './PemField';
import {
  AUTHORITIES_KEY,
  AUTHORITY_URL,
  READINESS_KEY,
  commonNameOf,
  splitCertificates,
  type ChargerAuthority,
  type ImportCheck,
} from './authority';

/** The import is checked once the fields rest for this long. */
const CHECK_AFTER_MS = 500;
/** ub-organization-name (RFC 5280). */
const MAX_ORGANIZATION_LENGTH = 64;

/**
 * Creates an authority or imports one, each with a fresh proof. Used for the setup and for the
 * replacement (`onCancel`). The private key and its password live in this form only, never in the
 * query cache, and are gone with it. Without a private key the operators sign by hand. `rsaOnly` is the
 * second authority, for chargers that know only RSA.
 */
export function AuthorityForm({
  defaultOrganization,
  rsaOnly = false,
  onDone,
  onCancel,
}: {
  defaultOrganization: string;
  rsaOnly?: boolean;
  onDone?: () => void;
  onCancel?: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const timezone = useUserTimezone();
  const queryClient = useQueryClient();
  const proof = useProofStep();
  const [mode, setMode] = useState<'create' | 'import'>('create');
  const [typedOrganization, setOrganization] = useState<string | null>(null);
  const [certificates, setCertificates] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [password, setPassword] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const organization = typedOrganization ?? defaultOrganization.slice(0, MAX_ORGANIZATION_LENGTH);
  // `splitCertificates` drops everything else unseen, so a private key pasted along is named here.
  const notOnlyCertificates = certificateOnlyError(t, certificates);
  const complete = certificates.trim() !== '' && notOnlyCertificates == null;
  const byHand = privateKey.trim() === '';
  const importBody = () => ({
    organizationName: organization.trim() || '-',
    rsaOnly,
    ...splitCertificates(certificates),
    ...(byHand ? {} : { privateKey, ...(password !== '' ? { password } : {}) }),
  });

  const check = useMutation({
    mutationFn: () => api.post<ImportCheck>(`${AUTHORITY_URL}/check`, importBody()),
  });
  const { mutate: runCheck, reset: resetCheck } = check;
  useEffect(() => {
    resetCheck();
    if (mode !== 'import' || !complete) return undefined;
    const timer = setTimeout(() => {
      runCheck();
    }, CHECK_AFTER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [mode, certificates, privateKey, password, complete, runCheck, resetCheck]);

  const save = useMutation({
    mutationFn: () =>
      mode === 'create'
        ? api.post<{ data: ChargerAuthority[] }>(AUTHORITY_URL, {
            organizationName: organization.trim(),
            rsaOnly,
            ...proofBody(proof),
          })
        : api.put<{ data: ChargerAuthority[] }>(AUTHORITY_URL, {
            ...importBody(),
            ...proofBody(proof),
          }),
    onSuccess: (saved) => {
      queryClient.setQueryData(AUTHORITIES_KEY, saved);
      void queryClient.invalidateQueries({ queryKey: READINESS_KEY });
      setConfirming(false);
      setPrivateKey('');
      setPassword('');
      toast({
        title: t(
          mode === 'create'
            ? 'chargerCertificates.form.created'
            : 'chargerCertificates.form.imported',
        ),
        variant: 'success',
      });
      onDone?.();
    },
    onError: (err: unknown) => {
      proof.failed(err);
    },
  });

  const found = check.data;
  const canSave =
    organization.trim() !== '' && (mode === 'create' || (complete && found?.problem === null));
  const action = t(
    mode === 'create'
      ? 'chargerCertificates.form.createAuthority'
      : 'chargerCertificates.form.importAuthority',
  );

  return (
    <div className="max-w-2xl space-y-4">
      <SegmentedControl
        aria-label={t('chargerCertificates.form.way')}
        value={mode}
        onValueChange={(next) => {
          setMode(next);
          setSubmitted(false);
        }}
        options={[
          { value: 'create', label: t('chargerCertificates.form.create') },
          { value: 'import', label: t('chargerCertificates.form.import') },
        ]}
      />
      {rsaOnly && (
        <p className="text-sm text-muted-foreground">{t('chargerCertificates.form.rsaHelp')}</p>
      )}
      <FormField
        id="charger-ca-organization"
        label={t('chargerCertificates.form.organization')}
        help={t('chargerCertificates.form.organizationHelp')}
        error={submitted && organization.trim() === '' ? t('validation.required') : undefined}
        required
      >
        <Input
          id="charger-ca-organization"
          value={organization}
          maxLength={MAX_ORGANIZATION_LENGTH}
          onChange={(e) => {
            setOrganization(e.target.value);
          }}
        />
      </FormField>
      {mode === 'import' && (
        <>
          <PemField
            id="charger-ca-certificate"
            label={t('chargerCertificates.form.certificate')}
            help={t('chargerCertificates.form.certificateHelp')}
            value={certificates}
            error={notOnlyCertificates}
            onChange={setCertificates}
          />
          <PemField
            id="charger-ca-private-key"
            label={t('chargerCertificates.form.privateKey')}
            help={t('chargerCertificates.form.privateKeyOptionalHelp')}
            required={false}
            value={privateKey}
            onChange={setPrivateKey}
          />
          {!byHand && (
            <FormField
              id="charger-ca-password"
              label={t('chargerCertificates.form.password')}
              help={t('chargerCertificates.form.passwordHelp')}
            >
              <PasswordInput
                id="charger-ca-password"
                autoComplete="off"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                }}
              />
            </FormField>
          )}
          <div aria-live="polite">
            {check.isPending && (
              <CheckList
                aria-label={t('chargerCertificates.form.checked')}
                items={[
                  {
                    id: 'import',
                    state: 'waiting',
                    text: t('chargerCertificates.form.checking'),
                  },
                ]}
              />
            )}
            {check.isError && <SaveError error={check.error} />}
            {found != null && (
              <CheckList
                aria-label={t('chargerCertificates.form.checked')}
                items={checkedItems(found, byHand, t, (date) => formatDate(date, timezone))}
              />
            )}
          </div>
        </>
      )}
      <div className="flex flex-wrap justify-end gap-2 *:grow sm:*:grow-0">
        {onCancel != null && <CancelButton onClick={onCancel} />}
        <DisabledWithReason
          active={mode === 'import' && found?.problem !== null}
          reason={t('chargerCertificates.form.importFirst')}
        >
          <Button
            type="button"
            className="w-full sm:w-auto"
            disabled={mode === 'import' && found?.problem !== null}
            onClick={() => {
              setSubmitted(true);
              if (!canSave) return;
              save.reset();
              proof.reset();
              setConfirming(true);
            }}
          >
            {action}
          </Button>
        </DisabledWithReason>
      </div>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={action}
        description={t(
          rsaOnly
            ? 'chargerCertificates.form.confirmRsa'
            : onCancel == null
              ? 'chargerCertificates.form.confirmSetup'
              : 'chargerCertificates.form.confirmReplace',
        )}
        confirmLabel={action}
        variant="default"
        asForm
        isPending={save.isPending}
        onConfirm={() => {
          if (proof.ready()) save.mutate();
          return false;
        }}
      >
        {proof.field('charger-ca-proof', t('chargerCertificates.form.proof'))}
        {save.isError && <SaveError error={save.error} />}
      </ConfirmDialog>
    </div>
  );
}

function checkedItems(
  found: ImportCheck,
  byHand: boolean,
  t: TFunction,
  formatDay: (date: string) => string,
): CheckListItem[] {
  if (found.problem != null) {
    return [
      {
        id: 'import',
        state: 'problem',
        text: t(`chargerCertificates.form.problem.${found.problem}`),
      },
    ];
  }
  return [
    {
      id: 'authority',
      state: 'ok',
      text: t('chargerCertificates.form.isAuthority', {
        name: commonNameOf(found.subject ?? ''),
        date: found.validTo == null ? '' : formatDay(found.validTo),
      }),
      detail: t('chargerCertificates.form.issuedBy', {
        issuer: commonNameOf(found.issuer ?? ''),
        fingerprint: found.fingerprint ?? '',
      }),
    },
    ...(byHand
      ? [
          {
            id: 'by-hand',
            state: 'warning' as const,
            text: t('chargerCertificates.form.byHand'),
            detail: t('chargerCertificates.form.byHandDetail'),
          },
        ]
      : [
          { id: 'key', state: 'ok' as const, text: t('chargerCertificates.form.keyBelongs') },
          { id: 'signs', state: 'ok' as const, text: t('chargerCertificates.form.maySign') },
        ]),
    ...(found.hasNameConstraints === false
      ? [
          {
            id: 'names',
            state: 'warning' as const,
            text: t('chargerCertificates.form.noNameConstraints'),
            detail: t('chargerCertificates.form.noNameConstraintsDetail'),
          },
        ]
      : []),
  ];
}
