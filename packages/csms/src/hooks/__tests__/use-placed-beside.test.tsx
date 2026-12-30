// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useRef } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { placeBeside, usePlacedBeside } from '../use-placed-beside';

const field = (left: number, top: number, width = 110, height = 40) =>
  new DOMRect(left, top, width, height);
const phone = (width: number) => ({ width, height: 844 });

describe('placeBeside', () => {
  it.each([390, 320])('a calendar is whole on a phone of %d px, wherever its field is', (width) => {
    const calendar = { width: Math.min(320, width - 16), height: 380 };
    for (const align of ['start', 'end'] as const) {
      for (let left = 0; left + 110 <= width; left += 10) {
        for (let top = 0; top <= 800; top += 50) {
          const at = placeBeside(field(left, top), calendar, phone(width), align);
          expect(at.left).toBeGreaterThanOrEqual(8);
          expect(at.left + calendar.width).toBeLessThanOrEqual(width - 8);
          expect(at.top).toBeGreaterThanOrEqual(8);
          expect(at.top + calendar.height).toBeLessThanOrEqual(836);
        }
      }
    }
  });

  it('shares its side with the field and opens below it while there is room, else above', () => {
    const menu = { width: 200, height: 300 };
    expect(placeBeside(field(300, 100), menu, phone(1000), 'start')).toEqual({
      left: 300,
      top: 144,
    });
    expect(placeBeside(field(300, 100), menu, phone(1000), 'end').left).toBe(210);
    expect(placeBeside(field(300, 700), menu, phone(1000), 'start').top).toBe(396);
  });

  it('leaves the screen with its field', () => {
    const at = placeBeside(field(300, -90), { width: 200, height: 300 }, phone(1000), 'start');
    expect(at.top).toBe(-46);
  });
});

describe('usePlacedBeside', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function Menu(): React.JSX.Element {
    const button = useRef<HTMLButtonElement>(null);
    const menu = usePlacedBeside<HTMLDivElement>(true, button);
    return (
      <>
        <button ref={button} type="button">
          open
        </button>
        <div ref={menu} role="menu" />
      </>
    );
  }

  it('follows its button on scroll, and counts from an element with a transform', () => {
    let top = 100;
    // Everything fixed is drawn 30 px right and 5 px down, as inside a moved element.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.tagName === 'BUTTON') return new DOMRect(50, top, 40, 40);
      return new DOMRect(parseFloat(this.style.left) + 30, parseFloat(this.style.top) + 5, 0, 0);
    });
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(390);
    render(<Menu />);
    const { style } = screen.getByRole('menu');
    expect([style.left, style.top]).toEqual(['20px', '139px']);
    top = 60;
    fireEvent.scroll(window);
    expect(style.top).toBe('99px');
  });
});

describe('small windows', () => {
  const sources = import.meta.glob<string>(
    ['../../**/*.tsx', '../../../../portal/src/**/*.tsx', '!**/__tests__/**', '!**/designer/**'],
    { query: '?raw', import: 'default', eager: true },
  );

  // Pinned to one side of its button it leaves a phone on the other side.
  it('none is pinned under its button by classes: usePlacedBeside places it', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(300);
    const pinned = Object.entries(sources)
      .filter(([, text]) =>
        /absolute[^'"`\n]*\btop-full\b[^'"`\n]*\bbg-(popover|card)\b/.test(text),
      )
      .map(([file]) => file);
    expect(pinned).toEqual([]);
  });
});
