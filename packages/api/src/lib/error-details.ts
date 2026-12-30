// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { StationRefusedError } from '@evtivity/lib';
import {
  ReservationConflictError,
  ReservationTooLongError,
} from '@evtivity/services/reservation-errors';

/**
 * The values the translated text of a refusal names (`details` of the reply), or null when its
 * code says it all. For the error handler and for replies that report refusals one by one.
 */
export function refusalDetails(error: unknown): Record<string, string | number> | null {
  if (error instanceof ReservationTooLongError) return { maxHours: error.maxHours };
  if (error instanceof ReservationConflictError) {
    return error.connector != null ? { connector: error.connector } : null;
  }
  if (error instanceof StationRefusedError) return { stationAnswer: error.stationAnswer };
  return null;
}
