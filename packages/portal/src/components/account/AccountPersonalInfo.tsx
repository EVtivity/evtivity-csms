// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { focusManager, useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { LANGUAGES } from '@/components/ui/language-select';
import { useAuth, type Driver } from '@/lib/auth';
import { api, getApiErrorCode, getApiErrorFieldDetails } from '@/lib/api';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { usePhoneInput } from '@/hooks/use-phone-input';
import { getErrorMessage } from '@/lib/error-message';
import { TimezoneSelect } from '@/components/ui/timezone-select';
import { DistanceUnitSelect } from '@/components/ui/distance-unit-select';
import { useCompanyPriceDisplay } from '@/hooks/use-price-display';
import { isPriceDisplay, type PriceDisplay } from '@evtivity/lib/price-display';
import { isUiTheme, UI_THEMES, type UiTheme } from '@evtivity/lib/ui-theme';
import { proofRejection, type ProofRejection } from '@/components/FactorProofField';
import { MFA_STATUS_KEY, type PortalMfaStatus } from '@/lib/mfa-status';
import { useDriverAvatar } from '@/lib/avatar';
import { AvatarField } from './AvatarEditor';
import { SavedMessage } from '@/components/saved-message';
import {
  PhoneChangeProof,
  phoneChangeNeedsProof,
  type PhoneChangeExtras,
} from './PhoneChangeProof';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

/** i18n key suffix of each theme (`profile.uiTheme<Suffix>`). */
const THEME_KEY: Record<UiTheme, 'Default' | 'Soft' | 'HighContrast'> = {
  default: 'Default',
  soft: 'Soft',
  'high-contrast': 'HighContrast',
};

/** The longest name the API takes. */
const NAME_MAX_LENGTH = 100;

interface ProfileForm {
  firstName: string;
  lastName: string;
  language: string;
  timezone: string;
  themePreference: 'light' | 'dark';
  uiTheme: UiTheme;
  distanceUnit: 'miles' | 'km';
  /** Null follows the company setting. */
  priceDisplay: PriceDisplay | null;
}

function toForm(
  driver: Driver | null,
  theme: ProfileForm['themePreference'],
  uiTheme: UiTheme,
): ProfileForm {
  return {
    firstName: driver?.firstName ?? '',
    lastName: driver?.lastName ?? '',
    language: driver?.language ?? 'en',
    timezone: driver?.timezone ?? 'America/New_York',
    themePreference: driver?.themePreference ?? theme,
    uiTheme: isUiTheme(driver?.uiTheme) ? driver.uiTheme : uiTheme,
    distanceUnit: driver?.distanceUnit ?? 'miles',
    priceDisplay: driver?.priceDisplay ?? null,
  };
}

export function AccountPersonalInfo(): React.JSX.Element {
  const { t } = useTranslation();
  const driver = useAuth((s) => s.driver);
  const { data: avatar } = useDriverAvatar();
  const hydrate = useAuth((s) => s.hydrate);
  const applyLanguageLocal = useAuth((s) => s.applyLanguageLocal);
  const applyTimezoneLocal = useAuth((s) => s.applyTimezoneLocal);
  const applyThemeLocal = useAuth((s) => s.applyThemeLocal);
  const applyDistanceUnitLocal = useAuth((s) => s.applyDistanceUnitLocal);
  const authTheme = useAuth((s) => s.theme);
  const applyUiThemeLocal = useAuth((s) => s.applyUiThemeLocal);
  const authUiTheme = useAuth((s) => s.uiTheme);

  // The app and an operator change the same profile: read it when the form opens and when the
  // driver comes back to the page.
  const refreshDriver = useAuth((s) => s.refreshDriver);
  useEffect(() => {
    void refreshDriver();
    return focusManager.subscribe((focused) => {
      if (focused) void refreshDriver();
    });
  }, [refreshDriver]);

  const [form, setForm, takeNextLoad, base] = useLoadedValues(
    toForm(driver, authTheme, authUiTheme),
    undefined,
    { recordId: driver?.id ?? '' },
  );
  const setField = fieldSetter(setForm);
  const phone = usePhoneInput(driver?.phone);
  // A refusal of the number by the server, shown under the field until an edit.
  const [phoneServerError, setPhoneServerError] = useState(false);
  const companyPriceDisplay = useCompanyPriceDisplay();
  const [profileMsg, setProfileMsg] = useState('');
  const [profileSaved, setProfileSaved] = useState(false);
  const [profileLoading, setProfileLoading] = useState(false);
  const [phoneExtras, setPhoneExtras] = useState<PhoneChangeExtras | null>(null);
  const [phoneRejection, setPhoneRejection] = useState<ProofRejection | null>(null);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const { data: mfaStatus } = useQuery({
    queryKey: MFA_STATUS_KEY,
    queryFn: () => api.get<PortalMfaStatus>('/v1/portal/driver/mfa'),
  });
  const onPhoneExtras = useCallback((extras: PhoneChangeExtras | null) => {
    setPhoneExtras(extras);
  }, []);

  // SMS codes go to this number: changing it with a factor on the account needs a confirmation.
  const phoneNeedsProof = phone.edited && phoneChangeNeedsProof(mfaStatus);

  const nameError = (name: string): string | undefined =>
    name.trim() === ''
      ? t('validation.required')
      : name.length > NAME_MAX_LENGTH
        ? t('validation.maxLength', { max: NAME_MAX_LENGTH })
        : undefined;
  const nameErrors = { first: nameError(form.firstName), last: nameError(form.lastName) };

  // eslint-disable-next-line @typescript-eslint/no-deprecated
  async function handleProfileUpdate(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setProfileMsg('');
    setProfileSaved(false);
    setHasSubmitted(true);
    if (phone.invalid || nameErrors.first != null || nameErrors.last != null) return;
    if (phoneNeedsProof && phoneExtras == null) return;
    const extras = phoneNeedsProof && phoneExtras != null ? phoneExtras : {};
    setProfileLoading(true);
    try {
      // Single PATCH persists everything; local-only Zustand updates run the
      // client-side side effects (i18n bundle load, theme class swap) without
      // additional round-trips.
      await api.patch('/v1/portal/driver/profile', {
        // Only the edited fields: one an operator changed meanwhile stays.
        ...changedFields(form, base),
        ...(phone.edited ? { phone: phone.toSend } : {}),
        ...extras,
      });
      if (form.language !== driver?.language) {
        await applyLanguageLocal(form.language);
      }
      if (form.timezone !== driver?.timezone) {
        applyTimezoneLocal(form.timezone);
      }
      if (form.themePreference !== authTheme) {
        applyThemeLocal(form.themePreference);
      }
      if (form.uiTheme !== authUiTheme) {
        applyUiThemeLocal(form.uiTheme);
      }
      if (form.distanceUnit !== driver?.distanceUnit) {
        applyDistanceUnitLocal(form.distanceUnit);
      }
      takeNextLoad(form);
      hydrate();
      setHasSubmitted(false);
      setPhoneExtras(null);
      setProfileSaved(true);
    } catch (err) {
      // Each proof works once: the confirmation asks for what the failure used up.
      if ('proof' in extras || 'phoneVerification' in extras) {
        setPhoneRejection(proofRejection(err));
      }
      if (
        getApiErrorCode(err) === 'VALIDATION_ERROR' &&
        getApiErrorFieldDetails(err)['phone'] != null
      ) {
        setPhoneServerError(true);
      } else setProfileMsg(getErrorMessage(err, t, 'profile.profileUpdateFailed'));
    } finally {
      setProfileLoading(false);
    }
  }

  const phoneError = (hasSubmitted && phone.invalid) || phoneServerError;

  return (
    <form noValidate onSubmit={(e) => void handleProfileUpdate(e)} className="space-y-4">
      <AvatarField
        avatar={avatar}
        firstName={driver?.firstName}
        lastName={driver?.lastName}
        mode="live"
      />
      <FormField id="acctEmail" label={t('profile.email')}>
        <Input id="acctEmail" value={driver?.email ?? ''} disabled />
      </FormField>
      <div className="grid grid-cols-2 gap-3 items-start">
        <FormField
          id="acctFirst"
          label={t('profile.firstName')}
          error={hasSubmitted ? nameErrors.first : undefined}
        >
          <Input
            id="acctFirst"
            value={form.firstName}
            onChange={(e) => {
              setField('firstName')(e.target.value);
            }}
          />
        </FormField>
        <FormField
          id="acctLast"
          label={t('profile.lastName')}
          error={hasSubmitted ? nameErrors.last : undefined}
        >
          <Input
            id="acctLast"
            value={form.lastName}
            onChange={(e) => {
              setField('lastName')(e.target.value);
            }}
          />
        </FormField>
      </div>
      <FormField id="acctPhone" label={t('profile.phone')} as="custom">
        <Input
          id="acctPhone"
          type="tel"
          value={phone.value}
          aria-invalid={phoneError ? true : undefined}
          invalid={phoneError}
          onChange={(e) => {
            phone.onChange(e.target.value);
            setPhoneServerError(false);
          }}
          onBlur={phone.onBlur}
        />
        {phoneError && <FieldError>{t('validation.phone')}</FieldError>}
        {phoneNeedsProof && mfaStatus != null && !phone.invalid && (
          <PhoneChangeProof
            phone={phone.toSend}
            status={mfaStatus}
            onChange={onPhoneExtras}
            rejection={phoneRejection}
            showMissing={hasSubmitted}
          />
        )}
      </FormField>

      <hr className="border-border" />

      <FormField id="acctLang" label={t('profile.language')}>
        <Select
          id="acctLang"
          value={form.language}
          onChange={(e) => {
            setField('language')(e.target.value);
          }}
        >
          {LANGUAGES.map((lang) => (
            <option key={lang.code} value={lang.code}>
              {lang.label}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="acctTz" label={t('profile.timezone')}>
        <TimezoneSelect id="acctTz" value={form.timezone} onChange={setField('timezone')} />
      </FormField>
      <FormField id="acctUiTheme" label={t('profile.uiTheme')} as="custom">
        <Select
          id="acctUiTheme"
          value={form.uiTheme}
          aria-describedby="acctUiThemeDescription"
          onChange={(e) => {
            setField('uiTheme')(e.target.value as UiTheme);
          }}
        >
          {UI_THEMES.map((theme) => (
            <option key={theme} value={theme}>
              {t(`profile.uiTheme${THEME_KEY[theme]}`)}
            </option>
          ))}
        </Select>
        <p id="acctUiThemeDescription" className="text-sm text-muted-foreground">
          {t(`profile.uiTheme${THEME_KEY[form.uiTheme]}Description`)}
        </p>
      </FormField>
      <FormField id="acctTheme" label={t('profile.theme')}>
        <Select
          id="acctTheme"
          value={form.themePreference}
          onChange={(e) => {
            setField('themePreference')(e.target.value as 'light' | 'dark');
          }}
        >
          <option value="light">{t('profile.themeLight')}</option>
          <option value="dark">{t('profile.themeDark')}</option>
        </Select>
      </FormField>
      <FormField id="acctDistance" label={t('profile.distanceUnit')}>
        <DistanceUnitSelect
          id="acctDistance"
          value={form.distanceUnit}
          onChange={setField('distanceUnit')}
        />
      </FormField>
      <FormField
        id="acctPriceDisplay"
        label={t('profile.priceDisplay')}
        help={t('profile.priceDisplayHelper')}
      >
        <Select
          id="acctPriceDisplay"
          value={form.priceDisplay ?? ''}
          onChange={(e) => {
            setField('priceDisplay')(isPriceDisplay(e.target.value) ? e.target.value : null);
          }}
        >
          <option value="">
            {t('profile.priceDisplayDefault', {
              // "..." until the company setting has loaded.
              value:
                companyPriceDisplay == null
                  ? '...'
                  : t(
                      companyPriceDisplay === 'gross'
                        ? 'profile.priceDisplayGross'
                        : 'profile.priceDisplayNet',
                    ),
            })}
          </option>
          <option value="gross">{t('profile.priceDisplayGross')}</option>
          <option value="net">{t('profile.priceDisplayNet')}</option>
        </Select>
      </FormField>

      <Button type="submit" className="relative w-full" disabled={profileLoading}>
        <ButtonPendingLabel pending={profileLoading}>{t('common.save')}</ButtonPendingLabel>
      </Button>
      {profileSaved && <SavedMessage>{t('profile.profileUpdated')}</SavedMessage>}
      {profileMsg !== '' && <SaveError>{profileMsg}</SaveError>}
    </form>
  );
}
