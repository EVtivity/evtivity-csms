// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import crypto from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { db, invoiceAssets } from '@evtivity/database';
import { AppError } from '@evtivity/lib';
import type { LetterheadRemovedKind } from '@evtivity/lib/invoice-template-document';
import { LETTERHEAD_MAX_BYTES, sanitizeLetterheadPdf } from '@evtivity/services/invoice-letterhead';
import { QUARANTINE_PREFIX } from './storage.service.js';
import type { ObjectStorage } from './storage.service.js';
import { uploadTargetResponse } from '../lib/upload-target.js';

/**
 * Letterhead uploads of invoice templates: a presigned upload of one PDF into
 * the caller's own quarantine folder (the prefix the storage lifecycle rule
 * expires after a day), then confirm reads it with a size cap, sanitizes it,
 * stores the clean PDF as an invoice asset by its hash and deletes the
 * quarantine object either way.
 */

export interface LetterheadUploadTicket {
  uploadUrl: string;
  uploadMethod: 'POST' | 'PUT';
  fields: Record<string, string>;
  uploadHeaders: Record<string, string>;
  s3Key: string;
}

function quarantineFolder(userId: string): string {
  return `${QUARANTINE_PREFIX}invoice-letterheads/${userId}/`;
}

export async function requestLetterheadUpload(
  storage: ObjectStorage,
  userId: string,
  fileSize: number,
): Promise<LetterheadUploadTicket> {
  const key = `${quarantineFolder(userId)}${crypto.randomUUID()}.pdf`;
  const upload = await storage.createUpload(key, 'application/pdf', {
    size: fileSize,
    maxBytes: fileSize,
  });
  return { ...uploadTargetResponse(upload), s3Key: key };
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** True only for a key this user's upload-url issued (own folder, a UUID, .pdf). */
export function isOwnLetterheadKey(userId: string, s3Key: string): boolean {
  const folder = quarantineFolder(userId);
  if (!s3Key.startsWith(folder)) return false;
  return new RegExp(`^${UUID}\\.pdf$`).test(s3Key.slice(folder.length));
}

export function letterheadRejected(reason: string): AppError & { reason: string } {
  return Object.assign(
    new AppError('The letterhead was refused', 400, 'INVOICE_LETTERHEAD_REJECTED'),
    { reason },
  );
}

export function letterheadTooLarge(): AppError {
  return new AppError('The letterhead is larger than 2 MB', 400, 'INVOICE_LETTERHEAD_TOO_LARGE');
}

/**
 * Reads, sanitizes and stores a quarantined letterhead; returns the SHA-256
 * of the clean PDF and the kinds of content the cleaning removed. Deletes the quarantine object whatever the outcome.
 */
export async function confirmLetterheadUpload(
  storage: ObjectStorage,
  s3Key: string,
  log: FastifyBaseLogger,
): Promise<{ sha256: string; byteSize: number; removed: LetterheadRemovedKind[] }> {
  try {
    const read = await storage.readObject(storage.bucket, s3Key, LETTERHEAD_MAX_BYTES);
    if (read.status === 'missing') throw letterheadRejected('not_uploaded');
    if (read.status === 'too_large') throw letterheadTooLarge();
    if (read.contentType != null && read.contentType !== 'application/pdf') {
      throw letterheadRejected('not_a_pdf');
    }
    const clean = await sanitizeLetterheadPdf(read.bytes);
    if (!clean.ok) {
      if (clean.reason === 'too_large') throw letterheadTooLarge();
      throw letterheadRejected(clean.reason);
    }
    const sha256 = crypto.createHash('sha256').update(clean.pdf).digest('hex');
    await db
      .insert(invoiceAssets)
      .values({
        sha256,
        kind: 'letterhead',
        contentType: 'application/pdf',
        byteSize: clean.pdf.length,
        bytes: clean.pdf,
      })
      .onConflictDoNothing();
    return { sha256, byteSize: clean.pdf.length, removed: clean.removed };
  } finally {
    try {
      await storage.deleteObject(storage.bucket, s3Key);
    } catch (err) {
      log.warn(
        { err, s3Key },
        'Letterhead quarantine object not deleted; the lifecycle rule expires it',
      );
    }
  }
}
