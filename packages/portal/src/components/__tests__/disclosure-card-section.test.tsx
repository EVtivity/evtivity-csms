// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DisclosureButton } from '../ui/disclosure-button';
import { CardSection } from '../ui/card-section';

afterEach(() => {
  cleanup();
});

describe('DisclosureButton', () => {
  it('names its state, points at its region and swaps plus for minus', () => {
    const onOpenChange = vi.fn();
    const view = render(
      <DisclosureButton open={false} onOpenChange={onOpenChange} controls="prices">
        $0.30/kWh
      </DisclosureButton>,
    );
    const trigger = screen.getByRole('button', { name: /0.30/ });
    expect(trigger.getAttribute('type')).toBe('button');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-controls')).toBe('prices');
    expect(view.container.querySelector('svg')?.getAttribute('class')).toContain('lucide-plus');
    fireEvent.click(trigger);
    expect(onOpenChange).toHaveBeenCalledWith(true);
    view.rerender(
      <DisclosureButton open onOpenChange={onOpenChange} controls="prices">
        $0.30/kWh
      </DisclosureButton>,
    );
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(view.container.querySelector('svg')?.getAttribute('class')).toContain('lucide-minus');
  });
});

describe('CardSection', () => {
  it('draws the inset border with the caller spacing', () => {
    render(<CardSection className="space-y-3" data-testid="section" />);
    const section = screen.getByTestId('section');
    expect(section.className).toContain('rounded-lg');
    expect(section.className).toContain('p-4');
    expect(section.className).toContain('space-y-3');
  });
});
