// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq, sql, and } from 'drizzle-orm';
import {
  db,
  ocpiPartners,
  ocpiPartnerEndpoints,
  ocpiCredentialsTokens,
  ocpiRefusedTokens,
  ocpiSyncLog,
  writeAudit,
  ocpiPartnerAuditLog,
  issueOcpiRegistrationToken,
  endsRunningRegistration,
  registrationRefusal,
} from '@evtivity/database';
import { getAuditActor } from '../lib/audit-actor.js';
import { parseZodRequest, zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import {
  successResponse,
  paginatedResponse,
  itemResponse,
  errorWith,
} from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import {
  AppError,
  RefusedError,
  isPrivateUrl,
  encryptString,
  OCPI_PULL_MODULES,
} from '@evtivity/lib';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { OCPI_ROLE_NAMES, roleNamesOf } from '@evtivity/lib/ocpi-roles';
import { config as apiConfig } from '../lib/config.js';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import { requireAllSiteAccess } from '../lib/site-access.js';
import { ocpiPartnerListSort } from '../lib/sorts/ocpi-partner-list-sort.js';
import { ocpiSyncLogListSort } from '../lib/sorts/ocpi-sync-log-list-sort.js';
import { mergeEdits } from '@evtivity/lib/merge-edits';
import { containsPattern } from '../lib/like-pattern.js';

const approvedRolesField = z
  .array(z.enum(OCPI_ROLE_NAMES))
  .max(OCPI_ROLE_NAMES.length)
  .describe(
    'The OCPI roles the operator approved for the partner. The OCPI server acts on these, never on the roles the partner declares: each module needs an approved role that uses it (an EMSP or HUB uses our CPO interface, also an NAP or NSP for locations and tariffs; a CPO or HUB uses our eMSP interface and reads driver tokens; a HUB sends hub client info). Empty: the partner reaches no module; no handshake approves a role.',
  );

const ocpiPartnerItem = z
  .object({
    id: z.string().describe('OCPI partner ID'),
    name: z.string().max(255).describe('Partner name'),
    countryCode: z.string().length(2).describe('ISO 3166-1 alpha-2 country code'),
    partyId: z.string().max(3).describe('OCPI party identifier'),
    roles: z.unknown().describe('OCPI roles advertised by the partner').optional(),
    ourRoles: z.unknown().describe('OCPI roles advertised by this CSMS to the partner').optional(),
    approvedRoles: z
      .array(z.string().max(10))
      .describe(
        'The OCPI roles the operator approved for the partner; the OCPI server acts on these, never on the declared roles.',
      ),
    rolesApprovedAt: z
      .string()
      .nullable()
      .describe(
        'When the operator last set the approved roles. Null: the operator has not decided yet, and the partner has no approved role (a handshake never sets them).',
      ),
    status: z
      .enum(['pending', 'connected', 'suspended', 'disconnected'])
      .describe('Partner connection status'),
    version: z.string().max(20).nullable().describe('Negotiated OCPI version'),
    versionUrl: z.string().max(2048).nullable().describe('OCPI versions endpoint URL'),
    allowPrivateNetwork: z
      .boolean()
      .describe(
        'True when outbound OCPI requests and command callbacks to this partner may reach loopback and private addresses (private peering, local simulators). False: public addresses only.',
      ),
    allowRawToken: z
      .boolean()
      .describe(
        'True when this partner may send its credentials token without Base64 encoding (OCPI 2.1.1 and 2.2 peers) and gets ours the same way. False: Base64 only (OCPI 2.2-d2 and later).',
      ),
    hasPartnerRegistrationToken: z
      .boolean()
      .describe(
        'True when a partner registration token is stored; the ciphertext itself is never returned. Operators rotate it via PATCH partnerRegistrationToken.',
      ),
    createdAt: z.string().describe('Row creation timestamp'),
    updatedAt: z.string().describe('Row last update timestamp'),
  })
  .loose();

/** Refused tokens listed on the partner page; the count is of all. */
const REFUSED_TOKENS_SHOWN = 50;

const refusedTokensField = z
  .object({
    count: z
      .number()
      .int()
      .min(0)
      .describe('Blocked RFID cards and other driver tokens the partner refuses to block'),
    tokens: z
      .array(
        z
          .object({
            idToken: z.string().max(255).describe('RFID card number or other token value'),
            reason: z.string().max(200).describe("The partner's answer"),
            refusedAt: z.coerce.date().describe('When the partner first refused it'),
            triedAt: z.coerce.date().describe('When it was last sent; repeated once a day'),
          })
          .loose(),
      )
      .optional()
      .describe('The oldest of them, at most 50. Absent without the tokens:read permission'),
  })
  .describe('Blocked driver tokens the partner may still accept, since it refused the update');

interface PartnerRow {
  id: string;
  name: string;
  countryCode: string;
  partyId: string;
  roles: unknown;
  ourRoles: unknown;
  approvedRoles: unknown;
  rolesApprovedAt: Date | null;
  status: 'pending' | 'connected' | 'suspended' | 'disconnected';
  version: string | null;
  versionUrl: string | null;
  allowPrivateNetwork: boolean;
  allowRawToken: boolean;
  partnerRegistrationTokenEnc: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Columns only the OCPI server and the handshake use. */
const INTERNAL_COLUMNS = [
  'registrationEpoch',
  'objectsUnsentAt',
  'tokensUnsentSince',
  'tokensTriedAt',
] as const;
type InternalColumn = (typeof INTERNAL_COLUMNS)[number];

/** The row without them, for replies and audit rows. */
function withoutInternals<T extends object>(row: T): Omit<T, InternalColumn> {
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => !(INTERNAL_COLUMNS as readonly string[]).includes(key)),
  ) as Omit<T, InternalColumn>;
}

// Strip the encrypted registration-token ciphertext from API responses and
// surface a presence boolean instead. The ciphertext is operationally a
// secret — leaking it expands the attack surface even though the symmetric
// key is held server-side.
function publicPartner(row: PartnerRow): Omit<PartnerRow, 'partnerRegistrationTokenEnc'> & {
  hasPartnerRegistrationToken: boolean;
} {
  const { partnerRegistrationTokenEnc, ...rest } = withoutInternals(row);
  return {
    ...rest,
    hasPartnerRegistrationToken: partnerRegistrationTokenEnc != null,
  };
}

const createPartnerResponse = z
  .object({
    partner: ocpiPartnerItem.describe('Created partner record'),
    registrationToken: z
      .string()
      .max(255)
      .describe('One-time registration token to share with the partner'),
  })
  .loose();

const syncLogItem = z
  .object({
    // ocpi_sync_log.id is `serial integer` in the DB schema; the Zod type
    // must match or fast-json-stringify mangles the response.
    id: z.number().int().describe('Identifier'),
    partnerId: z.string().describe('OCPI partner ID'),
    module: z
      .enum(['locations', 'tariffs', 'cdrs', 'tokens', 'sessions', 'commands'])
      .describe('OCPI module name involved in the sync'),
    direction: z.enum(['push', 'pull']).describe('Whether data flowed out (push) or in (pull)'),
    action: z.string().max(50).describe('Specific action performed (e.g., pull, push, register)'),
    status: z.enum(['started', 'completed', 'failed']).describe('Outcome status of the sync'),
    // ocpi_sync_log.objects_count is `varchar(10) NOT NULL DEFAULT '0'`.
    objectsCount: z.string().max(10).describe('Number of objects transferred during the sync'),
    errorMessage: z.string().max(1000).nullable().describe('Error details when the sync failed'),
    createdAt: z.coerce.date().describe('Timestamp when the sync ran'),
  })
  .loose();

const partnerParams = z.object({
  id: ID_PARAMS.ocpiPartnerId.describe('OCPI partner ID'),
});

const createPartnerBody = z.object({
  name: z.string().trim().min(1).max(255),
  approvedRoles: approvedRolesField.optional(),
  countryCode: z
    .string()
    .regex(/^[A-Za-z]{2}$/)
    .describe('ISO 3166-1 alpha-2 country code'),
  partyId: z.string().min(1).max(3).describe('OCPI party identifier'),
  versionUrl: z.url().max(2048).optional().describe('OCPI versions endpoint URL'),
  allowPrivateNetwork: z
    .boolean()
    .optional()
    .describe(
      'Allow outbound OCPI requests and command callbacks to this partner to reach loopback and private addresses. Default false (public addresses only).',
    ),
  allowRawToken: z
    .boolean()
    .optional()
    .describe(
      "Accept this partner's credentials token without Base64 encoding and send ours the same way (OCPI 2.1.1 and 2.2 peers). Default false.",
    ),
  partnerRegistrationToken: z
    .string()
    .min(1)
    .max(255)
    .optional()
    .describe(
      "Partner's OOB-shared OCPI 2.2.1 Token C. Required only for outbound registration, when WE are the Sender calling the partner's /credentials endpoint.",
    ),
});

const updatePartnerBody = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  approvedRoles: approvedRolesField.optional(),
  base: z
    .object({ approvedRoles: approvedRolesField.describe('The approved roles the caller loaded') })
    .optional()
    .describe(
      'What the caller loaded. With it only the roles added to it or removed from it change, so a role somebody else approved or withdrew meanwhile stays. Left out, `approvedRoles` replaces the list',
    ),
  status: z
    .enum(['pending', 'connected', 'suspended', 'disconnected'])
    .optional()
    .describe(
      'Partner connection status. connected only resumes a suspended partner that completed the credentials handshake; a partner becomes connected through the handshake.',
    ),
  versionUrl: z
    .url()
    .max(2048)
    .nullable()
    .optional()
    .describe(
      'OCPI versions endpoint URL. A change without partnerRegistrationToken in the same request clears the stored registration token. Null removes the URL of a partner that never registered (400 VALIDATION_ERROR otherwise). A partner reached only through a hub has none: with one the hub no longer reports its status.',
    ),
  allowPrivateNetwork: z
    .boolean()
    .optional()
    .describe(
      'Allow outbound OCPI requests and command callbacks to this partner to reach loopback and private addresses. Default false (public addresses only).',
    ),
  allowRawToken: z
    .boolean()
    .optional()
    .describe(
      "Accept this partner's credentials token without Base64 encoding and send ours the same way (OCPI 2.1.1 and 2.2 peers). Default false.",
    ),
  partnerRegistrationToken: z
    .string()
    .min(1)
    .max(255)
    .optional()
    .describe(
      "Partner's OOB-shared OCPI 2.2.1 Token C. Set or rotate when the partner provides a new outbound-registration token.",
    ),
});

const registrationTokenResponse = z
  .object({
    registrationToken: z
      .string()
      .max(255)
      .describe('New one-time registration token to share with the partner'),
  })
  .loose();

/** Whether the partner holds an active credentials token we issued (it registered). */
async function hasIssuedCredentialsToken(
  reader: Pick<typeof db, 'select'>,
  partnerId: string,
): Promise<boolean> {
  const [row] = await reader
    .select({ id: ocpiCredentialsTokens.id })
    .from(ocpiCredentialsTokens)
    .where(
      and(
        eq(ocpiCredentialsTokens.partnerId, partnerId),
        eq(ocpiCredentialsTokens.direction, 'issued'),
        eq(ocpiCredentialsTokens.kind, 'credentials'),
        eq(ocpiCredentialsTokens.isActive, true),
      ),
    )
    .limit(1);
  return row != null;
}

/**
 * True once the partner exchanged credentials with us, also when these are retired: its versions
 * URL is then its own. Without them a partner may be reached through a hub, which reports on it
 * only while it has no versions URL (`reachedThroughHub` in the OCPI server).
 */
async function hasRegistered(
  reader: Pick<typeof db, 'select'>,
  partnerId: string,
): Promise<boolean> {
  const [row] = await reader
    .select({ id: ocpiCredentialsTokens.id })
    .from(ocpiCredentialsTokens)
    .where(
      and(
        eq(ocpiCredentialsTokens.partnerId, partnerId),
        eq(ocpiCredentialsTokens.kind, 'credentials'),
      ),
    )
    .limit(1);
  return row != null;
}

const KEEPS_VERSIONS_URL =
  'This partner has registered. You can replace its versions URL, but not remove it.';

const syncParams = z.object({
  id: ID_PARAMS.ocpiPartnerId.describe('OCPI partner ID'),
  module: z
    .enum(OCPI_PULL_MODULES)
    .describe('OCPI module to pull from the partner (locations, tariffs, or cdrs)'),
});

const syncLogQuery = paginationQuery.extend({
  partnerId: ID_PARAMS.ocpiPartnerId.optional().describe('Filter sync logs by partner ID'),
  ...ocpiSyncLogListSort.query,
});

const partnerListQuery = paginationQuery.extend({ ...ocpiPartnerListSort.query });

// OCPI partners are company-wide roaming configuration: site-restricted users get 404.
const PARTNER_SCOPE_NOT_FOUND = { error: 'Partner not found', code: 'PARTNER_NOT_FOUND' } as const;

export function ocpiPartnerRoutes(app: FastifyInstance): void {
  // GET /ocpi/partners - list partners
  app.get(
    '/ocpi/partners',
    {
      onRequest: [authorize('roaming:read')],
      schema: {
        tags: ['OCPI'],
        summary: 'List OCPI partners',
        operationId: 'listOcpiPartners',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(partnerListQuery),
        response: {
          200: paginatedResponse(ocpiPartnerItem),
          404: errorWith('Partner not found', [ERROR_CODES.PARTNER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, PARTNER_SCOPE_NOT_FOUND))) return;
      const query = request.query as z.infer<typeof partnerListQuery>;
      const { page, limit, search } = query;
      const offset = (page - 1) * limit;

      const conditions = [];
      if (search != null && search !== '') {
        conditions.push(
          sql`(${ocpiPartners.name} ILIKE ${containsPattern(search)} OR ${ocpiPartners.countryCode} ILIKE ${containsPattern(search)} OR ${ocpiPartners.partyId} ILIKE ${containsPattern(search)})`,
        );
      }

      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const [data, countRows] = await Promise.all([
        db
          .select()
          .from(ocpiPartners)
          .where(where)
          .orderBy(...ocpiPartnerListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(ocpiPartners)
          .where(where),
      ]);

      return {
        data: data.map((row) => publicPartner(row)),
        total: countRows[0]?.count ?? 0,
      } satisfies PaginatedResponse<ReturnType<typeof publicPartner>>;
    },
  );

  // GET /ocpi/partners/:id - partner detail with endpoints
  app.get(
    '/ocpi/partners/:id',
    {
      onRequest: [authorize('roaming:read')],
      schema: {
        tags: ['OCPI'],
        summary: 'Get OCPI partner details',
        operationId: 'getOcpiPartner',
        security: [{ bearerAuth: [] }],
        params: zodSchema(partnerParams),
        response: {
          200: itemResponse(
            ocpiPartnerItem.extend({
              hasRegistered: z
                .boolean()
                .describe(
                  'True once the partner exchanged credentials with this CSMS. Only before that can its versions URL be removed.',
                ),
              refusedTokens: refusedTokensField,
            }),
          ),
          404: errorWith('Partner not found', [ERROR_CODES.PARTNER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, PARTNER_SCOPE_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof partnerParams>;

      const [partner] = await db
        .select()
        .from(ocpiPartners)
        .where(eq(ocpiPartners.id, id))
        .limit(1);

      if (partner == null) {
        await reply.status(404).send({ error: 'Partner not found', code: 'PARTNER_NOT_FOUND' });
        return;
      }

      const endpoints = await db
        .select()
        .from(ocpiPartnerEndpoints)
        .where(eq(ocpiPartnerEndpoints.partnerId, id));

      const refused = await db
        .select({
          idToken: ocpiRefusedTokens.idToken,
          reason: ocpiRefusedTokens.reason,
          refusedAt: ocpiRefusedTokens.refusedAt,
          triedAt: ocpiRefusedTokens.triedAt,
          count: sql<number>`count(*) OVER ()::int`,
        })
        .from(ocpiRefusedTokens)
        .where(eq(ocpiRefusedTokens.partnerId, id))
        .orderBy(ocpiRefusedTokens.refusedAt, ocpiRefusedTokens.idToken)
        .limit(REFUSED_TOKENS_SHOWN);
      const refusedTokens = {
        count: refused[0]?.count ?? 0,
        ...((await requestHasPermission(request, 'tokens:read'))
          ? {
              tokens: refused.map(({ idToken, reason, refusedAt, triedAt }) => ({
                idToken,
                reason,
                refusedAt,
                triedAt,
              })),
            }
          : {}),
      };

      return {
        ...publicPartner(partner),
        endpoints,
        refusedTokens,
        hasRegistered: await hasRegistered(db, id),
      };
    },
  );

  // POST /ocpi/partners - create partner + generate registration token
  app.post(
    '/ocpi/partners',
    {
      onRequest: [authorize('roaming:write')],
      schema: {
        tags: ['OCPI'],
        summary: 'Create OCPI partner',
        operationId: 'createOcpiPartner',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createPartnerBody),
        response: {
          201: itemResponse(createPartnerResponse),
          400: errorWith('Private url', [ERROR_CODES.PRIVATE_URL]),
          404: errorWith('Partner not found', [ERROR_CODES.PARTNER_NOT_FOUND]),
          409: errorWith('Duplicate partner', [ERROR_CODES.DUPLICATE_PARTNER]),
          500: errorWith('Internal error', [ERROR_CODES.INTERNAL_ERROR]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, PARTNER_SCOPE_NOT_FOUND))) return;
      const body = parseZodRequest(createPartnerBody, request.body);

      // Check for duplicate
      const existing = await db
        .select({ id: ocpiPartners.id })
        .from(ocpiPartners)
        .where(
          and(
            eq(ocpiPartners.countryCode, body.countryCode),
            eq(ocpiPartners.partyId, body.partyId),
          ),
        )
        .limit(1);

      if (existing.length > 0) {
        await reply.status(409).send({
          error: 'Partner with this country code and party ID already exists',
          code: 'DUPLICATE_PARTNER',
        });
        return;
      }

      const allowPrivateNetwork = body.allowPrivateNetwork ?? false;
      if (body.versionUrl != null && !allowPrivateNetwork && isPrivateUrl(body.versionUrl)) {
        await reply.status(400).send({
          error: 'Version URL must not point to a private or internal address',
          code: 'PRIVATE_URL',
        });
        return;
      }

      const partnerRegistrationTokenEnc =
        body.partnerRegistrationToken != null
          ? encryptString(body.partnerRegistrationToken, apiConfig.SETTINGS_ENCRYPTION_KEY)
          : null;

      // The partner and its registration token commit together. The token is
      // bound to the partner: the OCPI server accepts it on versions,
      // version details and credentials only, for this country code and
      // party id.
      const created = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(ocpiPartners)
          .values({
            name: body.name,
            countryCode: body.countryCode,
            partyId: body.partyId,
            versionUrl: body.versionUrl,
            allowPrivateNetwork,
            allowRawToken: body.allowRawToken ?? false,
            status: 'pending',
            roles: [],
            ourRoles: [],
            approvedRoles: [...new Set(body.approvedRoles ?? [])],
            rolesApprovedAt: body.approvedRoles != null ? new Date() : null,
            partnerRegistrationTokenEnc,
          })
          .returning();
        if (row == null) return null;
        const token = await issueOcpiRegistrationToken(row.id, tx);
        return { partner: row, registrationToken: token };
      });

      if (created == null) {
        await reply.status(500).send({ error: 'Failed to create partner', code: 'INTERNAL_ERROR' });
        return;
      }
      const { partner, registrationToken } = created;

      const actor = getAuditActor(request);
      await writeAudit(
        { table: ocpiPartnerAuditLog, idColumn: 'ocpi_partner_id' },
        {
          entityId: partner.id,
          entityIdSnapshot: partner.id,
          action: 'created',
          ...actor,
          after: withoutInternals(partner),
        },
        db,
        request.log,
      );

      await reply.status(201).send({
        partner: publicPartner(partner),
        registrationToken,
      });
    },
  );

  // PATCH /ocpi/partners/:id - update partner
  app.patch(
    '/ocpi/partners/:id',
    {
      onRequest: [authorize('roaming:write')],
      schema: {
        tags: ['OCPI'],
        summary: 'Update OCPI partner',
        operationId: 'updateOcpiPartner',
        security: [{ bearerAuth: [] }],
        params: zodSchema(partnerParams),
        body: zodSchema(updatePartnerBody),
        response: {
          200: itemResponse(ocpiPartnerItem),
          400: errorWith(
            'Private URL, or the versions URL of a registered partner removed',
            [ERROR_CODES.PRIVATE_URL, ERROR_CODES.PARTNER_VERSIONS_URL_REQUIRED],
            { field: z.string().optional().describe('The refused field (versionUrl)') },
          ),
          404: errorWith('Partner not found', [ERROR_CODES.PARTNER_NOT_FOUND]),
          409: errorWith('Partner not registered', [ERROR_CODES.PARTNER_NOT_REGISTERED]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, PARTNER_SCOPE_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof partnerParams>;
      const body = parseZodRequest(updatePartnerBody, request.body);

      const updateData: Record<string, unknown> = { updatedAt: new Date() };
      if (body.name != null) updateData['name'] = body.name;
      if (body.approvedRoles != null) {
        // Roles the operator set are final: no handshake adopts others.
        updateData['rolesApprovedAt'] = new Date();
      }
      // Any status the operator sets ends a registration that is running, also
      // the one it had already.
      if (body.status != null) {
        updateData['status'] = body.status;
        Object.assign(updateData, endsRunningRegistration());
      }
      // A running registration reads the versions address and the partner's
      // token at its start: an edit of either ends it.
      if (body.versionUrl !== undefined || body.partnerRegistrationToken != null) {
        Object.assign(updateData, endsRunningRegistration());
      }
      if (body.versionUrl !== undefined) updateData['versionUrl'] = body.versionUrl;
      if (body.allowPrivateNetwork != null) {
        updateData['allowPrivateNetwork'] = body.allowPrivateNetwork;
      }
      if (body.allowRawToken != null) {
        updateData['allowRawToken'] = body.allowRawToken;
      }
      if (body.partnerRegistrationToken != null) {
        updateData['partnerRegistrationTokenEnc'] = encryptString(
          body.partnerRegistrationToken,
          apiConfig.SETTINGS_ENCRYPTION_KEY,
        );
      }

      // One transaction: a registration that is running waits for the partner
      // row and then sees the status and the tokens of this change together.
      const written = await db.transaction(async (tx) => {
        // What depends on the partner as it was, the checks and the audit row too, reads
        // the locked row.
        const [locked] = await tx
          .select()
          .from(ocpiPartners)
          .where(eq(ocpiPartners.id, id))
          .for('update');
        if (locked == null) throw new AppError('Partner not found', 404, 'PARTNER_NOT_FOUND');
        const allowPrivateNetwork = body.allowPrivateNetwork ?? locked.allowPrivateNetwork;
        if (body.versionUrl != null && !allowPrivateNetwork && isPrivateUrl(body.versionUrl)) {
          throw new AppError(
            'Version URL must not point to a private or internal address',
            400,
            'PRIVATE_URL',
          );
        }
        if (
          body.versionUrl === null &&
          locked.versionUrl != null &&
          (await hasRegistered(tx, id))
        ) {
          throw new RefusedError(KEEPS_VERSIONS_URL, 400, 'PARTNER_VERSIONS_URL_REQUIRED', {
            field: 'versionUrl',
          });
        }
        // A partner becomes connected through the credentials handshake. By
        // hand, connected only resumes a suspended partner that registered.
        if (
          body.status === 'connected' &&
          locked.status !== 'connected' &&
          (locked.status !== 'suspended' || !(await hasIssuedCredentialsToken(tx, id)))
        ) {
          throw new AppError(
            'A partner becomes connected through the OCPI credentials handshake',
            409,
            'PARTNER_NOT_REGISTERED',
          );
        }
        // It missed every change while it was suspended or without the role:
        // the OCPI server sends it what is published again, spread out.
        if (body.status === 'connected' && locked.status !== 'connected') {
          updateData['objectsUnsentAt'] = new Date();
        }
        // A stored token never follows a new endpoint:
        // registration sends it to the versions URL, so a new URL without a
        // new token clears the stored one.
        if (
          body.partnerRegistrationToken == null &&
          body.versionUrl !== undefined &&
          body.versionUrl !== locked.versionUrl
        ) {
          updateData['partnerRegistrationTokenEnc'] = null;
        }
        if (body.approvedRoles != null) {
          const known = roleNamesOf(locked.approvedRoles);
          const roles = [...new Set<string>(body.approvedRoles)];
          const approved =
            body.base != null
              ? mergeEdits(roles, [...new Set(body.base.approvedRoles)], known)
              : roles;
          updateData['approvedRoles'] = approved;
          if (approved.some((role) => !known.includes(role))) {
            updateData['objectsUnsentAt'] = new Date();
          }
        }
        const [row] = await tx
          .update(ocpiPartners)
          .set(updateData)
          .where(eq(ocpiPartners.id, id))
          .returning();
        // A suspended or disconnected partner never registers itself back with
        // a registration token shared before: the open ones retire, and a new
        // one comes from the registration token route. A disconnected partner
        // comes back through a new registration only, so its credentials
        // tokens retire too, as with DELETE.
        if (row != null && (body.status === 'suspended' || body.status === 'disconnected')) {
          await tx
            .update(ocpiCredentialsTokens)
            .set({ isActive: false })
            .where(
              and(
                eq(ocpiCredentialsTokens.partnerId, id),
                eq(ocpiCredentialsTokens.isActive, true),
                body.status === 'suspended'
                  ? eq(ocpiCredentialsTokens.kind, 'registration')
                  : undefined,
              ),
            );
        }
        return row == null ? null : { locked, row };
      });

      const updated = written?.row;
      if (written != null && updated != null) {
        const actor = getAuditActor(request);
        await writeAudit(
          { table: ocpiPartnerAuditLog, idColumn: 'ocpi_partner_id' },
          {
            entityId: updated.id,
            entityIdSnapshot: updated.id,
            action: 'updated',
            ...actor,
            before: withoutInternals(written.locked),
            after: withoutInternals(updated),
          },
          db,
          request.log,
        );
      }

      return updated != null ? publicPartner(updated) : null;
    },
  );

  // DELETE /ocpi/partners/:id - disconnect partner
  app.delete(
    '/ocpi/partners/:id',
    {
      onRequest: [authorize('roaming:write')],
      schema: {
        tags: ['OCPI'],
        summary: 'Disconnect OCPI partner',
        operationId: 'deleteOcpiPartner',
        security: [{ bearerAuth: [] }],
        params: zodSchema(partnerParams),
        response: {
          200: successResponse,
          404: errorWith('Partner not found', [ERROR_CODES.PARTNER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, PARTNER_SCOPE_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof partnerParams>;

      const [existing] = await db
        .select({ id: ocpiPartners.id })
        .from(ocpiPartners)
        .where(eq(ocpiPartners.id, id))
        .limit(1);

      if (existing == null) {
        await reply.status(404).send({ error: 'Partner not found', code: 'PARTNER_NOT_FOUND' });
        return;
      }

      // One transaction, as in PATCH: a running registration sees both.
      await db.transaction(async (tx) => {
        await tx
          .update(ocpiPartners)
          .set({ status: 'disconnected', ...endsRunningRegistration(), updatedAt: new Date() })
          .where(eq(ocpiPartners.id, id));
        // Deactivate all tokens
        await tx
          .update(ocpiCredentialsTokens)
          .set({ isActive: false })
          .where(
            and(eq(ocpiCredentialsTokens.partnerId, id), eq(ocpiCredentialsTokens.isActive, true)),
          );
      });

      const actor = getAuditActor(request);
      await writeAudit(
        { table: ocpiPartnerAuditLog, idColumn: 'ocpi_partner_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'disconnected',
          ...actor,
        },
        db,
        request.log,
      );

      return { success: true };
    },
  );

  // POST /ocpi/partners/:id/register - initiate outbound registration
  app.post(
    '/ocpi/partners/:id/register',
    {
      onRequest: [authorize('roaming:write')],
      schema: {
        tags: ['OCPI'],
        summary: 'Initiate outbound OCPI registration',
        description:
          'Publishes an ocpi_register event so the OCPI server kicks off the credentials handshake against the partner versionUrl. Registration is asynchronous; the partner status updates as the OCPI server progresses through versions, endpoints, and credentials POST, and its result is a sync log entry of the partner (module credentials, action register). Returns 400 if the partner has no versionUrl or no stored registration token (PATCH partnerRegistrationToken).',
        operationId: 'registerOcpiPartner',
        security: [{ bearerAuth: [] }],
        params: zodSchema(partnerParams),
        response: {
          200: successResponse,
          400: errorWith('Missing version url or partner registration token', [
            ERROR_CODES.MISSING_VERSION_URL,
            ERROR_CODES.PARTNER_REGISTRATION_TOKEN_REQUIRED,
          ]),
          404: errorWith('Partner not found', [ERROR_CODES.PARTNER_NOT_FOUND]),
          409: errorWith('Partner already connected or suspended', [
            ERROR_CODES.PARTNER_ALREADY_CONNECTED,
            ERROR_CODES.PARTNER_SUSPENDED,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, PARTNER_SCOPE_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof partnerParams>;

      const [partner] = await db
        .select()
        .from(ocpiPartners)
        .where(eq(ocpiPartners.id, id))
        .limit(1);

      if (partner == null) {
        await reply.status(404).send({ error: 'Partner not found', code: 'PARTNER_NOT_FOUND' });
        return;
      }

      const refusal = registrationRefusal(partner, null);
      if (refusal === 'suspended') {
        await reply.status(409).send({
          error: 'A suspended partner cannot register',
          code: 'PARTNER_SUSPENDED',
        });
        return;
      }
      if (refusal != null) {
        await reply.status(409).send({
          error: 'Partner is already connected',
          code: 'PARTNER_ALREADY_CONNECTED',
        });
        return;
      }

      if (partner.versionUrl == null || partner.versionUrl === '') {
        await reply.status(400).send({
          error: 'Partner version URL is required for registration',
          code: 'MISSING_VERSION_URL',
        });
        return;
      }

      if (partner.partnerRegistrationTokenEnc == null) {
        await reply.status(400).send({
          error: 'The registration token of the partner is not stored',
          code: 'PARTNER_REGISTRATION_TOKEN_REQUIRED',
        });
        return;
      }

      // Registration is done via the OCPI server, notify via pub/sub
      const pubsub = getPubSub();
      await pubsub.publish(
        'ocpi_register',
        JSON.stringify({ partnerId: id, versionUrl: partner.versionUrl, requestId: randomUUID() }),
      );

      // The request only: the OCPI server writes `registered` when the
      // handshake completes.
      const actor = getAuditActor(request);
      await writeAudit(
        { table: ocpiPartnerAuditLog, idColumn: 'ocpi_partner_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'updated',
          ...actor,
          notes: 'Outbound registration requested',
        },
        db,
        request.log,
      );

      return { success: true };
    },
  );

  // POST /ocpi/partners/:id/registration-token - a new registration token
  app.post(
    '/ocpi/partners/:id/registration-token',
    {
      onRequest: [authorize('roaming:write')],
      schema: {
        tags: ['OCPI'],
        summary: 'Issue a new OCPI registration token',
        description:
          'Retires the open registration tokens of a partner that is not connected and returns a new one, shown once. The partner registers with it (POST credentials); it is accepted on versions, version details and credentials only, for the partner country code and party id. 409 PARTNER_ALREADY_CONNECTED for a connected partner.',
        operationId: 'issueOcpiPartnerRegistrationToken',
        security: [{ bearerAuth: [] }],
        params: zodSchema(partnerParams),
        response: {
          201: itemResponse(registrationTokenResponse),
          404: errorWith('Partner not found', [ERROR_CODES.PARTNER_NOT_FOUND]),
          409: errorWith('Partner already connected', [ERROR_CODES.PARTNER_ALREADY_CONNECTED]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, PARTNER_SCOPE_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof partnerParams>;

      const result = await db.transaction(async (tx) => {
        const [partner] = await tx
          .select({ id: ocpiPartners.id, status: ocpiPartners.status })
          .from(ocpiPartners)
          .where(eq(ocpiPartners.id, id))
          .for('update');
        if (partner == null) return 'not_found' as const;
        if (partner.status === 'connected') return 'connected' as const;
        return { token: await issueOcpiRegistrationToken(id, tx) };
      });

      if (result === 'not_found') {
        await reply.status(404).send({ error: 'Partner not found', code: 'PARTNER_NOT_FOUND' });
        return;
      }
      if (result === 'connected') {
        await reply.status(409).send({
          error: 'Partner is already connected',
          code: 'PARTNER_ALREADY_CONNECTED',
        });
        return;
      }

      const actor = getAuditActor(request);
      await writeAudit(
        { table: ocpiPartnerAuditLog, idColumn: 'ocpi_partner_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'updated',
          ...actor,
          notes: 'Registration token issued',
        },
        db,
        request.log,
      );

      await reply.status(201).send({ registrationToken: result.token });
    },
  );

  // POST /ocpi/partners/:id/sync/:module - trigger manual sync
  app.post(
    '/ocpi/partners/:id/sync/:module',
    {
      onRequest: [authorize('roaming:write')],
      schema: {
        tags: ['OCPI'],
        summary: 'Trigger manual OCPI module sync',
        description:
          'Publishes an ocpi_sync event so the OCPI server pulls the requested module (locations, tariffs, or cdrs) from the partner sender endpoint. Locations and tariffs are upserted into ocpi_external_locations and ocpi_external_tariffs; CDRs not stored yet are inserted into ocpi_cdrs. Any other module returns 400 VALIDATION_ERROR. Returns immediately; track sync progress via the sync log endpoint.',
        operationId: 'syncOcpiPartnerModule',
        security: [{ bearerAuth: [] }],
        params: zodSchema(syncParams),
        response: {
          200: successResponse,
          400: errorWith('Partner not connected', [ERROR_CODES.PARTNER_NOT_CONNECTED]),
          404: errorWith('Partner not found', [ERROR_CODES.PARTNER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, PARTNER_SCOPE_NOT_FOUND))) return;
      const { id, module } = request.params as z.infer<typeof syncParams>;

      const [partner] = await db
        .select({ id: ocpiPartners.id, status: ocpiPartners.status })
        .from(ocpiPartners)
        .where(eq(ocpiPartners.id, id))
        .limit(1);

      if (partner == null) {
        await reply.status(404).send({ error: 'Partner not found', code: 'PARTNER_NOT_FOUND' });
        return;
      }

      if (partner.status !== 'connected') {
        await reply.status(400).send({
          error: 'Partner must be connected to sync',
          code: 'PARTNER_NOT_CONNECTED',
        });
        return;
      }

      const pubsub = getPubSub();
      await pubsub.publish('ocpi_sync', JSON.stringify({ partnerId: id, module }));

      const actor = getAuditActor(request);
      await writeAudit(
        { table: ocpiPartnerAuditLog, idColumn: 'ocpi_partner_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'sync_triggered',
          ...actor,
          notes: `Module: ${module}`,
        },
        db,
        request.log,
      );

      return { success: true };
    },
  );

  // GET /ocpi/sync-log - sync history
  app.get(
    '/ocpi/sync-log',
    {
      onRequest: [authorize('roaming:read')],
      schema: {
        tags: ['OCPI'],
        summary: 'List OCPI sync log entries',
        operationId: 'listOcpiSyncLog',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(syncLogQuery),
        response: {
          200: paginatedResponse(syncLogItem),
          404: errorWith('Partner not found', [ERROR_CODES.PARTNER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, PARTNER_SCOPE_NOT_FOUND))) return;
      const query = request.query as z.infer<typeof syncLogQuery>;
      const { page, limit, partnerId } = query;
      const offset = (page - 1) * limit;

      const conditions = [];
      if (partnerId != null) {
        conditions.push(eq(ocpiSyncLog.partnerId, partnerId));
      }

      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const [data, countRows] = await Promise.all([
        db
          .select({
            id: ocpiSyncLog.id,
            partnerId: ocpiSyncLog.partnerId,
            module: ocpiSyncLog.module,
            direction: ocpiSyncLog.direction,
            action: ocpiSyncLog.action,
            status: ocpiSyncLog.status,
            objectsCount: ocpiSyncLog.objectsCount,
            errorMessage: ocpiSyncLog.errorMessage,
            createdAt: ocpiSyncLog.createdAt,
          })
          .from(ocpiSyncLog)
          .where(where)
          .orderBy(...ocpiSyncLogListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(ocpiSyncLog)
          .where(where),
      ]);

      return { data, total: countRows[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );
}
