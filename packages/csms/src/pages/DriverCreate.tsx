// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { Input } from '@/components/ui/input';
import { LanguageSelect } from '@/components/ui/language-select';
import { DistanceUnitSelect } from '@/components/ui/distance-unit-select';
import { TimezoneSelect } from '@/components/ui/timezone-select';
import { Card, CardContent } from '@/components/ui/card';
import { useFormErrors } from '@/hooks/use-form-errors';
import { emailError } from '@/lib/field-checks';
import { api } from '@/lib/api';
import { PendingAvatarField } from '@/components/avatar/PendingAvatarField';
import { useToast } from '@/components/ui/toast';
import { useCreatedToast } from '@/components/saved-message';
import {
  applyAvatarChoice,
  avatarErrorText,
  driverAvatarPath,
  type AvatarChoice,
} from '@/lib/avatar';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface Driver {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  language: string;
}

interface CreateDriverBody {
  firstName: string;
  lastName: string;
  email?: string;
  phone?: string;
  language: string;
  timezone: string;
  distanceUnit: string;
}

/** The preferences new drivers start with (Settings > Company). */
interface DriverDefaults {
  timezone: string;
  distanceUnit: string;
  language: string;
}

export function DriverCreate(): React.JSX.Element {
  const { t } = useTranslation();
  const createdToast = useCreatedToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  // Null: the company default (below) until the user picks a value.
  const [languagePick, setLanguage] = useState<string | null>(null);
  const [timezonePick, setTimezone] = useState<string | null>(null);
  const [distanceUnitPick, setDistanceUnit] = useState<string | null>(null);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [avatar, setAvatar] = useState<AvatarChoice | null>(null);
  const { toast } = useToast();

  // The company defaults (Settings > Company) preselect the language,
  // timezone and distance unit; a value the user picks wins.
  const { data: defaults } = useQuery({
    queryKey: ['drivers', 'defaults'],
    queryFn: () => api.get<DriverDefaults>('/v1/drivers/defaults'),
    staleTime: 60_000,
  });
  const language = languagePick ?? defaults?.language ?? 'en';
  const timezone = timezonePick ?? defaults?.timezone ?? 'America/New_York';
  const distanceUnit = distanceUnitPick ?? defaults?.distanceUnit ?? 'miles';

  const createMutation = useCreateMutation({
    // The avatar is stored right after the driver exists; a failure there
    // keeps the new driver and says so (the Details tab can set it again).
    mutationFn: async (body: CreateDriverBody) => {
      const created = await api.post<Driver>('/v1/drivers', body);
      let avatarError: unknown = null;
      if (avatar != null) {
        try {
          await applyAvatarChoice(driverAvatarPath(created.id), avatar);
        } catch (err) {
          avatarError = err;
        }
      }
      return { created, avatarError };
    },
    onSuccess: ({ created, avatarError }) => {
      if (avatarError != null) {
        toast({
          title: t('avatar.applyFailed'),
          description: avatarErrorText(avatarError, t),
          variant: 'destructive',
        });
      }
      void queryClient.invalidateQueries({ queryKey: ['drivers'] });
      createdToast();
      void navigate(`/drivers/${created.id}`);
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!firstName.trim()) errors.firstName = t('validation.required');
    if (!lastName.trim()) errors.lastName = t('validation.required');
    const wrongEmail = email.trim() === '' ? t('validation.required') : emailError(t, email);
    if (wrongEmail != null) errors.email = wrongEmail;
    return errors;
  }

  const clientErrors = getValidationErrors();
  const { errors, saveError } = useFormErrors(createMutation, clientErrors, {
    firstName,
    lastName,
    email,
    phone,
    language,
    timezone,
    distanceUnit,
  });

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    const body: CreateDriverBody = { firstName, lastName, language, timezone, distanceUnit };
    if (email.trim() !== '') body.email = email;
    if (phone.trim() !== '') body.phone = phone;
    createMutation.mutate(body);
  }

  return (
    <DetailPage backTo="/drivers" title={t('drivers.createDriver')}>
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <PendingAvatarField
              choice={avatar}
              onChange={setAvatar}
              firstName={firstName}
              lastName={lastName}
              description={t('avatar.editDescriptionDriver')}
              hint={t('avatar.savedWithNewAccount')}
            />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="driver-firstName"
                label={t('drivers.firstName')}
                error={hasSubmitted && errors.firstName}
              >
                <Input
                  id="driver-firstName"
                  value={firstName}
                  onChange={(e) => {
                    setFirstName(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="driver-lastName"
                label={t('drivers.lastName')}
                error={hasSubmitted && errors.lastName}
              >
                <Input
                  id="driver-lastName"
                  value={lastName}
                  onChange={(e) => {
                    setLastName(e.target.value);
                  }}
                />
              </FormField>
            </div>
            <FormField
              id="driver-email"
              label={t('common.email')}
              error={hasSubmitted && errors.email}
            >
              <Input
                id="driver-email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                }}
              />
            </FormField>
            <FormField
              id="driver-phone"
              label={t('drivers.phone')}
              error={hasSubmitted && errors.phone}
            >
              <Input
                id="driver-phone"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                }}
              />
            </FormField>
            <FormField
              id="driver-language"
              label={t('drivers.language')}
              as="custom"
              error={hasSubmitted && errors.language}
            >
              <LanguageSelect id="driver-language" value={language} onChange={setLanguage} />
              <p className="text-sm text-muted-foreground">{t('drivers.languageHelp')}</p>
            </FormField>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="driver-timezone"
                label={t('drivers.timezone')}
                error={hasSubmitted && errors.timezone}
              >
                <TimezoneSelect
                  id="driver-timezone"
                  value={timezone}
                  onChange={(value) => {
                    setTimezone(value);
                  }}
                />
              </FormField>
              <FormField
                id="driver-distance-unit"
                label={t('drivers.distanceUnit')}
                as="custom"
                error={hasSubmitted && errors.distanceUnit}
              >
                <DistanceUnitSelect
                  id="driver-distance-unit"
                  value={distanceUnit}
                  onChange={(value) => {
                    setDistanceUnit(value);
                  }}
                />
                <p className="text-sm text-muted-foreground">{t('drivers.distanceUnitHelp')}</p>
              </FormField>
            </div>
            {createMutation.isError && <SaveError error={saveError} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  void navigate('/drivers');
                }}
              />
              <CreateButton
                label={t('common.create')}
                access="drivers:write"
                type="submit"
                disabled={createMutation.isPending}
              />
            </div>
          </form>
        </CardContent>
      </Card>
    </DetailPage>
  );
}
