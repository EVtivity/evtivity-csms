// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AuthCardHeader } from '../ui/auth-card-header';

afterEach(() => {
  cleanup();
});

describe('AuthCardHeader', () => {
  it('centers the page title, the subtitle and the status lines', () => {
    const { container } = render(
      <AuthCardHeader title="Sign In" subtitle="Use your account">
        <p role="alert">Wrong password</p>
      </AuthCardHeader>,
    );
    expect(container.firstElementChild?.className).toContain('text-center');
    const title = screen.getByRole('heading', { level: 2, name: 'Sign In' });
    expect(title.className).toBe('text-2xl font-semibold');
    expect(screen.getByText('Use your account').className).toContain('text-muted-foreground');
    expect(screen.getByRole('alert').textContent).toBe('Wrong password');
  });

  it('leaves out a null subtitle', () => {
    const { container } = render(<AuthCardHeader title="Sign In" subtitle={null} />);
    expect(container.querySelectorAll('p')).toHaveLength(0);
  });
});
