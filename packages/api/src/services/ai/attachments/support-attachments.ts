// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { db, supportCaseAttachments } from '@evtivity/database';
import { AppError } from '@evtivity/lib';
import { insertSupportCaseAttachment } from '@evtivity/services/support-case.service';
import {
  buildS3Key,
  buildSupportQuarantineKey,
  getObjectStorage,
  QUARANTINE_PREFIX,
  UPLOAD_URL_EXPIRES_SECONDS,
} from '../../storage.service.js';
import type { ObjectStorage } from '../../storage.service.js';
import { isAllowedAttachmentMime } from './allowlist.js';
import {
  attachmentLimits,
  checkUploadRequest,
  displayFileName,
  finalizeUpload,
} from './upload-flow.js';
import { uploadTargetResponse } from '../../../lib/upload-target.js';

/**
 * Support case attachments (operator and portal routes). The routes check
 * case access (site scope or driver ownership) before calling these; these
 * functions only handle the upload pipeline and the attachment row.
 */

function storageNotConfigured(): AppError {
  return new AppError('S3 not configured', 400, 'STORAGE_NOT_CONFIGURED');
}

async function requireStorage(): Promise<ObjectStorage> {
  const storage = await getObjectStorage();
  if (storage == null) throw storageNotConfigured();
  return storage;
}

export interface SupportUploadTicket {
  uploadUrl: string;
  uploadMethod: 'POST' | 'PUT';
  fields: Record<string, string>;
  uploadHeaders: Record<string, string>;
  s3Key: string;
  expiresAt: Date;
}

/**
 * Presigned upload into quarantine for a message attachment: `messageId` is the message, or
 * the client key of one that is not sent yet. 400
 * `AI_ATTACHMENT_TYPE_NOT_ALLOWED`, `AI_ATTACHMENT_TOO_LARGE` or
 * `STORAGE_NOT_CONFIGURED`.
 */
export async function requestSupportAttachmentUpload(
  caseId: string,
  messageId: number | string,
  request: { fileName: string; contentType: string; fileSize: number },
): Promise<SupportUploadTicket> {
  const { maxBytes } = await attachmentLimits();
  const declaredType = checkUploadRequest(
    request.fileName,
    request.contentType,
    request.fileSize,
    maxBytes,
  );
  const storage = await requireStorage();
  const key = buildSupportQuarantineKey(caseId, messageId, crypto.randomUUID(), request.fileName);
  const upload = await storage.createUpload(key, declaredType, {
    size: request.fileSize,
    maxBytes,
  });
  return {
    ...uploadTargetResponse(upload),
    s3Key: key,
    expiresAt: new Date(Date.now() + UPLOAD_URL_EXPIRES_SECONDS * 1000),
  };
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * Parse a quarantine key issued for this case and message. Anything else
 * (another case or message, a path outside quarantine, an altered name) is
 * refused with 400 `VALIDATION_ERROR`, so a client cannot register an object
 * it did not upload through this message's form.
 */
function parseQuarantineKey(
  caseId: string,
  messageId: number | string,
  s3Key: string,
): { fileId: string; fileName: string } {
  const prefix = `${QUARANTINE_PREFIX}support-cases/${caseId}/${String(messageId)}/`;
  const rest = s3Key.startsWith(prefix) ? s3Key.slice(prefix.length) : '';
  const match = new RegExp(`^(${UUID})/([A-Za-z0-9_-][A-Za-z0-9._-]{0,99})$`).exec(rest);
  if (match?.[1] == null || match[2] == null) {
    throw new AppError(
      'Attachment metadata does not match issued upload URL',
      400,
      'VALIDATION_ERROR',
    );
  }
  return { fileId: match[1], fileName: match[2] };
}

export type SupportAttachmentRow = typeof supportCaseAttachments.$inferSelect;

/**
 * Check, sanitize and store an uploaded attachment, then record it on the
 * message. Idempotent: a second confirm of the same key returns the row the
 * first one stored. Throws 400 `VALIDATION_ERROR`, `AI_ATTACHMENT_REJECTED`,
 * `AI_ATTACHMENT_TOO_LARGE` or `STORAGE_NOT_CONFIGURED`.
 */
export async function confirmSupportAttachment(
  caseId: string,
  messageId: number,
  s3Key: string,
  log: FastifyBaseLogger,
): Promise<{ attachment: SupportAttachmentRow; created: boolean }> {
  const { fileId, fileName } = parseQuarantineKey(caseId, messageId, s3Key);
  const cleanKey = buildS3Key(caseId, messageId, fileId, fileName);

  const [existing] = await db
    .select()
    .from(supportCaseAttachments)
    .where(
      and(
        eq(supportCaseAttachments.messageId, messageId),
        eq(supportCaseAttachments.s3Key, cleanKey),
      ),
    );
  if (existing != null) return { attachment: existing, created: false };

  const storage = await requireStorage();
  const { maxBytes } = await attachmentLimits();
  const processed = await finalizeUpload(
    { storage, quarantineKey: s3Key, cleanKey, maxBytes },
    log,
  );

  const attachment = await insertSupportCaseAttachment({
    messageId,
    fileName: displayFileName(fileName, processed.contentType),
    fileSize: processed.bytes.length,
    contentType: processed.contentType,
    s3Key: cleanKey,
    s3Bucket: storage.bucket,
  });
  if (attachment == null) throw new Error('support attachment insert returned no row');
  return { attachment, created: true };
}

/** Why a message with files was not added, and the file that caused it. */
export class SupportFileRefusedError extends AppError {
  constructor(
    cause: AppError,
    readonly fileName: string,
  ) {
    super(cause.message, cause.statusCode, cause.code);
  }
}

/** A checked file, stored and ready to be recorded with its message. */
export type StoredSupportFile = Omit<typeof supportCaseAttachments.$inferInsert, 'messageId'>;

/**
 * Checks and stores the files of a message that is not sent yet. All or none: a refused file
 * throws (the errors of `confirmSupportAttachment`) and removes the ones stored before it. The
 * uploads stay in quarantine for a repeat of the request until `removeSupportUploads`.
 */
export async function storeSupportFiles(
  caseId: string,
  sendId: string,
  s3Keys: string[],
  log: FastifyBaseLogger,
): Promise<StoredSupportFile[]> {
  if (s3Keys.length === 0) return [];
  const parsed = s3Keys.map((key) => ({ key, ...parseQuarantineKey(caseId, sendId, key) }));
  const storage = await requireStorage();
  const { maxBytes } = await attachmentLimits();
  const stored: StoredSupportFile[] = [];
  try {
    for (const { key, fileName } of parsed) {
      // A key of its own per attempt: two requests with one sendId never share a file, so the
      // one that comes second removes only its own.
      const cleanKey = buildS3Key(caseId, sendId, crypto.randomUUID(), fileName);
      const file = await finalizeUpload(
        { storage, quarantineKey: key, cleanKey, maxBytes, keepUpload: true },
        log,
      );
      stored.push({
        fileName: displayFileName(fileName, file.contentType),
        fileSize: file.bytes.length,
        contentType: file.contentType,
        s3Key: cleanKey,
        s3Bucket: storage.bucket,
      });
    }
  } catch (err) {
    await discardSupportFiles(stored, log);
    const refused = parsed[stored.length];
    if (err instanceof AppError && refused != null) {
      throw new SupportFileRefusedError(err, refused.fileName);
    }
    throw err;
  }
  return stored;
}

/** Removes the uploads of a message that exists now. Fail-open: they expire on their own. */
export async function removeSupportUploads(
  s3Keys: string[],
  log: FastifyBaseLogger,
): Promise<void> {
  if (s3Keys.length === 0) return;
  const storage = await requireStorage();
  for (const s3Key of s3Keys) {
    try {
      await storage.deleteObject(storage.bucket, s3Key);
    } catch (err) {
      log.warn({ err, s3Key }, 'A support upload was not removed, it expires on its own');
    }
  }
}

/** Removes stored files whose message was not added. */
export async function discardSupportFiles(
  files: StoredSupportFile[],
  log: FastifyBaseLogger,
): Promise<void> {
  if (files.length === 0) return;
  const storage = await requireStorage();
  for (const { s3Bucket, s3Key } of files) {
    try {
      await storage.deleteObject(s3Bucket, s3Key);
    } catch (err) {
      log.warn({ err, s3Key }, 'A support file without a message was not removed');
    }
  }
}

/**
 * Presigned download served as an attachment. A row stored before the
 * upload pipeline carries a client-declared type: unless it is allowlisted it
 * is served as `application/octet-stream`.
 */
export async function supportAttachmentDownloadUrl(attachment: {
  s3Bucket: string;
  s3Key: string;
  fileName: string;
  contentType: string;
}): Promise<string> {
  const storage = await requireStorage();
  const contentType = isAllowedAttachmentMime(attachment.contentType)
    ? attachment.contentType
    : 'application/octet-stream';
  return storage.getDownloadUrl(attachment.s3Bucket, attachment.s3Key, {
    fileName: attachment.fileName,
    contentType,
  });
}
