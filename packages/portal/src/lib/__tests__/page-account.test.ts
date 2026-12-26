// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPageAccount } from '@evtivity/lib/page-account';

const KEY = 'portal_account';
const reload = vi.fn();
const other = (newValue: string | null): void => {
  window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue }));
};

beforeEach(() => {
  localStorage.clear();
  reload.mockReset();
  vi.stubGlobal('location', { reload });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the account of a tab', () => {
  it('loads the page again when another tab signs in as somebody else, once', () => {
    const tab = createPageAccount(KEY);
    tab.set('drv_anna');
    expect(localStorage.getItem(KEY)).toBe('drv_anna');
    other('drv_joerg');
    other('drv_third');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('loads the page again when another tab signs out', () => {
    const tab = createPageAccount(KEY);
    tab.set('drv_anna');
    other('');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('leaves a signed-out page alone, so a guest paying in a tab is not disturbed', () => {
    createPageAccount(KEY);
    other('drv_joerg');
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not reload for its own account, or for the change of another key', () => {
    const tab = createPageAccount(KEY);
    tab.set('drv_anna');
    other('drv_anna');
    window.dispatchEvent(new StorageEvent('storage', { key: 'portal_theme', newValue: 'dark' }));
    expect(reload).not.toHaveBeenCalled();
  });

  it('knows an expired session from a first visit, and says so once', () => {
    expect(createPageAccount(KEY).expired()).toBe(false);
    createPageAccount(KEY).set('drv_anna');
    const later = createPageAccount(KEY);
    expect(later.expired()).toBe(true);
    expect(createPageAccount(KEY).expired()).toBe(false);
  });
});
