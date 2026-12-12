// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, it, expect } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '../ButtonPendingLabel';

function Harness({ pending }: { pending: boolean }): React.JSX.Element {
  return (
    <Button disabled={pending} className="relative">
      <ButtonPendingLabel pending={pending}>Resend Code</ButtonPendingLabel>
    </Button>
  );
}

describe('ButtonPendingLabel', () => {
  afterEach(() => {
    cleanup();
  });

  it('keeps the button name while pending and marks the button busy', () => {
    const { rerender } = render(<Harness pending />);
    const button = screen.getByRole('button', { name: 'Resend Code' });
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByTestId('button-spinner')).toBeTruthy();
    const label = screen.getByText('Resend Code');
    expect(label.className).toContain('opacity-0');
    expect(label.className).not.toContain('invisible');

    rerender(<Harness pending={false} />);
    expect(button.hasAttribute('aria-busy')).toBe(false);
    expect(screen.queryByTestId('button-spinner')).toBeNull();
  });
});
