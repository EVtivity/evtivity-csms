// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The distance and size labels ignore the tap that made them appear, and a
// distance stands clear of the item it belongs to.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CanvasOverlay, type OverlayShape } from '../CanvasOverlay';
import { gapLabelAt } from '../SelectionOverlay';
import type { DesignerSceneApi } from '../scene-api';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('../SelectionActions', () => ({ SelectionActions: () => null }));
afterEach(cleanup);

const api = {
  toScreen: (p: { x: number; z: number }) => ({ x: p.x * 10, y: p.z * 10 }),
} as unknown as DesignerSceneApi;
const shape: OverlayShape = {
  outline: [
    { x: 0, z: 0 },
    { x: 9, z: 0 },
    { x: 9, z: 9 },
  ],
  closed: true,
  handles: [],
  measures: [
    { id: 'width', at: { x: 5, z: 5 }, value: 9, unit: 'm', range: { min: 0.3, max: 1000 } },
  ],
  texts: [],
  ghost: false,
};

describe('labels over the canvas', () => {
  const label = () => screen.getByRole('button', { name: 'layoutDesigner.editMeasure' });
  const open = () => screen.queryByRole('textbox') != null;
  const draw = () =>
    render(
      <CanvasOverlay
        api={api}
        shape={shape}
        onHandleDown={vi.fn()}
        onMeasure={vi.fn()}
        onText={vi.fn()}
      />,
    );

  it('ignores the click of a press that began on the canvas', () => {
    draw();
    fireEvent.click(label(), { detail: 1 });
    expect(open()).toBe(false);
  });

  it('opens by a press of its own and by the keyboard', () => {
    draw();
    fireEvent.pointerDown(label());
    fireEvent.click(label(), { detail: 1 });
    expect(open()).toBe(true);
    cleanup();
    draw();
    fireEvent.click(label(), { detail: 0 });
    expect(open()).toBe(true);
  });

  it('stands at least a finger away from the item, however small the distance', () => {
    expect(gapLabelAt({ x: 100, y: 0 }, { x: 110, y: 0 })).toEqual({ x: 140, y: 0 });
    expect(gapLabelAt({ x: 0, y: 0 }, { x: 0, y: 200 })).toEqual({ x: 0, y: 140 });
  });
});
