// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '../ButtonPendingLabel';
import { SaveButton } from '../save-button';
import { ConfirmDialog } from '../ui/confirm-dialog';

// The shared buttons read the viewer's permissions; these tests pass access="local".
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: { permissions: string[] }) => unknown) => select({ permissions: [] }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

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

  it('keeps the SaveButton name while saving', () => {
    render(<SaveButton access="local" isPending />);
    const button = screen.getByRole('button', { name: 'common.save' });
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByText('common.save').closest('.opacity-0')).not.toBeNull();
  });

  it('keeps the ConfirmDialog confirm name while pending', () => {
    render(
      <ConfirmDialog
        open
        onOpenChange={vi.fn()}
        title="Delete"
        description="Remove it."
        confirmLabel="Delete Site"
        onConfirm={vi.fn()}
        isPending
      />,
    );
    const button = screen.getByRole('button', { name: 'Delete Site' });
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByText('Delete Site').closest('.opacity-0')).not.toBeNull();
  });
});
