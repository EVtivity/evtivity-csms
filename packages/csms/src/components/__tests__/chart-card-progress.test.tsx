// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Progress } from '../ui/progress';
import { CHART_CARD_CLASS, ChartCard } from '../charts/ChartCard';

afterEach(() => {
  cleanup();
});

describe('Progress', () => {
  it('is a progressbar with its clamped value as width and aria value', () => {
    render(<Progress value={142} aria-label="Done" />);
    const bar = screen.getByRole('progressbar', { name: 'Done' });
    expect(bar.getAttribute('aria-valuenow')).toBe('100');
    expect(bar.getAttribute('aria-valuemin')).toBe('0');
    expect(bar.getAttribute('aria-valuemax')).toBe('100');
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('100%');
  });

  it('rounds the aria value and keeps the exact width', () => {
    render(<Progress value={33.4} aria-label="Third" />);
    const bar = screen.getByRole('progressbar', { name: 'Third' });
    expect(bar.getAttribute('aria-valuenow')).toBe('33');
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('33.4%');
  });

  it('takes the size, the tone and the pulse', () => {
    render(<Progress value={50} size="xs" variant="warning" pulse aria-label="Upload" />);
    const bar = screen.getByRole('progressbar', { name: 'Upload' });
    expect(bar.className).toContain('h-1');
    const fill = bar.firstElementChild as HTMLElement;
    expect(fill.className).toContain('bg-warning');
    expect(fill.className).toContain('animate-pulse');
  });

  it('clamps a negative value to 0', () => {
    render(<Progress value={-5} aria-label="None" />);
    const bar = screen.getByRole('progressbar', { name: 'None' });
    expect(bar.getAttribute('aria-valuenow')).toBe('0');
    expect(bar.className).toContain('h-2');
  });
});

describe('ChartCard', () => {
  it('renders the title, the actions and the body', () => {
    render(
      <ChartCard title="Energy" actions={<button type="button">Range</button>} testId="card">
        <p>chart</p>
      </ChartCard>,
    );
    expect(screen.getByRole('heading', { name: 'Energy' }).className).toContain('text-base');
    expect(screen.getByRole('button', { name: 'Range' })).toBeTruthy();
    expect(screen.getByText('chart')).toBeTruthy();
    const header = screen.getByRole('heading', { name: 'Energy' }).parentElement;
    expect(header?.className).toContain('justify-between');
  });

  it('puts the description under the title and the footer after the body', () => {
    render(
      <ChartCard title="Sessions" description={<p>12 sessions</p>} footer={<p>View all</p>}>
        <p>chart</p>
      </ChartCard>,
    );
    const heading = screen.getByRole('heading', { name: 'Sessions' });
    expect(heading.parentElement?.textContent).toBe('Sessions12 sessions');
    const body = screen.getByText('chart').parentElement;
    expect(body?.nextElementSibling?.textContent).toBe('View all');
  });

  it('stacks the actions on phones with the stack layout', () => {
    render(
      <ChartCard title="Layout" headerLayout="stack" contentVariant="list">
        <p>chart</p>
      </ChartCard>,
    );
    const header = screen.getByRole('heading', { name: 'Layout' }).parentElement;
    expect(header?.className).toContain('flex-col');
    expect(header?.className).toContain('sm:flex-row');
    // The list body has no padding and takes the spare height of a stretched card.
    expect(screen.getByText('chart').parentElement?.className).toBe('p-0 flex-1');
  });

  it('fills its grid cell so a Dashboard row shares one height', () => {
    render(
      <ChartCard title="Fill" testId="fill" footer={<div data-testid="footer" />}>
        <p>body</p>
      </ChartCard>,
    );
    const card = screen.getByTestId('fill');
    for (const cls of CHART_CARD_CLASS.split(' ')) expect(card.classList).toContain(cls);
    expect(screen.getByText('body').parentElement?.classList).toContain('flex-1');
    expect(card.lastElementChild).toBe(screen.getByTestId('footer'));
  });
});

describe('ChartCard help', () => {
  it('shows its info sign at every width, reachable by a tap and by Tab', () => {
    render(
      <ChartCard title="Energy" info="All energy of the day.">
        body
      </ChartCard>,
    );
    const sign = screen.getByRole('img', { name: 'All energy of the day.' });
    expect(sign.closest('.hidden')).toBeNull();
    fireEvent.focus(sign);
    expect(screen.getByRole('tooltip').textContent).toBe('All energy of the day.');
  });
});
