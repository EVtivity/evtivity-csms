// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { LEGAL_DOCUMENT_NAME_MAX_LENGTH } from '@evtivity/lib/legal-documents';
import { legalNameErrors } from '../legal-document-names';

const t = ((key: string) => key) as unknown as TFunction;

describe('legalNameErrors', () => {
  it('takes a name in any one language', () => {
    expect(legalNameErrors({ es: 'Reglas' }, t, 'de')).toEqual({});
    expect(legalNameErrors({ en: 'Rules' }, t, 'zh')).toEqual({});
  });

  it('asks for a name under the UI language when no language holds one', () => {
    expect(legalNameErrors({ en: ' ', de: '' }, t, 'de')).toEqual({
      de: 'legalDocuments.documents.nameRequired',
    });
  });

  it('refuses a name over the limit', () => {
    expect(
      legalNameErrors({ en: 'Rules', zh: 'x'.repeat(LEGAL_DOCUMENT_NAME_MAX_LENGTH + 1) }, t, 'en'),
    ).toEqual({ zh: 'validation.maxLength' });
  });
});
