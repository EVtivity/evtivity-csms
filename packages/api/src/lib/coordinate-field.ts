// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import { ValidationError } from '@evtivity/lib';
import { COORDINATE_LIMIT, isCoordinate, type CoordinateAxis } from '@evtivity/lib/geo-position';

const NAME: Record<CoordinateAxis, string> = { latitude: 'Latitude', longitude: 'Longitude' };

/**
 * The latitude or longitude of a site or station in a request, trimmed. An empty one passes: the
 * route decides what it means, and never stores it (a query casts the column to a number). The
 * check runs in `parseZodRequest`, the JSON Schema has only the length.
 */
export function coordinateField(axis: CoordinateAxis) {
  const limit = String(COORDINATE_LIMIT[axis]);
  return z
    .string()
    .max(20)
    .transform((text) => text.trim())
    .refine((text) => text === '' || isCoordinate(axis, text), {
      error: `${NAME[axis]} must be a number from -${limit} to ${limit}`,
    });
}

interface Position {
  latitude?: string | null | undefined;
  longitude?: string | null | undefined;
}

/**
 * Refuses a change that would leave one coordinate without the other: the driver's map fills the
 * missing one from the site, which is a third place. `stored` is the record before the change.
 */
export function assertWholePosition(given: Position, stored: Position = {}): void {
  if (given.latitude === undefined && given.longitude === undefined) return;
  const latitude = given.latitude === undefined ? stored.latitude : given.latitude;
  const longitude = given.longitude === undefined ? stored.longitude : given.longitude;
  if ((latitude == null) === (longitude == null)) return;
  const missing: CoordinateAxis = latitude == null ? 'latitude' : 'longitude';
  throw new ValidationError(`${NAME[missing]} is missing: send both coordinates, or clear both`, {
    [missing]: 'Send both coordinates, or clear both',
  });
}
