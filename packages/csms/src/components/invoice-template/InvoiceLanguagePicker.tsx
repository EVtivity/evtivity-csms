// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { INVOICE_LANGUAGES } from '@evtivity/lib/invoice-labels';
import type { InvoiceLanguage } from '@evtivity/lib/invoice-labels';
import type { TemplateCodesByLanguage } from '@evtivity/lib/invoice-template-rules';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';

/** The save problems and warnings of one invoice language. */
export interface LanguageIssues {
  problems: number;
  warnings: number;
}

export type LanguageIssueCounts = Record<InvoiceLanguage, LanguageIssues>;

/** Counts the problems and warnings of each invoice language. */
export function languageIssueCounts(
  problems: TemplateCodesByLanguage,
  warnings: TemplateCodesByLanguage,
): LanguageIssueCounts {
  return Object.fromEntries(
    INVOICE_LANGUAGES.map((language) => [
      language,
      {
        problems: problems.byLanguage[language].length,
        warnings: warnings.byLanguage[language].length,
      },
    ]),
  ) as LanguageIssueCounts;
}

/** "German (1 problem, 2 warnings)", or the plain name when the language has none. */
export function markedLanguageName(
  language: InvoiceLanguage,
  issues: LanguageIssues,
  t: TFunction,
  kinds: { problems: boolean; warnings: boolean } = { problems: true, warnings: true },
): string {
  const name = t(`invoiceTemplates.languages.${language}`);
  const parts: string[] = [];
  if (kinds.problems && issues.problems > 0) {
    parts.push(t('invoiceTemplates.languagePicker.problems', { count: issues.problems }));
  }
  if (kinds.warnings && issues.warnings > 0) {
    parts.push(t('invoiceTemplates.languagePicker.warnings', { count: issues.warnings }));
  }
  if (parts.length === 0) return name;
  return t('invoiceTemplates.languagePicker.marked', { language: name, issues: parts.join(', ') });
}

/**
 * The other invoice languages with problems (or warnings), named with their
 * counts, so a refused save says which language to pick. Empty when none.
 */
export function otherLanguagesWith(
  kind: 'problems' | 'warnings',
  counts: LanguageIssueCounts,
  picked: InvoiceLanguage,
  t: TFunction,
): string {
  return INVOICE_LANGUAGES.filter((language) => language !== picked && counts[language][kind] > 0)
    .map((language) =>
      markedLanguageName(language, counts[language], t, {
        problems: kind === 'problems',
        warnings: kind === 'warnings',
      }),
    )
    .join(', ');
}

interface Props {
  id: string;
  value: InvoiceLanguage;
  onChange: (language: InvoiceLanguage) => void;
  counts: LanguageIssueCounts;
  describedBy?: string;
}

/**
 * The one invoice language switch of the template editor. Every other
 * language is marked with its problems and warnings.
 */
export function InvoiceLanguagePicker({
  id,
  value,
  onChange,
  counts,
  describedBy,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{t('invoiceTemplates.language')}</Label>
      <Select
        id={id}
        value={value}
        aria-describedby={describedBy}
        onChange={(e) => {
          onChange(e.target.value as InvoiceLanguage);
        }}
      >
        {INVOICE_LANGUAGES.map((language) => (
          <option key={language} value={language}>
            {language === value
              ? t(`invoiceTemplates.languages.${language}`)
              : markedLanguageName(language, counts[language], t)}
          </option>
        ))}
      </Select>
    </div>
  );
}
