// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// exceljs pins unzipper ^0.10, which carries the Zip Slip advisory GHSA-2756-j7rr-9464.
// The root package.json overrides unzipper to the patched 0.12 line. This test proves
// exceljs still reads workbooks through it: its stream reader is the only unzipper user.

import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);

// The exceljs 3.x typings leave out the stream reader, which takes its input in read().
interface StreamReader extends NodeJS.EventEmitter {
  read(input: string, options: { entries: 'emit'; worksheets: 'emit' }): Promise<void>;
}
const { WorkbookReader } = (
  ExcelJS as unknown as {
    stream: { xlsx: { WorkbookReader: new (options: object) => StreamReader } };
  }
).stream.xlsx;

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
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('A');
    sheet.addRow(['x', 1]);
    sheet.addRow(['y', 2]);
    await wb.xlsx.writeFile(file);

    const values: unknown[] = [];
    await new Promise<void>((resolve, reject) => {
      const reader = new WorkbookReader({});
      reader.on('worksheet', (ws: NodeJS.EventEmitter) => {
        ws.on('row', (row: ExcelJS.Row) => values.push(row.getCell(2).value));
      });
      reader.on('finished', () => resolve());
      reader.on('error', reject);
      void reader.read(file, { entries: 'emit', worksheets: 'emit' });
    });

    expect(values).toEqual([1, 2]);
  });
});
