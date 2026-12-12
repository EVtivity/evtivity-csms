// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DisclosureButton } from '../ui/disclosure-button';
import { Collapsible } from '../ui/collapsible';
import { CardSection } from '../ui/card-section';
import { CheckboxList } from '../ui/checkbox-list';

afterEach(() => {
  cleanup();
});

describe('DisclosureButton', () => {
  it('names its state, points at its region and asks for the other state', () => {
    const onOpenChange = vi.fn();
    render(
      <DisclosureButton open={false} onOpenChange={onOpenChange} controls="region-1">
        Station A
      </DisclosureButton>,
    );
    const trigger = screen.getByRole('button', { name: 'Station A' });
    expect(trigger.getAttribute('type')).toBe('button');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-controls')).toBe('region-1');
    fireEvent.click(trigger);
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  it('turns its start chevron down while open and draws none with chevron none', () => {
    const view = render(
      <DisclosureButton open onOpenChange={vi.fn()}>
        Row
      </DisclosureButton>,
    );
    expect(view.container.querySelector('svg')?.getAttribute('class')).toContain('rotate-90');
    view.rerender(
      <DisclosureButton open onOpenChange={vi.fn()} chevron="none">
        Row
      </DisclosureButton>,
    );
    expect(view.container.querySelector('svg')).toBeNull();
  });
});

describe('Collapsible row-sm', () => {
  it('shows the icon and title in a compact ghost row and opens its content', () => {
    render(
      <Collapsible size="row-sm" title="Steps (2)" icon={<span>icon</span>} contentClassName="px-2">
        <ol>
          <li>step</li>
        </ol>
      </Collapsible>,
    );
    const trigger = screen.getByRole('button', { name: /Steps \(2\)/ });
    expect(trigger.className).toContain('text-xs');
    expect(trigger.className).not.toContain('border-control');
    expect(screen.queryByText('step')).toBeNull();
    fireEvent.click(trigger);
    const region = document.getElementById(trigger.getAttribute('aria-controls') ?? '');
    expect(region?.className).toContain('px-2');
    expect(region?.className).not.toContain('pt-2');
    expect(screen.getByText('step')).toBeTruthy();
  });
});

describe('CardSection', () => {
  it('draws the inset border and renders the element it is given', () => {
    render(
      <CardSection as="fieldset" className="space-y-4" data-testid="section">
        <legend>Provider</legend>
      </CardSection>,
    );
    const section = screen.getByTestId('section');
    expect(section.tagName).toBe('FIELDSET');
    expect(section.className).toContain('rounded-lg');
    expect(section.className).toContain('border');
    expect(section.className).toContain('p-4');
    expect(section.className).toContain('space-y-4');
  });
});

describe('CheckboxList', () => {
  const items = [
    { id: 'a', label: 'Site A' },
    { id: 'b', label: 'Site B' },
  ];

  it('checks and unchecks items by id', () => {
    const onChange = vi.fn();
    render(<CheckboxList items={items} value={['a']} onChange={onChange} idPrefix="s" />);
    const a = screen.getByLabelText<HTMLInputElement>('Site A');
    expect(a.checked).toBe(true);
    fireEvent.click(screen.getByLabelText('Site B'));
    expect(onChange).toHaveBeenLastCalledWith(['a', 'b']);
    fireEvent.click(a);
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('marks an invalid list and shows the empty line', () => {
    render(
      <CheckboxList
        items={[]}
        value={[]}
        onChange={vi.fn()}
        idPrefix="s"
        invalid
        emptyText="No sites"
        aria-label="Sites"
      />,
    );
    const group = screen.getByRole('group', { name: 'Sites' });
    expect(group.className).toContain('border-destructive');
    expect(group.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('No sites')).toBeTruthy();
  });
});
