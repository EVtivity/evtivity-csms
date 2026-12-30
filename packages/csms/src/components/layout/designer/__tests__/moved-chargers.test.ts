// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Chargers move on every site type, always with the spaces of their EVSEs, and a design saved
// before that draws as it did.

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DesignFloor } from '@evtivity/lib/site-layout-design';
import { lotDimensions } from '../../regions';
import { splitDispenserId } from '../../site-layout-links';
import {
  movedLinkPoints,
  movedPlaces,
  movedScenePose,
  onFacade,
  placedPoseOf,
  samePose,
  sitePlacement,
  type MovedStation,
} from '../../site-layout-placement';
import { chargerPieces, itemsOf } from '../edit-ops';
import type { DesignerPick, DesignerSceneApi } from '../scene-api';
import { layoutForType } from '@evtivity/lib/site-layout-generate';
import { useCanvasEditing } from '../use-canvas-editing';
import { floorStationPoses } from '../use-designed-scene';
import { SITES } from './helpers/designer-sites';

vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));

const groundOf = (name: string): DesignFloor => {
  const site = SITES[name];
  const floor = site == null ? undefined : layoutForType(site, site.ownType).floors[0];
  if (floor == null) throw new Error(`no floor for ${name}`);
  return floor;
};

/** The hook on `floor`, its canvas a plain sheet: one px is one meter. */
function editorOf(floor: DesignFloor, pick: DesignerPick, commitFloor: (f: DesignFloor) => void) {
  const api = {
    pickAt: () => pick,
    groundAt: (at: { clientX: number; clientY: number }) => ({ x: at.clientX, z: at.clientY }),
    toScreen: (p: { x: number; z: number }) => ({ x: p.x, y: p.z }),
    holdCamera: vi.fn(),
  } as unknown as DesignerSceneApi;
  return renderHook(() =>
    useCanvasEditing({
      api,
      floor,
      siteType: 'parking_lot',
      chargers: new Map(),
      snapMode: 'off',
      labelText: 'Label',
      wallSignText: 'Sign',
      standardSign: () => 'EXIT',
      dims: lotDimensions('us'),
      boxSelect: false,
      boxTool: false,
      panDrag: false,
      commitFloor,
      notify: vi.fn(),
      canvasMiddle: () => null,
    }),
  ).result;
}

function pointer(x: number, y: number): React.PointerEvent<HTMLElement> {
  const canvas = document.createElement('canvas');
  return {
    button: 0,
    buttons: 1,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    clientX: x,
    clientY: y,
    shiftKey: false,
    altKey: false,
    target: canvas,
    currentTarget: {
      setPointerCapture: vi.fn(),
      releasePointerCapture: vi.fn(),
      hasPointerCapture: () => false,
    },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as React.PointerEvent<HTMLElement>;
}

describe('moving a charger', () => {
  it.each(Object.keys(SITES))('drags the charger with every space of its EVSEs on a %s', (name) => {
    const floor = groundOf(name);
    const station = floor.equipment.find((q) => q.kind === 'station');
    if (station == null) throw new Error('no station');
    const piece = chargerPieces(floor).find((ids) => ids.includes(`eq:${station.id}`)) ?? [];
    const spaces = floor.evseSpaces.filter((s) => s.stationId === station.refId);
    expect(spaces.length).toBeGreaterThan(0);
    for (const s of spaces) expect(piece).toContain(`el:${s.spaceId}`);

    const commit = vi.fn<(f: DesignFloor) => void>();
    const editor = editorOf(floor, { kind: 'station', id: station.refId }, commit);
    act(() => {
      editor.current.containerHandlers.onPointerDownCapture(pointer(0, 0));
    });
    act(() => {
      editor.current.containerHandlers.onPointerMove(pointer(30, 40));
    });
    act(() => {
      editor.current.containerHandlers.onPointerUp(pointer(30, 40));
    });
    expect(commit).toHaveBeenCalledTimes(1);
    const before = itemsOf(floor);
    const after = itemsOf(commit.mock.calls[0]?.[0] ?? floor);
    const changed = Object.keys(before).filter(
      (id) => JSON.stringify(before[id]) !== JSON.stringify(after[id]),
    );
    expect(changed.sort()).toEqual([...piece].sort());
    const moved = after[`eq:${station.id}`];
    expect(moved?.type === 'equipment' ? moved.equipment.at : null).toEqual({
      x: expect.closeTo(station.at.x + 30, 3),
      z: expect.closeTo(station.at.z + 40, 3),
    });
  });
});

describe('where a saved design has its chargers', () => {
  it.each(Object.keys(SITES))('is where a %s has always drawn them', (name) => {
    const site = SITES[name];
    if (site == null) throw new Error('no site');
    const layout = layoutForType(site, site.ownType);
    const poses = floorStationPoses(layout.floors[0] ?? null);
    const p = sitePlacement(layout.stations, layout.settings, lotDimensions(site.region));
    expect(poses.size).toBeGreaterThan(0);
    for (const s of p.stations) {
      const place = p.places.get(s.id);
      const to = poses.get(s.id);
      if (place == null || to == null) throw new Error(`no place for ${s.id}`);
      expect(samePose(placedPoseOf(s, place, p.lot), to), s.id).toBe(true);
    }
    // So the free places of a custom site and a depot stay the very same.
    expect(movedPlaces(p.freePlaces, poses)).toBe(p.freePlaces);
    expect(movedPlaces(p.depotPlaces, poses)).toBe(p.depotPlaces);
  });
});

describe('a moved charger', () => {
  const quarter: MovedStation = {
    from: { x: 10, z: 0, angleDeg: 0 },
    to: { x: 50, z: 20, angleDeg: 90 },
  };

  it('takes its cable end points with it, those of its split dispensers too', () => {
    const points = new Map([
      ['a', { charger: { x: 10, z: 0 }, back: { x: 10, z: -1 } }],
      [splitDispenserId('a', 2), { charger: { x: 12, z: 0 }, back: { x: 12, z: -1 } }],
      ['b', { charger: { x: 0, z: 0 }, back: { x: 0, z: -1 } }],
    ]);
    const out = movedLinkPoints(points, new Map([['a', quarter]]));
    // A quarter turn clockwise from above: the back (-z) comes to the right (+x).
    expect(out.get('a')?.charger).toEqual({ x: 50, z: 20 });
    expect(out.get('a')?.back.x).toBeCloseTo(51);
    expect(out.get('a')?.back.z).toBeCloseTo(20);
    expect(out.get(splitDispenserId('a', 2))?.charger).toEqual({ x: 50, z: 22 });
    expect(out.get('b')).toBe(points.get('b'));
    expect(movedLinkPoints(points, new Map())).toBe(points);
  });

  it('hangs on the facade while it slides along it, and stands on a post off it', () => {
    const wall = { x: 10, z: 0.9, angleDeg: 0 };
    expect(onFacade({ from: wall, to: { ...wall, x: 25 } })).toBe(true);
    expect(onFacade({ from: wall, to: { ...wall, z: 12 } })).toBe(false);
    expect(onFacade({ from: wall, to: { ...wall, angleDeg: 90 } })).toBe(false);
    const site = SITES['office or retail'];
    if (site == null) throw new Error('no site');
    const layout = layoutForType(site, 'office_retail');
    const p = sitePlacement(layout.stations, layout.settings, lotDimensions(site.region));
    const box = p.stations.find((s) => s.chargingKind === 'ac');
    const place = box == null ? undefined : p.places.get(box.id);
    if (box == null || place == null) throw new Error('no wall box');
    const m: MovedStation = { from: wall, to: { x: 30, z: 40, angleDeg: 0 } };
    expect(movedScenePose(box, place.bay, p.lot, m, true)).toMatchObject({ x: 30, z: 40 });
    // The post stands behind the head of its stall, as posts on this site do.
    expect(movedScenePose(box, place.bay, p.lot, m, false).z).toBeLessThan(40);
  });
});
