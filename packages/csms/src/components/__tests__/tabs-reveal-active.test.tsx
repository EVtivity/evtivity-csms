// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs';

function box(left: number, right: number): DOMRect {
  return {
    left,
    right,
    top: 0,
    bottom: 40,
    width: right - left,
    height: 40,
    x: left,
    y: 0,
  } as DOMRect;
}

/** A tab at `left` to `right` of the strip at rest: it moves with the scroll, as in a browser. */
function tabBox(left: number, right: number): DOMRect {
  const { scrollLeft } = screen.getByRole('tablist');
  return box(left - scrollLeft, right - scrollLeft);
}

/** The strip shows `clientWidth` of its `scrollWidth`, scrolled to `scrollLeft`. */
function strip(scrollWidth: number, clientWidth = 328): void {
  vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(scrollWidth);
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(clientWidth);
}

describe('Tabs on a phone', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('scrolls the strip so a tab opened from a link is in view', () => {
    strip(900);
    // A 360 px strip whose active tab sits at 500 to 600 px.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.getAttribute('role') === 'tablist') return box(16, 344);
      if (this.textContent === 'Conformance') return tabBox(500, 600);
      return box(16, 100);
    });
    render(
      <Tabs value="conformance" onValueChange={() => {}}>
        <TabsList>
          <TabsTrigger value="company">Company</TabsTrigger>
          <TabsTrigger value="conformance">Conformance</TabsTrigger>
        </TabsList>
      </Tabs>,
    );
    // 600 - 344 + 48: the tab's right edge clears the scroll button.
    expect(screen.getByRole('tablist').scrollLeft).toBe(304);
  });

  it('uncovers an open tab that lies under the scroll button', () => {
    strip(900);
    // Inside the strip, but its last 34 px are under the button at the right edge.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.getAttribute('role') === 'tablist') return box(16, 344);
      return this.textContent === 'Reservations' ? tabBox(230, 330) : box(16, 100);
    });
    render(
      <Tabs value="reservations" onValueChange={() => {}}>
        <TabsList>
          <TabsTrigger value="details">Details</TabsTrigger>
          <TabsTrigger value="reservations">Reservations</TabsTrigger>
        </TabsList>
      </Tabs>,
    );
    expect(screen.getByRole('tablist').scrollLeft).toBe(34);
  });

  it('goes no further than the end of the strip for the last tab', () => {
    strip(400);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.getAttribute('role') === 'tablist' ? box(16, 344) : tabBox(312, 412);
    });
    render(
      <Tabs value="last" onValueChange={() => {}}>
        <TabsList>
          <TabsTrigger value="last">Last</TabsTrigger>
        </TabsList>
      </Tabs>,
    );
    expect(screen.getByRole('tablist').scrollLeft).toBe(72);
  });

  it('scrolls again when tabs that load later push the open tab out of view', () => {
    strip(900);
    let right = 290;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.getAttribute('role') === 'tablist') return box(16, 344);
      return this.textContent === 'Security' ? tabBox(right - 100, right) : box(16, 100);
    });
    const page = (sim: boolean): React.JSX.Element => (
      <Tabs value="security" onValueChange={() => {}}>
        <TabsList>
          {sim && <TabsTrigger value="connectivity">Connectivity</TabsTrigger>}
          <TabsTrigger value="security">Security</TabsTrigger>
        </TabsList>
      </Tabs>
    );
    const { rerender } = render(page(false));
    expect(screen.getByRole('tablist').scrollLeft).toBe(0);
    right = 420;
    rerender(page(true));
    expect(screen.getByRole('tablist').scrollLeft).toBeGreaterThan(0);
  });

  it('leaves the strip alone when the active tab is already visible', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.getAttribute('role') === 'tablist') return box(16, 344);
      return box(20, 120);
    });
    render(
      <Tabs value="company" onValueChange={() => {}}>
        <TabsList>
          <TabsTrigger value="company">Company</TabsTrigger>
        </TabsList>
      </Tabs>,
    );
    expect(screen.getByRole('tablist').scrollLeft).toBe(0);
  });
});
