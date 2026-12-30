// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { createElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Pagination } from '@/components/ui/pagination';
import i18n, { loadLanguage } from '../index';

describe('i18n document language', () => {
  it('sets the html lang attribute to the UI language', async () => {
    await loadLanguage('de');
    expect(document.documentElement.lang).toBe('de');
    await loadLanguage('zh-TW');
    expect(document.documentElement.lang).toBe('zh-TW');
    await loadLanguage('en');
    expect(document.documentElement.lang).toBe('en');
    expect(i18n.language).toBe('en');
  });
});

describe('a page that is open while the language changes', () => {
  it('shows the shared pager in the new language too', async () => {
    await loadLanguage('de');
    const pager = createElement(Pagination, { page: 2, totalPages: 3, onPageChange: () => {} });
    const { container } = render(pager);
    expect(container.textContent).toBe('ZurückSeite 2 von 3Weiter');
    await act(() => loadLanguage('en'));
    expect(container.textContent).toBe('PrevPage 2 of 3Next');
    cleanup();
  });
});

describe('loadLanguage with a language the UI does not have', () => {
  it.each(['ko', 'xx-garbage', ''])('shows English for %j instead of failing', async (lang) => {
    await loadLanguage('de');
    await expect(loadLanguage(lang)).resolves.toBeUndefined();
    expect(i18n.language).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });
});

describe('plural and interpolation keys (i18next 26, react-i18next 17)', () => {
  it('picks the one and other forms and fills the count', async () => {
    await loadLanguage('en');
    expect(i18n.t('auth.recoveryCodesLeft', { count: 1 })).toBe('1 recovery code left');
    expect(i18n.t('auth.recoveryCodesLeft', { count: 3 })).toBe('3 recovery codes left');
    await loadLanguage('de');
    expect(i18n.t('auth.recoveryCodesLeft', { count: 1 })).toBe(
      'Noch 1 Wiederherstellungscode übrig',
    );
    expect(i18n.t('auth.recoveryCodesLeft', { count: 2 })).toBe(
      'Noch 2 Wiederherstellungscodes übrig',
    );
    // Chinese has one plural form: the other key, with the count.
    await loadLanguage('zh');
    expect(i18n.t('auth.recoveryCodesLeft', { count: 1 })).toBe('剩余 1 个恢复码');
    await loadLanguage('en');
  });

  it('renders the same through useTranslation', async () => {
    await loadLanguage('en');
    const { result } = renderHook(() => useTranslation());
    expect(result.current.t('auth.recoveryCodesLeft', { count: 1 })).toBe('1 recovery code left');
    expect(result.current.t('auth.recoveryCodesLeft', { count: 5 })).toBe('5 recovery codes left');
  });
});
