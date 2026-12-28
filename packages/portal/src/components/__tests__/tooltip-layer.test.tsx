// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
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
