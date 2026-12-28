// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The menus of the toolbar and of a selection end above the bars at the
// bottom of the stage, where they would lie under them and take no click.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RibbonGroup } from '../RibbonGroup';
import { SurfaceLookMenu } from '../SurfaceLookMenu';
import { FieldNote } from '../FieldNote';
import { useDesignerKeys } from '../use-designer-keys';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

/** The boxes of the drawn page, by `data-box` and by what the component marks. */
const BOXES: Array<[string, [number, number, number, number]]> = [
  ['[data-designer-stage]', [0, 0, 1000, 600]],
  ['[data-stage-edge="top"]', [10, 10, 990, 90]],
  ['[data-stage-edge="bottom"]', [10, 540, 990, 590]],
  ['[role="toolbar"]', [300, 200, 560, 244]],
  ['[data-testid="menu"]', [20, 94, 300, 700]],
  ['[data-box="low"]', [600, 480, 700, 520]],
  ['[data-box="high"]', [600, 95, 700, 135]],
  ['[data-box="small"]', [600, 300, 700, 340]],
  ['[data-selection-bar]', [500, 352, 800, 396]],
  ['[data-box="brush"], [data-box="brush"] *', [304, 204, 340, 240]],
];

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const own = this.querySelector(':scope > [data-testid="menu"]') ?? this;
    const [left, top, right, bottom] = BOXES.find(([s]) => own.matches(s))?.[1] ?? [0, 0, 0, 0];
    return new DOMRect(left, top, right - left, bottom - top);
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(256);
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(358);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(48);
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.parentElement;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const stage = (content: React.ReactNode) =>
  render(
    <div data-designer-stage>
      <div data-stage-edge="top" />
      {content}
      <div data-stage-edge="bottom" />
    </div>,
  );

describe('menus on the stage', () => {
  it('ends a toolbar menu above the bars at the bottom, where it scrolls', () => {
    stage(<RibbonGroup label="Create" menu={() => <div data-testid="menu" />} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    const menu = screen.getByTestId('menu').parentElement;
    // From its own top (94) to 8 px over the bars (540).
    expect(menu?.style.maxHeight).toBe('438px');
    expect(menu?.className).toContain('overflow-y-auto');
  });

  it('opens Material and Color beside the item and its bar, whole above the bars', () => {
    stage(
      <div role="toolbar">
        <div data-box="brush">
          <SurfaceLookMenu
            item={{ left: 350, top: 260, right: 600, bottom: 330 }}
            value={undefined}
            onChange={vi.fn()}
          />
        </div>
      </div>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.look.label' }));
    const menu = screen.getByRole('group', { name: 'layoutDesigner.look.label' });
    // In the window: 608 from the left (8 px past the item) and 172 from the top (360 px high).
    expect([menu.style.left, menu.style.top]).toEqual(['304px', '-32px']);
  });

  it.each([
    ['low', 'bottom-full'],
    ['high', 'top-full'],
  ])('opens the note of a field where there is room: %s', (box, side) => {
    stage(
      <div data-box={box}>
        <FieldNote>Type a number</FieldNote>
      </div>,
    );
    expect(screen.getByRole('status').className).toContain(side);
  });

  it('opens the note of a field away from the bar of the selected item', () => {
    stage(
      <>
        <div data-selection-bar />
        <div data-box="small">
          <FieldNote>Type a number</FieldNote>
        </div>
      </>,
    );
    expect(screen.getByRole('status').className).toContain('bottom-full');
  });

  it.each(['a press on empty ground', 'a press on an item, which the canvas keeps'])(
    'closes every menu on %s',
    (where) => {
      stage(
        <>
          <RibbonGroup label="Create" menu={() => <div data-testid="menu" />} />
          <SurfaceLookMenu
            item={{ left: 350, top: 260, right: 600, bottom: 330 }}
            value={undefined}
            onChange={vi.fn()}
          />
          <canvas
            data-testid="canvas"
            ref={(el) => {
              // As the canvas does with a press that selects or drags an item.
              if (where.includes('item'))
                el?.addEventListener('pointerdown', (e) => {
                  e.stopPropagation();
                });
            }}
          />
        </>,
      );
      for (const [name, menu] of [
        ['Create', () => screen.queryByTestId('menu')],
        [
          'layoutDesigner.look.label',
          () => screen.queryByRole('group', { name: 'layoutDesigner.look.label' }),
        ],
      ] as const) {
        fireEvent.click(screen.getByRole('button', { name }));
        const open = menu();
        expect(open).not.toBeNull();
        // A press inside the menu leaves it open.
        fireEvent.pointerDown(open as HTMLElement);
        expect(menu()).not.toBeNull();
        fireEvent.pointerDown(screen.getByTestId('canvas'));
        expect(menu()).toBeNull();
      }
    },
  );
});

describe('Escape with an item selected', () => {
  function Editor({ onEscape }: { onEscape: () => void }): React.JSX.Element {
    useDesignerKeys(true, (e) => {
      if (e.key !== 'Escape') return false;
      onEscape();
      return true;
    });
    return (
      <>
        <RibbonGroup label="Create" menu={() => <div data-testid="menu" />} />
        <SurfaceLookMenu
          item={{ left: 350, top: 260, right: 600, bottom: 330 }}
          value={undefined}
          onChange={vi.fn()}
        />
      </>
    );
  }

  it.each(['Create', 'layoutDesigner.look.label'])(
    'closes the open menu %s first, then clears the selection',
    (name) => {
      const onEscape = vi.fn();
      stage(<Editor onEscape={onEscape} />);
      const button = screen.getByRole('button', { name });
      fireEvent.click(button);
      expect(button.getAttribute('aria-expanded')).toBe('true');
      fireEvent.keyDown(button, { key: 'Escape' });
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(onEscape).not.toHaveBeenCalled();
      fireEvent.keyDown(button, { key: 'Escape' });
      expect(onEscape).toHaveBeenCalledTimes(1);
    },
  );
});
