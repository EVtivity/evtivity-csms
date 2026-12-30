// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Firmware campaign download and install settings, and the UpdateFirmware
// request a campaign sends. Browser-safe: the CSMS form uses the limits.

/** Most download retries a campaign asks for (UpdateFirmware `retries`, 0 means none). */
export const FIRMWARE_RETRIES_MAX = 100;
/** Longest wait between download retries, in seconds (UpdateFirmware `retryInterval`). */
export const FIRMWARE_RETRY_INTERVAL_MAX_SECONDS = 86_400;

/** Longest campaign name (the `firmware_campaigns.name` column). */
export const FIRMWARE_CAMPAIGN_NAME_MAX_LENGTH = 200;
/** Longest firmware version of a campaign (the `firmware_campaigns.version` column). */
export const FIRMWARE_VERSION_MAX_LENGTH = 100;
/** Longest firmware URL (OCPP 2.1 `firmware.location`). */
export const FIRMWARE_URL_MAX_LENGTH = 2000;

/**
 * A URL a station can download firmware from: http, https, ftp, ftps or sftp
 * with a host (the OCPP file transfer protocols). Written without a flag, so
 * the same rule holds in the request schemas, where JSON Schema drops flags.
 */
export const FIRMWARE_URL_PATTERN =
  /^(?:[Hh][Tt][Tt][Pp][Ss]?|[Ff][Tt][Pp][Ss]?|[Ss][Ff][Tt][Pp]):\/\/[^/?#]/;

/** Whether a station can download firmware from this URL (`FIRMWARE_URL_PATTERN`). */
export function isFirmwareUrl(value: string): boolean {
  return FIRMWARE_URL_PATTERN.test(value) && URL.canParse(value);
}

export interface FirmwareCampaignCommandSource {
  firmwareUrl: string;
  signingCertificate: string | null;
  signature: string | null;
  retries: number | null;
  retryInterval: number | null;
  installDateTime: Date | string | null;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/**
 * The OCPP 2.1 UpdateFirmware request of a campaign for one station. The OCPP
 * server sends it to a 1.6 station as UpdateFirmware (location, retrieveDate,
 * retries, retryInterval; 1.6 has no install time) or, when signed, as
 * SignedUpdateFirmware (the same shape as 2.1).
 */
export function buildCampaignUpdateFirmware(
  campaign: FirmwareCampaignCommandSource,
  requestId: number,
  retrieveDateTime: Date,
): Record<string, unknown> {
  return {
    requestId,
    ...(campaign.retries != null ? { retries: campaign.retries } : {}),
    ...(campaign.retryInterval != null ? { retryInterval: campaign.retryInterval } : {}),
    firmware: {
      location: campaign.firmwareUrl,
      retrieveDateTime: retrieveDateTime.toISOString(),
      ...(campaign.installDateTime != null
        ? { installDateTime: toIso(campaign.installDateTime) }
        : {}),
      // Secure firmware update (L01.FR.11).
      ...(campaign.signingCertificate != null && campaign.signature != null
        ? { signingCertificate: campaign.signingCertificate, signature: campaign.signature }
        : {}),
    },
  };
}
