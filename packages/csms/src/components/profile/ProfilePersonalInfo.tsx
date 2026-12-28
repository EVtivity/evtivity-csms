// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { timezoneLabel } from '@evtivity/lib/timezone-options';
import { TimezoneSelect } from '@/components/ui/timezone-select';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { roleLabel } from '@/lib/role-label';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { EditButton } from '@/components/edit-button';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/timezone';
import { LANGUAGES, LanguageSelect } from '@/components/ui/language-select';
import type { UserMe } from '@/pages/Profile';
import { proofRejection, type ProofRejection } from '@/components/FactorProofField';
import { getErrorMessage } from '@/lib/error-message';
import { AvatarField } from '@/components/avatar/AvatarField';
import { useToast } from '@/components/ui/toast';
import { applyAvatarChoice, OWN_AVATAR_PATH, type AvatarChoice } from '@/lib/avatar';
import { useMfaStatus } from './mfa-status';
import {
  PhoneChangeProof,
  phoneChangeNeedsProof,
  type PhoneChangeExtras,
} from './PhoneChangeProof';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

/** A phone number as the API compares it: trimmed, empty is none. */
function comparablePhone(phone: string | null | undefined): string | null {
  const trimmed = (phone ?? '').trim();
  return trimmed === '' ? null : trimmed;
}

const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

interface ProfilePersonalInfoProps {
  user: UserMe;
}

function profileForm(user: UserMe) {
  return {
    firstName: user.firstName ?? '',
    lastName: user.lastName ?? '',
    phone: user.phone ?? '',
    editLanguage: user.language,
    editTimezone: user.timezone,
  };
}

function profileBody(form: ReturnType<typeof profileForm>) {
  return {
    firstName: form.firstName,
    lastName: form.lastName,
    phone: form.phone.trim() || null,
    language: form.editLanguage,
    timezone: form.editTimezone,
  };
}

export function ProfilePersonalInfo({ user }: ProfilePersonalInfoProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const hydrate = useAuth((s) => s.hydrate);
  const applyLanguageLocal = useAuth((s) => s.applyLanguageLocal);
  const applyTimezoneLocal = useAuth((s) => s.applyTimezoneLocal);

  const [editing, setEditing] = useState(false);
  const [form, setForm, , base] = useLoadedValues(profileForm(user), undefined, {
    recordId: editing ? user.id : 'closed',
  });
  const { firstName, lastName, phone, editLanguage, editTimezone } = form;
  const setField = fieldSetter(setForm);
  const setFirstName = setField('firstName');
  const setLastName = setField('lastName');
  const setPhone = setField('phone');
  const setEditLanguage = setField('editLanguage');
  const setEditTimezone = setField('editTimezone');
  const [phoneExtras, setPhoneExtras] = useState<PhoneChangeExtras | null>(null);
  const [phoneRejection, setPhoneRejection] = useState<ProofRejection | null>(null);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const { data: mfaStatus } = useMfaStatus();
  const onPhoneExtras = useCallback((extras: PhoneChangeExtras | null) => {
    setPhoneExtras(extras);
  }, []);

  // SMS codes go to this number: changing it on an account with a factor needs a confirmation.
  const phoneChanged = comparablePhone(phone) !== comparablePhone(user.phone);
  const phoneNeedsProof = editing && phoneChanged && phoneChangeNeedsProof(mfaStatus);

  const updateMutation = useMutation({
    mutationFn: (
      body: {
        firstName?: string;
        lastName?: string;
        phone?: string | null;
        language?: string;
        timezone?: string;
      } & PhoneChangeExtras,
    ) => api.patch('/v1/users/me', body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['users', 'me'] });
      setEditing(false);
      hydrate();
    },
    onError: (err: unknown, body) => {
      // Each proof works once: the confirmation asks for what the failure used up.
      if (body.proof != null || body.phoneVerification != null) {
        setPhoneRejection(proofRejection(err));
      }
    },
  });

  function startEdit(): void {
    setPhoneExtras(null);
    setPhoneRejection(null);
    setHasSubmitted(false);
    updateMutation.reset();
    setEditing(true);
  }

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (phoneNeedsProof && phoneExtras == null) return;
    updateMutation.mutate(
      {
        ...changedFields(profileBody(form), profileBody(base)),
        ...(phoneNeedsProof && phoneExtras != null ? phoneExtras : {}),
      },
      {
        onSuccess: () => {
          if (editLanguage !== user.language) {
            void applyLanguageLocal(editLanguage);
          }
          if (editTimezone !== user.timezone) {
            applyTimezoneLocal(editTimezone);
          }
        },
      },
    );
  }

  const displayName = [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email;

  /** The own avatar is stored at once, apart from the form's Save. */
  async function saveAvatar(choice: AvatarChoice): Promise<void> {
    await applyAvatarChoice(OWN_AVATAR_PATH, choice);
    toast({
      title: t(choice.kind === 'remove' ? 'avatar.removed' : 'avatar.saved'),
      variant: 'success',
    });
    // The header user menu reads the same query.
    void queryClient.invalidateQueries({ queryKey: ['users', 'me'] });
    void queryClient.invalidateQueries({ queryKey: ['users'] });
  }

  return (
    <Card>
      <CardHeader
        variant="actions"
        title={t('profile.personalInfo')}
        actions={
          !editing && <EditButton access="self" label={t('common.edit')} onClick={startEdit} />
        }
      />
      <CardContent className="space-y-4">
        <AvatarField
          avatar={user.avatar}
          firstName={user.firstName}
          lastName={user.lastName}
          access="self"
          {...(editing ? { onSave: saveAvatar } : {})}
        />
        {editing ? (
          <form noValidate onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField id="edit-firstName" label={t('users.firstName')}>
                <Input
                  id="edit-firstName"
                  value={firstName}
                  onChange={(e) => {
                    setFirstName(e.target.value);
                  }}
                />
              </FormField>
              <FormField id="edit-lastName" label={t('users.lastName')}>
                <Input
                  id="edit-lastName"
                  value={lastName}
                  onChange={(e) => {
                    setLastName(e.target.value);
                  }}
                />
              </FormField>
            </div>
            <FormField id="edit-phone" label={t('users.phone')} as="custom">
              <Input
                id="edit-phone"
                type="tel"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                }}
                placeholder={t('users.phonePlaceholder')}
              />
              {phoneNeedsProof && mfaStatus != null && (
                <PhoneChangeProof
                  phone={phone}
                  status={mfaStatus}
                  onChange={onPhoneExtras}
                  rejection={phoneRejection}
                  showMissing={hasSubmitted}
                />
              )}
            </FormField>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField id="edit-language" label={t('profile.language')}>
                <LanguageSelect
                  id="edit-language"
                  value={editLanguage}
                  onChange={setEditLanguage}
                />
              </FormField>
              <FormField id="edit-timezone" label={t('profile.timezone')}>
                <TimezoneSelect
                  id="edit-timezone"
                  value={editTimezone}
                  onChange={setEditTimezone}
                />
              </FormField>
            </div>
            {updateMutation.isError && (
              <SaveError>
                {getErrorMessage(updateMutation.error, t, 'profile.profileUpdateFailed')}
              </SaveError>
            )}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  setEditing(false);
                }}
              />
              <SaveButton access="self" isPending={updateMutation.isPending} />
            </div>
          </form>
        ) : (
          <DescriptionList layout="grid">
            <DescriptionItem label={t('common.name')}>{displayName}</DescriptionItem>
            <DescriptionItem label={t('common.email')}>{user.email}</DescriptionItem>
            <DescriptionItem label={t('users.phone')}>{user.phone ?? '-'}</DescriptionItem>
            <DescriptionItem label={t('users.role')} valueClassName="font-normal">
              <Badge variant="outline">
                {user.role?.name != null ? roleLabel(user.role.name, t) : '-'}
              </Badge>
            </DescriptionItem>
            <DescriptionItem label={t('common.status')} valueClassName="font-normal">
              <Badge variant={user.isActive ? 'default' : 'secondary'}>
                {user.isActive ? t('common.active') : t('common.inactive')}
              </Badge>
            </DescriptionItem>
            <DescriptionItem label={t('profile.language')}>
              {LANGUAGES.find((o) => o.code === user.language)?.label ?? user.language}
            </DescriptionItem>
            <DescriptionItem label={t('profile.timezone')}>
              {timezoneLabel(user.timezone, i18n.language)}
            </DescriptionItem>
            <DescriptionItem label={t('users.lastLogin')}>
              {user.lastLoginAt != null ? formatDateTime(user.lastLoginAt, LOCAL_TZ) : '-'}
            </DescriptionItem>
            <DescriptionItem label={t('common.created')}>
              {formatDateTime(user.createdAt, LOCAL_TZ)}
            </DescriptionItem>
          </DescriptionList>
        )}
      </CardContent>
    </Card>
  );
}
