// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The replies of the charger certificate authority routes and their query keys.

import { ApiError } from '@/lib/api';

/** Prefix of every query about charger certificates: the `certificate.changed` event refreshes it. */
export const CHARGER_CERTIFICATES_KEY = ['charger-certificates'] as const;
export const AUTHORITIES_KEY = [...CHARGER_CERTIFICATES_KEY, 'authorities'] as const;
export const READINESS_KEY = [...CHARGER_CERTIFICATES_KEY, 'readiness'] as const;
export const AUTHORITY_URL = '/v1/settings/charger-certificate-authority';
export const RENEW_AUTOMATICALLY = 'chargerCertificates.renewAutomatically';

export interface ChargerAuthority {
  id: string;
  status: 'signing' | 'trusted' | 'removed';
  source: 'generated' | 'imported';
  /** Signs only for chargers that know only RSA. */
  rsaOnly: boolean;
  /** Its private key is not in the CSMS: an operator signs each request. */
  signsByHand: boolean;
  keyType: 'ec' | 'rsa';
  organizationName: string;
  subject: string;
  fingerprint: string;
  validTo: string;
  certificate: string;
  stations: number;
  lastCertificateEnds: string | null;
  onlyWayIn: number;
  mayStillSwitch: number;
}

export type ReadinessCheckName =
  | 'tls'
  | 'address'
  | 'direct'
  | 'server_root'
  | 'authority'
  | 'trust';
export type ReadinessReason =
  | 'no_server'
  | 'no_tls'
  | 'no_address'
  | 'not_encrypted'
  | 'unreachable'
  | 'encryption_ends_before'
  | 'other_host'
  | 'wildcard'
  | 'root_unknown'
  | 'roots_differ'
  | 'no_authority'
  | 'authority_ended'
  | 'key_unreadable'
  | 'not_trusted_yet';

export interface Readiness {
  ready: boolean;
  /** The operators sign the requests of the chargers outside of the CSMS. */
  signsByHand: boolean;
  checks: {
    check: ReadinessCheckName;
    state: 'ok' | 'waiting' | 'warning' | 'problem';
    reason: ReadinessReason | null;
    detail: string | null;
  }[];
}

export type ImportProblem =
  | 'certificate_unreadable'
  | 'no_authority'
  | 'no_client_certificates'
  | 'not_valid_yet'
  | 'ended'
  | 'ends_too_soon'
  | 'chain_unreadable'
  | 'chain_incomplete'
  | 'chain_not_needed'
  | 'chain_not_allowed'
  | 'chain_ends_first'
  | 'key_unreadable'
  | 'password_required'
  | 'wrong_password'
  | 'key_not_accepted'
  | 'other_key'
  | 'organization_name'
  | 'cannot_sign'
  | 'used_elsewhere'
  | 'stored'
  | 'not_rsa';

export interface ImportCheck {
  problem: ImportProblem | null;
  subject: string | null;
  issuer: string | null;
  fingerprint: string | null;
  validTo: string | null;
  hasNameConstraints: boolean | null;
}

/** The name of a distinguished name for people: its common name, else the whole. */
export function commonNameOf(subject: string): string {
  return /(?:^|,\s*)CN=((?:\\.|[^,])+)/.exec(subject)?.[1]?.replace(/\\(.)/g, '$1') ?? subject;
}

/** The first certificate of a PEM text and the ones after it, each on its own as the API takes them. */
export function splitCertificates(text: string): { certificate: string; chain: string[] } {
  const blocks = text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
  const [certificate, ...chain] = blocks ?? [];
  // What holds no certificate goes to the API as it is, which says so.
  return { certificate: certificate ?? text, chain };
}

/** The roots the CSMS brings to the chargers (/v1/settings/charger-server-roots). */
export const SERVER_ROOTS_KEY = [...CHARGER_CERTIFICATES_KEY, 'server-roots'] as const;
export const SERVER_ROOTS_URL = '/v1/settings/charger-server-roots';

export interface ServerRoot {
  id: string;
  rootFor: 'server' | 'gateway';
  subject: string;
  fingerprint: string;
  validTo: string;
  certificate: string;
  /** The OCPP servers show a certificate of it now. */
  inUse: boolean;
  /** Chargers that need it, by what the CSMS knows about it on them. */
  chargers: {
    proven: number;
    gone: number;
    notKnown: number;
    /** Not known, and an operator saw it on them. */
    checked: number;
  };
  /** The certificate the OCPP servers get with it; `problem`: why chargers would refuse it. */
  serverCertificate: { validTo: string; problem: ServerCertificateProblem | null } | null;
  /** The server certificate may change to it now. */
  ready: boolean;
}

export interface ServerRootList {
  data: ServerRoot[];
}

/** A charger on which a root is not proven. */
export interface RootCharger {
  stationId: string;
  name: string;
  isOnline: boolean;
  /** `behind_controller`: behind a Local Controller in Universal mode, which needs the root itself. */
  type: 'charger' | 'controller' | 'behind_controller';
  state: 'gone' | 'not_known';
  /** It lists no roots, so an operator may mark it. */
  checkable: boolean;
  /** An operator saw the root on it. */
  checked: boolean;
}

/** Why chargers would refuse the next server certificate. */
export const SERVER_CERTIFICATE_PROBLEMS = [
  'unreadable',
  'not_a_server',
  'not_for_servers',
  'not_valid_yet',
  'ended',
  'other_root',
  'no_address',
  'other_host',
  'wildcard',
] as const;
export type ServerCertificateProblem = (typeof SERVER_CERTIFICATE_PROBLEMS)[number];

export const SERVER_ROOT_PROBLEMS = [
  'unreadable',
  'not_a_root',
  'not_valid_yet',
  'ended',
  'key_not_accepted',
  'too_long',
] as const;

/** What is wrong with a certificate somebody signed by hand (POST /v1/pnc/csr-requests/:id/sign). */
export const HAND_SIGN_PROBLEMS = [
  'other_authority',
  'other_name',
  'is_authority',
  'not_for_clients',
  'outlives_authority',
  'chain_too_long',
  'not_trusted_yet',
  'blocked',
  'without_password',
] as const;

/**
 * The `problem` of a refused request, when it is one the page has a text for; with `code` only of a
 * refusal with that error code.
 */
export function problemIn<T extends string>(
  error: unknown,
  known: readonly T[],
  code?: string,
): T | null {
  const body = error instanceof ApiError ? error.body : null;
  if (body == null || typeof body !== 'object' || !('problem' in body)) return null;
  if (code != null && (!('code' in body) || body.code !== code)) return null;
  const { problem } = body;
  return known.find((one) => one === problem) ?? null;
}
