// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The station certificate organization of an EVtivity Local Controller (OCPP
// A00.FR.404 in EVtivity mode): the subject O a security profile 3 member's
// client certificate must name. Empty means no check (the default). No
// imports: the CSMS dashboard reads it too.

/** The device model component of the variable. */
export const STATION_CERTIFICATE_ORGANIZATION_COMPONENT = 'EVtivityLocalController';

/** The ReadWrite variable the controller checks member certificates against. */
export const STATION_CERTIFICATE_ORGANIZATION_VARIABLE = 'StationCertificateOrganization';

/** The longest value the controller takes (the X.520 ub-organization-name). */
export const STATION_CERTIFICATE_ORGANIZATION_MAX_LENGTH = 64;

/** Printable ASCII only (0x20 to 0x7e), any length; the length is checked apart. */
export const STATION_CERTIFICATE_ORGANIZATION_PATTERN = /^[\x20-\x7e]*$/;

/**
 * The value to store and send: trimmed, empty for no check. Null when the
 * trimmed value is longer than 64 characters or holds a character outside
 * printable ASCII.
 */
export function normalizeStationCertificateOrganization(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length > STATION_CERTIFICATE_ORGANIZATION_MAX_LENGTH) return null;
  return STATION_CERTIFICATE_ORGANIZATION_PATTERN.test(trimmed) ? trimmed : null;
}

/**
 * Reads a stored or reported value as the check it means: empty for no check
 * (null, empty or blank), otherwise the value.
 */
export function stationCertificateOrganizationOf(value: string | null | undefined): string {
  return value == null ? '' : value.trim();
}
