// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { LegalRenewalBadge } from '../LegalRenewalBadge';

afterEach(cleanup);

it.each([
  [true, 'accept', 'renewalRequired'],
  [true, 'none', 'notAsked'],
  [false, 'accept', 'renewalMinor'],
  [false, 'none', 'renewalMinor'],
] as const)(
  'says for renewal %s of a document set to %s: %s',
  (requiresRenewal, requirement, text) => {
    const { container } = render(
      <LegalRenewalBadge requiresRenewal={requiresRenewal} requirement={requirement} />,
    );
    expect(container.textContent).toBe(`legalDocuments.versions.${text}`);
  },
);
