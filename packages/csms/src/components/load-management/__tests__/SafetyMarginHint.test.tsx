// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { computeMaxContinuousKw } from '@evtivity/load-rules/load-allocation';
import { PanelForm } from '../PanelForm';
import { TransformerForm } from '../TransformerForm';
import type { TransformerItem } from '../load-management-types';

// The viewer may use the write controls these tests drive.
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: Record<string, unknown>) => unknown) =>
    select({ permissions: ['loadManagement:write'] }),
}));

const PANEL = {
  type: 'panel' as const,
  id: 'pnl_main',
  name: 'Main',
  breakerRatingAmps: 115,
  voltageV: 230,
  phases: 3,
  maxContinuousKw: computeMaxContinuousKw(115, 230, 3, 80),
  safetyMarginKw: 5,
  oversubscriptionRatio: 1,
  phaseConnections: null,
  currentDrawKw: 0,
  availableKw: 0,
  utilization: 0,
  circuits: [],
  childPanels: [],
  unmanagedLoads: [],
};

const TRANSFORMER: TransformerItem = {
  id: 'tfm_1',
  siteId: 'site1',
  kind: 'service',
  name: 'T1',
  ratedKva: 500,
  phases: 1,
  secondaryVoltageV: 240,
  powerFactor: 0.95,
  loadingLimitPercent: 100,
  safetyMarginKw: 25,
  fedFromPanelId: null,
  maxContinuousKw: 475,
  panelIds: [],
  sortOrder: 0,
};

function wrap(node: React.ReactNode): void {
  const client = new QueryClient();
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

/** The text of the tooltip the Safety Margin label's help icon opens. */
function marginHint(labelFor: string): string {
  const label = document.querySelector(`label[for="${labelFor}"]`);
  const row = label?.parentElement;
  if (row == null) throw new Error('no safety margin label');
  const icon = row.querySelector('[tabindex="0"]');
  if (icon == null) throw new Error('no help icon next to the Safety Margin label');
  fireEvent.focus(icon);
  return screen.getByRole('tooltip').textContent;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Safety Margin help', () => {
  it('explains the margin with the numbers of the panel being edited, per phase on three phases', () => {
    wrap(
      <PanelForm
        siteId="site1"
        panel={PANEL}
        panels={[PANEL]}
        open
        onClose={() => undefined}
        onSaved={() => undefined}
      />,
    );
    const hint = marginHint('safety-margin');
    expect(hint).toContain('loadManagement.safetyMarginHintPanel');
    expect(hint).toContain('63.5 kW - 5.0 kW = 58.5 kW');
    expect(hint).toContain('marginPerPhase');
    expect(hint).toContain('1.67 kW');
  });

  it('explains the margin without numbers on a new panel', () => {
    wrap(
      <PanelForm
        siteId="site1"
        panels={[]}
        open
        onClose={() => undefined}
        onSaved={() => undefined}
      />,
    );
    const hint = marginHint('safety-margin');
    expect(hint).toBe('loadManagement.safetyMarginHintPanel');
  });

  it('explains the transformer margin with its numbers, no per-phase part on one phase', () => {
    wrap(
      <TransformerForm
        siteId="site1"
        transformer={TRANSFORMER}
        panels={[]}
        open
        onClose={() => undefined}
        onSaved={() => undefined}
      />,
    );
    const hint = marginHint('transformer-safety-margin');
    expect(hint).toContain('loadManagement.safetyMarginHintTransformer');
    expect(hint).toContain('475.0 kW - 25.0 kW = 450.0 kW');
    expect(hint).not.toContain('marginPerPhase');
  });
});
