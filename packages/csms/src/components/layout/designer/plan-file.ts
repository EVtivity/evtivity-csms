// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Reads a floor plan file dropped on the designer: a PNG, JPEG or WEBP image,
// or one page of a PDF drawn by pdf.js in the browser. The result is an image
// no larger than the texture size every WebGL device draws, kept only in the
// browser's local draft.

import type { PDFDocumentProxy } from 'pdfjs-dist';
import { loadPdfjs, previewDocumentParams } from '@/components/invoice-template/pdfjs-loader';

/** The largest file read. */
export const MAX_PLAN_FILE_BYTES = 50 * 1024 * 1024;
/** The largest picture the server keeps with a layout (`SITE_FLOOR_PLAN_MAX_BYTES`). */
export const MAX_PLAN_PICTURE_BYTES = 25 * 1024 * 1024;
/** The longest side of the stored image: 4096 px is the texture size WebGL devices commonly draw. */
export const MAX_PLAN_SIDE_PX = 4096;
/** The longest side of a PDF page picture in the page picker. */
const PAGE_THUMB_PX = 160;

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp)$/i;

export type PlanFileKind = 'image' | 'pdf';

/** What a file is to the designer: an image, a PDF, or nothing it reads. */
export function planFileKind(file: { name: string; type: string }): PlanFileKind | null {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'pdf';
  if (IMAGE_TYPES.has(file.type) || IMAGE_EXTENSIONS.test(file.name)) return 'image';
  return null;
}

export interface PlanImage {
  blob: Blob;
  widthPx: number;
  heightPx: number;
}

/** The size that fits `maxSide`, keeping the proportions. */
export function fitSize(
  widthPx: number,
  heightPx: number,
  maxSide: number,
): { width: number; height: number } {
  const s = Math.min(1, maxSide / Math.max(widthPx, heightPx));
  return {
    width: Math.max(1, Math.round(widthPx * s)),
    height: Math.max(1, Math.round(heightPx * s)),
  };
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b == null) reject(new Error('The plan picture could not be written'));
        else resolve(b);
      },
      type,
      quality,
    );
  });
}

/** A drawn plan as the picture to keep: a PNG, or a JPEG on white where the PNG is larger than the server keeps. */
async function pictureOf(canvas: HTMLCanvasElement): Promise<Blob> {
  const png = await canvasBlob(canvas, 'image/png');
  if (png.size <= MAX_PLAN_PICTURE_BYTES) return png;
  const ctx = canvas.getContext('2d');
  if (ctx != null) {
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  return canvasBlob(canvas, 'image/jpeg', 0.9);
}

/** An image file as a plan, made smaller when it has more pixels or bytes than the server keeps. */
export async function readPlanImage(file: Blob): Promise<PlanImage> {
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = fitSize(bitmap.width, bitmap.height, MAX_PLAN_SIDE_PX);
    if (width === bitmap.width && height === bitmap.height && file.size <= MAX_PLAN_PICTURE_BYTES) {
      return { blob: file, widthPx: width, heightPx: height };
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (ctx == null) throw new Error('The plan picture could not be drawn');
    ctx.drawImage(bitmap, 0, 0, width, height);
    return { blob: await pictureOf(canvas), widthPx: width, heightPx: height };
  } finally {
    bitmap.close();
  }
}

/** An open PDF: its page count, small page pictures and one page drawn as a plan. */
export interface PlanPdf {
  pageCount: number;
  thumbnail: (page: number) => Promise<string>;
  page: (page: number) => Promise<PlanImage>;
  close: () => void;
}

async function drawPage(
  doc: PDFDocumentProxy,
  n: number,
  maxSide: number,
): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(n);
  const base = page.getViewport({ scale: 1 });
  const scale = maxSide / Math.max(base.width, base.height);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  // A white sheet under the drawing: PDF pages are transparent where nothing is printed.
  const ctx = canvas.getContext('2d');
  if (ctx != null) {
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  await page.render({ canvas, viewport }).promise;
  page.cleanup();
  return canvas;
}

/** Opens a PDF file from its bytes; nothing is fetched and no script runs. */
export async function openPlanPdf(file: Blob): Promise<PlanPdf> {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument(previewDocumentParams(new Uint8Array(await file.arrayBuffer())));
  const doc = await task.promise;
  return {
    pageCount: doc.numPages,
    thumbnail: async (n) => (await drawPage(doc, n, PAGE_THUMB_PX)).toDataURL('image/png'),
    page: async (n) => {
      const canvas = await drawPage(doc, n, MAX_PLAN_SIDE_PX);
      return { blob: await pictureOf(canvas), widthPx: canvas.width, heightPx: canvas.height };
    },
    close: () => {
      void task.destroy();
    },
  };
}
