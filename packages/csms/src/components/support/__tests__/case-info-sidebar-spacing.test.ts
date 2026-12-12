// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import source from '../CaseInfoSidebar.tsx?raw';

describe('Case info sidebar fields', () => {
  it('spaces every label from its dropdown like the standard form field', () => {
    const fields = source.match(/<FormField\s+id="case-[a-z-]+"/g) ?? [];
    expect(fields.length).toBe(4);
    expect(source).not.toMatch(/<FormField[^>]*\bcompact\b/);
    expect(source).not.toMatch(/<Label htmlFor="case-/);
  });
});
