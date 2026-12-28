// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** Charging hours over the hours the ports could charge, in percent, never above 100. */
export function utilizationPercent(sessionHours: number, portHours: number): number {
  return portHours > 0 ? Math.min((sessionHours / portHours) * 100, 100) : 0;
}

/**
 * The same with two decimals, as uptime. Whole percents read 0 at a large site that charges every
 * day.
 */
export function roundedUtilization(sessionHours: number, portHours: number): number {
  return Math.round(utilizationPercent(sessionHours, portHours) * 100) / 100;
}
