// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The most authorities of charger certificates the CSMS trusts at once, not counting ended ones. A
 * Local Controller refuses a longer list as a whole (`MAX_LIST_CAS` in its `station-trust.ts`) and
 * keeps the one before, so later revocations would not reach it. Raise it there first.
 */
export const MAX_TRUSTED_AUTHORITIES = 20;
