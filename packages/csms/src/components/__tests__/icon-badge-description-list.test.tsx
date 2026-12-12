// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AlertTriangle } from 'lucide-react';
import { Card } from '../ui/card';
import { DescriptionItem, DescriptionList } from '../ui/description-list';
import { IconBadge } from '../ui/icon-badge';

afterEach(() => {
  cleanup();
});

describe('IconBadge', () => {
  it.each([
    ['info', 'bg-info', 'text-on-tone'],
    ['warning', 'bg-warning', 'text-warning-foreground'],
    ['destructive', 'bg-destructive', 'text-on-tone'],
    ['success', 'bg-success', 'text-on-tone'],
    ['muted', 'bg-muted-foreground', 'text-card'],
  ] as const)('%s is a solid fill with contrasting ink', (tone, fill, ink) => {
    render(<IconBadge icon={AlertTriangle} tone={tone} label="Faulted" />);
    const badge = screen.getByRole('img', { name: 'Faulted' });
    expect(badge.className).toContain(fill);
    expect(badge.className).toContain(ink);
  });

  it('is hidden from assistive tech without a label', () => {
    const { container } = render(<IconBadge icon={AlertTriangle} tone="info" />);
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('DescriptionList', () => {
  it('stacks on phones and uses a label column from sm', () => {
    render(
      <DescriptionList data-testid="list">
        <DescriptionItem label="Likely cause" valueTestId="value">
          Hardware
        </DescriptionItem>
      </DescriptionList>,
    );
    const classes = screen.getByTestId('list').className.split(' ');
    expect(classes).toContain('grid-cols-1');
    expect(classes).toContain('sm:grid-cols-[max-content_1fr]');
    expect(screen.getByText('Likely cause').tagName).toBe('DT');
    expect(screen.getByTestId('value').textContent).toBe('Hardware');
  });

  it('grid layout puts label over value in two columns from md, values medium', () => {
    render(
      <DescriptionList layout="grid" data-testid="list">
        <DescriptionItem label="Name" testId="item" valueTestId="value">
          A
        </DescriptionItem>
        <DescriptionItem label="Notes" span={2} testId="wide">
          B
        </DescriptionItem>
      </DescriptionList>,
    );
    const list = screen.getByTestId('list').className.split(' ');
    expect(list).toContain('md:grid-cols-2');
    expect(screen.getByTestId('item').tagName).toBe('DIV');
    expect(screen.getByTestId('item').className).not.toContain('contents');
    expect(screen.getByTestId('value').className.split(' ')).toContain('font-medium');
    expect(screen.getByTestId('wide').className.split(' ')).toContain('md:col-span-2');
  });

  it('grid layout takes three columns', () => {
    render(<DescriptionList layout="grid" columns={3} data-testid="list" />);
    expect(screen.getByTestId('list').className.split(' ')).toContain('md:grid-cols-3');
  });

  it('rows layout keeps label beside value and align end right-aligns the value', () => {
    render(
      <DescriptionList layout="rows" data-testid="list">
        <DescriptionItem label="Power" align="end" testId="item" valueTestId="value">
          7 kW
        </DescriptionItem>
      </DescriptionList>,
    );
    expect(screen.getByTestId('list').className.split(' ')).toContain('grid-cols-[auto_1fr]');
    expect(screen.getByTestId('item').className.split(' ')).toContain('contents');
    const value = screen.getByTestId('value').className.split(' ');
    expect(value).toContain('text-right');
    expect(value).toContain('tabular-nums');
    expect(value).not.toContain('font-medium');
  });

  it('bar layout shows Label: value pairs on one wrapping line', () => {
    render(
      <DescriptionList layout="bar" data-testid="list">
        <DescriptionItem label="Accepted" valueTestId="value">
          3
        </DescriptionItem>
      </DescriptionList>,
    );
    expect(screen.getByTestId('list').className.split(' ')).toContain('flex-wrap');
    expect(screen.getByText('Accepted').className).toContain("after:content-[':']");
    expect(screen.getByTestId('value').className.split(' ')).toContain('font-medium');
  });
});

describe('Card accent', () => {
  it('adds a left border in the tone', () => {
    render(<Card accent="warning" data-testid="card" />);
    const classes = screen.getByTestId('card').className.split(' ');
    expect(classes).toContain('border-l-4');
    expect(classes).toContain('border-l-warning');
  });
});
