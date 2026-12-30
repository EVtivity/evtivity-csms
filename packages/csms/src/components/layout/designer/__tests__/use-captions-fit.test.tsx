// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// jsdom lays nothing out: each element says its width in `data-w`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { useCaptionsFit } from '../use-captions-fit';

const widthOf = (el: Element): number => Number(el.getAttribute('data-w') ?? 0);

beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return { width: widthOf(this) } as DOMRect;
  });
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
    return widthOf(this);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** A bar with 1000 px of tools and a part that fills the rest, in a row of `room` px. */
function Bar({ room, note }: { room: number; note: boolean }): React.JSX.Element {
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const names = useCaptionsFit(bar, String(note));
  return (
    <div data-w={room}>
      <div ref={setBar}>
        <div data-w="1000" />
        <div data-w={room - 1000} style={{ flexBasis: '0px', padding: '0 8px' }}>
          {note && <span data-w="16" />}
        </div>
      </div>
      <output>{names ? 'names' : 'icons'}</output>
    </div>
  );
}

describe('useCaptionsFit', () => {
  it('gives up the names for a note that would have no room, and only for one', () => {
    const { rerender } = render(<Bar room={1040} note={false} />);
    const shown = (): string | null => screen.getByRole('status').textContent;
    // The row also holds the output of this test: 0 px and a gap of 8.
    expect(shown()).toBe('names');
    rerender(<Bar room={1040} note />);
    expect(shown()).toBe('names');
    cleanup();
    render(<Bar room={1020} note={false} />);
    expect(shown()).toBe('names');
    cleanup();
    render(<Bar room={1020} note />);
    expect(shown()).toBe('icons');
  });
});
