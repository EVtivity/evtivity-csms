// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { TFunction } from 'i18next';

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts == null ? key : `${key} ${JSON.stringify(opts)}`) as unknown as TFunction;

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t, i18n: { language: 'en' } }),
}));

import { MarginFacts } from '../MarginFacts';
import { NodeLoadBars } from '../NodeLoadBars';
import { SafetyMarginAlert } from '../SafetyMarginAlert';
import { nodesWithoutLimit, safetyMarginError } from '../safety-margin';
import type { DetailNode } from '../infrastructure-detail-tree';

afterEach(cleanup);

const node = (over: Partial<DetailNode>): DetailNode =>
  ({
    id: 'tfm_1',
    name: 'T1',
    maxContinuousKw: 90,
    safetyMarginKw: 0,
    currentDrawKw: 10,
    phases: 1,
    phaseLoad: null,
    perPhaseCapacityKw: null,
    childPanels: [],
    ...over,
  }) as DetailNode;

describe('safety margin', () => {
  it('refuses a margin that leaves nothing, and says the capacity', () => {
    expect(safetyMarginError(t, '200', 106.9)).toContain('safetyMarginTooLarge');
    expect(safetyMarginError(t, '200', 106.9)).toContain('106.9 kW');
    expect(safetyMarginError(t, '106.9', 106.9)).toContain('safetyMarginTooLarge');
    expect(safetyMarginError(t, '106.8', 106.9)).toBeNull();
    expect(safetyMarginError(t, '0', 0)).toBeNull();
    expect(safetyMarginError(t, '-1', 106.9)).toContain('validation.min');
    // An unrated transformer has no capacity to compare with.
    expect(safetyMarginError(t, '200', null)).toBeNull();
  });

  it('finds the stored margins that stop all charging, in sub-panels too', () => {
    const bad = node({ id: 'sub', name: 'Sub', safetyMarginKw: 95 });
    const root = node({ safetyMarginKw: 10, childPanels: [bad] });
    expect(nodesWithoutLimit([root]).map((n) => n.id)).toEqual(['sub']);
    render(<SafetyMarginAlert nodes={nodesWithoutLimit([root])} />);
    expect(screen.getByTestId('safety-margin-alert').textContent).toContain('95.0 kW');
    cleanup();
    expect(render(<SafetyMarginAlert nodes={[]} />).container.innerHTML).toBe('');
  });

  it('shows the margin and the limit it leaves', () => {
    render(<MarginFacts node={node({ safetyMarginKw: 30 })} />);
    expect(screen.getByText('loadManagement.limitAfterMargin')).toBeDefined();
    expect(screen.getByTestId('power-bar-figures').textContent).toContain('60.0 kW');
    expect(screen.getByTestId('power-bar-figures').textContent).toContain('90.0 kW');
    cleanup();
    render(<MarginFacts node={node({ safetyMarginKw: 200 })} />);
    expect(screen.getByTestId('power-bar-figures').textContent).toContain('0.0 kW');
    cleanup();
    render(<MarginFacts node={node({})} />);
    expect(screen.queryByText('loadManagement.limitAfterMargin')).toBeNull();
  });

  it('draws one bar for the whole node, with the credit in it, beside the phase bars', () => {
    const facts = (over: Partial<DetailNode>): number => {
      cleanup();
      render(
        <>
          <MarginFacts node={node(over)} />
          <NodeLoadBars node={node(over)} />
        </>,
      );
      return screen.getAllByTestId('power-bar-figures').length;
    };
    expect(facts({})).toBe(1);
    expect(screen.queryByTestId('power-bar-credit')).toBeNull();
    expect(facts({ supplyCreditKw: 20 })).toBe(1);
    expect(screen.getAllByTestId('power-bar-credit')).toHaveLength(1);
    const phases = {
      phases: 3,
      perPhaseCapacityKw: 30,
      phaseLoad: { L1: 6.5, L2: 0, L3: 0 },
      supplyCreditKw: 20,
    } as Partial<DetailNode>;
    expect(facts(phases)).toBe(4);
    expect(screen.getAllByTestId('power-bar-credit')).toHaveLength(1);
  });

  it('takes a third of the margin off each phase', () => {
    render(
      <NodeLoadBars
        node={node({
          phases: 3,
          safetyMarginKw: 30,
          perPhaseCapacityKw: 30,
          phaseLoad: { L1: 6.5, L2: 0, L3: 0 },
        })}
      />,
    );
    const figures = screen.getAllByTestId('power-bar-figures').map((f) => f.textContent);
    expect(figures).toHaveLength(3);
    expect(figures[0]).toContain('6.5 kW');
    expect(figures[0]).toContain('20.0 kW');
    expect(figures[1]).toContain('0.0 kW');
  });
});
