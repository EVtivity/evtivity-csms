// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { AppError, StationRefusedError } from '@evtivity/lib';
import {
  ReservationConflictError,
  ReservationTooLongError,
} from '@evtivity/services/reservation-errors';
import { refusalDetails } from '../lib/error-details.js';

describe('refusalDetails', () => {
  it('gives the values the text of a refusal names', () => {
    expect(refusalDetails(new ReservationTooLongError(12))).toEqual({ maxHours: 12 });
    expect(refusalDetails(new ReservationConflictError(2))).toEqual({ connector: 2 });
    expect(
      refusalDetails(new StationRefusedError('Rejected', 400, 'RESERVATION_REJECTED', 'Occupied')),
    ).toEqual({ stationAnswer: 'Occupied' });
  });

  it('gives none for a refusal whose code says it all', () => {
    expect(refusalDetails(new AppError('Fleet not found', 404, 'FLEET_NOT_FOUND'))).toBeNull();
    expect(refusalDetails(new ReservationConflictError(null))).toBeNull();
    expect(refusalDetails(new Error('boom'))).toBeNull();
  });
});
