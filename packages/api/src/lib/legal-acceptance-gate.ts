// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyRequest } from 'fastify';
import { owedLegalDocumentsForDriver } from '@evtivity/database';
import type { OwedLegalDocument } from '@evtivity/lib/legal-acceptance';
import { owedForClients, type OwedItem } from './legal-owed-item.js';
import { routePath } from '../plugins/encoded-path-guard.js';

/**
 * The driver routes a driver who owes a legal document can still use: read
 * who they are, sign out (with the app's push token removal, so a phone the
 * driver signed out of gets no more of their notices), read and answer the
 * documents, the access log the portal posts with every action, and leave: delete the account (with the
 * proof it takes, whose email or SMS code or passkey challenge the factor
 * proof route prepares) and download the own data, and stop a running session
 * or cancel a reservation. Everything else answers 403
 * LEGAL_ACCEPTANCE_REQUIRED until the driver has answered. The refresh route
 * takes no access token, so it never reaches this check.
 */
export const LEGAL_GATE_ALLOWED_ROUTES: ReadonlySet<string> = new Set([
  'GET /v1/portal/auth/me',
  'POST /v1/portal/auth/logout',
  'DELETE /v1/portal/notifications/push-token',
  'GET /v1/portal/legal',
  'POST /v1/portal/legal/accept',
  'POST /v1/portal/access-logs',
  'GET /v1/portal/driver/account/deletion',
  'POST /v1/portal/driver/account/delete',
  'GET /v1/portal/driver/account/export',
  'POST /v1/portal/driver/account/export',
  'POST /v1/portal/driver/mfa/factor-proof',
  // Ending what the driver already started (security review PP23-L1).
  'GET /v1/portal/chargers/sessions/active',
  'POST /v1/portal/chargers/sessions/:sessionId/stop',
  'DELETE /v1/portal/reservations/:id',
]);

/** Why a driver request is refused until the legal documents are answered, or null when it may run. */
export interface LegalAcceptanceRejection {
  status: 403 | 503;
  body: {
    error: string;
    code: 'LEGAL_ACCEPTANCE_REQUIRED' | 'LEGAL_ACCEPTANCE_UNAVAILABLE';
    details?: { owed: OwedItem[] };
  };
}

export function legalGateRouteKey(request: FastifyRequest): string {
  return `${request.method} ${routePath(request)}`;
}

/**
 * The legal acceptance check of every driver route (run by
 * `app.authenticateDriver` after the token checks): 403
 * LEGAL_ACCEPTANCE_REQUIRED with the owed documents while the driver owes a
 * document and the route is not on the allow list, 503
 * LEGAL_ACCEPTANCE_UNAVAILABLE when what the driver owes cannot be read
 * (fail closed: never pass a driver who might owe).
 */
export async function legalAcceptanceRejection(
  request: FastifyRequest,
  driverId: string,
): Promise<LegalAcceptanceRejection | null> {
  if (LEGAL_GATE_ALLOWED_ROUTES.has(legalGateRouteKey(request))) return null;
  return legalOwedRejection(request, driverId);
}

/**
 * The same refusal for a route on the allow list that is open to a driver who
 * owes only for one purpose: the factor proof route prepares the deletion
 * proof, never a proof for adding a factor (security review AUTH-I1).
 */
export async function legalOwedRejection(
  request: FastifyRequest,
  driverId: string,
): Promise<LegalAcceptanceRejection | null> {
  let owed: OwedLegalDocument[];
  try {
    owed = await owedLegalDocumentsForDriver(driverId);
  } catch (err) {
    request.log.warn({ err, driverId }, 'Legal acceptance read failed, refusing the request');
    return {
      status: 503,
      body: {
        error: 'The legal documents cannot be checked right now. Try again shortly.',
        code: 'LEGAL_ACCEPTANCE_UNAVAILABLE',
      },
    };
  }
  if (owed.length === 0) return null;
  return {
    status: 403,
    body: {
      error: 'Accept or acknowledge the legal documents to continue',
      code: 'LEGAL_ACCEPTANCE_REQUIRED',
      details: { owed: owedForClients(owed) },
    },
  };
}
