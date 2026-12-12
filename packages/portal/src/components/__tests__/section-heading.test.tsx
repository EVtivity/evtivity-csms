// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { SectionHeading } from '../ui/section-heading';

afterEach(() => {
  cleanup();
});

describe('SectionHeading', () => {
  it('renders a bare semibold h3 by default', () => {
    render(<SectionHeading title="Change Password" />);
    expect(screen.getByRole('heading', { level: 3, name: 'Change Password' }).className).toBe(
      'text-sm font-semibold',
    );
  });

  it('shows the description under the title', () => {
    render(<SectionHeading title="Billing Address" description="Shown on invoices." />);
    expect(screen.getByText('Shown on invoices.').className).toContain(
      'text-xs text-muted-foreground',
    );
  });
});
