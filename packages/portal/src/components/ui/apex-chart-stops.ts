// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The places of an ApexCharts chart the arrow keys stop at, and its tooltip there. ApexCharts 4.7
 * shows a tooltip to a mouse only, so a stop is a place on the page and gets the same mouse event.
 */

export interface ChartStop {
  element: Element;
  clientX: number;
  clientY: number;
}

/** The state of a drawn chart that the library leaves out of its types. */
export interface ChartWithState {
  w?: {
    config: { tooltip: { shared: boolean } };
    globals: {
      xyCharts: boolean;
      comboCharts: boolean;
      seriesXvalues: (number | null)[][];
      collapsedSeriesIndices: number[];
      tooltip?: { showOnIntersect: boolean };
    };
  };
}

const SHAPES =
  '.apexcharts-pie-area, .apexcharts-bar-area, .apexcharts-rangebar-area, .apexcharts-heatmap-rect';

function centerOf(element: Element, clip: DOMRect | undefined): ChartStop {
  const box = element.getBoundingClientRect();
  const y = box.top + box.height / 2;
  return {
    element,
    clientX: box.left + box.width / 2,
    clientY: clip === undefined ? y : Math.min(clip.bottom - 1, Math.max(clip.top + 1, y)),
  };
}

export function chartStops(host: HTMLElement, chart: ChartWithState | null): ChartStop[] {
  const svg = host.querySelector('svg.apexcharts-svg');
  const state = chart?.w;
  if (svg === null || state === undefined) return [];
  const grid = host.querySelector('.apexcharts-grid')?.getBoundingClientRect();
  const shapes = [...host.querySelectorAll(SHAPES)].map((shape) => centerOf(shape, grid));
  const { globals, config } = state;

  // Lines, and bars that share one tooltip, listen on the whole drawing: a stop for each place
  // along the x axis. Every other shape has a tooltip of its own.
  const bars = shapes.some((shape) => shape.element.matches('.apexcharts-bar-area'));
  const alongX =
    globals.tooltip?.showOnIntersect !== true &&
    (globals.xyCharts || globals.comboCharts || (config.tooltip.shared && bars));
  if (!alongX || grid === undefined) return shapes;
  const xs = new Set(shapes.map((shape) => Math.round(shape.clientX)));
  if (xs.size === 0) {
    globals.seriesXvalues.forEach((values, index) => {
      if (globals.collapsedSeriesIndices.includes(index)) return;
      for (const x of values) if (typeof x === 'number') xs.add(Math.round(grid.left + x));
    });
  }
  return [...xs]
    .sort((a, b) => a - b)
    .map((clientX) => ({
      element: svg,
      clientX: Math.min(grid.right - 1, Math.max(grid.left + 1, clientX)),
      clientY: grid.top + grid.height / 2,
    }));
}

function send(target: Element, type: string, clientX = 0, clientY = 0): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY }));
}

/**
 * A ring or pie puts its tooltip where the chart last heard of the mouse, and the chart hears of
 * an event only after the slice. So the chart gets the place first, else the first tooltip opened
 * in the corner of the page.
 */
export function showTooltipAt(stop: ChartStop): void {
  const canvas = stop.element.closest('.apexcharts-canvas');
  if (canvas !== null) send(canvas, 'mousemove', stop.clientX, stop.clientY);
  send(stop.element, 'mousemove', stop.clientX, stop.clientY);
}

export function hideTooltip(host: HTMLElement): void {
  const svg = host.querySelector('svg.apexcharts-svg');
  if (svg !== null) send(svg, 'mouseout');
  // Bars listen on the bar itself and never hear of the event on the drawing.
  for (const element of host.querySelectorAll('.apexcharts-active')) {
    element.classList.remove('apexcharts-active');
  }
}

/** Space a tooltip keeps from the edge of what it could be cut off by. */
const EDGE = 8;
const TOOLTIPS = '.apexcharts-tooltip, .apexcharts-xaxistooltip, .apexcharts-yaxistooltip';

/** The part of the screen a tooltip of the chart can be seen in: less what a scrolling or cutting element around the chart hides. */
function visiblePart(host: HTMLElement): {
  left: number;
  right: number;
  top: number;
  bottom: number;
} {
  const part = {
    left: 0,
    right: document.documentElement.clientWidth,
    top: 0,
    bottom: window.innerHeight,
  };
  for (let el = host.parentElement; el !== null && el !== document.body; el = el.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(el);
    if (overflowX === 'visible' && overflowY === 'visible') continue;
    const box = el.getBoundingClientRect();
    part.left = Math.max(part.left, box.left);
    part.right = Math.min(part.right, box.right);
    part.top = Math.max(part.top, box.top);
    part.bottom = Math.min(part.bottom, box.bottom);
  }
  return part;
}

/** How far to move what lies from `start` to `start + size` so it lies between the two limits. */
function shift(start: number, size: number, from: number, to: number): number {
  return Math.max(from + EDGE, Math.min(start, to - EDGE - size)) - start;
}

function keepOnScreen(host: HTMLElement, tooltip: HTMLElement): void {
  const { left, top } = tooltip.style;
  if (left === '' || !tooltip.classList.contains('apexcharts-active')) return;
  const part = visiblePart(host);
  const isAxis = !tooltip.matches('.apexcharts-tooltip');
  if (!isAxis) {
    const widest = `${String(Math.floor(part.right - part.left - 2 * EDGE))}px`;
    if (tooltip.style.maxWidth !== widest) tooltip.style.maxWidth = widest;
  }
  // From the place the library chose, not from where the tooltip is on its way there.
  const origin = (tooltip.offsetParent ?? host).getBoundingClientRect();
  const x = shift(origin.left + parseFloat(left), tooltip.offsetWidth, part.left, part.right);
  const y = isAxis
    ? 0
    : shift(origin.top + parseFloat(top), tooltip.offsetHeight, part.top, part.bottom);
  const translate = `${String(Math.round(x))}px ${String(Math.round(y))}px`;
  // Only a change is written: the observer hears of each write. The browser shortens "5px 0px".
  if (tooltip.dataset['moved'] !== translate) {
    tooltip.dataset['moved'] = translate;
    tooltip.style.translate = translate;
  }
}

/**
 * The library places a tooltip inside its drawing and lets it run past the screen: beside a bar at
 * the edge of a phone its title was cut off. Each time it moves one, this moves it back. Returns
 * the function that stops it.
 */
export function keepTooltipsOnScreen(host: HTMLElement): () => void {
  const observer = new MutationObserver((changes) => {
    const moved = new Set<HTMLElement>();
    for (const { target } of changes) {
      if (target instanceof HTMLElement && target.matches(TOOLTIPS)) moved.add(target);
    }
    for (const tooltip of moved) keepOnScreen(host, tooltip);
  });
  observer.observe(host, { attributes: true, attributeFilter: ['style', 'class'], subtree: true });
  return () => {
    observer.disconnect();
  };
}

/** The open tooltip as one line: its title, then each series with its value. */
export function tooltipText(host: HTMLElement): string {
  const tooltip = host.querySelector('.apexcharts-tooltip.apexcharts-active');
  if (tooltip === null) return '';
  const values = [
    ...tooltip.querySelectorAll('.apexcharts-tooltip-series-group.apexcharts-active'),
  ].map((group) =>
    [...group.querySelectorAll('.apexcharts-tooltip-y-group > span')]
      .map((span) => span.textContent.trim())
      .join(' '),
  );
  return [tooltip.querySelector('.apexcharts-tooltip-title')?.textContent ?? '', ...values]
    .filter((line) => line.trim() !== '')
    .join(', ');
}
