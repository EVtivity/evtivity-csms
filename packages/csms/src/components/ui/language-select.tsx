// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Select } from '@/components/ui/select';

const LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'de', label: 'Deutsch' },
  { code: 'es', label: 'Español' },
  { code: 'zh', label: '简体中文' },
  { code: 'zh-TW', label: '繁體中文' },
] as const;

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
