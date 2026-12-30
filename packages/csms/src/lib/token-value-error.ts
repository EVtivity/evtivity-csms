// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isTypedTokenValue } from '@evtivity/lib/vehicle-id';

/**
 * The translation key of what is wrong with a typed token value, or null. The
 * API refuses the same values (`isTypedTokenValue`).
 */
export function tokenValueError(
  tokenType: string,
  value: string,
):
  | 'validation.required'
  | 'vehicles.vinFormat'
  | 'vehicles.evccidFormat'
  | 'tokens.macAddressFormat'
  | null {
  if (value.trim() === '') return 'validation.required';
  if (isTypedTokenValue(tokenType, value)) return null;
  if (tokenType === 'VIN') return 'vehicles.vinFormat';
  return tokenType === 'MacAddress' ? 'tokens.macAddressFormat' : 'vehicles.evccidFormat';
}
