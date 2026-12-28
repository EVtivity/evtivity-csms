// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { LANGUAGE_NAMES, UI_LANGUAGES } from '@evtivity/lib/languages';
import { useTranslation } from 'react-i18next';
import { Select } from '@/components/ui/select';

const LANGUAGES = UI_LANGUAGES.map((code) => ({ code, label: LANGUAGE_NAMES[code] }));

interface LanguageSelectProps {
  id?: string | undefined;
  /** Marks the control invalid (set by `FormField`). */
  invalid?: boolean | undefined;
  'aria-describedby'?: string | undefined;
  value: string;
  onChange: (value: string) => void;
  className?: string | undefined;
  disabled?: boolean | undefined;
}

export function LanguageSelect({
  id,
  invalid,
  'aria-describedby': describedBy,
  value,
  onChange,
  className,
  disabled,
}: LanguageSelectProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Select
      id={id}
      invalid={invalid}
      aria-describedby={describedBy}
      aria-label={id == null ? t('nav.language') : undefined}
      value={value}
      disabled={disabled}
      onChange={(e) => {
        onChange(e.target.value);
      }}
      className={className}
    >
      {LANGUAGES.map((lang) => (
        <option key={lang.code} value={lang.code}>
          {lang.label}
        </option>
      ))}
    </Select>
  );
}

export { LANGUAGES };
