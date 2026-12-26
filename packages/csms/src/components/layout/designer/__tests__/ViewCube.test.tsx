// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The view cube takes a click on a face as a look from there, and only a
// press that travels as a turn: the pointer is held from then on, so the
// click still reaches the face.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { SiteScene } from '../../site-layout-scene-types';
import { ViewCube } from '../ViewCube';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, o?: { side?: string }) => o?.side ?? key,
    i18n: { language: 'en' },
  }),
}));

const capture = vi.fn();
beforeEach(() => {
  Object.assign(HTMLElement.prototype, {
    setPointerCapture: capture,
    hasPointerCapture: () => false,
  });
});
afterEach(() => {
  cleanup();
  capture.mockReset();
});

const scene = { orbitAngles: () => ({ azimuthDeg: 10, polarDeg: 50 }) } as unknown as SiteScene;

describe('ViewCube', () => {
  it('looks from a clicked face without holding the pointer', () => {
    const onOrbit = vi.fn();
    render(<ViewCube scene={scene} plan={false} onOrbit={onOrbit} onHome={vi.fn()} />);
    const face = screen.getByRole('button', { name: 'layoutDesigner.viewCube.right' });
    fireEvent.pointerDown(face, { button: 0, buttons: 1, clientX: 5, clientY: 5 });
    expect(capture).not.toHaveBeenCalled();
    fireEvent.pointerUp(face, { clientX: 5, clientY: 5 });
    fireEvent.click(face);
    expect(onOrbit).toHaveBeenCalledWith(90, 72);
  });

  it('turns by a drag and holds the pointer from its start', () => {
    const onOrbit = vi.fn();
    render(<ViewCube scene={scene} plan={false} onOrbit={onOrbit} onHome={vi.fn()} />);
    const face = screen.getByRole('button', { name: 'layoutDesigner.viewCube.right' });
    fireEvent.pointerDown(face, { button: 0, buttons: 1, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(face, { buttons: 1, clientX: 25, clientY: 5 });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(onOrbit).toHaveBeenLastCalledWith(-2, 50);
    fireEvent.pointerUp(face, { clientX: 25, clientY: 5 });
    fireEvent.click(face);
    expect(onOrbit).toHaveBeenCalledTimes(1);
  });
});
