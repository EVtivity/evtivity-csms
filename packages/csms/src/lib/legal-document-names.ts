// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { UI_LANGUAGES, type UiLanguage } from '@evtivity/lib/languages';
import {
  LEGAL_DOCUMENT_NAME_MAX_LENGTH,
  type LegalDocumentNames,
} from '@evtivity/lib/legal-documents';

/** The field errors of a set of document names: English required, each at most the name length. */
export function legalNameErrors(
  names: LegalDocumentNames,
  t: TFunction,
): Partial<Record<UiLanguage, string>> {
  const errors: Partial<Record<UiLanguage, string>> = {};
  if ((names.en ?? '').trim() === '') errors.en = t('validation.required');
  for (const lang of UI_LANGUAGES) {
    if ((names[lang] ?? '').trim().length > LEGAL_DOCUMENT_NAME_MAX_LENGTH) {
      errors[lang] = t('validation.maxLength', { max: LEGAL_DOCUMENT_NAME_MAX_LENGTH });
    }
  }
  return errors;
}
