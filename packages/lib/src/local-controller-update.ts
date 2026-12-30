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

/** The platforms the Local Controller releases have packages for: the CSMS offers these downloads. */
export const CONTROLLER_RELEASE_PLATFORMS = [
  'linux-x64',
  'linux-arm64',
  'win-x64',
  'win-arm64',
  'darwin-arm64',
] as const;
export type ControllerReleasePlatform = (typeof CONTROLLER_RELEASE_PLATFORMS)[number];

/**
 * The platforms whose controllers the CSMS updates. A platform joins only after its update passed
 * on a real computer: offering a download is a smaller promise. The API
 * decides with this list, the page only follows it.
 */
export const CONTROLLER_UPDATE_PLATFORMS = [
  'linux-x64',
  'linux-arm64',
] as const satisfies readonly ControllerReleasePlatform[];

export function isControllerUpdatePlatform(
  value: string | null | undefined,
): value is (typeof CONTROLLER_UPDATE_PLATFORMS)[number] {
  return (CONTROLLER_UPDATE_PLATFORMS as readonly string[]).includes(value ?? '');
}

/** The first controller release with packages; the ones before it are container images only. */
export const CONTROLLER_PACKAGES_VERSION = '0.1.57-beta.4';

/**
 * Whether the controller release of this version has packages. The controller has stable and beta
 * releases only, so an alpha or a development version of the CSMS has none to offer.
 */
export function hasControllerPackages(version: string): boolean {
  const parse = (text: string): number[] | null => {
    const parts = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(text);
    if (parts == null) return null;
    const [major, minor, patch, beta]: (string | undefined)[] = parts.slice(1);
    // A stable release comes after all of its betas.
    return [major, minor, patch, beta ?? Infinity].map(Number);
  };
  const [have, first] = [parse(version), parse(CONTROLLER_PACKAGES_VERSION)];
  if (have == null || first == null) return false;
  const at = first.findIndex((n, i) => n !== have[i]);
  return at === -1 || (have[at] ?? 0) > (first[at] ?? 0);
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
  format: 'deb' | 'rpm' | 'exe' | 'pkg';
  url: string;
}

function releaseFile(version: string, name: string): string {
  return `${CONTROLLER_RELEASES_URL}/download/v${version}/${name}`;
}

/** The file names of a platform, as packaging/<system>/build.sh of the controller builds them. */
function packageFiles(
  version: string,
  platform: ControllerReleasePlatform,
): [ControllerDownload['format'], string][] {
  switch (platform) {
    case 'linux-x64':
      return [
        ['deb', `evtivity-lc_${version}_amd64.deb`],
        ['rpm', `evtivity-lc-${version}-1.x86_64.rpm`],
      ];
    case 'linux-arm64':
      return [
        ['deb', `evtivity-lc_${version}_arm64.deb`],
        ['rpm', `evtivity-lc-${version}-1.aarch64.rpm`],
      ];
    case 'win-x64':
      return [['exe', `evtivity-lc-${version}-setup-x64.exe`]];
    case 'win-arm64':
      return [['exe', `evtivity-lc-${version}-setup-arm64.exe`]];
    case 'darwin-arm64':
      return [['pkg', `evtivity-lc-${version}-arm64.pkg`]];
  }
}

/** The packages of one release; none for a version without packages. */
export function controllerDownloads(version: string): ControllerDownload[] {
  if (!hasControllerPackages(version)) return [];
  return CONTROLLER_RELEASE_PLATFORMS.flatMap((platform) =>
    packageFiles(version, platform).map(([format, name]) => ({
      platform,
      format,
      url: releaseFile(version, name),
    })),
  );
}

/** The checksums of every file of a release, and their signature by EVtivity. */
export function controllerChecksums(version: string): { list: string; signature: string } {
  return {
    list: releaseFile(version, 'SHA256SUMS'),
    signature: releaseFile(version, 'SHA256SUMS.asc'),
  };
}

/**
 * The CSMS address as one word of a command, or null when it holds a character a command line could
 * read as its own. Every system has the same rule. The brackets of an IPv6 address are quoted,
 * because the shell of macOS reads them as a pattern.
 */
function addressWord(address: string): string | null {
  if (!/^[A-Za-z0-9.:/_[\]-]+$/.test(address)) return null;
  return /[[\]]/.test(address) ? `"${address}"` : address;
}

/** The systems with a command of their own: Linux finds the architecture itself. */
export const CONTROLLER_COMMAND_SYSTEMS = [
  'linux',
  'win-x64',
  'win-arm64',
  'darwin-arm64',
] as const;
export type ControllerCommandSystem = (typeof CONTROLLER_COMMAND_SYSTEMS)[number];

/**
 * The one-line installation and setup, ready to paste. Linux downloads the package itself; Windows
 * and macOS run it from the folder it was downloaded to. Null for an address no command may hold.
 */
export function controllerInstallCommand(args: {
  system: ControllerCommandSystem;
  version: string;
  csmsAddress: string;
  code: string;
}): string | null {
  const { system, version, csmsAddress, code } = args;
  const address = addressWord(csmsAddress);
  if (address === null) return null;
  const options = `--csms ${address} --code ${code}`;
  if (system === 'linux') {
    return `curl -fsSL ${releaseFile(version, 'install.sh')} | sudo sh -s -- --version ${version} ${options}`;
  }
  const [file] = packageFiles(version, system).map(([, name]) => name);
  if (system === 'darwin-arm64') {
    return `sudo installer -pkg ${file ?? ''} -target / && sudo evtivity-lc setup ${options}`;
  }
  return `.\\${file ?? ''} /S /CSMS=${address} /CODE=${code}`;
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
