// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Tooltip } from '@/components/ui/tooltip';

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, 'fullscreenElement');
});

function open(name: string): HTMLElement {
  fireEvent.mouseEnter(screen.getByText(name).parentElement as HTMLElement);
  return screen.getByRole('tooltip');
}

describe('Tooltip', () => {
  it('lies above the layer of what it belongs to', () => {
    render(
      <div style={{ zIndex: 1000 }}>
        <section style={{ zIndex: 890 }}>
          <Tooltip content="help">
            <button type="button">in a window</button>
          </Tooltip>
        </section>
      </div>,
    );
    // Last in the page, so on top of the same layer.
    expect(Number(open('in a window').style.zIndex)).toBeGreaterThanOrEqual(1000);
    cleanup();
    render(
      <Tooltip content="help">
        <button type="button">on the page</button>
      </Tooltip>,
    );
    expect(open('on the page').style.zIndex).toBe('50');
  });

  it('goes into the element in full screen, which hides all the page outside it', () => {
    render(
      <div data-testid="stage">
        <Tooltip content="help">
          <button type="button">on the stage</button>
        </Tooltip>
      </div>,
    );
    const stage = screen.getByTestId('stage');
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: stage });
    expect(stage.contains(open('on the stage'))).toBe(true);
  });

  it('stays inside the window: a long text above the page edge opens below instead', () => {
    const size = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200);
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(220);
    const at = (left: number, top: number) =>
      vi
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockReturnValue(new DOMRect(left, top, 14, 14));
    render(
      <Tooltip content="help">
        <button type="button">near the top</button>
      </Tooltip>,
    );
    const near = at(2, 100);
    const tip = open('near the top');
    expect(tip.style.top).toBe('122px');
    expect(tip.style.left).toBe('8px');
    near.mockRestore();
    size.mockRestore();
    width.mockRestore();
  });

  it('closes when the pointer leaves', () => {
    render(
      <Tooltip content="help">
        <button type="button">target</button>
      </Tooltip>,
    );
    open('target');
    fireEvent.mouseLeave(screen.getByText('target').parentElement as HTMLElement);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});

/** What a phone sends for one tap: the finger, then mouse events of its own, then the click. */
function tap(element: HTMLElement): void {
  for (const name of ['pointerOver', 'pointerEnter', 'pointerDown', 'pointerUp'] as const) {
    fireEvent[name](element, { pointerType: 'touch' });
  }
  for (const name of ['pointerOut', 'pointerLeave'] as const) {
    fireEvent[name](element, { pointerType: 'touch' });
  }
  fireEvent.mouseEnter(element);
  fireEvent.mouseDown(element);
  fireEvent.focus(element);
  fireEvent.mouseUp(element);
  fireEvent.click(element);
}

describe('Tooltip by touch', () => {
  it('opens on a sign and stays when the page redraws, until the next touch elsewhere', () => {
    render(
      <>
        <Tooltip content="help">
          <span>sign</span>
        </Tooltip>
        <p>elsewhere</p>
      </>,
    );
    const sign = screen.getByText('sign');
    tap(sign);
    expect(screen.getByRole('tooltip').textContent).toBe('help');
    // A redraw makes the browser look again at where the mouse of a touch laptop stands.
    fireEvent.mouseLeave(sign);
    tap(sign);
    expect(screen.queryByRole('tooltip')).not.toBeNull();
    fireEvent.pointerDown(screen.getByText('elsewhere'), { pointerType: 'touch' });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('leaves no name of a button behind, but tells why one is off', () => {
    render(
      <>
        <Tooltip content="Customize">
          <button type="button">on</button>
        </Tooltip>
        <Tooltip content="No permission">
          <span tabIndex={0}>
            <button type="button" disabled>
              off
            </button>
          </span>
        </Tooltip>
      </>,
    );
    tap(screen.getByText('on'));
    expect(screen.queryByRole('tooltip')).toBeNull();
    tap(screen.getByText('off'));
    expect(screen.getByRole('tooltip').textContent).toBe('No permission');
  });

  it('a mouse after a touch opens and closes it as ever', () => {
    render(
      <Tooltip content="Customize">
        <button type="button">on</button>
      </Tooltip>,
    );
    const button = screen.getByText('on');
    tap(button);
    fireEvent.pointerEnter(button, { pointerType: 'mouse' });
    fireEvent.mouseEnter(button);
    expect(screen.queryByRole('tooltip')).not.toBeNull();
    fireEvent.mouseLeave(button);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});
