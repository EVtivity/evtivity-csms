// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AppError } from '@evtivity/lib';
import { getAiSettings } from '@evtivity/database';
import type { FastifyBaseLogger } from 'fastify';
import type { ObjectStorage } from '../../storage.service.js';
import {
  isAllowedAttachmentMime,
  maxPdfPagesAcrossModels,
  resolveDeclaredType,
} from './allowlist.js';
import type { AttachmentMime } from './allowlist.js';
import { processAttachment } from './process.js';
import type { ImageShape, ProcessedAttachment } from './process.js';

/**
 * The upload pipeline shared by AI chat and support case attachments
 * (plan 3.8): presigned upload into quarantine, then confirm reads the object,
 * sniffs and sanitizes it, writes the clean file and deletes the quarantine
 * object.
 */

export interface AttachmentLimits {
  maxBytes: number;
  maxPerMessage: number;
}

/** `ai.attachments.maxBytes` and `ai.attachments.maxPerMessage` (cached reader, P6). */
export async function attachmentLimits(): Promise<AttachmentLimits> {
  const { limits } = await getAiSettings();
  return { maxBytes: limits.attachmentsMaxBytes, maxPerMessage: limits.attachmentsMaxPerMessage };
}

export function attachmentTypeNotAllowed(contentType: string): AppError {
  return new AppError(
    `The file type ${contentType || '(none)'} is not allowed`,
    400,
    'AI_ATTACHMENT_TYPE_NOT_ALLOWED',
  );
}

export function attachmentTooLarge(detail: string): AppError {
  return new AppError(`The attachment is too large: ${detail}`, 400, 'AI_ATTACHMENT_TOO_LARGE');
}

export function attachmentRejected(detail: string): AppError {
  return new AppError(`The attachment was rejected: ${detail}`, 400, 'AI_ATTACHMENT_REJECTED');
}

/**
 * Check an upload request before a URL is issued: an allowlisted type and a
 * declared size within the limit. Throws 400 `AI_ATTACHMENT_TYPE_NOT_ALLOWED`
 * or `AI_ATTACHMENT_TOO_LARGE`.
 */
export function checkUploadRequest(
  fileName: string,
  contentType: string,
  fileSize: number,
  maxBytes: number,
): AttachmentMime {
  const declared = resolveDeclaredType(fileName, contentType);
  if (declared == null) throw attachmentTypeNotAllowed(contentType);
  if (fileSize > maxBytes) {
    throw attachmentTooLarge(`${String(fileSize)} bytes, the limit is ${String(maxBytes)}`);
  }
  return declared;
}

export interface FinalizeInput {
  storage: ObjectStorage;
  quarantineKey: string;
  /** Where the clean file goes, or a function of its type (an image is re-encoded as JPEG or PNG). */
  cleanKey: string | ((contentType: AttachmentMime) => string);
  /**
   * The type the upload URL was issued for. Omitted for support uploads,
   * whose request is not stored: the type the upload URL pinned on the
   * object is used, and it must be allowlisted.
   */
  declaredType?: AttachmentMime;
  maxBytes: number;
  /**
   * The only stored types accepted (driver avatars: raster images). Checked
   * before the bytes are processed, on top of the type the upload URL pinned.
   */
  acceptTypes?: readonly AttachmentMime[];
  /** How an image is re-encoded; the default keeps its aspect within the attachment edge limit. */
  image?: ImageShape;
  /**
   * Leaves an accepted upload in quarantine, for a request that can run twice at once; the
   * caller removes it once the record exists.
   */
  keepUpload?: boolean;
}

/**
 * Check and sanitize a quarantined upload and store the clean file at
 * `cleanKey`. The quarantine object is deleted on success and on refusal
 * (fail-open: the 1-day lifecycle rule removes one a failed delete leaves).
 * Throws `AI_ATTACHMENT_REJECTED` (nothing uploaded, type mismatch, content
 * check failed) or `AI_ATTACHMENT_TOO_LARGE`.
 */
export async function finalizeUpload(
  input: FinalizeInput,
  log: FastifyBaseLogger,
): Promise<ProcessedAttachment> {
  const { storage, quarantineKey, cleanKey, maxBytes } = input;

  const removeQuarantine = async (): Promise<void> => {
    try {
      await storage.deleteObject(storage.bucket, quarantineKey);
    } catch (err) {
      log.warn(
        { err, quarantineKey },
        'attachment quarantine delete failed; the lifecycle rule expires it',
      );
    }
  };

  const read = await storage.readObject(storage.bucket, quarantineKey, maxBytes);
  if (read.status === 'missing') throw attachmentRejected('no uploaded file was found');
  if (read.status === 'too_large') {
    await removeQuarantine();
    throw attachmentTooLarge(`${String(read.size)} bytes, the limit is ${String(maxBytes)}`);
  }
  // The upload URL pins Content-Type (the POST policy, or the signed header
  // of an R2 PUT); a different stored type means the object did not come
  // through the issued upload.
  const storedType = read.contentType ?? '';
  const declaredType =
    input.declaredType ?? (isAllowedAttachmentMime(storedType) ? storedType : null);
  if (
    declaredType == null ||
    storedType !== declaredType ||
    (input.acceptTypes != null && !input.acceptTypes.includes(declaredType))
  ) {
    await removeQuarantine();
    throw attachmentRejected('the stored type does not match the upload request');
  }

  const result = await processAttachment(read.bytes, declaredType, {
    maxPdfPages: maxPdfPagesAcrossModels(),
    ...(input.image != null ? { image: input.image } : {}),
  });
  if (!result.ok) {
    await removeQuarantine();
    log.info({ quarantineKey, reason: result.reason }, 'attachment refused');
    if (result.code === 'AI_ATTACHMENT_TOO_LARGE') throw attachmentTooLarge(result.reason);
    throw attachmentRejected(result.reason);
  }

  const key = typeof cleanKey === 'string' ? cleanKey : cleanKey(result.contentType);
  await storage.putObject(storage.bucket, key, result.bytes, result.contentType);
  if (input.keepUpload !== true) await removeQuarantine();
  return result;
}

/**
 * The file name to show for a sanitized attachment: a re-encoded image gets
 * the extension of its new type.
 */
export function displayFileName(fileName: string, contentType: AttachmentMime): string {
  const ext = contentType === 'image/jpeg' ? 'jpg' : contentType === 'image/png' ? 'png' : null;
  if (ext == null) return fileName;
  const dot = fileName.lastIndexOf('.');
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  return `${base}.${ext}`;
}
