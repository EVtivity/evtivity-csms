// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import { focusFirstInvalid, focusFirstInvalidOnSubmit } from '@evtivity/lib/focus-invalid';

describe('focusFirstInvalid', () => {
  it('focuses the first field with an error once the errors are on the page', async () => {
    document.body.innerHTML = '<form><input id="a"><input id="b"><input id="c"></form>';
    const form = document.querySelector('form') as HTMLFormElement;
    focusFirstInvalid(form);
    for (const id of ['b', 'c']) {
      document.getElementById(id)?.setAttribute('aria-invalid', 'true');
    }
    await vi.waitFor(() => {
      expect(document.activeElement?.id).toBe('b');
    });
  });

  it('does it for every form of the page', async () => {
    focusFirstInvalidOnSubmit(document);
    document.body.innerHTML = '<form><input id="a"><input id="b" aria-invalid="true"></form>';
    document.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true }));
    await vi.waitFor(() => {
      expect(document.activeElement?.id).toBe('b');
    });
  });

  it('is installed at the start of both apps', () => {
    const mains = import.meta.glob<string>('../../../{csms,portal}/src/main.tsx', {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    expect(Object.keys(mains)).toHaveLength(2);
    for (const main of Object.values(mains)) {
      expect(main).toContain('focusFirstInvalidOnSubmit(document);');
    }
  });
});
