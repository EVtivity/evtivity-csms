// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { InfrastructureSelection } from '../InfrastructureDetail';
import { PanelTree } from '../PanelTree';
import type { TransformerItem } from '../load-management-types';

// The viewer may use the load management write controls these tests drive.
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: Record<string, unknown>) => unknown) =>
    select({ permissions: ['loadManagement:write'] }),
}));

const { matchMedia } = vi.hoisted(() => ({
  matchMedia: vi.fn((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  })),
}));

vi.stubGlobal('matchMedia', matchMedia);

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));

function panel(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    type: 'panel' as const,
    id,
    name,
    breakerRatingAmps: 800,
    voltageV: 277,
    phases: 3,
    maxContinuousKw: 532,
    safetyMarginKw: 0,
    oversubscriptionRatio: 1,
    phaseConnections: null,
    currentDrawKw: 100,
    availableKw: 432,
    utilization: 0.19,
    totalConnectedKw: 0,
    phaseLoad: null,
    perPhaseCapacityKw: null,
    circuits: [],
    childPanels: [],
    unmanagedLoads: [],
    ...extra,
  };
}

const SERVICE: TransformerItem = {
  id: 'tfm_service',
  siteId: 'site1',
  kind: 'service',
  name: 'Utility Transformer',
  ratedKva: 500,
  phases: 3,
  secondaryVoltageV: 277,
  powerFactor: 0.95,
  loadingLimitPercent: 100,
  safetyMarginKw: 0,
  fedFromPanelId: null,
  maxContinuousKw: 475,
  panelIds: ['pnl_main'],
  sortOrder: 0,
};

const STEP_DOWN: TransformerItem = {
  ...SERVICE,
  id: 'tfm_sd',
  kind: 'step_down',
  name: 'Step Down T2',
  ratedKva: 75,
  secondaryVoltageV: 120,
  fedFromPanelId: 'pnl_main',
  maxContinuousKw: 71.25,
  panelIds: [],
};

const UNRATED: TransformerItem = {
  ...SERVICE,
  id: 'tfm_old',
  name: 'Old Transformer',
  ratedKva: null,
  maxContinuousKw: null,
  panelIds: [],
};

// The hierarchy of GET /v1/sites/:id/load-management: the service transformer is a
// root above the switchboard that names it, with a battery credit.
const HIERARCHY = [
  {
    ...panel('tfm_service', 'Utility Transformer', {
      type: 'transformer',
      transformerKind: 'service',
      breakerRatingAmps: 0,
      maxContinuousKw: 475,
      currentDrawKw: 190,
      phaseLoad: { L1: 60, L2: 65, L3: 65 },
      perPhaseCapacityKw: 158.33,
      supplyCreditKw: 50,
      childPanels: [panel('pnl_main', 'Main Switchboard')],
    }),
  },
];

function renderTree(
  props: Partial<Parameters<typeof PanelTree>[0]> = {},
  onSelect: (selection: InfrastructureSelection) => void = () => undefined,
): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PanelTree
        siteId="site1"
        hierarchy={HIERARCHY}
        stations={[]}
        transformers={[SERVICE, STEP_DOWN, UNRATED]}
        selection={null}
        onSelect={onSelect}
        {...props}
      />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PanelTree transformers', () => {
  it('starts expanded, showing every component down to the stations, and collapses', () => {
    renderTree();
    expect(screen.getByText('Main Switchboard')).toBeTruthy();
    const collapse = screen.getByRole('button', { name: 'loadManagement.collapse' });
    fireEvent.click(collapse);
    expect(screen.queryByText('Main Switchboard')).toBeNull();
  });

  it('shows the transformer as a thread row above the panels it feeds', () => {
    renderTree();
    const node = screen.getByTestId('transformer-node-tfm_service');
    const view = within(node);
    expect(view.getByText('Utility Transformer')).toBeTruthy();
    expect(
      view.getByText('Utility Transformer').previousElementSibling?.getAttribute('data-testid'),
    ).toBe('tree-node-icon-transformer');
    // The switchboard renders under the transformer row.
    expect(view.getByText('Main Switchboard')).toBeTruthy();
  });

  it('lists unrated and unused transformers apart, since they limit nothing', () => {
    renderTree();
    const unlinked = screen.getByTestId('unlinked-transformers');
    expect(within(unlinked).getByText('Old Transformer')).toBeTruthy();
    expect(
      within(unlinked)
        .getByText('Old Transformer')
        .previousElementSibling?.getAttribute('data-testid'),
    ).toBe('tree-node-icon-transformer');
    expect(within(unlinked).getByText('Step Down T2')).toBeTruthy();
    expect(within(unlinked).queryByText('Utility Transformer')).toBeNull();
  });

  it('selects a transformer from the tree', () => {
    const onSelect = vi.fn();
    renderTree({}, onSelect);
    fireEvent.click(screen.getByText('Utility Transformer'));
    expect(onSelect).toHaveBeenCalledWith({ kind: 'transformer', id: 'tfm_service' });
  });

  it('selects an unlinked transformer', () => {
    const onSelect = vi.fn();
    renderTree({}, onSelect);
    fireEvent.click(
      within(screen.getByTestId('unlinked-transformers')).getByText('Old Transformer'),
    );
    expect(onSelect).toHaveBeenCalledWith({ kind: 'transformer', id: 'tfm_old' });
  });
});
