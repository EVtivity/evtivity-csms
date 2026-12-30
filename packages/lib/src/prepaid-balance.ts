// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The largest prepaid balance a person can give an RFID card, and the largest amount added at once,
 * in cents. A refund to the balance knows no such limit: that money is the driver's.
 */
export const MAX_PREPAID_CENTS = 100_000_000;
