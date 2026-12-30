// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq, and, asc, desc } from 'drizzle-orm';
import {
  db,
  writeAudit,
  stationImageAuditLog,
  pgErrorCode,
  PG_FOREIGN_KEY_VIOLATION,
} from '@evtivity/database';
import { stationImages } from '@evtivity/database';
import { hideInvisibleUsers } from '../lib/user-management-scope.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { mergeEdits } from '@evtivity/lib/merge-edits';
import { zodSchema } from '../lib/zod-schema.js';
import {
  successResponse,
  itemResponse,
  arrayResponse,
  errorWith,
} from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { checkStationSiteAccess } from '../lib/site-access.js';
import { authorize } from '../middleware/rbac.js';
import { getObjectStorage } from '../services/storage.service.js';
import type { ObjectStorage } from '../services/storage.service.js';
import {
  finalizeStationImage,
  parseStationImageQuarantineKey,
  requestStationImageUpload,
  stationImageCleanKey,
  stationImageDownloadOptions,
  STATION_IMAGE_MAX_BYTES,
  STATION_IMAGE_MIME_TYPES,
} from '../services/station-image-upload.js';
import { uploadTargetResponseFields } from '../lib/upload-target.js';

const stationIdParams = z.object({
  id: z.string().min(1).describe('Station ID'),
});

const imageIdParams = z.object({
  id: z.string().min(1).describe('Station ID'),
  imageId: z.coerce.number().int().min(1).describe('Image ID'),
});

// Raster images only: an SVG can carry script. Confirm checks the
// bytes and re-encodes them, so the bucket holds images and nothing else.
const uploadUrlBody = z.object({
  fileName: z.string().min(1).max(255),
  contentType: z
    .enum(STATION_IMAGE_MIME_TYPES)
    .describe('MIME type of the file (image/jpeg, image/png, image/gif, image/webp)'),
  fileSize: z
    .number()
    .int()
    .min(1)
    .max(STATION_IMAGE_MAX_BYTES)
    .describe('File size in bytes, max 10 MB. The upload may not be larger.'),
});

const uploadUrlResponse = z
  .object({
    ...uploadTargetResponseFields,
    s3Key: z.string().describe('Quarantine key of the upload, sent back at confirm'),
    s3Bucket: z.string().describe('S3 bucket the file is uploaded to'),
  })
  .loose();

const confirmUploadBody = z.object({
  fileName: z.string().min(1).max(255),
  // The size and type the upload URL was issued for: an object that is
  // larger, of another stored type, or whose bytes are another type is refused.
  fileSize: z.number().int().min(1).max(STATION_IMAGE_MAX_BYTES),
  contentType: z.enum(STATION_IMAGE_MIME_TYPES),
  s3Key: z.string().min(1),
  s3Bucket: z.string().min(1),
  caption: z.string().max(1000).optional(),
  tags: z.array(z.string().max(50)).max(20).optional(),
  isDriverVisible: z.boolean().optional(),
  isMainImage: z.boolean().optional(),
});

const MAX_TAGS = 20;

const updateImageBody = z.object({
  caption: z.string().max(1000).nullish(),
  tags: z.array(z.string().max(50)).max(MAX_TAGS).optional(),
  isDriverVisible: z.boolean().optional(),
  isMainImage: z.boolean().optional(),
  sortOrder: z.number().int().min(0).optional(),
  base: z
    .object({ tags: z.array(z.string()).describe('The tags the caller loaded') })
    .optional()
    .describe(
      'What the caller loaded. With it only the tags added to it or removed from it change, so a tag somebody else added meanwhile stays (at most 20 tags are kept). Left out, `tags` replaces the list',
    ),
});

const reorderBody = z.object({
  imageIds: z.array(z.number().int().min(1)).min(1),
});

const imageItem = z
  .object({
    id: z.number().int().min(1).describe('Image ID'),
    stationId: z.string().describe('Station ID'),
    fileName: z.string().max(255).describe('Original file name'),
    fileSize: z.number().int().min(0).describe('File size in bytes'),
    contentType: z.string().max(100).describe('MIME type of the file'),
    s3Key: z.string().max(1024).describe('S3 object key'),
    s3Bucket: z.string().max(255).describe('S3 bucket name'),
    caption: z.string().max(1000).nullable().describe('Optional caption text'),
    tags: z.array(z.string().max(50)).max(20).describe('Tags for filtering and grouping'),
    isDriverVisible: z.boolean().describe('Whether the image is shown to drivers in the portal'),
    isMainImage: z.boolean().describe('Whether this is the primary image for the station'),
    sortOrder: z.number().int().min(0).describe('Display order within the station image gallery'),
    uploadedBy: z.string().nullable().describe('User ID of the operator who uploaded the image'),
    createdAt: z.string().describe('Timestamp when the image was uploaded'),
    updatedAt: z.string().describe('Timestamp when the image was last updated'),
  })
  .loose();

/** Deletes a clean object whose row was never stored (fail-open: logged, the object stays). */
async function removeStoredImage(
  storage: ObjectStorage,
  key: string,
  log: FastifyBaseLogger,
): Promise<void> {
  try {
    await storage.deleteObject(storage.bucket, key);
  } catch (err) {
    log.warn({ err, key }, 'station image delete after a failed insert failed');
  }
}

export function stationImageRoutes(app: FastifyInstance): void {
  // List all images for a station
  app.get(
    '/stations/:id/images',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List all images for a station',
        operationId: 'listStationImages',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        response: {
          200: arrayResponse(imageItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationIdParams>;
      const { userId } = request.user as { userId: string };
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const images = await db
        .select()
        .from(stationImages)
        .where(eq(stationImages.stationId, id))
        .orderBy(asc(stationImages.sortOrder), asc(stationImages.id));
      return hideInvisibleUsers(request, images, ['uploadedBy']);
    },
  );

  // Get presigned upload URL
  app.post(
    '/stations/:id/images/upload-url',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Get a presigned S3 upload URL for a station image',
        description:
          'Generates a 5-minute presigned upload (a form POST, or on Cloudflare R2 a PUT of exactly fileSize bytes) for uploading a station image into quarantine: storage enforces the key, the type and at most the declared size (max 10 MB). Raster types only (JPEG, PNG, GIF, WebP). Call the confirm endpoint after the upload succeeds. Returns 400 if S3 is not configured.',
        operationId: 'getStationImageUploadUrl',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        body: zodSchema(uploadUrlBody),
        response: {
          200: itemResponse(uploadUrlResponse),
          400: errorWith('S3 not configured', [ERROR_CODES.STORAGE_NOT_CONFIGURED]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationIdParams>;
      const body = request.body as z.infer<typeof uploadUrlBody>;

      const { userId } = request.user as { userId: string };
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const storage = await getObjectStorage();
      if (storage == null) {
        await reply
          .status(400)
          .send({ error: 'S3 not configured', code: 'STORAGE_NOT_CONFIGURED' });
        return;
      }

      return requestStationImageUpload(storage, id, body);
    },
  );

  // Confirm upload
  app.post(
    '/stations/:id/images',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Confirm an uploaded station image',
        description:
          'Reads the quarantined upload, checks its bytes against the declared type and size, re-encodes the image (metadata dropped, JPEG or PNG), stores it under stations/{stationId}/ and inserts a station_images row with the stored size and type. A retry of the same key returns the stored row. Computes the next sortOrder. When isMainImage=true, clears the previous main image on this station so only one main image exists at a time.',
        operationId: 'confirmStationImageUpload',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        body: zodSchema(confirmUploadBody),
        response: {
          201: itemResponse(imageItem),
          400: errorWith('Validation error, refused upload or S3 not configured', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.AI_ATTACHMENT_REJECTED,
            ERROR_CODES.AI_ATTACHMENT_TOO_LARGE,
            ERROR_CODES.STORAGE_NOT_CONFIGURED,
          ]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationIdParams>;
      const body = request.body as z.infer<typeof confirmUploadBody>;
      const userId = (request.user as { userId: string }).userId;

      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      // The object must be one the upload-url route issued for this station:
      // the configured bucket and this station's quarantine key. A body
      // naming another bucket, or another station's object, would let this
      // station's download and delete routes reach it.
      const storage = await getObjectStorage();
      if (storage == null) {
        await reply
          .status(400)
          .send({ error: 'S3 not configured', code: 'STORAGE_NOT_CONFIGURED' });
        return;
      }
      const quarantine = parseStationImageQuarantineKey(id, body.s3Key);
      if (quarantine == null || body.s3Bucket !== storage.bucket) {
        await reply.status(400).send({
          error: 'The image key or bucket does not belong to this station',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      // A retry after a lost reply finds the row the first confirm stored.
      const cleanKey = stationImageCleanKey(id, quarantine.fileId, quarantine.fileName);
      const [existing] = await db
        .select()
        .from(stationImages)
        .where(and(eq(stationImages.stationId, id), eq(stationImages.s3Key, cleanKey)));
      if (existing != null) {
        await reply.status(201).send(existing);
        return;
      }

      const stored = await finalizeStationImage(
        storage,
        { s3Key: body.s3Key, ...quarantine },
        id,
        body,
        request.log,
      );

      // If setting as main, clear existing main image
      if (body.isMainImage === true) {
        await db
          .update(stationImages)
          .set({ isMainImage: false })
          .where(and(eq(stationImages.stationId, id), eq(stationImages.isMainImage, true)));
      }

      // Get next sort order - asc() was returning the MINIMUM existing
      // sort order, so every new image landed on the same low value
      // instead of being appended to the end of the list.
      const [maxSort] = await db
        .select({ maxOrder: stationImages.sortOrder })
        .from(stationImages)
        .where(eq(stationImages.stationId, id))
        .orderBy(desc(stationImages.sortOrder))
        .limit(1);

      let image;
      try {
        [image] = await db
          .insert(stationImages)
          .values({
            stationId: id,
            fileName: stored.fileName,
            fileSize: stored.fileSize,
            contentType: stored.contentType,
            s3Key: stored.s3Key,
            s3Bucket: storage.bucket,
            caption: body.caption ?? null,
            tags: body.tags ?? [],
            isDriverVisible: body.isDriverVisible ?? false,
            isMainImage: body.isMainImage ?? false,
            sortOrder: (maxSort?.maxOrder ?? 0) + 1,
            uploadedBy: userId,
          })
          .returning();
      } catch (err) {
        // checkStationSiteAccess pre-check is non-transactional, so the
        // station can be deleted between that check and this INSERT. Map
        // the FK violation back to the same 404 the pre-check would have
        // produced.
        if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION) {
          await removeStoredImage(storage, stored.s3Key, request.log);
          await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
          return;
        }
        throw err;
      }

      if (image != null) {
        const actor = getAuditActor(request);
        await writeAudit(
          { table: stationImageAuditLog, idColumn: 'station_image_id' },
          {
            entityId: String(image.id),
            entityIdSnapshot: String(image.id),
            action: 'uploaded',
            ...actor,
            after: image,
          },
          db,
          request.log,
        );
      }

      await reply.status(201).send(image);
    },
  );

  // Update image metadata
  app.patch(
    '/stations/:id/images/:imageId',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Update station image metadata',
        operationId: 'updateStationImage',
        security: [{ bearerAuth: [] }],
        params: zodSchema(imageIdParams),
        body: zodSchema(updateImageBody),
        response: {
          200: itemResponse(imageItem),
          404: errorWith('Resource not found', [
            ERROR_CODES.IMAGE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id, imageId } = request.params as z.infer<typeof imageIdParams>;
      const body = request.body as z.infer<typeof updateImageBody>;

      const { userId } = request.user as { userId: string };
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const updates: Record<string, unknown> = {};
      if (body.caption !== undefined) updates['caption'] = body.caption ?? null;
      if (body.tags !== undefined) updates['tags'] = body.tags;
      if (body.isDriverVisible !== undefined) updates['isDriverVisible'] = body.isDriverVisible;
      if (body.isMainImage !== undefined) updates['isMainImage'] = body.isMainImage;
      if (body.sortOrder !== undefined) updates['sortOrder'] = body.sortOrder;

      if (Object.keys(updates).length === 0) {
        const [existing] = await db
          .select()
          .from(stationImages)
          .where(and(eq(stationImages.id, imageId), eq(stationImages.stationId, id)));
        if (existing == null) {
          await reply.status(404).send({ error: 'Image not found', code: 'IMAGE_NOT_FOUND' });
          return;
        }
        return existing;
      }

      const image = and(eq(stationImages.id, imageId), eq(stationImages.stationId, id));
      const { before, updated } = await db.transaction(async (tx) => {
        const [stored] = await tx.select().from(stationImages).where(image).for('update');
        if (stored == null) return { before: null, updated: null };
        if (body.tags !== undefined && body.base != null) {
          updates['tags'] = mergeEdits(body.tags, body.base.tags, stored.tags).slice(0, MAX_TAGS);
        }
        // The new main image takes the place of the old one, once it is known to exist.
        if (body.isMainImage === true) {
          await tx
            .update(stationImages)
            .set({ isMainImage: false })
            .where(and(eq(stationImages.stationId, id), eq(stationImages.isMainImage, true)));
        }
        const [row] = await tx.update(stationImages).set(updates).where(image).returning();
        return { before: stored, updated: row ?? null };
      });

      if (updated == null) {
        await reply.status(404).send({ error: 'Image not found', code: 'IMAGE_NOT_FOUND' });
        return;
      }

      const actor = getAuditActor(request);
      await writeAudit(
        { table: stationImageAuditLog, idColumn: 'station_image_id' },
        {
          entityId: String(updated.id),
          entityIdSnapshot: String(updated.id),
          action: 'updated',
          ...actor,
          before,
          after: updated,
        },
        db,
        request.log,
      );

      return (await hideInvisibleUsers(request, [updated], ['uploadedBy']))[0];
    },
  );

  // Delete image
  app.delete(
    '/stations/:id/images/:imageId',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Delete a station image',
        operationId: 'deleteStationImage',
        security: [{ bearerAuth: [] }],
        params: zodSchema(imageIdParams),
        response: {
          200: successResponse,
          404: errorWith('Resource not found', [
            ERROR_CODES.IMAGE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id, imageId } = request.params as z.infer<typeof imageIdParams>;

      const { userId } = request.user as { userId: string };
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const [image] = await db
        .select()
        .from(stationImages)
        .where(and(eq(stationImages.id, imageId), eq(stationImages.stationId, id)));

      if (image == null) {
        await reply.status(404).send({ error: 'Image not found', code: 'IMAGE_NOT_FOUND' });
        return;
      }

      // Delete from S3
      const storage = await getObjectStorage();
      if (storage != null) {
        await storage.deleteObject(image.s3Bucket, image.s3Key);
      }

      await db.delete(stationImages).where(eq(stationImages.id, imageId));

      const actor = getAuditActor(request);
      await writeAudit(
        { table: stationImageAuditLog, idColumn: 'station_image_id' },
        {
          entityId: null,
          entityIdSnapshot: String(image.id),
          action: 'deleted',
          ...actor,
          before: image,
        },
        db,
        request.log,
      );

      return { success: true as const };
    },
  );

  // Download URL
  app.get(
    '/stations/:id/images/:imageId/download-url',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'Get a presigned download URL for a station image',
        operationId: 'getStationImageDownloadUrl',
        security: [{ bearerAuth: [] }],
        params: zodSchema(imageIdParams),
        response: {
          200: itemResponse(
            z
              .object({
                downloadUrl: z.string().describe('Presigned S3 GET URL for downloading the image'),
              })
              .loose(),
          ),
          400: errorWith('S3 not configured', [ERROR_CODES.STORAGE_NOT_CONFIGURED]),
          404: errorWith('Resource not found', [
            ERROR_CODES.IMAGE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id, imageId } = request.params as z.infer<typeof imageIdParams>;

      const { userId } = request.user as { userId: string };
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const [image] = await db
        .select()
        .from(stationImages)
        .where(and(eq(stationImages.id, imageId), eq(stationImages.stationId, id)));

      if (image == null) {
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
        image.s3Bucket,
        image.s3Key,
        stationImageDownloadOptions(image),
      );
      return { downloadUrl };
    },
  );

  // Reorder images
  app.patch(
    '/stations/:id/images/reorder',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Reorder station images',
        operationId: 'reorderStationImages',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        body: zodSchema(reorderBody),
        response: {
          200: successResponse,
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationIdParams>;
      const { imageIds } = request.body as z.infer<typeof reorderBody>;

      const { userId } = request.user as { userId: string };
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      // Capture the original sort order so the audit row carries enough
      // context to undo the reorder if needed.
      const beforeRows = await db
        .select({ id: stationImages.id, sortOrder: stationImages.sortOrder })
        .from(stationImages)
        .where(eq(stationImages.stationId, id));

      for (let i = 0; i < imageIds.length; i++) {
        await db
          .update(stationImages)
          .set({ sortOrder: i })
          .where(and(eq(stationImages.id, imageIds[i] as number), eq(stationImages.stationId, id)));
      }

      const actor = getAuditActor(request);
      await writeAudit(
        { table: stationImageAuditLog, idColumn: 'station_image_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'reordered',
          ...actor,
          before: { order: beforeRows },
          after: { order: imageIds.map((imageId, index) => ({ id: imageId, sortOrder: index })) },
        },
        db,
        request.log,
      );

      return { success: true as const };
    },
  );

  // Set main image
  app.post(
    '/stations/:id/images/:imageId/set-main',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Set an image as the main station image',
        description:
          'Marks the supplied image as the main station image and clears isMainImage on every other image for the same station. The main image is rendered in the station header and used as the default visual on listings.',
        operationId: 'setMainStationImage',
        security: [{ bearerAuth: [] }],
        params: zodSchema(imageIdParams),
        response: {
          200: successResponse,
          404: errorWith('Resource not found', [
            ERROR_CODES.IMAGE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id, imageId } = request.params as z.infer<typeof imageIdParams>;

      const { userId } = request.user as { userId: string };
      if (!(await checkStationSiteAccess(id, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const [image] = await db
        .select()
        .from(stationImages)
        .where(and(eq(stationImages.id, imageId), eq(stationImages.stationId, id)));

      if (image == null) {
        await reply.status(404).send({ error: 'Image not found', code: 'IMAGE_NOT_FOUND' });
        return;
      }

      // Wrap the clear-then-set pair in one transaction so two concurrent
      // set-main calls cannot interleave and leave the station with two
      // (or zero) main images.
      await db.transaction(async (tx) => {
        await tx
          .update(stationImages)
          .set({ isMainImage: false })
          .where(and(eq(stationImages.stationId, id), eq(stationImages.isMainImage, true)));
        await tx
          .update(stationImages)
          .set({ isMainImage: true })
          .where(eq(stationImages.id, imageId));
      });

      const actor = getAuditActor(request);
      await writeAudit(
        { table: stationImageAuditLog, idColumn: 'station_image_id' },
        {
          entityId: String(image.id),
          entityIdSnapshot: String(image.id),
          action: 'set_main',
          ...actor,
        },
        db,
        request.log,
      );

      return { success: true as const };
    },
  );
}
