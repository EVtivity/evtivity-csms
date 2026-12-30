// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { timezoneLabel } from '@evtivity/lib/timezone-options';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { EditButton } from '@/components/edit-button';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { Input } from '@/components/ui/input';
import { LANGUAGES, LanguageSelect } from '@/components/ui/language-select';
import { DistanceUnitSelect, useDistanceUnitLabel } from '@/components/ui/distance-unit-select';
import { TimezoneSelect } from '@/components/ui/timezone-select';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { TabsContent } from '@/components/ui/tabs';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { optionalEmailError } from '@/lib/field-checks';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/timezone';
import { MfaResetPanel } from '@/components/user/MfaResetPanel';
import { DriverPortalAccessCard, type PortalAccess } from './DriverPortalAccessCard';
import { DriverPncContractsCard } from './DriverPncContractsCard';
import { DriverBillingCard, type DriverBilling } from './DriverBillingCard';
import { DriverBillingAddressCard } from './DriverBillingAddressCard';
import { DriverInvoiceTemplateCard } from './DriverInvoiceTemplateCard';
import { DriverEraseCard } from './DriverEraseCard';
import { AvatarField } from '@/components/avatar/AvatarField';
import type { AvatarData } from '@/components/AccountAvatar';
import { useToast } from '@/components/ui/toast';
import { useHasPermission } from '@/lib/auth';
import { applyAvatarChoice, driverAvatarPath, type AvatarChoice } from '@/lib/avatar';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface Driver {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  language: string;
  distanceUnit?: string;
  timezone?: string;
  isActive: boolean;
  /** Tokens the deactivation of the driver turned off. */
  tokensRevokedWithDriver?: Array<{
    id: string;
    idToken: string;
    tokenType: string;
    label: string | null;
  }>;
  erasedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  portalAccess?: PortalAccess;
  mfaEnabled?: boolean;
  mfaMethod?: string | null;
  passkeyCount?: number;
  billing?: DriverBilling;
  avatar?: AvatarData | null;
  invoiceTemplateId?: string | null;
}

export interface DriverDetailsTabProps {
  driver: Driver;
  timezone: string;
}

function driverForm(driver: Driver) {
  return {
    firstName: driver.firstName,
    lastName: driver.lastName,
    email: driver.email ?? '',
    phone: driver.phone ?? '',
    language: driver.language,
    distanceUnit: driver.distanceUnit ?? 'miles',
    driverTimezone: driver.timezone ?? 'America/New_York',
    isActive: driver.isActive,
  };
}

function driverBody(form: ReturnType<typeof driverForm>) {
  return {
    firstName: form.firstName,
    lastName: form.lastName,
    // An emptied field removes the stored value.
    email: form.email.trim() !== '' ? form.email.trim() : null,
    phone: form.phone.trim() !== '' ? form.phone.trim() : null,
    language: form.language,
    distanceUnit: form.distanceUnit,
    timezone: form.driverTimezone,
    isActive: form.isActive,
  };
}

export function DriverDetailsTab({ driver, timezone }: DriverDetailsTabProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const canWrite = useHasPermission('drivers:write');
  const distanceUnitLabel = useDistanceUnitLabel();

  const [editing, setEditing] = useState(false);
  const [form, setForm, , base] = useLoadedValues(driverForm(driver), undefined, {
    recordId: editing ? driver.id : 'closed',
  });
  const { firstName, lastName, email, phone, language, distanceUnit, driverTimezone, isActive } =
    form;
  const setField = fieldSetter(setForm);
  const setFirstName = setField('firstName');
  const setLastName = setField('lastName');
  const setEmail = setField('email');
  const setPhone = setField('phone');
  const setLanguage = setField('language');
  const setDistanceUnit = setField('distanceUnit');
  const setDriverTimezone = setField('driverTimezone');
  const setIsActive = setField('isActive');
  const [reactivateTokenIds, setReactivateTokenIds] = useState<ReadonlySet<string>>(new Set());
  const canWriteTokens = useHasPermission('tokens:write');
  const [hasSubmittedEdit, setHasSubmittedEdit] = useState(false);

  const updateMutation = useMutation({
    mutationFn: (body: {
      firstName?: string;
      lastName?: string;
      email?: string | null;
      phone?: string | null;
      language?: string;
      distanceUnit?: string;
      timezone?: string;
      isActive?: boolean;
      reactivateTokenIds?: string[];
    }) => api.patch<Driver>(`/v1/drivers/${driver.id}`, body),
    onSuccess: () => {
      // The prefix also refreshes the tokens a deactivation turned off.
      void queryClient.invalidateQueries({ queryKey: ['drivers'] });
      setEditing(false);
      setHasSubmittedEdit(false);
    },
  });

  // A driver with portal access signs in with the email, so it cannot be removed.
  const emailRequired = driver.portalAccess?.status === 'active';

  function startEdit(): void {
    // An RFID card comes back only when a person chooses it.
    setReactivateTokenIds(new Set());
    updateMutation.reset();
    setEditing(true);
  }

  function getEditValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (firstName.trim() === '') {
      errors.firstName = t('validation.required');
    }
    if (lastName.trim() === '') {
      errors.lastName = t('validation.required');
    }
    if (emailRequired && email.trim() === '') {
      errors.email = t('validation.required');
    } else if (email !== base.email) {
      const wrong = optionalEmailError(t, email);
      if (wrong != null) errors.email = wrong;
    }
    return errors;
  }

  // A reactivation can bring back the tokens that were revoked with the driver.
  const revokedTokens = driver.tokensRevokedWithDriver ?? [];
  const offersTokens = isActive && revokedTokens.length > 0 && canWriteTokens;

  const editErrors = getEditValidationErrors();

  /** The avatar is stored at once, apart from the form's Save (drivers:write). */
  async function saveAvatar(choice: AvatarChoice): Promise<void> {
    await applyAvatarChoice(driverAvatarPath(driver.id), choice);
    toast({
      title: t(choice.kind === 'remove' ? 'avatar.removed' : 'avatar.saved'),
      variant: 'success',
    });
    // The driver page, the driver list and fleet member rows show it.
    void queryClient.invalidateQueries({ queryKey: ['drivers'] });
    void queryClient.invalidateQueries({ queryKey: ['fleets'] });
  }

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmittedEdit(true);
    if (Object.keys(editErrors).length > 0) return;
    const edited = changedFields(driverBody(form), driverBody(base));
    const reactivates = offersTokens && reactivateTokenIds.size > 0;
    updateMutation.mutate({
      ...edited,
      // The tokens come back only with the driver.
      ...(reactivates ? { isActive, reactivateTokenIds: [...reactivateTokenIds] } : {}),
    });
  }

  return (
    <TabsContent value="details">
      {/* An erased driver is an anonymized stub that cannot change. */}
      <TabPanel
        data-testid="driver-details-card"
        title={t('common.details')}
        actions={
          !editing && driver.erasedAt == null ? (
            <EditButton access="drivers:write" label={t('common.edit')} onClick={startEdit} />
          ) : undefined
        }
      >
        {editing ? (
          <form onSubmit={handleSave} noValidate className="space-y-4">
            <AvatarField
              avatar={driver.avatar}
              firstName={driver.firstName}
              lastName={driver.lastName}
              description={t('avatar.editDescriptionDriver')}
              access="drivers:write"
              {...(canWrite ? { onSave: saveAvatar } : {})}
            />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="edit-first"
                label={t('drivers.firstName')}
                error={hasSubmittedEdit && editErrors.firstName}
              >
                <Input
                  id="edit-first"
                  value={firstName}
                  onChange={(e) => {
                    setFirstName(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="edit-last"
                label={t('drivers.lastName')}
                error={hasSubmittedEdit && editErrors.lastName}
              >
                <Input
                  id="edit-last"
                  value={lastName}
                  onChange={(e) => {
                    setLastName(e.target.value);
                  }}
                />
              </FormField>
            </div>
            <FormField
              id="edit-email"
              label={t('common.email')}
              error={hasSubmittedEdit && editErrors.email}
            >
              <Input
                id="edit-email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                }}
              />
            </FormField>
            <FormField id="edit-phone" label={t('drivers.phone')}>
              <Input
                id="edit-phone"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                }}
              />
            </FormField>
            <FormField id="edit-language" label={t('drivers.language')} as="custom">
              <LanguageSelect id="edit-language" value={language} onChange={setLanguage} />
              <p className="text-sm text-muted-foreground">{t('drivers.languageHelp')}</p>
            </FormField>
            <FormField id="edit-distance-unit" label={t('drivers.distanceUnit')} as="custom">
              <DistanceUnitSelect
                id="edit-distance-unit"
                value={distanceUnit}
                onChange={setDistanceUnit}
              />
              <p className="text-sm text-muted-foreground">{t('drivers.distanceUnitHelp')}</p>
            </FormField>
            <FormField id="edit-timezone" label={t('drivers.timezone')} as="custom">
              <TimezoneSelect
                id="edit-timezone"
                value={driverTimezone}
                onChange={setDriverTimezone}
              />
              <p className="text-sm text-muted-foreground">{t('drivers.timezoneHelp')}</p>
            </FormField>
            <div className="space-y-2">
              <CheckboxField
                id="edit-active"
                label={t('common.active')}
                checked={isActive}
                onChange={(e) => {
                  setIsActive(e.target.checked);
                }}
              />
              <p className="text-sm text-muted-foreground">{t('drivers.activeHelp')}</p>
            </div>
            {offersTokens && (
              <FormField
                id="edit-reactivate-tokens"
                label={t('drivers.reactivateTokens')}
                help={t('drivers.reactivateTokensHelp')}
                as="group"
              >
                <div className="space-y-2">
                  {revokedTokens.map((token) => (
                    <CheckboxField
                      key={token.id}
                      id={`edit-reactivate-${token.id}`}
                      labelClassName="font-normal wrap-anywhere"
                      label={`${
                        token.label != null && token.label !== '' ? `${token.label}, ` : ''
                      }${token.idToken} (${token.tokenType})`}
                      checked={reactivateTokenIds.has(token.id)}
                      onChange={(e) => {
                        const next = new Set(reactivateTokenIds);
                        if (e.target.checked) next.add(token.id);
                        else next.delete(token.id);
                        setReactivateTokenIds(next);
                      }}
                    />
                  ))}
                </div>
              </FormField>
            )}
            {updateMutation.isError && <SaveError error={updateMutation.error} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  setEditing(false);
                  setHasSubmittedEdit(false);
                }}
              />
              <SaveButton access="drivers:write" isPending={updateMutation.isPending} />
            </div>
          </form>
        ) : (
          <DescriptionList layout="grid">
            <DescriptionItem label={t('drivers.firstName')}>{driver.firstName}</DescriptionItem>
            <DescriptionItem label={t('drivers.lastName')}>{driver.lastName}</DescriptionItem>
            <DescriptionItem label={t('common.email')}>
              {driver.email ?? t('common.na')}
            </DescriptionItem>
            <DescriptionItem label={t('drivers.phone')}>
              {driver.phone ?? t('common.na')}
            </DescriptionItem>
            <DescriptionItem label={t('drivers.language')}>
              {LANGUAGES.find((lang) => lang.code === driver.language)?.label ?? driver.language}
            </DescriptionItem>
            {driver.timezone != null && (
              <DescriptionItem label={t('drivers.timezone')}>
                {timezoneLabel(driver.timezone, i18n.language)}
              </DescriptionItem>
            )}
            {driver.distanceUnit != null && (
              <DescriptionItem label={t('drivers.distanceUnit')}>
                {distanceUnitLabel(driver.distanceUnit)}
              </DescriptionItem>
            )}
            <DescriptionItem label={t('common.status')}>
              <Badge variant={driver.isActive ? 'default' : 'outline'}>
                {driver.isActive ? t('common.active') : t('common.inactive')}
              </Badge>
            </DescriptionItem>
            <DescriptionItem label={t('common.created')}>
              {formatDateTime(driver.createdAt, timezone)}
            </DescriptionItem>
            <DescriptionItem label={t('common.lastUpdated')}>
              {formatDateTime(driver.updatedAt, timezone)}
            </DescriptionItem>
          </DescriptionList>
        )}
      </TabPanel>
      <DriverBillingCard billing={driver.billing} />
      <DriverBillingAddressCard driver={driver} />
      <DriverInvoiceTemplateCard driver={driver} />
      <DriverPortalAccessCard driver={driver} timezone={timezone} />
      <MfaResetPanel
        subject="driver"
        resetPath={`/v1/drivers/${driver.id}/mfa/reset`}
        queryKey={['drivers', driver.id]}
        mfaEnabled={driver.mfaEnabled === true}
        mfaMethod={driver.mfaMethod ?? null}
        passkeyCount={driver.passkeyCount ?? 0}
        canWrite={canWrite}
      />
      <DriverPncContractsCard driverId={driver.id} timezone={timezone} />
      <DriverEraseCard driver={driver} timezone={timezone} />
    </TabsContent>
  );
}
