// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Query key prefixes of lists that the SSE stream refreshes. Each one starts
// with the prefix its event invalidates (`event-query-keys.ts`), so a change
// published for the family reaches the tab. `event-key-coverage.test.ts`
// checks every key here against its event.

/** The Sessions tab of a driver. */
export function driverSessionsKey(driverId: string): string[] {
  return ['sessions', 'driver', driverId];
}

/** The Sessions tab of a token. */
export function tokenSessionsKey(tokenId: string): string[] {
  return ['sessions', 'token', tokenId];
}

/** The Sessions tab of a fleet and its session dialog. */
export function fleetSessionsKey(fleetId: string): string[] {
  return ['sessions', 'fleet', fleetId];
}

/** The Reservations tab of a driver. */
export function driverReservationsKey(driverId: string): string[] {
  return ['reservations', 'driver', driverId];
}

/** The Reservations tab of a fleet. */
export function fleetReservationsKey(fleetId: string): string[] {
  return ['reservations', 'fleet', fleetId];
}

/** The Tokens tab of a driver. */
export function driverTokensKey(driverId: string): string[] {
  return ['tokens', 'driver', driverId];
}

/** The Invoices tab of a driver. */
export function driverInvoicesKey(driverId: string): string[] {
  return ['invoices', 'driver', driverId];
}

/** The invoice list of a fleet. */
export function fleetInvoicesKey(fleetId: string): string[] {
  return ['invoices', 'fleet', fleetId];
}

/** The Sites page. It starts with `sites`, so what refreshes every site refreshes the list. */
export const SITES_LIST_KEY = ['sites', 'list'];

/** The city and state choices of the Sites page. */
export const SITES_FILTER_OPTIONS_KEY = ['sites-filter-options'];

/** The dynamic QR code status of the stations of a site (its QR Codes tab). */
export function siteWebPaymentsKey(siteId: string): string[] {
  return ['sites', siteId, 'web-payments'];
}

/** The Payments page (Finance). */
export const FINANCE_PAYMENTS_KEY = ['finance', 'payments'] as const;

/** The Authorize Log page and the station, driver and token Authorize Log tabs (the URL ends the key). */
export const AUTHORIZE_ATTEMPTS_KEY = 'authorize-attempts';
