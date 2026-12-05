// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { NamedOwedLegalDocument } from '@/lib/legal';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { LegalConsentCheckboxes } from '../LegalConsentCheckboxes';
import { GuestLegalConsent } from '../GuestLegalConsent';

const OWED: NamedOwedLegalDocument[] = [
  {
    key: 'terms_of_service',
    versionId: 'ldv_t1',
    versionNumber: 1,
    requirement: 'accept',
    name: 'Terms of Service',
  },
];

/** The classes of the shared Checkbox input: its own, never a caller's layout class. */
function checkboxLayoutProblems(root: HTMLElement): string[] {
  const problems: string[] = [];
  for (const input of root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
    for (const cls of input.className.split(/\s+/)) {
      if (/^-?(m|mt|mb|ml|mr|mx|my|self|align)-/.test(cls)) problems.push(cls);
    }
  }
  return problems;
}

afterEach(() => {
  cleanup();
});

describe('legal consent checkboxes', () => {
  it('keep margin and alignment classes off the shared checkbox input', () => {
    const view = render(
      <LegalConsentCheckboxes
        owed={OWED}
        checked={new Set()}
        onChange={() => undefined}
        showErrors={false}
      />,
    );
    expect(view.container.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    expect(checkboxLayoutProblems(view.container)).toEqual([]);
  });

  it('keep margin and alignment classes off the guest checkbox input', () => {
    const view = render(
      <GuestLegalConsent
        legal={{
          owed: OWED,
          accepted: false,
          showError: false,
          setAccepted: () => undefined,
          setShowError: () => undefined,
        }}
      />,
    );
    expect(view.container.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    expect(checkboxLayoutProblems(view.container)).toEqual([]);
  });
});
