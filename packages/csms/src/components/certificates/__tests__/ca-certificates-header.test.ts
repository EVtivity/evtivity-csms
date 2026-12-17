// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import source from '../CaCertificatesTab.tsx?raw';

describe('CA certificates header on phones', () => {
  it('draws the shared actions header with the filter icon on the title row', () => {
    // The shared header puts the filter bar at the right end of the title row on phones
    // and the buttons on a row of their own under it.
    expect(source).toContain('variant="actions"');
    expect(source).toContain('filterBar={');
    expect(source).not.toMatch(/actions=\{[\s\S]*<ListFilterBar[\s\S]*filterBar=\{/);
    // The old column stretched every control, the filter icon included, to full width.
    expect(source).not.toContain('*:w-full');
    // Refresh and Upload share the actions row on phones and keep their size from sm.
    expect(source).toContain('actionsClassName="*:grow sm:*:grow-0"');
    expect(source).toContain('<RefreshButton');
    expect(source).toContain('<UploadButton');
  });
});
