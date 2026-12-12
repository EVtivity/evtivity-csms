// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import type { UiLanguage } from '@evtivity/lib/languages';
import type { LegalDocumentNames } from '@evtivity/lib/legal-documents';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LANGUAGES } from '@/components/ui/language-select';
import { FieldError } from '@/components/ui/field-error';

/**
 * The name of a document in each UI language (the Rename dialog). At least
 * one language holds a name; a reader without a name in their language sees
 * English, else the first name present, else the key.
 */
export function LegalDocumentNamesFields({
  idPrefix,
  names,
  onChange,
  errors,
}: {
  idPrefix: string;
  names: LegalDocumentNames;
  onChange: (names: LegalDocumentNames) => void;
  /** The error under each language field, shown after a save attempt. */
  errors: Partial<Record<UiLanguage, string>>;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="space-y-4">
      {LANGUAGES.map(({ code, label }) => {
        const id = `${idPrefix}-name-${code}`;
        const error = errors[code];
        return (
          <div key={code} className="space-y-2">
            <Label htmlFor={id}>
              {code === 'en'
                ? t('legalDocuments.documents.nameEnglish')
                : t('legalDocuments.documents.nameIn', { language: label })}
            </Label>
            <Input
              id={id}
              value={names[code] ?? ''}
              aria-invalid={error != null}
              aria-describedby={code === 'en' ? undefined : `${idPrefix}-names-help`}
              invalid={error != null}
              onChange={(e) => {
                onChange({ ...names, [code]: e.target.value });
              }}
            />
            {error != null && <FieldError>{error}</FieldError>}
          </div>
        );
      })}
      <p id={`${idPrefix}-names-help`} className="text-xs text-muted-foreground">
        {t('legalDocuments.documents.namesHelp')}
      </p>
    </div>
  );
}
