// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import {
  attachmentKind,
  MAX_IMAGE_INPUT_PIXELS,
  MAX_IMAGE_LONG_EDGE_PX,
  MAX_TEXT_BYTES,
} from './allowlist.js';
import { inspectPdf as inspectPdfFile } from '@evtivity/services/pdf-inspect';
import type { AttachmentKind, AttachmentMime } from './allowlist.js';

// The API process re-encodes uploads one at a time per request; libvips'
// operation cache only holds memory between unrelated images.
sharp.cache(false);

/** Why an upload was refused. The route maps it to an error code. */
export type AttachmentRejection =
  | { code: 'AI_ATTACHMENT_REJECTED'; reason: string }
  | { code: 'AI_ATTACHMENT_TOO_LARGE'; reason: string };

export interface ProcessedAttachment {
  bytes: Buffer;
  /** The type of `bytes`: an image is re-encoded as JPEG or PNG. */
  contentType: AttachmentMime;
  kind: AttachmentKind;
  width?: number;
  height?: number;
  pageCount?: number;
  /** True when a text file was cut to `MAX_TEXT_BYTES`. */
  truncated?: boolean;
}

export type ProcessResult =
  | ({ ok: true } & ProcessedAttachment)
  | ({ ok: false } & AttachmentRejection);

function rejected(reason: string): ProcessResult {
  return { ok: false, code: 'AI_ATTACHMENT_REJECTED', reason };
}

/**
 * Sniff the bytes, check them against the declared type, and sanitize them
 * (plan 3.8 steps 2 and 3). Never trusts the declared type or file name.
 */
export interface ImageShape {
  /** Longest output edge in pixels. */
  maxEdgePx: number;
  /** Crop to a centered square before scaling (driver avatars). */
  square: boolean;
}

export async function processAttachment(
  bytes: Buffer,
  declaredType: AttachmentMime,
  options: { maxPdfPages: number; image?: ImageShape },
): Promise<ProcessResult> {
  if (bytes.length === 0) return rejected('empty');
  const kind = attachmentKind(declaredType);
  const sniffed = await fileTypeFromBuffer(bytes);

  if (kind === 'text') {
    // A text file has no binary signature. Anything file-type recognizes
    // (an image, a PDF, an archive, XML) is not the declared text type.
    if (sniffed != null) return rejected(`sniffed ${sniffed.mime}, declared ${declaredType}`);
    return sanitizeText(bytes, declaredType);
  }

  if (sniffed?.mime !== declaredType) {
    return rejected(`sniffed ${sniffed?.mime ?? 'unknown'}, declared ${declaredType}`);
  }
  if (kind === 'image') return sanitizeImage(bytes, options.image);
  return inspectPdf(bytes, options.maxPdfPages);
}

/**
 * Re-encode an image: EXIF, GPS and every other metadata dropped (sharp keeps
 * none unless asked), orientation applied, long edge at most
 * `MAX_IMAGE_LONG_EDGE_PX` (or `shape.maxEdgePx`), first frame only. With
 * `shape.square` the image is cropped to its centered square first, then
 * scaled down to at most `maxEdgePx` on each side (never enlarged). Output is
 * PNG when the image has an alpha channel, else JPEG. Re-encoding drops any
 * bytes appended to the image (polyglots). `limitInputPixels` refuses
 * decompression bombs.
 */
export async function sanitizeImage(bytes: Buffer, shape?: ImageShape): Promise<ProcessResult> {
  try {
    const input = sharp(bytes, {
      limitInputPixels: MAX_IMAGE_INPUT_PIXELS,
      failOn: 'error',
      animated: false,
    });
    const meta = await input.metadata();
    if (meta.width * meta.height > MAX_IMAGE_INPUT_PIXELS) {
      return {
        ok: false,
        code: 'AI_ATTACHMENT_TOO_LARGE',
        reason: `image of ${String(meta.width)}x${String(meta.height)} pixels exceeds the pixel limit`,
      };
    }
    const edge = shape?.maxEdgePx ?? MAX_IMAGE_LONG_EDGE_PX;
    let resized;
    if (shape?.square === true) {
      // The shorter side is the same before and after the orientation is applied.
      const side = Math.min(meta.width, meta.height, edge);
      resized = input.rotate().resize({
        width: side,
        height: side,
        fit: 'cover',
        position: 'centre',
      });
    } else {
      resized = input.rotate().resize({
        width: edge,
        height: edge,
        fit: 'inside',
        withoutEnlargement: true,
      });
    }
    const usePng = meta.hasAlpha;
    const encoded = usePng
      ? resized.png({ compressionLevel: 9 })
      : resized.jpeg({ quality: 85, mozjpeg: true });
    const { data, info } = await encoded.toBuffer({ resolveWithObject: true });
    return {
      ok: true,
      bytes: data,
      contentType: usePng ? 'image/png' : 'image/jpeg',
      kind: 'image',
      width: info.width,
      height: info.height,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/pixel limit/i.test(message)) {
      return { ok: false, code: 'AI_ATTACHMENT_TOO_LARGE', reason: message };
    }
    return rejected(`image could not be decoded: ${message}`);
  }
}

/**
 * Check a text attachment: valid UTF-8 without NUL bytes, cut to
 * `MAX_TEXT_BYTES` on a character boundary.
 */
export function sanitizeText(bytes: Buffer, declaredType: AttachmentMime): ProcessResult {
  let end = Math.min(bytes.length, MAX_TEXT_BYTES);
  const truncated = end < bytes.length;
  if (truncated) {
    // Step back over UTF-8 continuation bytes (10xxxxxx) to a character start.
    while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  }
  const kept = bytes.subarray(0, end);
  if (kept.includes(0)) return rejected('text contains NUL bytes');
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(kept);
  } catch (err) {
    return rejected(`text is not valid UTF-8: ${err instanceof Error ? err.message : String(err)}`);
  }
  return {
    ok: true,
    bytes: Buffer.from(kept),
    contentType: declaredType,
    kind: 'text',
    truncated,
  };
}

/**
 * Inspect a PDF without rendering it (`@evtivity/services/pdf-inspect`): the
 * header, trailer, no encryption, and 1 to `maxPages` pages.
 */
export function inspectPdf(bytes: Buffer, maxPages: number): ProcessResult {
  const inspected = inspectPdfFile(bytes, maxPages);
  if (!inspected.ok) {
    return inspected.tooManyPages
      ? { ok: false, code: 'AI_ATTACHMENT_TOO_LARGE', reason: inspected.reason }
      : rejected(inspected.reason);
  }
  return {
    ok: true,
    bytes,
    contentType: 'application/pdf',
    kind: 'pdf',
    pageCount: inspected.pageCount,
  };
}
