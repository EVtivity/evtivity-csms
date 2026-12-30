// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** A make and one of its models, as `GET /v1/vehicles/lookup` lists them. */
export interface VehicleModelOption {
  make: string;
  model: string;
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The model a vehicle form keeps when its make changes: a model of the list that belongs to
 * another make goes (no Tesla i4), one the person typed on their own stays.
 */
export function modelForMake(
  model: string,
  make: string,
  options: readonly VehicleModelOption[],
): string {
  const listed = options.filter((option) => same(option.model, model));
  return listed.length === 0 || listed.some((option) => same(option.make, make)) ? model : '';
}
