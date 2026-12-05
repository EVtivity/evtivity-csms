// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as esbuild from 'esbuild';
import { INVOICE_FONT_FAMILIES } from '../invoice-fonts.js';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const buildScript = path.join(repoRoot, 'scripts/build.mjs');
const fontBytes = path.join(repoRoot, 'packages/services/src/invoice-font-bytes.ts');
const fontFiles = Object.values(INVOICE_FONT_FAMILIES).flatMap((f) => Object.values(f.files));

// Reads every face of every invoice font family from the embedded files and
// writes a PDF with @cantoo/pdf-lib, as the invoice letterhead merge does.
const ENTRY = `
import { PDFDocument } from '@cantoo/pdf-lib';
import { readInvoiceFontFile } from ${JSON.stringify(fontBytes)};
const files = ${JSON.stringify(fontFiles)};
const ok = files.every((file) => {
  const bytes = readInvoiceFontFile(file);
  return bytes.length > 100000 && bytes.readUInt32BE(0) === 0x00010000;
});
const doc = await PDFDocument.create();
doc.addPage([595.28, 841.89]);
const pdf = Buffer.from(await doc.save());
process.stdout.write(String(ok) + pdf.subarray(0, 5).toString('latin1'));
`;

async function bundleAndRun(plugins: esbuild.Plugin[]): Promise<string> {
  // Outside the repository, so the bundle cannot read the fonts from disk.
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'invoice-pdf-bundle-'));
  const outfile = path.join(outDir, 'bundle.mjs');
  try {
    await esbuild.build({
      stdin: {
        contents: ENTRY,
        resolveDir: path.join(repoRoot, 'packages/services'),
        loader: 'ts',
      },
      bundle: true,
      platform: 'node',
      target: 'node24',
      format: 'esm',
      outfile,
      plugins,
      logLevel: 'silent',
    });
    return execFileSync(process.execPath, [outfile], { encoding: 'latin1', stdio: 'pipe' });
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

describe('production bundle', () => {
  it('embeds every invoice font file and bundles @cantoo/pdf-lib', async () => {
    expect(fontFiles).toHaveLength(32);
    const config = (await import(buildScript)) as { embedInvoiceFontsPlugin: esbuild.Plugin };
    await expect(bundleAndRun([config.embedInvoiceFontsPlugin])).resolves.toBe('true%PDF-');
  }, 30_000);

  it('leaves the embedded fonts out of the source map, every other source kept (PL-I1)', async () => {
    const config = (await import(buildScript)) as { embedInvoiceFontsPlugin: esbuild.Plugin };
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'invoice-pdf-map-'));
    const outfile = path.join(outDir, 'bundle.mjs');
    try {
      await esbuild.build({
        stdin: {
          contents: ENTRY,
          resolveDir: path.join(repoRoot, 'packages/services'),
          loader: 'ts',
        },
        bundle: true,
        platform: 'node',
        target: 'node24',
        format: 'esm',
        outfile,
        sourcemap: 'linked',
        plugins: [config.embedInvoiceFontsPlugin],
        logLevel: 'silent',
      });
      const map = JSON.parse(readFileSync(`${outfile}.map`, 'utf8')) as {
        sources: string[];
        sourcesContent: (string | null)[];
      };
      const fontIndex = map.sources.findIndex((s) => s.endsWith('invoice-font-bytes.ts'));
      expect(fontIndex).toBeGreaterThanOrEqual(0);
      expect(map.sourcesContent[fontIndex]).toBeNull();
      expect(map.sourcesContent.filter((c) => c != null).length).toBeGreaterThan(10);
      // The map stays far below the 13 MB of base64 the fonts are.
      expect(statSync(`${outfile}.map`).size).toBeLessThan(statSync(outfile).size);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it('cannot read the fonts without the embedding plugin', async () => {
    await expect(bundleAndRun([])).rejects.toThrow(/ENOENT/);
  }, 30_000);
});
