// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));

import { PowerBar } from '../PowerBar';

afterEach(() => {
  cleanup();
});

describe('PowerBar', () => {
  it('draws the dashed limit line inside the bar when the limit equals the maximum', () => {
    render(<PowerBar currentKw={40} limitKw={66.6} maxKw={66.6} />);
    const line = screen.getByTestId('power-bar-limit');
    // At left 100% the line fell outside the clipped bar (panels, circuits, transformers).
    expect(line.style.right).toBe('0px');
    expect(line.style.left).toBe('');
  });

  it('draws the dashed limit line at its share of the maximum below it', () => {
    render(<PowerBar currentKw={40} limitKw={50} maxKw={100} />);
    expect(screen.getByTestId('power-bar-limit').style.left).toBe('50%');
  });

  it('draws no local supply segment without a credit', () => {
    const { container } = render(<PowerBar currentKw={50} limitKw={100} maxKw={100} />);
    expect(screen.queryByTestId('power-bar-credit')).toBeNull();
    expect(container.textContent).toContain('loadManagement.barMax100.0 kW');
    expect(screen.queryByText('loadManagement.barLocalSupply')).toBeNull();
  });

  it('draws the local supply credit as its own segment after the grid capacity', () => {
    const { container } = render(
      <PowerBar currentKw={120} limitKw={100} maxKw={100} creditKw={50} />,
    );
    const segment = screen.getByTestId('power-bar-credit');
    // Grid 100 kW of 150 kW in all: the segment starts at two thirds.
    expect(segment.style.left).toMatch(/^66\.6/);
    expect(segment.style.width).toMatch(/^33\.3/);
    expect(container.textContent).toContain('loadManagement.barLocalSupply50.0 kW');
    // The maximum stays the grid capacity.
    expect(container.textContent).toContain('loadManagement.barMax100.0 kW');
  });

  it('puts each calculation behind a help icon beside its label, never on the value', () => {
    const { container } = render(
      <PowerBar
        currentKw={12}
        limitKw={40}
        maxKw={50}
        tips={{
          current: { formula: 'draw formula', calculation: '12 kW', value: 12 },
          limit: { formula: 'limit formula', calculation: '40 kW', value: 40 },
          max: { formula: 'max formula', calculation: '50 kW', value: 50 },
        }}
      />,
    );
    const icons = screen.getAllByRole('img', { name: /loadManagement\.formulaHelp/ });
    expect(icons.map((i) => i.getAttribute('aria-label'))).toEqual([
      'loadManagement.formulaHelp:{"label":"loadManagement.barDraw"}',
      'loadManagement.formulaHelp:{"label":"loadManagement.barLimit"}',
      'loadManagement.formulaHelp:{"label":"loadManagement.barMax"}',
    ]);
    // Each icon follows its label text, and the value after it is plain text.
    const limitIcon = icons[1] as HTMLElement;
    expect(limitIcon.previousSibling?.textContent).toBe('loadManagement.barLimit');
    const value = screen.getByText('40.0 kW');
    expect(value.closest('[tabindex]')).toBeNull();
    expect(value.className).not.toMatch(/underline|decoration-|cursor-help/);
    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.mouseEnter(value);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focus(limitIcon);
    expect(screen.getByRole('tooltip').textContent).toBe('limit formula40 kW');
    fireEvent.blur(limitIcon);
    // Hovering the label opens it too.
    fireEvent.mouseEnter(screen.getByText('loadManagement.barMax'));
    expect(screen.getByRole('tooltip').textContent).toBe('max formula50 kW');
  });

  it('puts Draw, Limit and Max on one row: left, centered, right, each label and value on one line', () => {
    render(<PowerBar currentKw={0} limitKw={79.4} maxKw={79.4} />);
    const row = screen.getByTestId('power-bar-figures');
    // Three equal columns on every width, so the three stay on one row at 375 px.
    expect(row.className).toContain('grid-cols-3');
    expect(row.className).not.toMatch(/\bsm:|md:/);
    const cells = Array.from(row.children) as HTMLElement[];
    expect(cells.map((c) => c.textContent)).toEqual([
      'loadManagement.barDraw0.0 kW',
      'loadManagement.barLimit79.4 kW',
      'loadManagement.barMax79.4 kW',
    ]);
    const [draw, limit, max] = cells;
    expect(draw?.className).toContain('justify-start');
    expect(limit?.className).toContain('justify-center');
    expect(limit?.className).toContain('text-center');
    expect(max?.className).toContain('justify-end');
    // Each cell may shrink and wraps the value under its label only when it must.
    for (const cell of cells) {
      expect(cell.className).toContain('min-w-0');
      expect(cell.className).toContain('flex-wrap');
      expect(cell.className).not.toContain('flex-col');
    }
  });

  it('shows a limit of 0 in the middle while a Max is known (a station allocated 0)', () => {
    render(<PowerBar currentKw={5} limitKw={0} maxKw={20} />);
    const cells = Array.from(screen.getByTestId('power-bar-figures').children);
    expect(cells).toHaveLength(3);
    expect(cells[1]?.textContent).toBe('loadManagement.barLimit0.0 kW');
    expect(cells[2]?.textContent).toBe('loadManagement.barMax20.0 kW');
  });

  it('shows no Max figure without a known Max, never a made-up 1.0 kW', () => {
    render(<PowerBar currentKw={0} limitKw={0} maxKw={0} />);
    const cells = Array.from(screen.getByTestId('power-bar-figures').children);
    expect(cells).toHaveLength(3);
    expect(cells[2]?.textContent).toBe('');
    expect(screen.queryByText(/1\.0 kW/)).toBeNull();
  });

  it('colors the load against the grid limit plus the credit', () => {
    const { container } = render(
      <PowerBar currentKw={120} limitKw={100} maxKw={100} creditKw={50} />,
    );
    // 120 of 150 usable kW is within the limit plus the credit: green, where 120 of 100 would be red.
    expect(container.querySelector('.bg-success')).not.toBeNull();
    expect(container.querySelector('.bg-destructive')).toBeNull();
    cleanup();
    const over = render(<PowerBar currentKw={160} limitKw={100} maxKw={100} creditKw={50} />);
    expect(over.container.querySelector('.bg-destructive')).not.toBeNull();
  });
});

describe('PowerBar colors', () => {
  const fill = (container: HTMLElement): string =>
    ['bg-success', 'bg-warning', 'bg-destructive'].find(
      (c) => container.querySelector(`.${c}`) != null,
    ) ?? 'none';

  it('shows green while the draw is at or below the limit as shown, never amber', () => {
    for (const currentKw of [0, 10, 18, 21, 21.96, 22, 22.04]) {
      cleanup();
      const { container } = render(<PowerBar currentKw={currentKw} limitKw={22} maxKw={44} />);
      expect(fill(container)).toBe('bg-success');
    }
  });

  it('turns red once the draw shows above the limit', () => {
    const { container } = render(<PowerBar currentKw={22.1} limitKw={22} maxKw={44} />);
    expect(fill(container)).toBe('bg-destructive');
  });

  it('stays green without a limit (a bar against the maximum only)', () => {
    const { container } = render(<PowerBar currentKw={40} limitKw={0} maxKw={44} />);
    expect(fill(container)).toBe('bg-success');
  });
});
