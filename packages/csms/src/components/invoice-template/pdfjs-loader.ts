// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { APP_VERSION } from '@/lib/version';

/**
 * pdf.js for the invoice preview, loaded on demand (its own chunk). The worker
 * is the file the bundle ships, served from the app's own origin, never a CDN.
 * pdf.js 6 has no eval path and no `isEvalSupported` option (removed upstream);
 * the preview draws pages to canvas only: no viewer, no annotation layer, no
 * scripting.
 */
export async function loadPdfjs(): Promise<typeof import('pdfjs-dist')> {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = versionedWorkerUrl(worker.default, APP_VERSION);
  return pdfjs;
}

/**
 * The worker address with the app version: its file name changes only with its content, and
 * browsers keep `/assets/` files a year, so a copy cached with a wrong type (before v0.1.53-beta.12
 * nginx sent .mjs as application/octet-stream) would be reused by every later release.
 */
export function versionedWorkerUrl(url: string, version: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}v=${encodeURIComponent(version)}`;
}

/** The document options of every preview: the bytes, nothing fetched. */
export function previewDocumentParams(data: Uint8Array): { data: Uint8Array } {
  // pdf.js transfers the buffer to its worker: give it a copy, so the last good PDF stays usable.
  return { data: data.slice() };
}

/** Pages drawn at most; the rest are named in a note. */
export const MAX_PREVIEW_PAGES = 10;
