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

export function showTooltipAt(stop: ChartStop): void {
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
