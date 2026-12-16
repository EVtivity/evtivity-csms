// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A Local Controller's own software update and the campaign firmware it serves
// to its members. Browser-safe: the CSMS forms check the same shapes.

/**
 * A controller image named by digest (`<repository>@sha256:<64 hex>`). The
 * controller and its updater check the repository; the CSMS checks the shape.
 */
export const CONTROLLER_IMAGE_REFERENCE_PATTERN = /^[a-z0-9][a-z0-9._\-/:]*@sha256:[0-9a-f]{64}$/;

/** Longest image reference: the UpdateFirmware location limit (string[2000]). */
export const CONTROLLER_IMAGE_REFERENCE_MAX = 2000;

export function isControllerImageReference(value: string): boolean {
  return (
    value.length <= CONTROLLER_IMAGE_REFERENCE_MAX && CONTROLLER_IMAGE_REFERENCE_PATTERN.test(value)
  );
}

/** A PublishFirmware checksum: the MD5 of the whole file, 32 hexadecimal characters. */
export const FIRMWARE_CHECKSUM_PATTERN = /^[0-9a-fA-F]{32}$/;

export function isFirmwareChecksum(value: string): boolean {
  return FIRMWARE_CHECKSUM_PATTERN.test(value);
}

/**
 * The UpdateFirmware customData that tells a controller to install even while
 * a member charges. Without it the controller waits until no member charges.
 */
export const INSTALL_WHILE_CHARGING_CUSTOM_DATA = {
  vendorId: 'com.evtivity.lc',
  installWhileCharging: true,
} as const;

/** The UpdateFirmware request of a controller self update. */
export function buildControllerUpdateFirmware(args: {
  requestId: number;
  imageReference: string;
  retrieveDateTime: Date;
  installWhileCharging: boolean;
}): Record<string, unknown> {
  return {
    requestId: args.requestId,
    firmware: {
      location: args.imageReference,
      retrieveDateTime: args.retrieveDateTime.toISOString(),
    },
    ...(args.installWhileCharging ? { customData: { ...INSTALL_WHILE_CHARGING_CUSTOM_DATA } } : {}),
  };
}
