// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * 409 while the start of someone else waits at the EVSE, for guests and
 * drivers with an account; no card is held or its hold is cancelled.
 */
export const EVSE_ALREADY_IN_USE = {
  error:
    'This connector is already in use. Please choose another one or try again later. No money was taken.',
  code: 'EVSE_IN_USE',
} as const;
