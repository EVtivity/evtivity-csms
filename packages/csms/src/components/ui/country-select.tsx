// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ISO3166_ALPHA2_TO_ALPHA3, toIso3166Alpha2 } from '@evtivity/load-rules/country';
import { Select } from '@/components/ui/select';
import { uiLocale } from '@/lib/formatting';

interface CountrySelectProps {
  id?: string | undefined;
  /** Marks the control invalid (set by `FormField`). */
  invalid?: boolean | undefined;
  'aria-describedby'?: string | undefined;
  /** A stored country: an ISO code, or free text an older release stored. */
  value: string;
  onChange: (code: string) => void;
  disabled?: boolean | undefined;
}

/** Every ISO 3166-1 country by its name in the UI language; the value is the alpha-2 code. */
export function CountrySelect({
  id,
  invalid,
  'aria-describedby': describedBy,
  value,
  onChange,
  disabled,
}: CountrySelectProps): React.JSX.Element {
  const { t } = useTranslation();
  // The names follow the UI language.
  const locale = uiLocale();
  const options = useMemo(() => {
    const names = new Intl.DisplayNames([locale], { type: 'region' });
    return [...ISO3166_ALPHA2_TO_ALPHA3.keys()]
      .map((code) => ({ code, name: names.of(code) ?? code }))
      .sort((a, b) => a.name.localeCompare(b.name, locale));
  }, [locale]);
  const code = value.trim() === '' ? '' : (toIso3166Alpha2(value) ?? '');
  const unknown = value.trim() !== '' && code === '';
  return (
    <>
      <Select
        id={id}
        invalid={invalid}
        aria-describedby={describedBy}
        value={code}
        disabled={disabled}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      >
        <option value="">{t('settings.companyCountryNone')}</option>
        {options.map((o) => (
          <option key={o.code} value={o.code}>
            {o.name}
          </option>
        ))}
      </Select>
      {unknown && (
        <p className="text-xs text-destructive">{t('settings.companyCountryUnknown', { value })}</p>
      )}
    </>
  );
}
