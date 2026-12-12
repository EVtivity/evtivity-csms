// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { CancelButton } from '../cancel-button';

describe('CancelButton', () => {
  afterEach(cleanup);

  it('is an outline button with the X icon and the shared Cancel text', () => {
    const onClick = vi.fn();
    const { container } = render(<CancelButton onClick={onClick} />);
    const button = screen.getByRole('button', { name: 'common.cancel' });
    expect(button.getAttribute('type')).toBe('button');
    expect(button.className).toContain('border');
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('takes a label, disabled, the sm size and layout classes', () => {
    const onClick = vi.fn();
    render(<CancelButton onClick={onClick} label="Keep" disabled size="sm" className="flex-1" />);
    const button = screen.getByRole('button', { name: 'Keep' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(button.className).toContain('px-3');
    expect(button.className).toContain('flex-1');
    expect(button.className).toContain('gap-1.5');
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});
