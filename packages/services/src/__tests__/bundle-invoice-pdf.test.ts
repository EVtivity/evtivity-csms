// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as esbuild from 'esbuild';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const buildScript = path.join(repoRoot, 'scripts/build.mjs');
const fontBytes = path.join(repoRoot, 'packages/services/src/noto-sans-font-bytes.ts');

// Reads the embedded Noto Sans fonts and writes a PDF with @cantoo/pdf-lib,
// as the invoice letterhead merge does.
const ENTRY = `
import { PDFDocument } from '@cantoo/pdf-lib';
import { getNotoSansFontBytes } from ${JSON.stringify(fontBytes)};
const { regular, bold } = getNotoSansFontBytes();
const doc = await PDFDocument.create();
doc.addPage([595.28, 841.89]);
const pdf = Buffer.from(await doc.save());
process.stdout.write(String(regular.length > 100000 && bold.length > 100000) + pdf.subarray(0, 5).toString('latin1'));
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
      loader: { '.ttf': 'binary' },
      logLevel: 'silent',
    });
    return execFileSync(process.execPath, [outfile], { encoding: 'latin1', stdio: 'pipe' });
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

describe('production bundle', () => {
  it('embeds the Noto Sans fonts and bundles @cantoo/pdf-lib', async () => {
    const config = (await import(buildScript)) as { embedNotoSansFontsPlugin: esbuild.Plugin };
    await expect(bundleAndRun([config.embedNotoSansFontsPlugin])).resolves.toBe('true%PDF-');
  }, 30_000);

  it('cannot read the fonts without the embedding plugin', async () => {
    await expect(bundleAndRun([])).rejects.toThrow(/ENOENT|NotoSans/);
  }, 30_000);
});
