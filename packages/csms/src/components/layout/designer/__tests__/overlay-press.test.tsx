// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The distance and size labels ignore the tap that made them appear, and a
// distance stands clear of the item it belongs to.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CanvasOverlay, HANDLE_CLASS, type OverlayShape } from '../CanvasOverlay';
import en from '@/i18n/locales/en.json';
import de from '@/i18n/locales/de.json';
import es from '@/i18n/locales/es.json';
import zh from '@/i18n/locales/zh.json';
import zhTW from '@/i18n/locales/zh-TW.json';
import { gapLabelAt } from '../SelectionOverlay';
import type { DesignerSceneApi } from '../scene-api';
import { FloorRenameField } from '../FloorRenameField';
import type { DesignFloor } from '@evtivity/lib/site-layout-design';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, o?: { count?: number }) =>
      key === 'layoutDesigner.units.count' ? `${key}#${String(o?.count)}` : key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('../SelectionActions', () => ({ SelectionActions: () => null }));
afterEach(cleanup);

const LOCALES = { en, de, es, zh, 'zh-TW': zhTW };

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

/** The classes of the box that places a label on the canvas. */
const boxOf = (el: HTMLElement) => el.closest('[data-designer-ui]')?.className.split(' ') ?? [];

describe('labels over the canvas', () => {
  const label = () => screen.getByRole('button', { name: 'layoutDesigner.editMeasure' });
  const open = () => screen.queryByRole('textbox') != null;
  const draw = (ghost = false) =>
    render(
      <CanvasOverlay
        api={api}
        shape={{ ...shape, ghost }}
        onHandleDown={vi.fn()}
        onMeasure={vi.fn()}
        onText={vi.fn()}
        onTextDown={vi.fn()}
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

  it('lets the pointer through while its item is dragged, so a drop reaches the canvas', () => {
    draw(true);
    expect(boxOf(label())).toContain('pointer-events-none');
    expect(label().className).toContain('disabled:pointer-events-none');
    expect(label().hasAttribute('disabled')).toBe(true);
    cleanup();
    draw();
    expect(label().hasAttribute('disabled')).toBe(false);
  });

  it('leaves a press just beside its button to the canvas, and takes each press while typed in', () => {
    draw();
    expect(boxOf(label())).toContain('pointer-events-none');
    expect(label().className.split(' ')).toContain('pointer-events-auto');
    fireEvent.pointerDown(label());
    fireEvent.click(label(), { detail: 1 });
    expect(boxOf(screen.getByRole('textbox'))).toContain('pointer-events-auto');
  });

  it('never has its text marked by a drag, but what is typed in it can be', () => {
    const { container } = draw();
    expect(container.firstElementChild?.className.split(' ')).toEqual(
      expect.arrayContaining(['select-none', '[&_input]:select-text']),
    );
  });

  it('stands at least a finger away from the item, however small the distance', () => {
    expect(gapLabelAt({ x: 100, y: 0 }, { x: 110, y: 0 })).toEqual({ x: 140, y: 0 });
    expect(gapLabelAt({ x: 0, y: 0 }, { x: 0, y: 200 })).toEqual({ x: 0, y: 140 });
  });
});

describe('a text on an item', () => {
  const draw = (over: Partial<Parameters<typeof CanvasOverlay>[0]> = {}) => {
    const onText = vi.fn();
    render(
      <CanvasOverlay
        api={api}
        shape={{
          ...shape,
          measures: [],
          texts: [{ id: 'signText', at: { x: 5, z: 5 }, value: 'EXIT', max: 40 }],
        }}
        onHandleDown={vi.fn()}
        onMeasure={vi.fn()}
        onText={onText}
        onTextDown={vi.fn()}
        {...over}
      />,
    );
    return onText;
  };
  const text = () => screen.getByRole('button', { name: 'layoutDesigner.editText' });

  it('says the limit of a text too long and stays open, and never cuts it', () => {
    const onText = draw();
    fireEvent.click(text(), { detail: 0 });
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'x'.repeat(41) } });
    fireEvent.submit(field);
    expect(onText).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe('validation.maxLength');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(field, { target: { value: ` ${'x'.repeat(40)} ` } });
    fireEvent.submit(field);
    expect(onText).toHaveBeenCalledTimes(1);
  });

  it('keeps a text when the field is left, and drops it on Escape', () => {
    const onText = draw();
    const type = (value: string) => {
      fireEvent.click(text(), { detail: 0 });
      const field = screen.getByRole('textbox');
      fireEvent.change(field, { target: { value } });
      return field;
    };
    fireEvent.keyDown(type('OUT'), { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.blur(type('EXIT'));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(onText).not.toHaveBeenCalled();
    const field = type('x'.repeat(41));
    fireEvent.blur(field);
    expect(onText).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: 'IN' } });
    fireEvent.blur(field);
    expect(onText.mock.calls).toEqual([['signText', 'IN']]);
  });

  it('passes a press on it on, so a drag moves the item it covers', () => {
    const onTextDown = vi.fn();
    draw({ onTextDown });
    fireEvent.pointerDown(text());
    expect(onTextDown).toHaveBeenCalledTimes(1);
  });

  it('leaves a press just beside it to the canvas', () => {
    draw();
    expect(boxOf(text())).toContain('pointer-events-none');
    expect(text().className.split(' ')).toContain('pointer-events-auto');
    fireEvent.pointerDown(text());
    fireEvent.click(text(), { detail: 1 });
    expect(boxOf(screen.getByRole('textbox'))).toContain('pointer-events-auto');
  });
});

describe('the name of a floor', () => {
  it('says its limit instead of cutting the name', () => {
    const onDone = vi.fn();
    render(<FloorRenameField floor={{ name: 'Ground' } as DesignFloor} onDone={onDone} />);
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'x'.repeat(81) } });
    fireEvent.submit(field);
    fireEvent.blur(field);
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByText('validation.maxLength')).not.toBeNull();
    fireEvent.change(field, { target: { value: 'x'.repeat(80) } });
    fireEvent.submit(field);
    expect(onDone).toHaveBeenCalledWith('x'.repeat(80));
  });
});

describe('a count on an item', () => {
  it.each(['en', 'de', 'es', 'zh', 'zh-TW'])('has its own word for one space: %s', (lang) => {
    const { units, siteLayout } = LOCALES[lang as keyof typeof LOCALES].layoutDesigner;
    const chinese = lang.startsWith('zh');
    expect(units.count_one === units.count_other).toBe(chinese);
    expect(siteLayout.tooFew_one === siteLayout.tooFew_other).toBe(chinese);
    // A site with one station has a sentence without a number of stations.
    expect(siteLayout.tooFewForOne_other).not.toContain('{{stations}}');
  });

  it('asks for the word of its number', () => {
    render(
      <CanvasOverlay
        api={api}
        shape={{
          ...shape,
          measures: [
            {
              id: 'spaces',
              at: { x: 5, z: 5 },
              value: 1,
              unit: 'count',
              range: { min: 1, max: 9 },
            },
          ],
        }}
        onHandleDown={vi.fn()}
        onMeasure={vi.fn()}
        onText={vi.fn()}
        onTextDown={vi.fn()}
      />,
    );
    expect(screen.getByText('1 layoutDesigner.units.count#1')).not.toBeNull();
  });
});

it('leaves the drag of a finger on a handle to the editor, not to the scroll of the page', () => {
  for (const look of Object.values(HANDLE_CLASS)) expect(look).toContain('touch-none');
});
