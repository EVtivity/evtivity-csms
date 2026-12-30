// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** A row of `GET /v1/local-controllers`. */
export interface LocalController {
  id: string;
  stationId: string;
  siteId: string;
  siteName: string | null;
  dnsName: string;
  securityProfile: number;
  isOnline: boolean;
  lastHeartbeat: string | null;
  firmwareVersion: string | null;
  versionCompatible: boolean;
  minimumVersion: string;
  memberCount: number;
  createdAt: string;
}

export interface LocalControllerMember {
  id: string;
  stationId: string;
  isOnline: boolean;
  ocppProtocol: string | null;
  securityProfile: number;
  circuitId: string | null;
  /** It reports no highest stack level: the controller counts it at its full power. */
  stackLevelUnknown?: boolean;
}

export interface LocalControllerHeldEntry {
  stationId: string;
  count: number;
  oldestAt: string;
}

export interface LocalControllerCsr {
  id: number;
  status: string;
  createdAt: string;
}

/** `GET /v1/local-controllers/:id`. */
export interface LocalControllerDetail extends LocalController {
  siteTimezone: string | null;
  lcUrl: string | null;
  lcTlsPort: number | null;
  functions: string | null;
  /** LocalController.Functions the CSMS sets (comma separated). */
  configuredFunctions: string;
  /** EVtivityLocalController.StationCertificateOrganization the CSMS sets; null for no check. */
  configuredCsoName: string | null;
  /** The value the controller reported, empty for no check; null before a report or without the variable. */
  csoName: string | null;
  /** TransactionEvents the controller holds after repeated CSMS refusals, per member. */
  heldMessages: LocalControllerHeldEntry[];
  heldMessagesAt: string | null;
  otherCertificateEnabled: boolean;
  /** evtivity: runs the EVtivity extension; standard: an OCA controller without it; null: not known yet. */
  extension: 'evtivity' | 'standard' | null;
  /** image: a container; native: a package on the host; null: not reported, counts as image. */
  installKind: 'image' | 'native' | null;
  platform: string | null;
  /** The installed package (native): its updater and keys change only with a package. */
  packageVersion: string | null;
  /** Its chargers with a certificate may be out, because it has no list of the authorities. */
  stationTrustProblem: { reason: 'refused' | 'missing' | 'too_many'; chargers: number } | null;
  setupCodeExpiresAt: string | null;
  /** Why no setup code can be made; null when it can. */
  setupProblem: 'securityProfile' | 'stationUrl' | 'rootCa' | null;
  /** The controller release that goes with this CSMS. */
  releaseVersion: string;
  reportedAt: string | null;
  memberListCurrent: boolean;
  memberListAcceptedAt: string | null;
  delegatedPanelId: string | null;
  delegatedPanelName: string | null;
  certificateExpiresAt: string | null;
  /** A Local Controller CA is stored: requests are signed automatically. */
  operatorCaConfigured: boolean;
  /** The DNS name changed: the next certificate waits for one manual signature. */
  autoSignHeld: boolean;
  members: LocalControllerMember[];
  certificateRequests: LocalControllerCsr[];
}

export type MemberListDelivery = 'accepted' | 'rejected' | 'unreachable' | 'not_applicable';

/**
 * The text for a member list the controller did not take after a station joined
 * or left, null when there is nothing to do.
 */
export function memberListProblemKey(
  delivery: MemberListDelivery | undefined,
): 'localControllers.station.listRefused' | 'localControllers.station.listNotReached' | null {
  if (delivery === 'rejected') return 'localControllers.station.listRefused';
  if (delivery === 'unreachable') return 'localControllers.station.listNotReached';
  return null;
}

export const LOCAL_CONTROLLERS_KEY = ['local-controllers'] as const;

export function localControllerKey(id: string): readonly string[] {
  return [...LOCAL_CONTROLLERS_KEY, id];
}

/** The sort keys of `GET /v1/local-controllers` (`localControllerListSort` in the API). */
export const LOCAL_CONTROLLER_SORT_KEYS = [
  'stationId',
  'site',
  'dnsName',
  'online',
  'firmwareVersion',
] as const;
export type LocalControllerSortKey = (typeof LOCAL_CONTROLLER_SORT_KEYS)[number];

/** Days left before a certificate expires, rounded down; null without one. */
export function certificateDaysLeft(
  expiresAt: string | null,
  now: number = Date.now(),
): number | null {
  if (expiresAt == null) return null;
  return Math.floor((new Date(expiresAt).getTime() - now) / (24 * 60 * 60 * 1000));
}
