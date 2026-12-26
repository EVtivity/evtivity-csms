// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** Width of a character of the 10 px axis labels. */
const CHARACTER = 5.8;

/** Room left of the chart for its longest axis label, so none is cut ("0.10 kWh"). */
export function axisLabelRoom(labels: readonly string[], minimum = 44): number {
  return Math.max(minimum, ...labels.map((label) => Math.ceil(label.length * CHARACTER) + 8));
}

/** The first and last time label grow into the chart, the others stay centered. */
export function timeLabelAnchor(index: number, count: number): 'start' | 'middle' | 'end' {
  if (count > 1 && index === count - 1) return 'end';
  return index === 0 && count > 1 ? 'start' : 'middle';
}
