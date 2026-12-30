// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import PDFDocument from 'pdfkit';

const inserted = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock('@evtivity/database', () => ({
  db: {
    insert: () => ({
      values: (row: unknown) => {
        inserted.rows.push(row);
        return { onConflictDoNothing: () => Promise.resolve() };
      },
    }),
  },
  invoiceAssets: {},
}));

import {
  confirmLetterheadUpload,
  isOwnLetterheadKey,
  requestLetterheadUpload,
} from '../services/invoice-letterhead-upload.js';
import type { ObjectStorage } from '../services/storage.service.js';

const log = { warn: vi.fn() } as never;

function a4Pdf(pages = 1): Promise<Buffer> {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    for (let i = 0; i < pages; i++) {
      if (i > 0) doc.addPage();
      doc.text(`LETTERHEAD ${String(i + 1)}`);
    }
    doc.end();
  });
}

function storage(read: Awaited<ReturnType<ObjectStorage['readObject']>>) {
  const deleted: string[] = [];
  const created: Array<{ key: string; contentType: string; size: unknown }> = [];
  const store = {
    provider: 's3',
    bucket: 'b',
    createUpload: (key: string, contentType: string, size: unknown) => {
      created.push({ key, contentType, size });
      return Promise.resolve({ method: 'POST', url: 'https://up.example', fields: { key } });
    },
    readObject: () => Promise.resolve(read),
    deleteObject: (_bucket: string, key: string) => {
      deleted.push(key);
      return Promise.resolve();
    },
  } as unknown as ObjectStorage;
  return { store, deleted, created };
}

const USER = 'usr_abc';
const KEY = `ai-uploads/quarantine/invoice-letterheads/${USER}/0f8fad5b-d9cb-469f-a165-70867728950e.pdf`;

describe('letterhead upload', () => {
  it("issues a PDF upload of the declared size into the caller's quarantine folder", async () => {
    const { store, created } = storage({ status: 'missing' });
    const ticket = await requestLetterheadUpload(store, USER, 1234);
    expect(ticket.s3Key.startsWith(`ai-uploads/quarantine/invoice-letterheads/${USER}/`)).toBe(
      true,
    );
    expect(isOwnLetterheadKey(USER, ticket.s3Key)).toBe(true);
    expect(created[0]).toMatchObject({
      contentType: 'application/pdf',
      size: { size: 1234, maxBytes: 1234 },
    });
  });

  it.each([
    `ai-uploads/quarantine/invoice-letterheads/usr_other/0f8fad5b-d9cb-469f-a165-70867728950e.pdf`,
    `ai-uploads/quarantine/invoice-letterheads/${USER}/../usr_other/x.pdf`,
    `ai-uploads/quarantine/invoice-letterheads/${USER}/0f8fad5b-d9cb-469f-a165-70867728950e.exe`,
    `ai-uploads/clean/${USER}/0f8fad5b-d9cb-469f-a165-70867728950e.pdf`,
  ])('refuses the key %s', (key) => {
    expect(isOwnLetterheadKey(USER, key)).toBe(false);
  });

  it('stores a clean letterhead by its hash and deletes the quarantine object', async () => {
    inserted.rows = [];
    const { store, deleted } = storage({
      status: 'ok',
      bytes: await a4Pdf(2),
      contentType: 'application/pdf',
    });
    const result = await confirmLetterheadUpload(store, KEY, log);
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.removed).toEqual([]);
    expect(inserted.rows).toEqual([
      expect.objectContaining({ kind: 'letterhead', sha256: result.sha256 }),
    ]);
    expect(deleted).toEqual([KEY]);
  });

  it('passes on what the cleaning removed', async () => {
    const pdf = new PDFDocument({ size: 'A4' });
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise((resolve) => pdf.on('end', resolve));
    pdf.text('evtivity.example', { link: 'https://evtivity.example/' });
    pdf.end();
    await done;
    const { store } = storage({
      status: 'ok',
      bytes: Buffer.concat(chunks),
      contentType: 'application/pdf',
    });
    expect((await confirmLetterheadUpload(store, KEY, log)).removed).toEqual(['links']);
  });

  it.each([
    [{ status: 'missing' as const }, 'INVOICE_LETTERHEAD_REJECTED'],
    [{ status: 'too_large' as const, size: 3_000_000 }, 'INVOICE_LETTERHEAD_TOO_LARGE'],
    [
      { status: 'ok' as const, bytes: Buffer.from('<html>'), contentType: 'application/pdf' },
      'INVOICE_LETTERHEAD_REJECTED',
    ],
    [
      { status: 'ok' as const, bytes: Buffer.from('%PDF-'), contentType: 'text/html' },
      'INVOICE_LETTERHEAD_REJECTED',
    ],
  ])('refuses %j and still deletes the quarantine object', async (read, code) => {
    inserted.rows = [];
    const { store, deleted } = storage(read);
    await expect(confirmLetterheadUpload(store, KEY, log)).rejects.toMatchObject({ code });
    expect(inserted.rows).toEqual([]);
    expect(deleted).toEqual([KEY]);
  });
});
