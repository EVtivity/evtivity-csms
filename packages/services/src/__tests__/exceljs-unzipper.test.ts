// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// exceljs 4.4.0 pins unzipper ^0.10, which carries the Zip Slip advisory GHSA-2756-j7rr-9464.
// The root package.json overrides unzipper to the patched 0.12 line. This test proves
// exceljs still reads workbooks through it: its stream reader is the only unzipper user.

import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);

describe('exceljs with the overridden unzipper', () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('resolves exceljs to the patched unzipper line', () => {
    const exceljsDir = join(require.resolve('exceljs/package.json'), '..');
    const unzipperPkg = createRequire(join(exceljsDir, 'package.json'))(
      'unzipper/package.json',
    ) as { version: string };
    const [major, minor, patch] = unzipperPkg.version.split('.').map(Number);
    expect(major).toBe(0);
    expect((minor ?? 0) * 1000 + (patch ?? 0)).toBeGreaterThanOrEqual(12_004);
  });

  it('reads a written workbook back through the stream reader', async () => {
    dir = mkdtempSync(join(tmpdir(), 'exceljs-unzipper-'));
    const file = join(dir, 'check.xlsx');
    // Written with the stream writer: the 4.4.0 stream reader fails on the entry order of
    // Workbook.xlsx.writeFile (a worksheet before xl/workbook.xml, `this.model` unset);
    // the stream writer puts the worksheet first, which the reader buffers. EVtivity only
    // writes workbooks (Workbook.xlsx.writeBuffer), so the reader is used here alone.
    const writer = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: file });
    const sheet = writer.addWorksheet('A');
    sheet.addRow(['x', 1]).commit();
    sheet.addRow(['y', 2]).commit();
    sheet.commit();
    await writer.commit();

    const values: unknown[] = [];
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(file, {
      entries: 'emit',
      worksheets: 'emit',
    });
    for await (const worksheet of reader) {
      for await (const row of worksheet) values.push(row.getCell(2).value);
    }

    expect(values).toEqual([1, 2]);
  });
});
