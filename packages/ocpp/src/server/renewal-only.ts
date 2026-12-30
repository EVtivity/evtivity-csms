// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the CSMS still sends to a station that signed in with an expired certificate an operator
// allowed (OCPP 2.1 A00.FR.429): what a renewal needs, and nothing else. The other direction is the
// boot guard (boot-guard.ts).

import { OcppError } from '@evtivity/lib';
import { OcppErrorCode } from '@evtivity/ocpp-protocol/protocol/error-codes';
import type { SessionState } from './session-state.js';

/** Actions as they go out, of the three OCPP versions. */
export const RENEWAL_COMMANDS: ReadonlySet<string> = new Set([
  // Ask for the certificate request, and bring the certificate.
  'TriggerMessage',
  'ExtendedTriggerMessage',
  'CertificateSigned',
  // The roots it needs to check it.
  'GetInstalledCertificateIds',
  'InstallCertificate',
  // What it supports, and the organization of its certificate.
  'GetVariables',
  'SetVariables',
  'GetConfiguration',
  'ChangeConfiguration',
]);

/** The only variables a renewal writes: the organization of the certificate (A02 prerequisite). */
const ORGANIZATION = { component: 'SecurityCtrlr', variable: 'OrganizationName' };
const ORGANIZATION_16 = 'CpoName';

/**
 * Whether a write is the one a renewal makes. Secrets and configuration templates go out with the
 * same two messages, and a stolen charger with an expired certificate must not get them.
 */
function writesOnlyOrganization(action: string, payload: Record<string, unknown>): boolean {
  if (action === 'ChangeConfiguration') return payload['key'] === ORGANIZATION_16;
  if (action !== 'SetVariables') return true;
  const entries = payload['setVariableData'] as
    | { component?: { name?: string }; variable?: { name?: string } }[]
    | undefined;
  return (
    Array.isArray(entries) &&
    entries.length > 0 &&
    entries.every(
      ({ component, variable }) =>
        component?.name === ORGANIZATION.component && variable?.name === ORGANIZATION.variable,
    )
  );
}

/** Throws for everything else while the certificate of the connection has expired. */
export function assertRenewalOnly(
  session: SessionState,
  action: string,
  payload: Record<string, unknown>,
): void {
  if (session.clientCertificate?.expired !== true) return;
  if (RENEWAL_COMMANDS.has(action) && writesOnlyOrganization(action, payload)) return;
  throw new OcppError(
    OcppErrorCode.SecurityError,
    `The certificate of the station has expired: it can only get a new one now, not ${action}`,
  );
}
