// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { LANGUAGE_NAMES, UI_LANGUAGES } from '@evtivity/lib/languages';
import { useTranslation } from 'react-i18next';
import { Select } from '@/components/ui/select';
import { loadLanguage } from '@/i18n/index';

const LANGUAGES = UI_LANGUAGES.map((code) => ({ code, label: LANGUAGE_NAMES[code] }));

interface LanguageSelectProps {
  className?: string | undefined;
}

export function LanguageSelect({ className }: LanguageSelectProps): React.JSX.Element {
  const { t, i18n } = useTranslation();

  return (
    <div className="flex items-center gap-2">
      <label htmlFor="portal-language-select" className="text-sm font-medium text-muted-foreground">
        {t('profile.language')}
      </label>
      <Select
        id="portal-language-select"
        value={i18n.language}
        onChange={(e) => {
          localStorage.setItem('portal_language', e.target.value);
          void loadLanguage(e.target.value);
        }}
        className={className}
      >
        {LANGUAGES.map((lang) => (
          <option key={lang.code} value={lang.code}>
            {lang.label}
          </option>
        ))}
      </Select>
    </div>
  );
}

export { LANGUAGES };
