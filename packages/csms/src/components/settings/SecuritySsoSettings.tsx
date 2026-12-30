// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import {
  changedFields,
  isEditedField,
  useLoadedValues,
  useSavedBaseline,
} from '@/hooks/use-loaded-values';
import { useTranslation } from 'react-i18next';
import { MissingPermissionNote } from '@/components/MissingPermissionNote';
import { useHasCompanyWidePermission, useHasPermission } from '@/lib/auth';
import { roleLabel } from '@/lib/role-label';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { tryParseJson } from '@evtivity/lib/safe-json';
import { SaveButton } from '@/components/save-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { SettingsLoadError } from './LoadedSettings';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { CopyButton } from '@/components/ui/copy-button';
import { Select } from '@/components/ui/select';
import { useFormErrors } from '@/hooks/use-form-errors';
import { api } from '@/lib/api';
import { holdsPrivateKey } from '@evtivity/lib/pem';
import { formatDate, useUserTimezone } from '@/lib/timezone';
import { isEmailDomain, isSsoEntryPoint, ssoValueIsChecked } from '@evtivity/lib/sso-settings';
import { getErrorMessage } from '@/lib/error-message';
import {
  FactorProofField,
  proofRejection,
  type FactorProof,
  type ProofRejection,
} from '@/components/FactorProofField';
import { SavedMessage } from '@/components/saved-message';
import { useMfaStatus } from '@/components/profile/mfa-status';
import { FINANCE_ROLE_NAME, FLEET_MANAGER_ROLE_NAME } from '@evtivity/lib/user-access-scope';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { SectionHeading } from '@/components/ui/section-heading';
import { settingSecret } from './stored-secret';

interface Props {
  settings: Record<string, unknown> | undefined;
}

interface Role {
  id: string;
  name: string;
}

function ToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}): React.JSX.Element {
  return (
    <SettingToggleRow
      label={label}
      description={description}
      checked={checked}
      onCheckedChange={() => {
        onChange(!checked);
      }}
    />
  );
}

type SsoErrorField = 'entryPoint' | 'issuer' | 'cert' | 'defaultRoleId' | 'allowedDomains';

interface ProtectedSsoFields {
  enabled: boolean;
  entryPoint: string;
  issuer: string;
  autoProvision: boolean;
  defaultRoleId: string;
  attributeMapping: Record<string, string>;
  allowedDomains: string[];
}

/** The SSO fields whose change needs a fresh proof (everything but the provider hint). */
function protectedFields(fields: ProtectedSsoFields): ProtectedSsoFields {
  return { ...fields, allowedDomains: [...fields.allowedDomains].sort() };
}

/** The allowed domains typed as a comma or space separated list, lowercased. */
function parseDomains(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((d) => d.trim().toLowerCase())
        .filter((d) => d !== ''),
    ),
  ];
}

interface SsoForm {
  enabled: boolean;
  provider: string;
  entryPoint: string;
  issuer: string;
  /** The stored certificate when returned, else empty. */
  cert: string;
  autoProvision: boolean;
  defaultRoleId: string;
  attrEmail: string;
  attrFirstName: string;
  attrLastName: string;
  /** The allowed domains as typed (comma or space separated). */
  allowedDomains: string;
}

/** The form values of the stored SSO settings. */
function ssoFormFrom(s: Record<string, unknown> | undefined): SsoForm {
  const str = (key: string, fallback: string): string => {
    const v = s?.[key];
    return typeof v === 'string' ? v : fallback;
  };
  let mapping: Record<string, string> = {
    email: 'email',
    firstName: 'firstName',
    lastName: 'lastName',
  };
  const rawMapping = s?.['sso.attributeMapping'];
  if (typeof rawMapping === 'string') {
    // Invalid JSON keeps the default mapping.
    const parsed = tryParseJson(rawMapping);
    if (parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      mapping = parsed as Record<string, string>;
    }
  } else if (typeof rawMapping === 'object' && rawMapping !== null) {
    mapping = rawMapping as Record<string, string>;
  }
  const rawDomains = s?.['sso.allowedDomains'];
  return {
    enabled: s?.['sso.enabled'] === true,
    provider: str('sso.provider', ''),
    entryPoint: str('sso.entryPoint', ''),
    issuer: str('sso.issuer', 'evtivity-csms'),
    // No GET returns the stored certificate (security case 759): the field
    // starts empty and sso.certConfigured says whether one is stored.
    cert: '',
    autoProvision: s?.['sso.autoProvision'] === true,
    defaultRoleId: str('sso.defaultRoleId', ''),
    attrEmail: mapping['email'] ?? 'email',
    attrFirstName: mapping['firstName'] ?? 'firstName',
    attrLastName: mapping['lastName'] ?? 'lastName',
    allowedDomains: Array.isArray(rawDomains)
      ? rawDomains.map(String).join(', ')
      : typeof rawDomains === 'string'
        ? rawDomains
        : '',
  };
}

/** The fields of the form that the save sends and that need a proof to change. */
function protectedOf(form: SsoForm): ProtectedSsoFields {
  return {
    enabled: form.enabled,
    entryPoint: form.entryPoint,
    issuer: form.issuer,
    autoProvision: form.autoProvision,
    defaultRoleId: form.defaultRoleId,
    attributeMapping: {
      email: form.attrEmail,
      firstName: form.attrFirstName,
      lastName: form.attrLastName,
    },
    allowedDomains: parseDomains(form.allowedDomains),
  };
}

export function SecuritySsoSettings({ settings }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const canWrite = useHasCompanyWidePermission('settings.security:write');

  // A signed-in session proves the account again to change who signs in as whom.
  const { data: mfaStatus } = useMfaStatus();
  const proofKinds = mfaStatus?.factorProofKinds ?? [];
  const [proof, setProof] = useState<FactorProof | null>(null);
  const [proofFailure, setProofFailure] = useState<ProofRejection | null>(null);
  const [proofAsked, setProofAsked] = useState(false);
  const [proofRound, setProofRound] = useState(0);
  const [saveError, setSaveError] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const timezone = useUserTimezone();

  // Load SSO settings
  const {
    data: ssoSettings,
    isLoadingError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['sso-settings'],
    queryFn: () => api.get<Record<string, unknown>>('/v1/sso/settings'),
  });

  // A reload replaces the form only while it has no unsaved edits.
  const stored = ssoSettings ?? settings;
  const loaded = useMemo(() => ssoFormFrom(stored), [stored]);
  const [form, setForm, takeNextLoad, taken] = useLoadedValues<SsoForm>(loaded);
  const [baseline, setBaseline] = useSavedBaseline(loaded);
  const {
    enabled,
    provider,
    entryPoint,
    issuer,
    cert,
    autoProvision,
    defaultRoleId,
    attrEmail,
    attrFirstName,
    attrLastName,
    allowedDomains,
  } = form;
  function setField<K extends keyof SsoForm>(key: K): (value: SsoForm[K]) => void {
    return (value) => {
      setForm((f) => ({ ...f, [key]: value }));
    };
  }
  const setEnabled = setField('enabled');
  const setProvider = setField('provider');
  const setEntryPoint = setField('entryPoint');
  const setIssuer = setField('issuer');
  const setCert = setField('cert');
  const setAutoProvision = setField('autoProvision');
  const setDefaultRoleId = setField('defaultRoleId');
  const setAttrEmail = setField('attrEmail');
  const setAttrFirstName = setField('attrFirstName');
  const setAttrLastName = setField('attrLastName');
  const setAllowedDomains = setField('allowedDomains');
  // The saved values, to tell whether the form changed what needs a fresh proof.
  const certSet = settingSecret(stored, 'sso.certEnc').configured;
  // The certificate goes only when edited in this form, so one another user
  // rotated since this form loaded is not put back.
  const certEdited = cert !== '' && isEditedField(form, taken, 'cert');
  const loadedFields = JSON.stringify(protectedFields(protectedOf(loaded)));

  // Load roles for default role dropdown
  const canReadRoles = useHasPermission('users:read');
  const { data: rolesData } = useQuery({
    queryKey: ['roles'],
    queryFn: () => api.get<Role[]>('/v1/roles'),
    enabled: autoProvision && canReadRoles,
  });

  const unsaved = JSON.stringify(form) !== JSON.stringify(baseline);

  const mutation = useMutation({
    mutationFn: (vals: Record<string, unknown>) =>
      api.put<{ success: boolean }>('/v1/sso/settings', vals),
    onError: (err: unknown) => {
      setProofFailure(proofRejection(err));
      setSaveError(getErrorMessage(err, t, 'settings.ssoSaveFailed'));
    },
    onSuccess: () => {
      setSaveError('');
      setSubmitted(false);
      setProof(null);
      setProofAsked(false);
      setProofFailure(null);
      setProofRound((n) => n + 1);
      void queryClient.invalidateQueries({ queryKey: ['sso-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['security-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['security-public'] });
    },
  });

  const current = protectedOf(form);
  const needsProof =
    proofKinds.length > 0 &&
    (JSON.stringify(protectedFields(current)) !== loadedFields || certEdited);

  const domains = parseDomains(allowedDomains);
  const wrongDomain = domains.find((domain) => !isEmailDomain(domain));
  // The API checks the same values (`ssoValueIsChecked`): changed ones, and all of them when
  // the save switches single sign-on on.
  const checks = (...keys: (keyof SsoForm)[]): boolean =>
    ssoValueIsChecked(
      { enabled, wasEnabled: loaded.enabled },
      keys.some((key) => form[key] !== loaded[key]),
    );
  const entryPointWrong = (enabled || entryPoint.trim() !== '') && !isSsoEntryPoint(entryPoint);
  const localErrors: Partial<Record<SsoErrorField, string>> = {
    ...(checks('entryPoint') && entryPointWrong
      ? { entryPoint: t('settings.ssoEntryPointInvalid') }
      : {}),
    ...(checks('issuer') && enabled && issuer.trim() === ''
      ? { issuer: t('validation.required') }
      : {}),
    ...(checks('cert') && enabled && cert.trim() === '' && !certSet
      ? { cert: t('validation.required') }
      : {}),
    ...(holdsPrivateKey(cert) ? { cert: t('errors.CERTIFICATE_ONLY') } : {}),
    ...(checks('autoProvision', 'defaultRoleId') && enabled && autoProvision && defaultRoleId === ''
      ? { defaultRoleId: t('settings.ssoDefaultRoleRequired') }
      : {}),
    ...(checks('allowedDomains') && wrongDomain != null
      ? { allowedDomains: t('settings.ssoDomainInvalid', { domain: wrongDomain }) }
      : {}),
  };
  // Only the server can read the certificate.
  const { errors: refused } = useFormErrors(mutation, {}, { ...form });
  const certRefused = refused['cert'] != null ? t('settings.ssoCertInvalid') : undefined;
  const fieldError = (field: SsoErrorField): string | undefined =>
    (submitted ? localErrors[field] : undefined) ?? (field === 'cert' ? certRefused : undefined);

  // A refused value is always on the page, also while single sign-on is being switched off.
  const showFields =
    enabled || (submitted && Object.keys(localErrors).length > 0) || certRefused != null;

  function handleSave(): void {
    setSubmitted(true);
    if (Object.keys(localErrors).length > 0) {
      mutation.reset();
      return;
    }
    if (needsProof && proof == null) {
      setProofAsked(true);
      return;
    }
    // The edited fields only: the API keeps the others and checks the result.
    // A default the form shows for a value that is not stored goes with them.
    const payload: Record<string, unknown> = {
      ...(stored?.['sso.issuer'] == null ? { issuer: current.issuer } : {}),
      ...(stored?.['sso.attributeMapping'] == null
        ? { attributeMapping: current.attributeMapping }
        : {}),
      ...changedFields(
        { ...current, provider },
        { ...protectedOf(taken), provider: taken.provider },
      ),
    };
    if (certEdited) {
      payload['cert'] = cert;
    }
    if (needsProof && proof != null) payload['proof'] = proof;
    const sent = form;
    mutation.mutate(payload, {
      onSuccess: () => {
        // The reload never returns the certificate: clear what was typed.
        takeNextLoad({ ...sent, cert: '' });
        setBaseline({ ...sent, cert: '' });
        setCert('');
      },
    });
  }

  const expiresAt = stored?.['sso.certExpiresAt'];
  const certHelp =
    typeof expiresAt === 'string'
      ? `${t('settings.ssoCertSet')} ${t(
          new Date(expiresAt) < new Date() ? 'settings.ssoCertExpired' : 'settings.ssoCertExpires',
          { date: formatDate(expiresAt, timezone) },
        )}`
      : t('settings.ssoCertSet');

  const callbackUrl = `${window.location.origin}/v1/auth/sso/callback`;

  // Without the stored settings the form would show single sign-on as off.
  if (isLoadingError) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t('settings.sso')}</CardTitle>
        </CardHeader>
        <CardContent>
          <SettingsLoadError
            error={error}
            onRetry={() => {
              void refetch();
            }}
          />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.sso')}</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSave();
          }}
          noValidate
          className="space-y-4"
        >
          <p className="text-sm text-muted-foreground">{t('settings.ssoDescription')}</p>
          <fieldset disabled={!canWrite} className="space-y-4">
            <ToggleRow label={t('settings.ssoEnabled')} checked={enabled} onChange={setEnabled} />

            {showFields && (
              <div className="grid gap-4">
                {/* Provider */}
                <FormField id="sso-provider-select" label={t('settings.ssoProvider')}>
                  <Select
                    id="sso-provider-select"
                    value={provider}
                    onChange={(e) => {
                      setProvider(e.target.value);
                    }}
                  >
                    <option value="">-</option>
                    <option value="okta">Okta</option>
                    <option value="azure-ad">Azure AD</option>
                    <option value="google-workspace">Google Workspace</option>
                    <option value="custom">Custom</option>
                  </Select>
                </FormField>

                {/* Entry Point URL */}
                <FormField
                  id="sso-entry-point"
                  label={t('settings.ssoEntryPoint')}
                  error={fieldError('entryPoint')}
                  help={
                    entryPointWrong && localErrors.entryPoint == null
                      ? t('settings.ssoEntryPointInsecure')
                      : undefined
                  }
                >
                  <Input
                    id="sso-entry-point"
                    value={entryPoint}
                    onChange={(e) => {
                      setEntryPoint(e.target.value);
                    }}
                    placeholder="https://your-idp.example.com/sso/saml"
                  />
                </FormField>

                {/* SP Entity ID */}
                <FormField
                  id="sso-issuer"
                  label={t('settings.ssoIssuer')}
                  error={fieldError('issuer')}
                >
                  <Input
                    id="sso-issuer"
                    value={issuer}
                    onChange={(e) => {
                      setIssuer(e.target.value);
                    }}
                  />
                </FormField>

                {/* IdP Certificate */}
                <FormField
                  id="sso-cert"
                  label={t('settings.ssoCert')}
                  help={certSet && cert === '' ? certHelp : undefined}
                  error={fieldError('cert')}
                >
                  <Textarea
                    id="sso-cert"
                    value={cert}
                    onChange={(e) => {
                      setCert(e.target.value);
                    }}
                    placeholder={certSet ? '********' : '-----BEGIN CERTIFICATE-----'}
                    rows={4}
                  />
                </FormField>

                {/* ACS Callback URL (read-only) */}
                <FormField id="sso-callback-url" label={t('settings.ssoCallbackUrl')} as="custom">
                  <div className="grid grid-cols-2 gap-2 [&>*:last-child:nth-child(odd)]:col-span-2 sm:flex">
                    <Input
                      id="sso-callback-url"
                      value={callbackUrl}
                      readOnly
                      className="bg-muted"
                    />
                    <CopyButton value={callbackUrl} size="icon" />
                  </div>
                </FormField>

                {/* Auto-Provision */}
                <ToggleRow
                  label={t('settings.ssoAutoProvision')}
                  checked={autoProvision}
                  onChange={setAutoProvision}
                />

                {/* Default Role */}
                {autoProvision && !canReadRoles && (
                  <FormField
                    id="sso-default-role-select"
                    label={t('settings.ssoDefaultRole')}
                    as="group"
                    error={fieldError('defaultRoleId')}
                  >
                    <MissingPermissionNote permission="users:read" />
                  </FormField>
                )}
                {autoProvision && canReadRoles && (
                  <FormField
                    id="sso-default-role-select"
                    label={t('settings.ssoDefaultRole')}
                    error={fieldError('defaultRoleId')}
                  >
                    <Select
                      id="sso-default-role-select"
                      value={defaultRoleId}
                      onChange={(e) => {
                        setDefaultRoleId(e.target.value);
                      }}
                    >
                      <option value="">-</option>
                      {(rolesData ?? [])
                        .filter(
                          (role) =>
                            role.name !== FLEET_MANAGER_ROLE_NAME &&
                            role.name !== FINANCE_ROLE_NAME,
                        )
                        .map((role) => (
                          <option key={role.id} value={role.id}>
                            {roleLabel(role.name, t)}
                          </option>
                        ))}
                    </Select>
                  </FormField>
                )}

                {/* Allowed Domains */}
                <FormField
                  id="sso-allowed-domains"
                  label={t('settings.ssoAllowedDomains')}
                  help={t('settings.ssoAllowedDomainsHint')}
                  error={fieldError('allowedDomains')}
                >
                  <Input
                    id="sso-allowed-domains"
                    value={allowedDomains}
                    onChange={(e) => {
                      setAllowedDomains(e.target.value);
                    }}
                    placeholder="example.com"
                  />
                </FormField>

                {/* Attribute Mapping */}
                <div className="grid gap-4">
                  <SectionHeading title={t('settings.ssoAttributeMapping')} />
                  <FormField id="sso-attr-email" label={t('settings.ssoAttrEmail')}>
                    <Input
                      id="sso-attr-email"
                      value={attrEmail}
                      onChange={(e) => {
                        setAttrEmail(e.target.value);
                      }}
                    />
                  </FormField>
                  <FormField id="sso-attr-first-name" label={t('settings.ssoAttrFirstName')}>
                    <Input
                      id="sso-attr-first-name"
                      value={attrFirstName}
                      onChange={(e) => {
                        setAttrFirstName(e.target.value);
                      }}
                    />
                  </FormField>
                  <FormField id="sso-attr-last-name" label={t('settings.ssoAttrLastName')}>
                    <Input
                      id="sso-attr-last-name"
                      value={attrLastName}
                      onChange={(e) => {
                        setAttrLastName(e.target.value);
                      }}
                    />
                  </FormField>
                </div>
              </div>
            )}

            {needsProof && (
              <FactorProofField
                key={`sso-${String(proofRound)}`}
                idPrefix="sso-proof"
                kinds={proofKinds}
                codeMethod={mfaStatus?.mfaMethod ?? null}
                description={t('settings.ssoProofHint')}
                onChange={setProof}
                rejection={proofFailure}
                showMissing={proofAsked}
              />
            )}
          </fieldset>

          <SaveButton access={canWrite} isPending={mutation.isPending} />
          {canWrite && unsaved && (
            <p className="text-sm text-muted-foreground">{t('settings.unsavedChanges')}</p>
          )}

          {mutation.isSuccess && !unsaved && <SavedMessage>{t('settings.ssoSaved')}</SavedMessage>}
          {mutation.isError && certRefused == null && (
            <SaveError>{saveError !== '' ? saveError : t('settings.ssoSaveFailed')}</SaveError>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
