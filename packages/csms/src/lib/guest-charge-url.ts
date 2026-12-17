// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The driver portal guest charge link of one EVSE, as printed in its QR code.
 * The station's OCPP ID is encoded as one path segment, the same way the
 * portal builds it, so an ID with `/`, `?` or `#` stays one ID.
 */
export function guestChargeUrl(
  portalBaseUrl: string,
  stationOcppId: string,
  evseId: number,
): string {
  return `${portalBaseUrl}/charge/${encodeURIComponent(stationOcppId)}/${String(evseId)}`;
}
