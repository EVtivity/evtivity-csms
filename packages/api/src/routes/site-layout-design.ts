// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import {
  db,
  writeAudit,
  siteAuditLog,
  sites,
  users,
  pgErrorCode,
  PG_FOREIGN_KEY_VIOLATION,
  confirmSiteLayoutFloorPlan,
  countSiteLayoutFloorPlans,
  readSiteLayoutDesign,
  readSiteLayoutFloorPlan,
  saveSiteLayoutDesign,
  setSiteType,
  SiteLayoutDesignInvalidError,
  SiteLayoutDesignStaleError,
  SiteLayoutFloorPlanCapError,
  SITE_LAYOUT_DESIGN_MAX_REVISION,
  SITE_LAYOUT_FLOOR_PLAN_CAP,
  withoutPowerEquipment,
} from '@evtivity/database';
import type { SiteLayoutFloorPlanRow, SiteTypeChange } from '@evtivity/database';
import {
  designToStored,
  isDesignerSiteType,
  readDesign,
  storedTypeOf,
} from '@evtivity/lib/site-layout-design';
import { getAuditActor } from '../lib/audit-actor.js';
import { WorkGateTimeoutError } from '../lib/work-gate.js';
import { zodSchema } from '../lib/zod-schema.js';
import { itemResponse, errorWith, badRequestWith } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { announceSiteChanged } from '../lib/site-events.js';
import { siteInScope } from '../lib/site-scope.js';
import { visibleUserIds } from '../lib/user-management-scope.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { uploadTargetResponseFields } from '../lib/upload-target.js';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import type { JwtPayload } from '../plugins/auth.js';
import { getObjectStorage } from '../services/storage.service.js';
import type { ObjectStorage } from '../services/storage.service.js';
import {
  deleteSiteFloorPlanObjects,
  finalizeSiteFloorPlan,
  parseSiteFloorPlanQuarantineKey,
  requestSiteFloorPlanUpload,
  siteFloorPlanCleanKey,
  siteFloorPlanDownloadOptions,
  SITE_FLOOR_PLAN_MAX_BYTES,
  SITE_FLOOR_PLAN_MIME_TYPES,
} from '../services/site-floor-plan-upload.js';

const siteParams = z.object({
  id: ID_PARAMS.siteId.describe('Site ID'),
});

const planParams = z.object({
  id: ID_PARAMS.siteId.describe('Site ID'),
  planId: z.string().min(1).max(64).describe('Floor plan ID (sfp_ and 12 letters or digits)'),
});

const designDocument = z
  .record(z.string(), z.unknown())
  .describe(
    'The site layout design: { v: 1, siteType?, floors, stationStyles?, controllerStyles?, settings? }. Each floor holds its elements, equipment, EVSE spaces and optional floor plan picture (plan.imageKey is a floor plan ID of this site). settings holds the layout values the design sets itself (spotsPerRow, rows, facingDeg, chargerPlacement, chargers, mounting, chargersLeft, chargersRight, busBays, truckLanes; the ranges of the site layout settings); a field it leaves out follows the site layout settings.',
  );

const saveBody = z.object({
  revision: z
    .number()
    .int()
    .min(0)
    .max(SITE_LAYOUT_DESIGN_MAX_REVISION)
    .describe('The revision the design was loaded at (0 when the site has none yet)'),
  document: designDocument,
});

const designResponse = z
  .object({
    revision: z.number().int().describe('Revision of the stored design; 0 when there is none'),
    document: designDocument.nullable().describe('The stored design; null when there is none'),
    updatedAt: z.string().nullable().describe('When the design was last saved'),
    updatedBy: z
      .object({
        id: z.string().describe('User ID'),
        name: z.string().nullable().describe('Full name of the user, null when unknown'),
      })
      .loose()
      .nullable()
      .describe('Who saved the design last, null when you may not see that user'),
  })
  .loose();

const savedResponse = z
  .object({
    revision: z.number().int().describe('Revision of the stored design after the save'),
    updatedAt: z.string().describe('When the design was saved'),
  })
  .loose();

const uploadUrlBody = z.object({
  fileName: z.string().min(1).max(255),
  contentType: z
    .enum(SITE_FLOOR_PLAN_MIME_TYPES)
    .describe('MIME type of the file (image/png, image/jpeg, image/webp)'),
  fileSize: z
    .number()
    .int()
    .min(1)
    .max(SITE_FLOOR_PLAN_MAX_BYTES)
    .describe('File size in bytes, max 25 MB. The upload may not be larger.'),
});

const uploadUrlResponse = z
  .object({
    ...uploadTargetResponseFields,
    s3Key: z.string().describe('Quarantine key of the upload, sent back at confirm'),
    s3Bucket: z.string().describe('S3 bucket the file is uploaded to'),
  })
  .loose();

const confirmBody = z.object({
  fileName: z.string().min(1).max(255),
  // The size and type the upload URL was issued for: an object that is
  // larger, of another stored type, or whose bytes are another type is refused.
  fileSize: z.number().int().min(1).max(SITE_FLOOR_PLAN_MAX_BYTES),
  contentType: z.enum(SITE_FLOOR_PLAN_MIME_TYPES),
  s3Key: z.string().min(1).max(1024),
  s3Bucket: z.string().min(1).max(255),
});

const floorPlanItem = z
  .object({
    id: z.string().describe('Floor plan ID, used as plan.imageKey in the design'),
    siteId: z.string().describe('Site ID'),
    fileName: z.string().describe('File name'),
    fileSize: z.number().int().describe('Stored size in bytes'),
    contentType: z.string().describe('Stored MIME type'),
    uploadedBy: z
      .string()
      .nullable()
      .describe('User ID of the uploader, null when you may not see that user'),
    createdAt: z.string().describe('When the floor plan was uploaded'),
  })
  .loose();

/** Whether the caller may reach the site and it exists. */
async function siteReachable(userId: string, siteId: string): Promise<boolean> {
  const siteIds = await getUserSiteIds(userId);
  if (!siteInScope(siteIds, siteId)) return false;
  const [site] = await db.select({ id: sites.id }).from(sites).where(eq(sites.id, siteId));
  return site != null;
}

/** The user when the caller may see it (its own sites), else null. */
async function visibleUser(id: string | null, viewerId: string): Promise<string | null> {
  if (id == null) return null;
  const visible = await visibleUserIds([id], viewerId, await getUserSiteIds(viewerId));
  return visible == null || visible.has(id) ? id : null;
}

async function floorPlanView(
  row: SiteLayoutFloorPlanRow,
  viewerId: string,
): Promise<z.infer<typeof floorPlanItem>> {
  return {
    id: row.id,
    siteId: row.siteId,
    fileName: row.fileName,
    fileSize: row.fileSize,
    contentType: row.contentType,
    uploadedBy: await visibleUser(row.uploadedBy, viewerId),
    createdAt: row.createdAt.toISOString(),
  };
}

async function userRef(
  id: string,
  viewerId: string,
): Promise<{ id: string; name: string | null } | null> {
  if ((await visibleUser(id, viewerId)) == null) return null;
  const [user] = await db
    .select({ firstName: users.firstName, lastName: users.lastName })
    .from(users)
    .where(eq(users.id, id));
  const name = [user?.firstName, user?.lastName]
    .filter((p): p is string => p != null && p.trim() !== '')
    .join(' ');
  return { id, name: name === '' ? null : name };
}

const floorPlanCapBody = {
  error: `A site keeps at most ${String(SITE_LAYOUT_FLOOR_PLAN_CAP)} floor plan pictures. Remove a floor plan from the layout and save it, then try again.`,
  code: 'VALIDATION_ERROR',
  field: 'floorPlans',
  details: { cap: SITE_LAYOUT_FLOOR_PLAN_CAP },
} as const;

const floorPlanCapFields = {
  field: z.string().describe('floorPlans when the site holds its most floor plan pictures'),
  details: z
    .object({ cap: z.number().int().describe('The most floor plan pictures a site keeps') })
    .loose(),
};

/** Deletes a stored picture whose row was never written (logged, the object stays on failure). */
async function removeStoredPlan(
  storage: ObjectStorage,
  key: string,
  log: FastifyBaseLogger,
): Promise<void> {
  try {
    await storage.deleteObject(storage.bucket, key);
  } catch (err) {
    log.warn({ err, key }, 'floor plan object delete failed; the object stays');
  }
}

export function siteLayoutDesignRoutes(app: FastifyInstance): void {
  app.get(
    '/sites/:id/layout-design',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Get the layout design of a site',
        description:
          'Returns the stored layout design with its revision, upgraded to the current element versions. Elements this release cannot read (written by a newer release) are returned as stored. A site without a design answers revision 0 and document null. Transformers, batteries, solar canopies and panels are left out without loadManagement:read; a save by such a user keeps them.',
        operationId: 'getSiteLayoutDesign',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        response: {
          200: itemResponse(designResponse),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await siteReachable(userId, id))) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const row = await readSiteLayoutDesign(db, id);
      if (row == null) {
        return { revision: 0, document: null, updatedAt: null, updatedBy: null };
      }
      const read = readDesign(row.document);
      if (!read.ok) {
        request.log.warn(
          { siteId: id, revision: row.revision, reason: read.reason },
          'stored site layout design is unreadable; returning it as stored',
        );
      }
      const readsEquipment = await requestHasPermission(request, 'loadManagement:read');
      // What cannot be read cannot be cut: only its version, which says that much.
      const { v } = (row.document ?? {}) as { v?: unknown };
      let document: unknown = readsEquipment ? row.document : { v };
      if (read.ok) {
        const design = designToStored(read.design, read.skipped);
        document = readsEquipment ? design : withoutPowerEquipment(design);
      }
      return {
        revision: row.revision,
        document,
        updatedAt: row.updatedAt.toISOString(),
        updatedBy: await userRef(row.updatedBy, userId),
      };
    },
  );

  app.put(
    '/sites/:id/layout-design',
    {
      onRequest: [authorize('sites:write')],
      bodyLimit: 8 * 1024 * 1024,
      schema: {
        tags: ['Sites'],
        summary: 'Save the layout design of a site',
        description:
          'Stores the whole design when the stored revision still equals the sent one (0 for a site without a design) and answers the new revision. Every element must be valid at its current version, except elements of a newer release already stored. Each floor plan picture must be a floor plan of this site, and each picked charger style must fit its station (styles of stations that left the site are dropped). The site takes the site type of the design (a custom site for the eight types only a design has). A save that another save overtook answers 409 SITE_LAYOUT_DESIGN_STALE with the current revision; the same save sent again by the same user after it landed answers 200.',
        operationId: 'saveSiteLayoutDesign',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        body: zodSchema(saveBody),
        response: {
          200: itemResponse(savedResponse),
          400: badRequestWith('The design cannot be stored', [ERROR_CODES.VALIDATION_ERROR], {
            field: z.string().describe('The part of the design that was refused'),
            details: z
              .record(z.string(), z.unknown())
              .describe('Why the part was refused, with the station or picture it names'),
          }),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
          409: errorWith(
            'Another save came first, or the stored design is one this release cannot read',
            [ERROR_CODES.SITE_LAYOUT_DESIGN_STALE],
            {
              details: z
                .object({
                  revision: z.number().int().describe('The stored revision'),
                  unreadable: z
                    .boolean()
                    .optional()
                    .describe(
                      'True when the stored design was saved by a newer release: it opens view only and is never overwritten',
                    ),
                })
                .loose(),
            },
          ),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const body = request.body as z.infer<typeof saveBody>;
      if (!(await siteReachable(userId, id))) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const equipmentHidden = !(await requestHasPermission(request, 'loadManagement:read'));
      let saved;
      let typeChange: SiteTypeChange | null = null;
      try {
        saved = await db.transaction(async (tx) => {
          const stored = await saveSiteLayoutDesign(tx, {
            siteId: id,
            revision: body.revision,
            document: body.document,
            userId,
            equipmentHidden,
          });
          // The design sets the site type: the site keeps the
          // same one, for what reads it (depot systems, the solar carport row, exports).
          if (!stored.retried && isDesignerSiteType(stored.siteType)) {
            typeChange = await setSiteType(tx, id, storedTypeOf(stored.siteType));
          }
          return stored;
        });
      } catch (err) {
        if (err instanceof SiteLayoutDesignStaleError) {
          await reply.status(409).send(
            err.unreadable
              ? {
                  error:
                    'This site layout was saved by a newer version of EVtivity. It opens view only until this server runs that version.',
                  code: 'SITE_LAYOUT_DESIGN_STALE',
                  details: { revision: err.currentRevision, unreadable: true },
                }
              : {
                  error:
                    'Another user saved this site layout after you opened it. Reload the layout, then make your changes again.',
                  code: 'SITE_LAYOUT_DESIGN_STALE',
                  details: { revision: err.currentRevision },
                },
          );
          return;
        }
        if (err instanceof SiteLayoutDesignInvalidError) {
          await reply.status(400).send({
            error: err.message,
            code: 'VALIDATION_ERROR',
            field: err.field,
            details: { reason: err.detail, ...err.details },
          });
          return;
        }
        // The site was deleted between the check and the insert.
        if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION) {
          await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
          return;
        }
        throw err;
      }
      const change = typeChange as SiteTypeChange | null;
      // The floor plan rows the save dropped are gone: their pictures go after the commit.
      await deleteSiteFloorPlanObjects(saved.removedFloorPlans, request.log);
      if (!saved.retried) {
        await writeAudit(
          { table: siteAuditLog, idColumn: 'site_id' },
          {
            entityId: id,
            entityIdSnapshot: id,
            action: 'updated',
            ...getAuditActor(request),
            before:
              saved.before == null && change?.typeChanged !== true
                ? null
                : {
                    ...(saved.before != null ? { layoutDesign: saved.before } : {}),
                    ...(change?.typeChanged === true ? { siteType: change.before.siteType } : {}),
                  },
            after: {
              layoutDesign: { revision: saved.revision, ...saved.counts },
              ...(change?.typeChanged === true ? { siteType: change.after.siteType } : {}),
            },
            ...(change?.typeChanged === true ? { notes: 'site type changed' } : {}),
          },
          db,
          request.log,
        );
      }
      if (change?.changed === true) announceSiteChanged(id);
      return { revision: saved.revision, updatedAt: saved.updatedAt.toISOString() };
    },
  );

  app.post(
    '/sites/:id/layout-design/floor-plans/upload-url',
    {
      onRequest: [authorize('sites:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Get a presigned upload URL for a site floor plan picture',
        description:
          'Generates a 5-minute presigned upload (a form POST, or on Cloudflare R2 a PUT of exactly fileSize bytes) for a floor plan picture into quarantine: storage enforces the key, the type and at most the declared size (max 25 MB). PNG, JPEG or WebP only. Call the confirm endpoint after the upload succeeds. Returns 400 VALIDATION_ERROR (field floorPlans) when the site holds 20 floor plan pictures, and 400 if S3 is not configured. A floor plan no saved design names is deleted by the first save a day after its upload.',
        operationId: 'getSiteFloorPlanUploadUrl',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        body: zodSchema(uploadUrlBody),
        response: {
          200: itemResponse(uploadUrlResponse),
          400: badRequestWith(
            'S3 not configured, or the site holds its most floor plan pictures',
            [ERROR_CODES.STORAGE_NOT_CONFIGURED],
            floorPlanCapFields,
          ),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const body = request.body as z.infer<typeof uploadUrlBody>;
      if (!(await siteReachable(userId, id))) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      if ((await countSiteLayoutFloorPlans(db, id)) >= SITE_LAYOUT_FLOOR_PLAN_CAP) {
        await reply.status(400).send(floorPlanCapBody);
        return;
      }
      const storage = await getObjectStorage();
      if (storage == null) {
        await reply
          .status(400)
          .send({ error: 'S3 not configured', code: 'STORAGE_NOT_CONFIGURED' });
        return;
      }
      return requestSiteFloorPlanUpload(storage, id, body);
    },
  );

  app.post(
    '/sites/:id/layout-design/floor-plans',
    {
      onRequest: [authorize('sites:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Confirm an uploaded site floor plan picture',
        description:
          'Reads the quarantined upload, checks its bytes against the declared type and size, re-encodes the picture (metadata dropped, long edge at most 4096 px, JPEG or PNG), stores it under sites/{siteId}/floor-plans/ and records it. The returned id is the plan.imageKey a design names. A retry of the same key, also one sent while the first is still running, returns the stored row. At most two pictures are processed at once; one that waits 30 seconds answers 503 FLOOR_PLAN_BUSY and can be confirmed again with the same key. A new picture on a site that holds 20 answers 400 VALIDATION_ERROR (field floorPlans).',
        operationId: 'confirmSiteFloorPlanUpload',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        body: zodSchema(confirmBody),
        response: {
          201: itemResponse(floorPlanItem),
          400: badRequestWith(
            'Validation error, refused upload, the site holds its most floor plan pictures, or S3 not configured',
            [
              ERROR_CODES.AI_ATTACHMENT_REJECTED,
              ERROR_CODES.AI_ATTACHMENT_TOO_LARGE,
              ERROR_CODES.STORAGE_NOT_CONFIGURED,
            ],
            floorPlanCapFields,
          ),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
          503: errorWith(
            'Other floor plans are being processed; the upload stays, send the request again',
            [ERROR_CODES.FLOOR_PLAN_BUSY],
          ),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      const body = request.body as z.infer<typeof confirmBody>;
      if (!(await siteReachable(userId, id))) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const storage = await getObjectStorage();
      if (storage == null) {
        await reply
          .status(400)
          .send({ error: 'S3 not configured', code: 'STORAGE_NOT_CONFIGURED' });
        return;
      }
      // Only an object the upload-url route issued for this site, in the
      // configured bucket: another key would let this site reach it.
      const quarantine = parseSiteFloorPlanQuarantineKey(id, body.s3Key);
      if (quarantine == null || body.s3Bucket !== storage.bucket) {
        await reply.status(400).send({
          error: 'The floor plan key or bucket does not belong to this site',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      // A retry, also one sent while the first still runs, answers the row the
      // first stored.
      const cleanKey = siteFloorPlanCleanKey(id, quarantine.fileId, quarantine.fileName);
      const progress = { stored: false };
      let confirmed;
      try {
        confirmed = await confirmSiteLayoutFloorPlan(
          db,
          { siteId: id, s3Key: cleanKey },
          async () => {
            const picture = await finalizeSiteFloorPlan(
              storage,
              { s3Key: body.s3Key, ...quarantine },
              id,
              body,
              request.log,
            );
            progress.stored = true;
            return { ...picture, s3Bucket: storage.bucket, uploadedBy: userId };
          },
        );
      } catch (err) {
        if (err instanceof SiteLayoutFloorPlanCapError) {
          // Another picture took the last place while this one was processed.
          if (progress.stored) await removeStoredPlan(storage, cleanKey, request.log);
          await reply.status(400).send(floorPlanCapBody);
          return;
        }
        if (err instanceof WorkGateTimeoutError) {
          await reply.status(503).send({
            error: 'Other floor plans are being processed. Try again in a minute',
            code: 'FLOOR_PLAN_BUSY',
          });
          return;
        }
        if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION) {
          if (progress.stored) await removeStoredPlan(storage, cleanKey, request.log);
          await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
          return;
        }
        throw err;
      }
      await removeStoredPlan(storage, body.s3Key, request.log);
      const plan = confirmed.row;
      if (!confirmed.created) {
        await reply.status(201).send(await floorPlanView(plan, userId));
        return;
      }

      await writeAudit(
        { table: siteAuditLog, idColumn: 'site_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'updated',
          ...getAuditActor(request),
          after: {
            layoutFloorPlan: { id: plan.id, fileName: plan.fileName, fileSize: plan.fileSize },
          },
        },
        db,
        request.log,
      );
      await reply.status(201).send(await floorPlanView(plan, userId));
    },
  );

  app.get(
    '/sites/:id/layout-design/floor-plans/:planId/download-url',
    {
      onRequest: [authorize('sites:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Get a presigned download URL for a site floor plan picture',
        description:
          'Returns a 1-hour presigned GET URL for a floor plan picture of this site, served inline as its stored PNG, JPEG or WebP type. An id that is not a floor plan id answers 404 IMAGE_NOT_FOUND.',
        operationId: 'getSiteFloorPlanDownloadUrl',
        security: [{ bearerAuth: [] }],
        params: zodSchema(planParams),
        response: {
          200: itemResponse(
            z
              .object({
                downloadUrl: z.string().describe('Presigned GET URL of the picture'),
              })
              .loose(),
          ),
          400: errorWith('S3 not configured', [ERROR_CODES.STORAGE_NOT_CONFIGURED]),
          404: errorWith('Site or floor plan not found', [
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.IMAGE_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id, planId } = request.params as z.infer<typeof planParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await siteReachable(userId, id))) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const plan = await readSiteLayoutFloorPlan(db, id, planId);
      if (plan == null) {
        await reply.status(404).send({ error: 'Image not found', code: 'IMAGE_NOT_FOUND' });
        return;
      }
      const storage = await getObjectStorage();
      if (storage == null) {
        await reply
          .status(400)
          .send({ error: 'S3 not configured', code: 'STORAGE_NOT_CONFIGURED' });
        return;
      }
      const downloadUrl = await storage.getDownloadUrl(
        plan.s3Bucket,
        plan.s3Key,
        siteFloorPlanDownloadOptions(plan),
      );
      return { downloadUrl };
    },
  );
}
