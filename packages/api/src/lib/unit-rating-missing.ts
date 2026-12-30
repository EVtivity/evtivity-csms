// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ERROR_CODES, ERROR_MESSAGES } from './error-codes.generated.js';

/** The 400 body that names the EVSEs without the value the rating of a unit counts them by. */
export function unitRatingMissing(evseNumbers: readonly number[]) {
  return {
    error: ERROR_MESSAGES.UNIT_RATING_NEEDS_EVSE_VALUES,
    code: ERROR_CODES.UNIT_RATING_NEEDS_EVSE_VALUES,
    details: { evses: evseNumbers.map(String) },
  };
}
