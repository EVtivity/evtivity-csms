// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the editor says about a selection it cannot copy or delete, and how
// near a click has to come to a thin thing.

import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { DesignElement, DesignFloor } from '@evtivity/lib/site-layout-design';
import { layoutForType } from '@evtivity/lib/site-layout-generate';
import type { DesignerSite } from '../designer-site';
import type { DesignerSceneApi } from '../scene-api';
import { useCanvasEditing } from '../use-canvas-editing';
import { lotDimensions } from '../../regions';
import { US_LOT_DIMENSIONS, type LotDimensions } from '../../site-layout-grid';
import { SITES } from './helpers/designer-sites';

vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));

const fence = {
  id: 'f1',
  kind: 'fence',
  v: 1,
  heightM: 2,
  geometry: {
    type: 'polyline',
    widthM: 0.05,
    points: [
      { x: -50, z: -50 },
      { x: -30, z: -50 },
    ],
  },
} as DesignElement;

function editing(extra: DesignElement[] = [], dims: LotDimensions = US_LOT_DIMENSIONS) {
  const site = SITES['parking lot'] as DesignerSite;
  const [drawn] = layoutForType(site, 'parking_lot').floors as [DesignFloor];
  const floor = { ...drawn, elements: [...drawn.elements, fence, ...extra] };
  const notify = vi.fn();
  const commitFloor = vi.fn();
  const api = {
    // 10 px per meter, and nothing directly under the pointer.
    toScreen: (p: { x: number; z: number }) => ({ x: p.x * 10, y: p.z * 10 }),
    pickAt: () => null,
    screenBoxOf: () => ({ minX: 0, minY: 0, maxX: 1, maxY: 1 }),
  } as unknown as DesignerSceneApi;
  const { result } = renderHook(() =>
    useCanvasEditing({
      api,
      floor,
      chargers: new Map(),
      snapMode: 'off',
      labelText: '',
      wallSignText: '',
      standardSign: () => '',
      dims,
      boxSelect: false,
      boxTool: false,
      commitFloor,
      notify,
      canvasMiddle: () => null,
    }),
  );
  return { result, notify, commitFloor, floor };
}

describe('a selection managed on another tab', () => {
  it.each([
    ['station', 'managedStations'],
    ['transformer', 'managedPower'],
  ])('refuses to copy and delete a %s and says where it is done', (kind, reason) => {
    const { result, notify, commitFloor, floor } = editing();
    const q = floor.equipment.find((x) => x.kind === kind);
    act(() => {
      result.current.selectIds([`eq:${q?.id ?? ''}`]);
    });
    expect(result.current.refusals).toEqual({ copy: reason, remove: reason });
    act(() => {
      result.current.deleteSelected();
      result.current.duplicateSelected();
    });
    expect(notify.mock.calls).toEqual([[reason], [reason]]);
    expect(commitFloor).not.toHaveBeenCalled();
  });

  it('copies and deletes what a person drew', () => {
    const { result, commitFloor } = editing();
    act(() => {
      result.current.selectIds(['el:f1']);
    });
    expect(result.current.refusals).toEqual({ copy: null, remove: null });
    act(() => {
      result.current.deleteSelected();
    });
    const [after] = commitFloor.mock.calls[0] as [DesignFloor];
    expect(after.elements.some((e) => e.id === 'f1')).toBe(false);
  });
});

describe('a click beside a thin thing', () => {
  it('means the fence within a few px, further for a finger', () => {
    const { result } = editing();
    const at = (y: number, reach?: number) =>
      result.current.itemAt({ clientX: -400, clientY: y }, reach);
    expect(at(-506)).toBe('el:f1');
    expect(at(-515)).toBeNull();
    expect(at(-515, 18)).toBe('el:f1');
  });
});

describe('the narrow aisle warning', () => {
  // Two rows of 5 m deep spaces that face each other over `aisleM`, away from the lot.
  const rows = (aisleM: number): DesignElement[] =>
    (['s1', 's2'] as const).map(
      (id, i) =>
        ({
          id,
          kind: 'parking_space',
          v: 1,
          geometry: {
            type: 'rect',
            center: { x: -100, z: -100 + i * (5 + aisleM) },
            widthM: 2.6,
            depthM: 5,
            angleDeg: 0,
          },
        }) as unknown as DesignElement,
    );
  const view = (region: 'us' | 'de' | 'eu', aisleM: number) => {
    const { result } = editing(rows(aisleM), lotDimensions(region));
    act(() => {
      result.current.selectIds(['el:s1']);
    });
    return result.current.view;
  };

  it.each([
    ['us', 6.5, true, 7.3],
    ['us', 7.3, false, 7.3],
    ['de', 6.5, false, 6],
    ['eu', 6, false, 6],
    ['eu', 5.5, true, 6],
  ] as const)('%s, %s m between the rows: narrow %s', (region, aisleM, narrow, standard) => {
    const shown = view(region, aisleM);
    expect(shown?.gaps.some((g) => g.narrowAisle)).toBe(narrow);
    // The warning names the aisle the site's rows are drawn with.
    expect(shown?.aisleM).toBe(standard);
    expect(shown?.aisleM).toBe(lotDimensions(region).laneWidthM);
  });
});
