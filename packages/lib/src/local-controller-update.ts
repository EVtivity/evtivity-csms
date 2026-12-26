// Copyright (c) 2024-2027 EVtivity. All rights reserved.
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

/** How a controller is installed: a container image, or a package on the host. */
export type ControllerInstallKind = 'image' | 'native';

export type ControllerReleasePlatform = 'linux-x64' | 'linux-arm64';

/**
 * The platforms the Local Controller release of this version has packages for.
 * The CSMS offers downloads, the Linux command and native updates for these
 * only. Empty until a release has packages; a setup code works without them, on
 * the setup page of a controller in a container. Add a platform in the release
 * that first carries it, never before (RELEASE.md of the controller).
 */
export const CONTROLLER_RELEASE_PLATFORMS: readonly ControllerReleasePlatform[] = [];

export function isControllerReleasePlatform(
  value: string | null | undefined,
): value is ControllerReleasePlatform {
  return (CONTROLLER_RELEASE_PLATFORMS as readonly string[]).includes(value ?? '');
}

/** The first controller release whose admin page takes a setup code. */
export const CONTROLLER_SETUP_PAGE_VERSION = '0.1.57';

/** False for a controller known to be older than its setup page; a prerelease of that version has it. */
export function hasControllerSetupPage(version: string | null): boolean {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? '');
  if (parts == null) return true;
  const min = CONTROLLER_SETUP_PAGE_VERSION.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const [have, need] = [Number(parts[i + 1]), min[i] ?? 0];
    if (have !== need) return have > need;
  }
  return true;
}

/** The release page the packages and their updates come from. */
export const CONTROLLER_RELEASES_URL =
  'https://github.com/EVtivity/evtivity-local-controller/releases';

const RELEASE_VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/;

export function isControllerReleaseVersion(value: string): boolean {
  return value.length <= 64 && RELEASE_VERSION.test(value);
}

/**
 * The archive a native controller updates itself with. The controller and its
 * updater check the same form again, and the signature of the release.
 */
export function buildNativeReleaseLocation(args: {
  releaseBaseUrl: string | null;
  version: string;
  platform: string;
}): string {
  const base = args.releaseBaseUrl ?? `${CONTROLLER_RELEASES_URL}/download`;
  return `${base}/v${args.version}/evtivity-lc-${args.version}-${args.platform}.tar.gz`;
}

export interface ControllerDownload {
  platform: ControllerReleasePlatform;
  format: 'deb' | 'rpm';
  url: string;
}

/** The packages of one release, for the platforms it has. */
export function controllerDownloads(version: string): ControllerDownload[] {
  const base = `${CONTROLLER_RELEASES_URL}/download/v${version}`;
  return CONTROLLER_RELEASE_PLATFORMS.flatMap((platform) => {
    const [deb, rpm] = platform === 'linux-x64' ? ['amd64', 'x86_64'] : ['arm64', 'aarch64'];
    return [
      { platform, format: 'deb' as const, url: `${base}/evtivity-lc_${version}_${deb}.deb` },
      { platform, format: 'rpm' as const, url: `${base}/evtivity-lc-${version}-1.${rpm}.rpm` },
    ];
  });
}

/** Text a POSIX shell takes as one word. */
function shellWord(text: string): string {
  return /^[A-Za-z0-9_.:/@=-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}

/** The one-line install and setup on Linux, ready to paste. */
export function controllerInstallCommand(args: {
  version: string;
  csmsAddress: string;
  code: string;
}): string {
  return `curl -fsSL ${CONTROLLER_RELEASES_URL}/download/v${args.version}/install.sh | sudo sh -s -- --version ${args.version} --csms ${shellWord(args.csmsAddress)} --code ${args.code}`;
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
  /** The image by digest, or the release archive of a native controller. */
  location: string;
  retrieveDateTime: Date;
  installWhileCharging: boolean;
}): Record<string, unknown> {
  return {
    requestId: args.requestId,
    firmware: {
      location: args.location,
      retrieveDateTime: args.retrieveDateTime.toISOString(),
    },
    ...(args.installWhileCharging ? { customData: { ...INSTALL_WHILE_CHARGING_CUSTOM_DATA } } : {}),
  };
}
