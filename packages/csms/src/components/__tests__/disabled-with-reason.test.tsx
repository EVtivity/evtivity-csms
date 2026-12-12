// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A disabled control with its reason: the reason shows on hover and keyboard
// focus of a focusable wrapper and is read by screen readers.

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';

afterEach(cleanup);

describe('DisabledWithReason', () => {
  it('describes the control with its reason and shows it on focus', () => {
    render(
      <DisabledWithReason reason="Remove the drivers first" testId="wrap">
        <button type="button" disabled>
          Delete
        </button>
      </DisabledWithReason>,
    );
    const wrap = screen.getByTestId('wrap');
    expect(wrap.getAttribute('tabindex')).toBe('0');
    const reasonId = wrap.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(reasonId)?.textContent).toBe('Remove the drivers first');
    fireEvent.focus(wrap);
    expect(screen.getByRole('tooltip').textContent).toBe('Remove the drivers first');
  });

  it('renders the control alone while inactive', () => {
    render(
      <DisabledWithReason reason="Remove the drivers first" active={false} testId="wrap">
        <button type="button">Delete</button>
      </DisabledWithReason>,
    );
    expect(screen.queryByTestId('wrap')).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
  });

  it('takes layout classes for a grid cell', () => {
    render(
      <DisabledWithReason reason="Offline" className="w-full" testId="wrap">
        <button type="button" disabled>
          Start
        </button>
      </DisabledWithReason>,
    );
    expect(screen.getByTestId('wrap').className).toContain('w-full');
  });
});
