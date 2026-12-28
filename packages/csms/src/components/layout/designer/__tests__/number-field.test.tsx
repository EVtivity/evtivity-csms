// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The number field of the designer: decimal comma or point, the allowed range
// shown, and a value outside it refused with the field left open.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DesignElement } from '@evtivity/lib/site-layout-design';
import { NumberField } from '../number-field';
import { LENGTH_MAX_M, draggedHandle, measuresOf, withMeasure } from '../shape-ops';

const language = vi.hoisted(() => ({ now: 'en' }));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, o?: { min: string; max: string }) =>
      o == null ? key : `${key} ${o.min}..${o.max}`,
    i18n: { language: language.now },
  }),
}));

afterEach(() => {
  cleanup();
  language.now = 'en';
});

function open(range: { min: number; max: number; whole?: boolean }) {
  const onApply = vi.fn();
  const onClose = vi.fn();
  render(
    <NumberField
      name="Width"
      value={6}
      range={range}
      unit="m"
      onApply={onApply}
      onClose={onClose}
    />,
  );
  const input = screen.getByLabelText('Width');
  const type = (text: string) => {
    fireEvent.change(input, { target: { value: text } });
    fireEvent.submit(input);
  };
  return { input, type, onApply, onClose };
}

describe('NumberField', () => {
  it.each([
    ['de', '12,5'],
    ['de', '12.5'],
    ['en', '12,5'],
    ['en', '12.5'],
  ])('reads %s %s as twelve and a half', (lng, text) => {
    language.now = lng;
    const f = open({ min: 0.3, max: 1000 });
    f.type(text);
    expect(f.onApply).toHaveBeenCalledWith(12.5);
    expect(f.onClose).toHaveBeenCalled();
  });

  it.each(['99999', '0', '-5', ''])('refuses "%s", keeps the field and names the range', (text) => {
    const f = open({ min: 0.3, max: 1000 });
    const hint = document.getElementById(f.input.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toBe('layoutDesigner.numberRange 0.3..1000 m');
    f.type(text);
    expect(f.onApply).not.toHaveBeenCalled();
    expect(f.onClose).not.toHaveBeenCalled();
    expect(f.input.getAttribute('aria-invalid')).toBe('true');
  });

  it.each([
    ['1,000', 1000],
    ['1.000', 1000],
    ['0.125', null],
    ['0,500', 0.5],
  ])('reads %s with three digits after the separator as %s', (text, value) => {
    const f = open({ min: 0.3, max: 1000 });
    f.type(text);
    if (value == null) expect(f.onApply).not.toHaveBeenCalled();
    else expect(f.onApply).toHaveBeenCalledWith(value);
  });

  it.each(['abc', '1e3', '12.5.5', '1,000,000', '12,500'])('refuses "%s" as unclear', (text) => {
    const f = open({ min: 0.3, max: 1000 });
    f.type(text);
    expect(f.onApply).not.toHaveBeenCalled();
    const hint = document.getElementById(f.input.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toBe('layoutDesigner.numberUnclear');
  });

  it('applies a value when the field is left, as the keypad of a phone has no Enter', () => {
    const f = open({ min: 0.3, max: 1000 });
    fireEvent.change(f.input, { target: { value: '7.5' } });
    fireEvent.blur(f.input);
    expect(f.onApply.mock.calls).toEqual([[7.5]]);
    expect(f.onClose).toHaveBeenCalledTimes(1);
  });

  it('drops what was typed on Escape', () => {
    const f = open({ min: 0.3, max: 1000 });
    fireEvent.change(f.input, { target: { value: '7.5' } });
    fireEvent.keyDown(f.input, { key: 'Escape' });
    expect(f.onClose).toHaveBeenCalledTimes(1);
    expect(f.onApply).not.toHaveBeenCalled();
  });

  it('closes without a change when it is left as it was opened', () => {
    const f = open({ min: 0.3, max: 1000 });
    fireEvent.blur(f.input);
    expect(f.onClose).toHaveBeenCalledTimes(1);
    expect(f.onApply).not.toHaveBeenCalled();
  });

  it('keeps a refused value open with its reason when the field is left', () => {
    const f = open({ min: 0.3, max: 1000 });
    fireEvent.change(f.input, { target: { value: '99999' } });
    fireEvent.blur(f.input);
    expect(f.onApply).not.toHaveBeenCalled();
    expect(f.onClose).not.toHaveBeenCalled();
    expect(f.input.getAttribute('aria-invalid')).toBe('true');
  });

  it('opens with its value chosen, so typing replaces it', async () => {
    const input = open({ min: 0.3, max: 1000 }).input as HTMLInputElement;
    await waitFor(() => {
      expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
    });
  });

  it('takes whole numbers only for a count', () => {
    const f = open({ min: 1, max: 100, whole: true });
    f.type('2.5');
    expect(f.onApply).not.toHaveBeenCalled();
    f.type('12');
    expect(f.onApply).toHaveBeenCalledWith(12);
  });
});

describe('a size out of range', () => {
  const area = {
    id: 'a',
    kind: 'loading_zone',
    v: 1,
    geometry: { type: 'rect', center: { x: 0, z: 0 }, widthM: 4, depthM: 10, angleDeg: 0 },
  } as DesignElement;

  it('is refused, never cut', () => {
    expect(withMeasure(area, 'width', 99999)).toBeNull();
    expect(withMeasure(area, 'width', 0.1)).toBeNull();
    expect(withMeasure(area, 'width', LENGTH_MAX_M)).toMatchObject({
      geometry: { widthM: LENGTH_MAX_M },
    });
    for (const m of measuresOf(area)) expect(m.range.max).toBeGreaterThan(m.value);
  });

  it('cannot be reached by dragging a handle to the horizon', () => {
    const { geometry: g } = draggedHandle(area, 'corner:2', { x: 90000, z: 90000 }, 1);
    expect(g.type === 'rect' && g.widthM).toBeLessThanOrEqual(LENGTH_MAX_M);
  });
});
