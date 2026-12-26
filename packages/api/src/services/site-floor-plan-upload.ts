// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { WorkGate } from '../lib/work-gate.js';
import crypto from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import {
  buildSiteFloorPlanQuarantineKey,
  buildSiteFloorPlanS3Key,
  getObjectStorage,
  QUARANTINE_PREFIX,
} from './storage.service.js';
import type { DownloadOptions, ObjectStorage } from './storage.service.js';
import { displayFileName, finalizeUpload } from './ai/attachments/upload-flow.js';
import { uploadTargetResponse } from '../lib/upload-target.js';

/**
 * Site floor plan pictures go through the station image pipeline: a
 * presigned upload into quarantine that storage enforces (this key, this
 * type, at most the declared size), then confirm reads the object, sniffs
 * the bytes against the declared type, re-encodes the image (metadata
 * dropped, long edge at most 4096 px, JPEG or PNG) and stores the clean file
 * under `sites/{siteId}/floor-plans/`. PNG, JPEG and WebP only: an SVG can
 * carry script, and a GIF is no floor plan.
 */

export const SITE_FLOOR_PLAN_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type SiteFloorPlanMime = (typeof SITE_FLOOR_PLAN_MIME_TYPES)[number];

/** Largest floor plan upload. */
export const SITE_FLOOR_PLAN_MAX_BYTES = 25 * 1024 * 1024;

/** Longest edge of a stored floor plan picture (the designer's own limit). */
export const SITE_FLOOR_PLAN_MAX_EDGE_PX = 4096;

export interface SiteFloorPlanUploadTicket {
  uploadUrl: string;
  uploadMethod: 'POST' | 'PUT';
  fields: Record<string, string>;
  uploadHeaders: Record<string, string>;
  /** The quarantine key to name at confirm. */
  s3Key: string;
  s3Bucket: string;
}

/** Presigned upload into quarantine for one floor plan of at most `fileSize` bytes. */
export async function requestSiteFloorPlanUpload(
  storage: ObjectStorage,
  siteId: string,
  request: { fileName: string; contentType: SiteFloorPlanMime; fileSize: number },
): Promise<SiteFloorPlanUploadTicket> {
  const key = buildSiteFloorPlanQuarantineKey(siteId, crypto.randomUUID(), request.fileName);
  const upload = await storage.createUpload(key, request.contentType, {
    size: request.fileSize,
    maxBytes: request.fileSize,
  });
  return { ...uploadTargetResponse(upload), s3Key: key, s3Bucket: storage.bucket };
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * The file id and name of a quarantine key issued for this site, or null for
 * any other key (another site, outside quarantine, an altered name).
 */
export function parseSiteFloorPlanQuarantineKey(
  siteId: string,
  s3Key: string,
): { fileId: string; fileName: string } | null {
  const prefix = `${QUARANTINE_PREFIX}sites/${siteId}/floor-plans/`;
  const rest = s3Key.startsWith(prefix) ? s3Key.slice(prefix.length) : '';
  const match = new RegExp(`^(${UUID})/([A-Za-z0-9_-][A-Za-z0-9._-]{0,99})$`).exec(rest);
  if (match?.[1] == null || match[2] == null) return null;
  return { fileId: match[1], fileName: match[2] };
}

/** The clean key confirm stores a quarantined upload under (deterministic, so a retry finds it). */
export function siteFloorPlanCleanKey(siteId: string, fileId: string, fileName: string): string {
  return buildSiteFloorPlanS3Key(siteId, fileId, fileName);
}

export interface FinalizedSiteFloorPlan {
  s3Key: string;
  fileName: string;
  fileSize: number;
  contentType: string;
}

/** Pictures processed at once in this process: each is up to 25 MB, and more decoded. */
const FLOOR_PLANS_AT_ONCE = 2;
/** The longest one waits for its turn. */
const FLOOR_PLAN_MAX_WAIT_MS = 30_000;
const floorPlanGate = new WorkGate(FLOOR_PLANS_AT_ONCE, FLOOR_PLAN_MAX_WAIT_MS);

/**
 * Check, re-encode and store a quarantined floor plan, at most two at once.
 * One that waits too long throws `WorkGateTimeoutError` and its upload stays,
 * so the same confirm can be sent again. Throws 400
 * `AI_ATTACHMENT_REJECTED` or `AI_ATTACHMENT_TOO_LARGE`, and deletes a
 * refused upload. An accepted one stays for a second confirm that runs now:
 * the caller removes it once the row exists.
 */
export async function finalizeSiteFloorPlan(
  storage: ObjectStorage,
  quarantine: { s3Key: string; fileId: string; fileName: string },
  siteId: string,
  declared: { fileName: string; contentType: SiteFloorPlanMime; fileSize: number },
  log: FastifyBaseLogger,
): Promise<FinalizedSiteFloorPlan> {
  const cleanKey = siteFloorPlanCleanKey(siteId, quarantine.fileId, quarantine.fileName);
  const processed = await floorPlanGate.run(() =>
    finalizeUpload(
      {
        storage,
        quarantineKey: quarantine.s3Key,
        cleanKey,
        declaredType: declared.contentType,
        maxBytes: Math.min(declared.fileSize, SITE_FLOOR_PLAN_MAX_BYTES),
        acceptTypes: SITE_FLOOR_PLAN_MIME_TYPES,
        image: { maxEdgePx: SITE_FLOOR_PLAN_MAX_EDGE_PX, square: false },
        keepUpload: true,
      },
      log,
    ),
  );
  return {
    s3Key: cleanKey,
    fileName: displayFileName(declared.fileName, processed.contentType),
    fileSize: processed.bytes.length,
    contentType: processed.contentType,
  };
}

const INLINE_TYPES: ReadonlySet<string> = new Set(SITE_FLOOR_PLAN_MIME_TYPES);

/**
 * How a floor plan downloads: a type the pipeline stores is served inline
 * with that type; anything else as an `application/octet-stream`
 * attachment, so a browser never renders it.
 */
export function siteFloorPlanDownloadOptions(plan: {
  fileName: string;
  contentType: string;
}): DownloadOptions {
  return INLINE_TYPES.has(plan.contentType)
    ? { fileName: plan.fileName, contentType: plan.contentType, disposition: 'inline' }
    : { fileName: plan.fileName, contentType: 'application/octet-stream' };
}

/**
 * Deletes the stored objects of floor plan rows that are gone (a save that
 * dropped them, a deleted site). Fail-open: a failed delete is logged with its
 * key and the others go on; the object stays in the bucket.
 */
export async function deleteSiteFloorPlanObjects(
  objects: ReadonlyArray<{ s3Key: string; s3Bucket: string }>,
  log: Pick<FastifyBaseLogger, 'warn'>,
  storageOf: () => Promise<ObjectStorage | null> = getObjectStorage,
): Promise<void> {
  if (objects.length === 0) return;
  let storage: ObjectStorage | null = null;
  try {
    storage = await storageOf();
  } catch (err) {
    log.warn(
      { err, count: objects.length },
      'floor plan objects not deleted: storage failed to load',
    );
    return;
  }
  if (storage == null) {
    log.warn(
      { keys: objects.map((o) => o.s3Key) },
      'floor plan objects not deleted: storage is not configured',
    );
    return;
  }
  for (const o of objects) {
    try {
      await storage.deleteObject(o.s3Bucket, o.s3Key);
    } catch (err) {
      log.warn({ err, key: o.s3Key }, 'floor plan object delete failed; the object stays');
    }
  }
}
