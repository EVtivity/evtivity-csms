// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The company pictures (Settings > Company): each is checked by its content, so a renamed
 * file never reaches the dashboard, the sign-in pages and the portal as a broken picture.
 * They show in an `<img>`, where a browser runs no script of an SVG, so a valid SVG is
 * stored as uploaded (its styles and animation stay). Server-side.
 */

import { decodeImageDataUri, sanitizeSvg } from './pdf-logo.js';
import { MAX_PDF_LOGO_BYTES } from './pdf-branding.js';

export const COMPANY_IMAGE_KEYS: ReadonlySet<string> = new Set([
  'company.logo',
  'company.favicon',
  'company.ogImage',
]);
export const COMPANY_QR_ICON_KEY = 'company.qrCodeIcon';

const starts = (data: Buffer, bytes: number[], at = 0): boolean =>
  data.subarray(at, at + bytes.length).equals(Buffer.from(bytes));

/** The first bytes of each picture format, by the type the upload names. */
const RASTER: Readonly<Record<string, (data: Buffer) => boolean>> = {
  'image/png': (d) => starts(d, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  'image/jpeg': (d) => starts(d, [0xff, 0xd8, 0xff]),
  'image/webp': (d) =>
    d.subarray(0, 4).toString('latin1') === 'RIFF' &&
    d.subarray(8, 12).toString('latin1') === 'WEBP',
  'image/gif': (d) => ['GIF87a', 'GIF89a'].includes(d.subarray(0, 6).toString('latin1')),
  'image/x-icon': (d) => starts(d, [0, 0, 1, 0]),
  'image/vnd.microsoft.icon': (d) => starts(d, [0, 0, 1, 0]),
};

/** Whether a text is an SVG drawing; a document type of drawing programs is allowed. */
export function isSvgDrawing(text: string): boolean {
  return sanitizeSvg(text.replace(/<!DOCTYPE\s[^>[]*>/i, '')) != null;
}

/**
 * The value to store for a company picture, or null when it is none: empty (the default), an
 * https web address, or a data URI whose content is the picture it says it is.
 */
export function normalizeCompanyImage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text === '') return '';
  if (URL.parse(text)?.protocol === 'https:') return text;
  const decoded = decodeImageDataUri(text);
  if (decoded == null) return null;
  const { mime, data } = decoded;
  if (data.length === 0 || data.length > MAX_PDF_LOGO_BYTES) return null;
  if (mime === 'image/svg+xml') return isSvgDrawing(data.toString('utf8')) ? text : null;
  return RASTER[mime]?.(data) === true ? text : null;
}

/** The QR code icon: SVG markup, or empty for none. */
export function normalizeQrCodeIcon(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text === '') return '';
  if (Buffer.byteLength(text, 'utf8') > MAX_PDF_LOGO_BYTES) return null;
  return isSvgDrawing(text) ? text : null;
}
