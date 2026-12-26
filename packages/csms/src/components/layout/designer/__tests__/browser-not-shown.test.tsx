// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Power equipment a site type does not draw stays in the item list, says so
// and offers nothing to click: there is only empty grass to mark.

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { layoutForType } from '@evtivity/lib/site-layout-generate';
import { DesignerBrowser } from '../DesignerBrowser';
import { SITES } from './helpers/designer-sites';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@/lib/version', () => ({ APP_VERSION: 'test' }));

afterEach(cleanup);

it.each([
  ['office_retail', 1],
  ['parking_lot', 0],
] as const)('lists the transformer of a site drawn as %s', (type, notShown) => {
  const site = SITES['parking lot'];
  const floor = site == null ? undefined : layoutForType(site, type).floors[0];
  if (floor == null) throw new Error('no floor');
  render(
    <DesignerBrowser
      title="Site"
      floors={[floor]}
      current={0}
      floor={floor}
      hidden={new Set()}
      plan={null}
      selection={[]}
      nameOf={(id) => id}
      stations={[]}
      currentDrawKw={() => undefined}
      stationStyles={[]}
      controllers={[]}
      newStations={new Set()}
      styling={null}
      onShowFloor={vi.fn()}
      onAddFloor={vi.fn()}
      onRenameFloor={vi.fn()}
      onSwapFloors={vi.fn()}
      onRemoveFloor={vi.fn()}
      onLayer={vi.fn()}
      onPlanLock={vi.fn()}
      onPlanRemove={vi.fn()}
      onSelect={vi.fn()}
      onLookAt={vi.fn()}
      onPin={vi.fn()}
      onClose={vi.fn()}
      onStation={vi.fn()}
      onStyle={vi.fn()}
    />,
  );
  for (const name of [/equipment/i, /kinds\.transformer/]) {
    for (const b of screen.queryAllByRole('button', { name })) {
      if (b.getAttribute('aria-expanded') === 'false') fireEvent.click(b);
    }
  }
  expect(screen.queryAllByText('layoutDesigner.browser.notShown')).toHaveLength(notShown);
  expect(screen.queryAllByRole('button', { name: /^eq:transformer/ })).toHaveLength(1 - notShown);
});
