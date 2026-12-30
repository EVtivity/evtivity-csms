// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The 2D plan view: the ruler of a floor plan reads over the scale bar, wherever it lies.

import { useEffect } from 'react';
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NO_POWER_EQUIPMENT } from '@evtivity/lib/site-layout';
import { designToStored } from '@evtivity/lib/site-layout-design';
import { convertGenerated, ownTypeOf } from '@evtivity/lib/site-layout-generate';
import { siteRegion } from '@evtivity/lib/site-region';
import { DesignerEditor } from '../DesignerEditor';
import { newPlanImageKey } from '../plan-store';
import { fixtureInputs, type FixtureSite } from './helpers/fixture-site';
import harbor from './fixtures/harbor-point.json';

const getMock = vi.hoisted(() => {
  // jsdom has no matchMedia: every media query reads false (the desktop frame).
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
  return vi.fn();
});
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', () => ({
  ApiError: class extends Error {},
  api: { get: getMock, put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  getApiErrorCode: () => null,
}));
vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));
vi.mock('../ViewCube', () => ({ ViewCube: () => null }));
vi.mock('../plan-store', async (original) => ({
  ...(await original<typeof import('../plan-store')>()),
  loadPlanImage: () => Promise.resolve(new Blob(['png'], { type: 'image/png' })),
}));
// The 3D scene (three.js) has its own tests: here only where a point lies on the screen.
vi.mock('../../SiteLayout3D', () => {
  const doing = (known: Record<string, unknown>) =>
    new Proxy(known, { get: (o, key) => (key in o ? o[key as string] : () => null) });
  const scene = doing({
    designer: doing({ toScreen: (p: { x: number; z: number }) => ({ x: p.x * 10, y: p.z * 10 }) }),
  });
  return {
    default: ({ onScene }: { onScene?: (scene: unknown) => void }) => {
      useEffect(() => {
        onScene?.(scene);
      }, [onScene]);
      return <canvas />;
    },
  };
});

// jsdom reads no picture.
vi.stubGlobal('createImageBitmap', () =>
  Promise.resolve({ width: 300, height: 200, close: vi.fn() }),
);

it('draws the length of the ruler over the scale bar', async () => {
  const fixture = harbor as unknown as FixtureSite;
  const { stations, settings } = fixtureInputs(fixture);
  const [first, ...rest] = convertGenerated(stations, settings).floors;
  if (first == null) throw new Error('no floor');
  const plan = {
    imageKey: newPlanImageKey(),
    widthPx: 300,
    heightPx: 200,
    calibration: { pxPerM: 10, rotationDeg: 0, origin: { x: 0, z: 0 } },
    opacity: 1,
    locked: false,
  };
  const document = designToStored({ v: 1, floors: [{ ...first, plan }, ...rest] });
  getMock.mockImplementation((path: string) =>
    Promise.resolve(
      path.endsWith('/layout-design')
        ? { revision: 3, document, updatedAt: null, updatedBy: null }
        : {},
    ),
  );
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <DesignerEditor
        siteId="sit_1"
        canEdit
        title="Harbor Point"
        site={{
          stations: fixture.layout,
          stored: fixture.site.layoutSettings,
          equipment: NO_POWER_EQUIPMENT,
          hierarchy: null,
          region: siteRegion(fixture.site),
          california: false,
          logoUrl: null,
          ownType: ownTypeOf(fixture.site.layoutSettings),
          controllers: [],
        }}
      />
    </QueryClientProvider>,
  );
  const end = await screen.findAllByRole('button', { name: 'layoutDesigner.plan.rulerEnd' });
  fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.tools.planView' }));
  const bar = await screen.findByRole('img', { name: 'layoutDesigner.plan.scale' });
  // Neither has a z-index of its own, so what comes later in the page lies on top.
  const length = screen.getByRole('button', { name: 'layoutDesigner.editMeasure' });
  for (const over of [length, ...end]) {
    expect(bar.compareDocumentPosition(over)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  }
});
