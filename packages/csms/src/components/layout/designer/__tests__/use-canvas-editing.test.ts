// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the editor says about a selection it cannot copy or delete, and how
// near a click has to come to a thin thing.

import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { DesignElement, DesignFloor, PlacedEquipment } from '@evtivity/lib/site-layout-design';
import { layoutForType } from '@evtivity/lib/site-layout-generate';
import type { DesignerSite } from '../designer-site';
import type { DesignerPick, DesignerSceneApi } from '../scene-api';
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

function editing(
  extra: DesignElement[] = [],
  dims: LotDimensions = US_LOT_DIMENSIONS,
  pinned: string[] = [],
  siteType: 'parking_lot' | 'depot' = 'parking_lot',
  equipment: PlacedEquipment[] = [],
  pick: DesignerPick | null = null,
  panDrag = false,
) {
  const site = SITES['parking lot'] as DesignerSite;
  const [drawn] = layoutForType(site, 'parking_lot').floors as [DesignFloor];
  const floor = {
    ...drawn,
    elements: [...drawn.elements, fence, ...extra],
    equipment: [...drawn.equipment, ...equipment],
    pinned,
  };
  const chargers = new Map();
  const notify = vi.fn();
  const commitFloor = vi.fn();
  const holdCamera = vi.fn();
  const api = {
    // 10 px per meter, and nothing directly under the pointer but added equipment.
    toScreen: (p: { x: number; z: number }) => ({ x: p.x * 10, y: p.z * 10 }),
    pickAt: () => (equipment[0] == null ? pick : { kind: 'solar', id: equipment[0].refId }),
    groundAt: (p: { clientX: number; clientY: number }) => ({
      x: p.clientX / 10,
      z: p.clientY / 10,
    }),
    holdCamera,
    screenBoxOf: () => ({ minX: 0, minY: 0, maxX: 1, maxY: 1 }),
  } as unknown as DesignerSceneApi;
  const { result, rerender } = renderHook(
    ({ standardSign }) =>
      useCanvasEditing({
        api,
        floor,
        siteType,
        chargers,
        snapMode: 'off',
        labelText: '',
        wallSignText: '',
        standardSign,
        dims,
        boxSelect: false,
        boxTool: false,
        panDrag,
        commitFloor,
        notify,
        canvasMiddle: () => null,
      }),
    { initialProps: { standardSign: () => '' } },
  );
  return { result, rerender, notify, commitFloor, holdCamera, floor };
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
    expect(result.current.refusals).toEqual({ copy: reason, remove: reason, turn: null });
    act(() => {
      result.current.deleteSelected();
      result.current.duplicateSelected();
    });
    expect(notify.mock.calls).toEqual([[reason], [reason]]);
    expect(commitFloor).not.toHaveBeenCalled();
  });

  it('says that a battery cannot be turned', () => {
    const { result, notify, commitFloor, floor } = editing();
    const q = floor.equipment.find((x) => x.kind === 'battery');
    if (q == null) throw new Error('no battery');
    act(() => {
      result.current.selectIds([`eq:${q.id}`]);
    });
    expect(result.current.refusals.turn).toBe('noTurn');
    act(() => {
      result.current.turnSelected(15);
    });
    expect(notify.mock.calls).toEqual([['noTurn']]);
    expect(commitFloor).not.toHaveBeenCalled();
  });

  it('copies and deletes what a person drew', () => {
    const { result, commitFloor } = editing();
    act(() => {
      result.current.selectIds(['el:f1']);
    });
    expect(result.current.refusals).toEqual({ copy: null, remove: null, turn: null });
    act(() => {
      result.current.deleteSelected();
    });
    const [after] = commitFloor.mock.calls[0] as [DesignFloor];
    expect(after.elements.some((e) => e.id === 'f1')).toBe(false);
  });
});

describe('a wall sign', () => {
  const wall = {
    id: 'w1',
    kind: 'wall',
    v: 1,
    heightM: 3,
    geometry: {
      type: 'polyline',
      widthM: 0.2,
      points: [
        { x: -100, z: -100 },
        { x: -90, z: -100 },
      ],
    },
  } as DesignElement;
  const sign = (z: number) =>
    ({
      id: 's1',
      kind: 'wall_sign',
      v: 1,
      text: 'EV CHARGING',
      geometry: { type: 'point', at: { x: -95, z }, angleDeg: 0 },
    }) as DesignElement;
  const placed = (commit: ReturnType<typeof vi.fn>) =>
    (commit.mock.calls[0] as [DesignFloor])[0].elements.find((e) => e.id === 's1');

  it('goes onto a wall the arrow keys bring it near to, and off it again', () => {
    const near = editing([wall, sign(-97.5)]);
    act(() => {
      near.result.current.selectIds(['el:s1']);
    });
    act(() => {
      near.result.current.nudgeSelected(0, -1);
    });
    // On the face of the wall, at its height.
    expect(placed(near.commitFloor)).toMatchObject({
      geometry: { at: { x: -95, z: -99.9 }, angleDeg: 0 },
      mountM: 2.134,
    });
    const on = editing([wall, sign(-99.9)]);
    act(() => {
      on.result.current.selectIds(['el:s1']);
    });
    act(() => {
      on.result.current.nudgeSelected(0, 1);
    });
    expect(placed(on.commitFloor)).toMatchObject({ geometry: { at: { x: -95, z: -98.9 } } });
  });

  it('is dragged by its text, which covers it, and a click there moves nothing', () => {
    const { result, commitFloor } = editing([wall, sign(-90)]);
    const event = (y: number, more = {}) =>
      ({
        button: 0,
        buttons: 1,
        pointerId: 1,
        pointerType: 'mouse',
        altKey: false,
        clientX: -950,
        clientY: y,
        currentTarget: {
          setPointerCapture: vi.fn(),
          hasPointerCapture: () => false,
          releasePointerCapture: vi.fn(),
        },
        ...more,
      }) as unknown as React.PointerEvent<HTMLElement>;
    act(() => {
      result.current.selectIds(['el:s1']);
    });
    act(() => {
      result.current.onTextDown(event(-900));
      result.current.containerHandlers.onPointerMove(event(-903));
      result.current.containerHandlers.onPointerUp(event(-903));
    });
    expect(commitFloor).not.toHaveBeenCalled();
    expect(result.current.selected).toBe('el:s1');
    act(() => {
      result.current.onTextDown(event(-900));
      result.current.containerHandlers.onPointerMove(event(-930));
      result.current.containerHandlers.onPointerUp(event(-930));
    });
    expect(placed(commitFloor)).toMatchObject({ geometry: { at: { x: -95, z: -93 } } });
  });

  it('stays where it is when a finger drags the ground after a tap on its text', () => {
    const { result, commitFloor } = editing([wall, sign(-90)]);
    const canvas = document.createElement('canvas');
    const finger = (x: number, more = {}) =>
      ({
        button: 0,
        buttons: 1,
        pointerId: 1,
        pointerType: 'touch',
        shiftKey: false,
        altKey: false,
        clientX: x,
        clientY: -700,
        target: canvas,
        stopPropagation: vi.fn(),
        preventDefault: vi.fn(),
        currentTarget: {
          setPointerCapture: vi.fn(),
          hasPointerCapture: () => false,
          releasePointerCapture: vi.fn(),
        },
        ...more,
      }) as unknown as React.PointerEvent<HTMLElement>;
    const stage = () => result.current.containerHandlers;
    act(() => {
      result.current.selectIds(['el:s1']);
    });
    const text = { target: document.createElement('button') };
    act(() => {
      stage().onPointerDownCapture(finger(-950, text));
      result.current.onTextDown(finger(-950, text));
      stage().onPointerUp(finger(-950, { ...text, buttons: 0 }));
    });
    act(() => {
      stage().onPointerDownCapture(finger(-700));
    });
    act(() => {
      stage().onPointerMove(finger(-650));
    });
    act(() => {
      stage().onPointerUp(finger(-650, { buttons: 0 }));
    });
    expect(commitFloor).not.toHaveBeenCalled();
  });
});

describe('a road sign', () => {
  it('shows its standard text in the new language while it stays selected', () => {
    const sign = {
      id: 'r1',
      kind: 'road_sign',
      v: 1,
      face: 'one_way',
      geometry: { type: 'point', at: { x: -95, z: -90 }, angleDeg: 0 },
    } as DesignElement;
    const { result, rerender } = editing([sign]);
    act(() => {
      result.current.selectIds(['el:r1']);
    });
    rerender({ standardSign: () => 'ALTO' });
    expect(result.current.overlay?.texts.map((f) => f.value)).toEqual(['ALTO']);
  });
});

describe('a locked item', () => {
  const canvas = document.createElement('canvas');
  const event = (x: number, more = {}) =>
    ({
      button: 0,
      buttons: 1,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      shiftKey: false,
      altKey: false,
      clientX: x,
      clientY: -500,
      target: canvas,
      stopPropagation: vi.fn(),
      preventDefault: vi.fn(),
      currentTarget: {
        setPointerCapture: vi.fn(),
        hasPointerCapture: () => false,
        releasePointerCapture: vi.fn(),
      },
      ...more,
    }) as unknown as React.PointerEvent<HTMLElement>;
  const post = {
    id: 'p1',
    kind: 'bollard',
    v: 1,
    geometry: { type: 'point', at: { x: -60, z: -50 }, angleDeg: 0 },
  } as DesignElement;
  /** Drags from the fence 10 m to the right. */
  const drag = (pinned: string[], select: string[], more = {}) => {
    const { result, commitFloor, notify } = editing([post], US_LOT_DIMENSIONS, pinned);
    act(() => {
      result.current.selectIds(select);
    });
    act(() => {
      result.current.containerHandlers.onPointerDownCapture(event(-400, more));
      result.current.containerHandlers.onPointerMove(event(-300, more));
      result.current.containerHandlers.onPointerUp(event(-300, more));
    });
    return { result, commitFloor, notify };
  };

  it('is moved by a drag while it is not locked', () => {
    expect(drag([], []).commitFloor).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['of the item', ['el:f1'], [], {}],
    ['of the selected item', ['el:f1'], ['el:f1'], {}],
    ['of several items, one of them locked', ['el:p1'], ['el:f1', 'el:p1'], {}],
    ['with Shift', ['el:f1'], ['el:f1'], { shiftKey: true }],
    ['by a finger', ['el:f1'], ['el:f1'], { pointerType: 'touch' }],
  ])('never moves by a drag %s', (_how, pinned, select, more) => {
    expect(drag(pinned, select, more).commitFloor).not.toHaveBeenCalled();
  });

  it('never turns or grows by a typed number, and says why', () => {
    const { result, commitFloor, notify } = editing([post], US_LOT_DIMENSIONS, ['el:p1']);
    act(() => {
      result.current.selectIds(['el:p1']);
    });
    act(() => {
      result.current.onMeasure('angle', 30);
    });
    expect(commitFloor).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith('pinned');
  });
});

describe('Pan in the 3D view', () => {
  const label = {
    id: 'l1',
    kind: 'label',
    v: 1,
    text: 'Yard',
    geometry: { type: 'point', at: { x: -60, z: -50 }, angleDeg: 0 },
  } as DesignElement;
  const stage = document.createElement('div');
  const canvas = stage.appendChild(document.createElement('canvas'));
  Object.assign(stage, { setPointerCapture: vi.fn(), hasPointerCapture: () => false });
  const event = (x: number, more = {}) =>
    ({
      button: 0,
      buttons: 1,
      pointerId: 1,
      pointerType: 'mouse',
      shiftKey: false,
      altKey: false,
      clientX: x,
      clientY: -500,
      target: canvas,
      stopPropagation: vi.fn(),
      preventDefault: vi.fn(),
      currentTarget: stage,
      ...more,
    }) as unknown as React.PointerEvent<HTMLElement>;
  const panning = (panDrag: boolean) =>
    editing([label], US_LOT_DIMENSIONS, [], 'parking_lot', [], null, panDrag);
  /** A press on the fence that travels to `x`. */
  const press = (view: ReturnType<typeof panning>, x: number) => {
    const down = event(-400);
    act(() => {
      view.result.current.containerHandlers.onPointerDownCapture(down);
      view.result.current.containerHandlers.onPointerMove(event(x));
      view.result.current.containerHandlers.onPointerUp(event(x, { buttons: 0 }));
    });
    return down;
  };

  it('leaves a drag from an item to the camera, and the item and the selection as they were', () => {
    const view = panning(true);
    act(() => {
      view.result.current.selectIds(['el:l1']);
    });
    const down = press(view, -300);
    expect(down.stopPropagation).not.toHaveBeenCalled();
    expect(view.holdCamera).not.toHaveBeenCalledWith(true);
    expect(view.commitFloor).not.toHaveBeenCalled();
    expect(view.result.current.selection).toEqual(['el:l1']);
    // With Orbit the same drag moves the item.
    const orbit = panning(false);
    press(orbit, -300);
    expect(orbit.commitFloor).toHaveBeenCalledTimes(1);
  });

  it('still selects an item by a click', () => {
    const view = panning(true);
    press(view, -400);
    expect(view.result.current.selection).toEqual(['el:f1']);
  });

  it('gives the camera a drag from a label of the selection, and lets its handles work', () => {
    const cover = document.createElement('button');
    cover.setAttribute('data-canvas-part', '');
    const drag = (view: ReturnType<typeof panning>, onPress?: (e: React.PointerEvent) => void) => {
      const taken = vi.fn();
      canvas.addEventListener('pointerdown', taken);
      act(() => {
        const down = event(-600, { target: cover });
        view.result.current.containerHandlers.onPointerDownCapture(down);
        onPress?.(down);
        view.result.current.containerHandlers.onPointerMove(event(-602));
      });
      // A press that does not travel stays a click on the label.
      expect(taken).not.toHaveBeenCalled();
      act(() => {
        view.result.current.containerHandlers.onPointerMove(event(-500));
        view.result.current.containerHandlers.onPointerUp(event(-500, { buttons: 0 }));
      });
      canvas.removeEventListener('pointerdown', taken);
      return taken;
    };
    const choosing = (panDrag: boolean, ids: string[]) => {
      const view = panning(panDrag);
      act(() => {
        view.result.current.selectIds(ids);
      });
      return view;
    };
    const onLabel = choosing(true, ['el:l1']);
    // From where the press began, so the view does not jump.
    expect(drag(onLabel).mock.calls[0]?.[0]).toMatchObject({ clientX: -600 });
    expect(onLabel.commitFloor).not.toHaveBeenCalled();
    // With Orbit a label is no way to turn the view.
    const orbit = choosing(false, ['el:l1']);
    expect(drag(orbit)).not.toHaveBeenCalled();
    expect(orbit.commitFloor).not.toHaveBeenCalled();
    const turn = { id: 'turn', kind: 'turn', at: { x: 0, z: 0 } } as const;
    const one = choosing(true, ['el:l1']);
    expect(
      drag(one, (e) => {
        one.result.current.onHandleDown(turn, e);
      }),
    ).not.toHaveBeenCalled();
    expect(one.commitFloor).toHaveBeenCalledTimes(1);
    const several = choosing(true, ['el:l1', 'el:f1']);
    expect(
      drag(several, (e) => {
        several.result.current.onSelectionHandleDown('turn', e);
      }),
    ).not.toHaveBeenCalled();
    expect(several.holdCamera).toHaveBeenCalledWith(true);
  });

  it('gives the camera a drag from the text of an item', () => {
    const view = panning(true);
    const taken = vi.fn();
    canvas.addEventListener('pointerdown', taken, { once: true });
    act(() => {
      view.result.current.selectIds(['el:l1']);
    });
    act(() => {
      view.result.current.onTextDown(event(-600));
      view.result.current.containerHandlers.onPointerMove(event(-602));
    });
    expect(taken).not.toHaveBeenCalled();
    act(() => {
      view.result.current.containerHandlers.onPointerMove(event(-500));
      view.result.current.containerHandlers.onPointerUp(event(-500, { buttons: 0 }));
    });
    // From where the press began, so the view does not jump.
    expect(taken.mock.calls[0]?.[0]).toMatchObject({ clientX: -600, clientY: -500, button: 0 });
    expect(view.commitFloor).not.toHaveBeenCalled();
  });
});

describe('a solar canopy', () => {
  const canopy: PlacedEquipment = {
    id: 'solar_canopy:row',
    kind: 'solar_canopy',
    refId: 'row',
    at: { x: 200, z: 200 },
    angleDeg: 0,
    readOnly: false,
    hidden: false,
  };
  const id = 'eq:solar_canopy:row';
  const pointer = (at: number) =>
    ({
      button: 0,
      buttons: 1,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      shiftKey: false,
      altKey: false,
      clientX: at,
      clientY: 2000,
      target: document.createElement('canvas'),
      stopPropagation: vi.fn(),
      preventDefault: vi.fn(),
      currentTarget: {
        setPointerCapture: vi.fn(),
        hasPointerCapture: () => false,
        releasePointerCapture: vi.fn(),
      },
    }) as unknown as React.PointerEvent<HTMLElement>;
  type Editing = ReturnType<typeof editing>['result'];
  const WAYS: [string, (r: Editing) => void][] = [
    ['the arrow keys', (r) => r.current.nudgeSelected(1, 0)],
    ['R', (r) => r.current.turnSelected(15)],
    ['mirroring', (r) => r.current.mirrorSelected()],
    ['a typed angle', (r) => r.current.onMeasure('angle', 30)],
  ];
  const open = (siteType: 'parking_lot' | 'depot', ids: string[] = [id], pinned: string[] = []) => {
    const all = editing([], US_LOT_DIMENSIONS, pinned, siteType, [canopy]);
    act(() => {
      all.result.current.selectIds(ids);
    });
    return all;
  };
  const drag = ({ result }: ReturnType<typeof open>) => {
    act(() => {
      result.current.containerHandlers.onPointerDownCapture(pointer(2000));
      result.current.containerHandlers.onPointerMove(pointer(2100));
      result.current.containerHandlers.onPointerUp(pointer(2100));
    });
  };

  it.each(WAYS)('stays over its row of a parking lot, and says why: %s', (_way, change) => {
    const { result, commitFloor, notify } = open('parking_lot');
    act(() => {
      change(result);
    });
    expect(commitFloor).not.toHaveBeenCalled();
    expect(notify.mock.calls).toEqual([['rowCanopy']]);
  });

  it.each(WAYS)('moves and turns on a depot: %s', (_way, change) => {
    const { result, notify } = open('depot');
    act(() => {
      change(result);
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it('is selected by a click on a parking lot, never dragged, and has no turn handle', () => {
    const lot = open('parking_lot', []);
    drag(lot);
    expect(lot.commitFloor).not.toHaveBeenCalled();
    act(() => {
      lot.result.current.containerHandlers.onPointerDownCapture(pointer(2000));
      lot.result.current.containerHandlers.onPointerUp(pointer(2000));
    });
    expect(lot.result.current.selected).toBe(id);
    expect(lot.result.current.overlay?.handles).toEqual([]);
    expect(lot.result.current.refusals.turn).toBe('rowCanopy');
    const depot = open('depot', []);
    drag(depot);
    expect(depot.commitFloor).toHaveBeenCalledTimes(1);
    expect(depot.result.current.overlay?.handles).toHaveLength(1);
  });

  it('holds a selection it was added to, and is left out of Select All', () => {
    const { result, commitFloor, notify } = open('parking_lot', ['el:f1', id]);
    expect(result.current.selectionHandles).toBe(false);
    act(() => {
      result.current.nudgeSelected(1, 0);
    });
    expect(commitFloor).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith('rowCanopy');
    act(() => {
      result.current.selectAll();
    });
    expect(result.current.selection).toContain('el:f1');
    expect(result.current.selection).not.toContain(id);
  });

  it('has no turn handle where it is locked in place', () => {
    expect(open('depot', [id], [id]).result.current.overlay?.handles).toEqual([]);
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

describe('the outline of a selected sign', () => {
  const sign = {
    id: 's1',
    kind: 'wall_sign',
    v: 1,
    text: 'EV',
    geometry: { type: 'point', at: { x: -60, z: -80 }, angleDeg: 0 },
  } as DesignElement;
  // 10 px per meter: the outline reaches 6 px from the middle, so a reach of 2 px tells it apart.
  const at = (x: number, z: number) => ({ clientX: x * 10, clientY: z * 10 });

  it('picks the sign anywhere inside it, over the ground and the wall it hangs on', () => {
    const under = [null, { kind: 'element', id: 'f1' }] as const;
    for (const pick of under) {
      const ground = pick == null ? null : 'el:f1';
      const { result } = editing([sign], US_LOT_DIMENSIONS, [], 'parking_lot', [], pick);
      expect(result.current.itemAt(at(-59.5, -79.5), 2)).toBe(ground);
      act(() => {
        result.current.selectIds(['el:s1']);
      });
      expect(result.current.itemAt(at(-59.5, -79.5), 2)).toBe('el:s1');
      expect(result.current.itemAt(at(-59.3, -79.5), 2)).toBe(ground);
    }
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
