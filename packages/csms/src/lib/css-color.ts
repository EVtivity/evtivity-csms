// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * A theme token (`--warning`) as a CSS color a non-CSS renderer can parse:
 * `hsl(37.7, 92.1%, 50.2%)`. A color that is not a token comes back as is.
 */
export function resolveCssColor(color: string): string {
  const match = /^hsl\(var\((--[a-z-]+)\)\)$/.exec(color);
  if (match == null || typeof document === 'undefined') return color;
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(match[1] ?? '')
    .trim();
  if (value === '') return '#6b7280';
  return `hsl(${value.split(/\s+/).join(', ')})`;
}
