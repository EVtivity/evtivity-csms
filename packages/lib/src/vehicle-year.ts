// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** What the API takes: any car there is. The forms are stricter. */
export const VEHICLE_YEAR_PATTERN = /^(?:19|20)\d{2}$/;

/** The oldest model year a form takes: an electric car can be a converted old one. */
export const FIRST_VEHICLE_YEAR = 1990;

/** The newest one: manufacturers sell the models of the next year early. */
export function lastVehicleYear(now: Date = new Date()): number {
  return now.getFullYear() + 1;
}

export function isVehicleYear(value: string, now: Date = new Date()): boolean {
  const year = Number(value);
  return /^\d{4}$/.test(value) && year >= FIRST_VEHICLE_YEAR && year <= lastVehicleYear(now);
}

/** The years a list offers, newest first. An older one is typed. */
export function vehicleYearOptions(now: Date = new Date()): string[] {
  const last = lastVehicleYear(now);
  return Array.from({ length: last - 2010 + 1 }, (_, i) => String(last - i));
}
