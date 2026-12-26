// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import { focusFirstInvalid } from '../focus-invalid';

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
});
