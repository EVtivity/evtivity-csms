// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A replayed day shows neither the supply of a battery nor the load of a transformer of now.

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { SceneLabels } from '../SceneLabels';
import { emptyOverhead } from '../site-layout-overhead';
import type { SiteSceneView } from '../use-site-scene-view';

afterEach(cleanup);

const view = {
  stations: [],
  links: { segments: [], labels: [] },
  flows: null,
  energyAssets: [{ id: 'ena_1', type: 'battery', name: 'Battery', capacityKwh: 200, x: 0, z: 0 }],
  transformers: [{ id: 'tfm_1', name: 'Transformer', ratedKva: 500, x: 0, z: 0 }],
  transformerLoadsById: new Map([['tfm_1', { drawKw: 100, capacityKw: 200 }]]),
  connections: new Map([['ena_1', { nodeId: 'pnl_1', state: 'fresh', creditKw: 40 }]]),
  depot: false,
} as unknown as SiteSceneView;

const NOTHING = {
  region: 'us',
  loadManaged: true,
  replaying: false,
  insights: undefined,
  hoveredId: null,
  selectedId: null,
  onHover: vi.fn(),
  onStation: vi.fn(),
  onCenter: vi.fn(),
  onSession: vi.fn(),
} as const;

it.each([true, false])('station markers %s: the driver pictures follow them', (stationMarkers) => {
  const avatar = {
    key: 'sta_1',
    station: { id: 'sta_1', stationId: 'CS-1', evses: [], session: null },
    session: null,
    own: true,
  } as unknown as Parameters<typeof SceneLabels>[0]['avatars'][number];
  render(
    <SceneLabels
      {...NOTHING}
      overhead={emptyOverhead()}
      view={view}
      stationMarkers={stationMarkers}
      avatars={[avatar]}
    />,
  );
  expect(screen.queryByTestId('site-layout-3d-avatar-sta_1') != null).toBe(stationMarkers);
});

it.each([
  [false, true],
  [true, false],
])('replaying %s: shows the supply and load of now: %s', (replaying, shown) => {
  render(
    <SceneLabels
      {...NOTHING}
      overhead={emptyOverhead()}
      view={view}
      stationMarkers
      replaying={replaying}
      avatars={[]}
    />,
  );
  expect(screen.queryByTestId('site-layout-3d-energy-credit-ena_1') != null).toBe(shown);
  expect(screen.queryByTestId('site-layout-3d-transformer-load-tfm_1') != null).toBe(shown);
  expect(screen.getByTestId('site-layout-3d-energy-ena_1').textContent).toContain('Battery');
});

it('never has its text marked by a drag that moves the view', () => {
  const { container } = render(
    <SceneLabels
      {...NOTHING}
      overhead={emptyOverhead()}
      view={view}
      stationMarkers={false}
      avatars={[]}
    />,
  );
  expect(container.firstElementChild?.className.split(' ')).toContain('select-none');
});
