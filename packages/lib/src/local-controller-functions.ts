// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The `LocalController.Functions` values the CSMS and the controller agree
// on (plan F69). No imports: the CSMS dashboard reads it too.

/** The functions of `LocalController.Functions` ([LC-WP] Table 1). */
export const LOCAL_CONTROLLER_FUNCTIONS = [
  'AuthorizationCache',
  'LocalAuthorizationList',
  'LocalLoadBalancing',
  'Proxy',
] as const;

export type LocalControllerFunction = (typeof LOCAL_CONTROLLER_FUNCTIONS)[number];

/**
 * The functions the CSMS assumes for a controller that reports no
 * `LocalController.Functions` value (OCA "Local Controllers in OCPP 2.x"
 * v1.0, LC.014).
 */
export const ASSUMED_LOCAL_CONTROLLER_FUNCTIONS: LocalControllerFunction = 'Proxy';

/**
 * The functions a newly registered controller gets (F69): the smallest set
 * that answers members while the CSMS is unreachable (the local list and the
 * authorization cache), never Proxy.
 */
export const DEFAULT_LOCAL_CONTROLLER_FUNCTIONS: readonly LocalControllerFunction[] = [
  'AuthorizationCache',
  'LocalAuthorizationList',
];

/**
 * The `LocalController.Functions` value for a set of functions: in the
 * order of LOCAL_CONTROLLER_FUNCTIONS, no repeats. Null for an empty set or
 * Proxy combined with another function ([LC-WP] LC03.FR.030).
 */
export function localControllerFunctionsValue(functions: readonly string[]): string | null {
  const set = new Set(functions);
  const known = LOCAL_CONTROLLER_FUNCTIONS.filter((fn) => set.has(fn));
  if (known.length === 0 || known.length !== set.size) return null;
  if (known.includes('Proxy') && known.length > 1) return null;
  return known.join(',');
}

/** The functions of a `LocalController.Functions` value; unknown names are left out. */
export function parseLocalControllerFunctions(value: string | null): LocalControllerFunction[] {
  if (value == null) return [];
  const items = new Set(value.split(',').map((item) => item.trim()));
  return LOCAL_CONTROLLER_FUNCTIONS.filter((fn) => items.has(fn));
}
