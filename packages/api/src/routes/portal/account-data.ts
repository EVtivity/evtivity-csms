// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { client, db, drivers } from '@evtivity/database';
import { dispatchSystemNotification } from '@evtivity/lib';
import { ALL_TEMPLATES_DIRS } from '@evtivity/services/template-dirs';
import { z } from 'zod';
import { zodSchema } from '../../lib/zod-schema.js';
import { badRequestWith, errorWith, itemResponse } from '../../lib/response-schemas.js';
import { ERROR_CODES } from '../../lib/error-codes.generated.js';
import type { DriverJwtPayload } from '../../plugins/auth.js';
import { getAuditActor } from '../../lib/audit-actor.js';
import { clearAuthCookies, isSecureRequest } from '../../lib/auth-cookies.js';
import { isMobileSession } from '../../lib/driver-session.js';
import { perUserRateLimit } from '../../lib/per-user-rate-limit.js';
import {
  FACTOR_PROOF_KINDS,
  checkFactorProof,
  factorProof,
  lastFactorProofKindsOf,
  proofAccountOf,
  sendFactorProofRefusal,
} from '../../lib/mfa-factor-proof.js';
import { driverDataExportItem, type DriverDataExport } from '../../lib/driver-data-export.js';
import { exportDriverData } from '../../services/driver-data-export.service.js';
import { eraseDriver } from '../../services/driver-erasure.service.js';
import {
  SELF_ERASURE_BLOCKERS,
  SELF_ERASURE_REFUSALS,
  driverPrepaidCredit,
  selfErasureBlockers,
  selfErasureRefusal,
} from '../../services/driver-self-erasure.service.js';

/** A driver deletes the own account at most 5 times a minute (proof guesses also count on the backoff). */
export const ACCOUNT_DELETE_PER_MINUTE = 5;
/** A driver downloads the own data at most 3 times in 10 minutes. */
export const DATA_EXPORT_PER_WINDOW = 3;
export const DATA_EXPORT_WINDOW = '10 minutes';

const deletionStatusItem = z
  .object({
    proofKinds: z
      .array(z.enum(FACTOR_PROOF_KINDS))
      .describe(
        'Proofs the deletion accepts: a factor the driver holds or a recovery code, else the password. Send one as proof',
      ),
    codeMethod: z
      .string()
      .nullable()
      .describe(
        'email or sms: where a code proof is sent (POST /v1/portal/driver/mfa/factor-proof)',
      ),
    blockers: z
      .array(z.enum(SELF_ERASURE_BLOCKERS))
      .describe('Why the account cannot be deleted now; empty when it can'),
    prepaidBalance: z
      .object({
        cents: z.number().int().describe('Prepaid credit left on the own RFID cards, in cents'),
        currency: z.string().describe('ISO 4217 currency of the credit (the company currency)'),
      })
      .nullable()
      .describe(
        'Prepaid credit on the driver own RFID cards (fleet cards excluded) that the deletion loses; null when none. It does not block the deletion',
      ),
  })
  .describe('What deleting the account needs');

const deleteBody = z.object({
  proof: factorProof
    .optional()
    .describe(
      'Fresh proof of the account: a factor the driver holds or one of its recovery codes (the kinds of proofKinds), else the current password. The password alone is not enough while the driver holds a factor',
    ),
});

const deletedItem = z
  .object({
    erasedAt: z.string().describe('When the account was deleted'),
  })
  .describe('The account is deleted and every session ended');

export function portalAccountDataRoutes(app: FastifyInstance): void {
  app.get(
    '/portal/driver/account/deletion',
    {
      onRequest: [app.authenticateDriver],
      schema: {
        tags: ['Portal Driver'],
        summary: 'What deleting the account needs',
        description:
          'The proofs POST /v1/portal/driver/account/delete accepts and what stops a deletion now (a charging session in progress, an open payment hold, an unpaid invoice). Works while a legal document is owed.',
        operationId: 'portalGetAccountDeletion',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(deletionStatusItem),
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { driverId } = request.user as DriverJwtPayload;
      const account = await proofAccountOf({ driverId });
      if (account == null) {
        await reply.status(404).send({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
        return;
      }
      return {
        proofKinds: lastFactorProofKindsOf(account),
        codeMethod:
          account.mfaEnabled && (account.mfaMethod === 'email' || account.mfaMethod === 'sms')
            ? account.mfaMethod
            : null,
        blockers: await selfErasureBlockers(driverId),
        prepaidBalance: await driverPrepaidCredit(driverId),
      };
    },
  );

  app.post(
    '/portal/driver/account/delete',
    {
      onRequest: [app.authenticateDriver],
      config: { rateLimit: perUserRateLimit('portal-account-delete', ACCOUNT_DELETE_PER_MINUTE) },
      schema: {
        tags: ['Portal Driver'],
        summary: 'Delete the own account',
        description:
          "Irreversible (GDPR right to erasure). Takes a fresh proof of the account (a factor the driver holds or a recovery code, else the current password; GET /v1/portal/driver/account/deletion lists them) and erases the driver as POST /v1/drivers/:id/erase does: personal data, vehicles, saved payment methods, passkeys and push tokens are removed, tokens are deactivated and every session and refresh token ends. Sessions, invoices and payment records stay with the anonymized account. Refused with 409 while a charging session is in progress (DRIVER_HAS_ACTIVE_SESSION), a payment hold or provider operation is open (DRIVER_HAS_OPEN_PAYMENT_HOLD) an issued invoice is unpaid (DRIVER_HAS_UNPAID_BALANCE) or charges are not settled yet (DRIVER_HAS_UNSETTLED_CHARGES: a member-billed session not yet on an issued invoice, a failed capture or reservation fee, a session the CSMS gave up ending and has not re-billed), checked before the proof and again in the erasure transaction. Prepaid credit on the own RFID cards does not block it and is lost (the deletion status returns it as prepaidBalance). A code or passkey proof must be prepared with purpose delete_account. A web client's auth cookies are cleared. Works while a legal document is owed. Audited as driver.erased by the driver. 5 a minute.",
        operationId: 'portalDeleteAccount',
        security: [{ bearerAuth: [] }],
        body: zodSchema(deleteBody),
        response: {
          200: itemResponse(deletedItem),
          400: badRequestWith(
            'Proof missing or refused',
            [
              ERROR_CODES.VALIDATION_ERROR,
              ERROR_CODES.INVALID_PASSWORD,
              ERROR_CODES.MFA_CODE_INVALID,
              ERROR_CODES.MFA_CHALLENGE_EXHAUSTED,
              ERROR_CODES.WEBAUTHN_CHALLENGE_EXPIRED,
              ERROR_CODES.WEBAUTHN_VERIFICATION_FAILED,
            ],
            {
              proofKinds: z
                .array(z.enum(FACTOR_PROOF_KINDS))
                .describe('VALIDATION_ERROR of a missing or wrong proof: the kinds accepted'),
            },
          ),
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
          409: errorWith('The account cannot be deleted now', [
            ERROR_CODES.DRIVER_HAS_ACTIVE_SESSION,
            ERROR_CODES.DRIVER_HAS_OPEN_PAYMENT_HOLD,
            ERROR_CODES.DRIVER_HAS_UNPAID_BALANCE,
            ERROR_CODES.DRIVER_HAS_UNSETTLED_CHARGES,
            ERROR_CODES.DRIVER_ERASED,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { driverId } = request.user as DriverJwtPayload;
      const { proof } = request.body as z.infer<typeof deleteBody>;

      // Refusals come before the proof, so a one-time code or a recovery code is
      // not used up by a deletion that cannot run.
      const [blocker] = await selfErasureBlockers(driverId);
      if (blocker != null) {
        await reply.status(409).send(SELF_ERASURE_REFUSALS[blocker]);
        return;
      }

      // A factor or a recovery code while the driver holds one, never the password
      // alone: a stolen session with a phished password must not delete the account.
      const refused = await checkFactorProof(request, { driverId }, proof, 'delete_account');
      if (refused != null) {
        await sendFactorProofRefusal(reply, refused);
        return;
      }

      // Read before the erasure takes it: the confirmation goes to this address.
      const [leaving] = await db
        .select({
          email: drivers.email,
          firstName: drivers.firstName,
          language: drivers.language,
        })
        .from(drivers)
        .where(eq(drivers.id, driverId));

      // The blockers are checked again in the erasure's transaction, so a hold or
      // an invoice created since the check above still refuses (LA-L5).
      const result = await eraseDriver(driverId, {
        actor: getAuditActor(request),
        log: request.log,
        refuseInTransaction: (tx) => selfErasureRefusal(driverId, tx),
      });
      if (leaving?.email != null && leaving.email !== '') {
        void dispatchSystemNotification(
          client,
          'driver.AccountDeleted',
          { email: leaving.email, firstName: leaving.firstName, language: leaving.language },
          { firstName: leaving.firstName },
          ALL_TEMPLATES_DIRS,
        ).catch((err: unknown) => {
          // fail-open: the account is deleted either way (P9).
          request.log.warn({ err, driverId }, 'Account deletion confirmation failed');
        });
      }
      if (!isMobileSession(request)) clearAuthCookies('portal', reply, isSecureRequest(request));
      return { erasedAt: result.erasedAt.toISOString() };
    },
  );

  // One handler for both routes: the export, its audit row and its notice.
  const exportAccountData = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<DriverDataExport | undefined> => {
    const { driverId } = request.user as DriverJwtPayload;
    const data = await exportDriverData(driverId, getAuditActor(request), request.log);
    if (data == null) {
      await reply.status(404).send({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
      return;
    }
    void reply.header(
      'content-disposition',
      `attachment; filename="driver-data-${new Date().toISOString().slice(0, 10)}.json"`,
    );
    return data;
  };

  const exportResponse = {
    200: itemResponse(driverDataExportItem),
    404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
  };
  const exportRateLimit = perUserRateLimit(
    'portal-account-export',
    DATA_EXPORT_PER_WINDOW,
    DATA_EXPORT_WINDOW,
  );

  // The portal posts the export under the CSRF check: a link or form on
  // another site cannot start it with the portal cookie.
  app.post(
    '/portal/driver/account/export',
    {
      onRequest: [app.authenticateDriver],
      config: { rateLimit: exportRateLimit },
      schema: {
        tags: ['Portal Driver'],
        summary: 'Download the own data',
        description:
          "The driver's own records as JSON (GDPR right to data portability): the account, vehicles, RFID cards and tokens, charging sessions, invoices and credit notes, saved payment methods (brand and last four digits, no provider ids), notification preferences, legal document answers and support cases with their messages (internal notes never). No password, secret or other driver's data. Histories hold their newest rows up to limits (10,000 sessions, 10,000 invoices, 1,000 support cases, 20,000 messages), with truncated naming a list that holds more. Works while a legal document is owed. Audited as driver.data_exported, and the driver gets the security notice security.DataExported by email (and by text message while the account signs in with SMS codes) with the time. 3 in 10 minutes." +
          ' A cookie session sends the x-csrf-token header (403 CSRF_INVALID without it).',
        operationId: 'portalExportAccountData',
        security: [{ bearerAuth: [] }],
        response: {
          ...exportResponse,
          403: errorWith('Missing or wrong CSRF token', [ERROR_CODES.CSRF_INVALID]),
        },
      },
    },
    exportAccountData,
  );

  // Bearer token clients (the mobile app) only: a GET is never under the CSRF
  // check, so a cookie session is refused before the rate limit.
  app.get(
    '/portal/driver/account/export',
    {
      onRequest: [app.authenticateDriver, refuseCookieExportGet],
      config: { rateLimit: exportRateLimit },
      schema: {
        tags: ['Portal Driver'],
        summary: 'Download the own data (bearer token)',
        description:
          'The same export as POST /v1/portal/driver/account/export, for clients that send a bearer token. A cookie session answers 403 CSRF_INVALID: the portal posts the export.',
        operationId: 'portalExportAccountDataBearer',
        security: [{ bearerAuth: [] }],
        response: {
          ...exportResponse,
          403: errorWith('A cookie session, which must post the export', [
            ERROR_CODES.CSRF_INVALID,
          ]),
        },
      },
    },
    exportAccountData,
  );
}

/**
 * The export has side effects (an audit row, a security notice, the rate
 * limit), and a GET is never under the CSRF check, while a link on another
 * site sends the portal cookie with a top-level navigation. So the GET serves
 * bearer tokens only; the portal posts the export with its CSRF token.
 */
async function refuseCookieExportGet(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (request.driverAuthSource === 'bearer') return;
  await reply.status(403).send({
    error: 'A cookie session posts the data export with its CSRF token',
    code: 'CSRF_INVALID',
  });
}
