// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The ruler of a floor plan lies on the plan: it follows every change of the
// plan, an undo too.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Calibration, FloorPlan } from '@evtivity/lib/site-layout-design';
import { PlanOverlay } from '../PlanOverlay';
import type { DesignerSceneApi } from '../scene-api';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, o?: { n?: number }) => `${key}${String(o?.n ?? '')}`,
    i18n: { language: 'en' },
  }),
}));
afterEach(cleanup);

const api = {
  toScreen: (p: { x: number; z: number }) => ({ x: p.x * 10, y: p.z * 10 }),
} as unknown as DesignerSceneApi;
const start: Calibration = { pxPerM: 10, rotationDeg: 0, origin: { x: 0, z: 0 } };
const plan = {
  imageKey: 'plan_1',
  widthPx: 300,
  heightPx: 200,
  calibration: start,
  opacity: 1,
  locked: false,
} as FloorPlan;
const end = (n: number) => {
  const { left, top } = screen.getByRole('button', {
    name: `layoutDesigner.plan.rulerEnd${String(n)}`,
  }).style;
  return [Math.round(parseFloat(left)), Math.round(parseFloat(top))];
};

describe('the ruler of a floor plan', () => {
  it('stays on the same points of the plan when it moves, turns and goes back', () => {
    const at = (calibration: Calibration) => (
      <PlanOverlay
        api={api}
        plan={plan}
        calibration={calibration}
        snapTurns
        onPreview={vi.fn()}
        onCommit={vi.fn()}
      />
    );
    const { rerender } = render(at(start));
    const home = [end(1), end(2)];
    expect(home).toEqual([
      [100, 150],
      [200, 150],
    ]);
    rerender(at({ ...start, origin: { x: 10, z: 0 } }));
    expect([end(1), end(2)]).toEqual([
      [200, 150],
      [300, 150],
    ]);
    rerender(at({ ...start, rotationDeg: 90 }));
    expect(end(1)[0]).toBe(end(2)[0]);
    rerender(at(start));
    expect([end(1), end(2)]).toEqual(home);
  });
});

it.each(['layoutDesigner.plan.move', 'layoutDesigner.plan.turn', 'layoutDesigner.plan.rulerEnd1'])(
  'takes the drag back when a second finger cancels it: %s',
  (name) => {
    const onCommit = vi.fn();
    const onPreview = vi.fn();
    const holdCamera = vi.fn();
    const ground = (e: { clientX: number; clientY: number }) => ({
      x: e.clientX / 10,
      z: e.clientY / 10,
    });
    render(
      <PlanOverlay
        api={{ ...api, groundAt: ground, holdCamera }}
        plan={plan}
        calibration={start}
        snapTurns={false}
        onPreview={onPreview}
        onCommit={onCommit}
      />,
    );
    const handle = screen.getByRole('button', { name });
    handle.setPointerCapture = () => undefined;
    const home = handle.getAttribute('style');
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 150, clientY: 100 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 190, clientY: 130 });
    expect(handle.getAttribute('style')).not.toBe(home);
    fireEvent.pointerCancel(handle, { pointerId: 1 });
    expect(handle.getAttribute('style')).toBe(home);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onPreview).toHaveBeenLastCalledWith(null);
    expect(holdCamera).toHaveBeenLastCalledWith(false);
  },
);

it('gives a finger 44 px to press on every handle of the plan', () => {
  render(
    <PlanOverlay
      api={api}
      plan={plan}
      calibration={start}
      snapTurns
      onPreview={vi.fn()}
      onCommit={vi.fn()}
    />,
  );
  const handles = screen.getAllByRole('button', { name: /layoutDesigner\.plan\./ });
  expect(handles).toHaveLength(4);
  for (const h of handles) expect(h.className).toContain('pointer-coarse:before:size-11');
});
