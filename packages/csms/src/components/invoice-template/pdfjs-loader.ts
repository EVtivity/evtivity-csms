// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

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
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

/** The document options of every preview: the bytes, nothing fetched. */
export function previewDocumentParams(data: Uint8Array): { data: Uint8Array } {
  // pdf.js transfers the buffer to its worker: give it a copy, so the last good PDF stays usable.
  return { data: data.slice() };
}

/** Pages drawn at most; the rest are named in a note. */
export const MAX_PREVIEW_PAGES = 10;
