// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { safeLegalHtml } from '../legal-html';

describe('safeLegalHtml', () => {
  it('leaves no form, password input, button, style or inline style (AF-M1)', () => {
    const host = document.createElement('div');
    host.innerHTML = safeLegalHtml(
      '<p>Terms</p><div style="position:fixed;inset:0"><style>*{}</style>' +
        '<form action="https://evil.example" method="post"><input type="password">' +
        '<button>Sign In</button></form></div><a href="javascript:alert(1)">x</a>' +
        '<a href="https://e.example">ok</a><img src=x onerror="alert(1)">',
    );
    expect(host.querySelector('form, input, button, style, img, [style]')).toBeNull();
    expect(host.querySelector('a[href^="javascript"]')).toBeNull();
    expect(host.querySelector('a[href="https://e.example"]')).not.toBeNull();
    expect(host.textContent).toContain('Terms');
  });
});
