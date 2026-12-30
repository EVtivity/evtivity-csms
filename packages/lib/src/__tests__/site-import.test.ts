// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  readSiteImportRow,
  SITE_IMPORT_REASONS,
  siteImportProblemText,
  type SiteImportCells,
} from '../site-import.js';

const problemOf = (cells: SiteImportCells): unknown => {
  const read = readSiteImportRow({ siteName: 'A', ...cells });
  return 'problem' in read ? read.problem : null;
};

describe('readSiteImportRow', () => {
  it('reads texts and numbers, and takes an empty cell as no value', () => {
    expect(
      readSiteImportRow({ siteName: 'A', evseId: '2', maxPowerKw: '22.5', stationModel: ' ' }),
    ).toEqual({ values: { siteName: 'A', evseId: 2, maxPowerKw: 22.5 } });
    expect(readSiteImportRow({ siteName: 'A', evseId: 2, stationUsesUnits: true })).toEqual({
      values: { siteName: 'A', evseId: 2, stationUsesUnits: 'true' },
    });
  });

  it('takes every limit and refuses the value next to it', () => {
    for (const [column, last, next, reason, limit] of [
      ['siteName', 'x'.repeat(255), 'x'.repeat(256), 'tooLong', 255],
      ['stationId', 'x'.repeat(255), 'x'.repeat(256), 'tooLong', 255],
      ['stationModel', 'x'.repeat(100), 'x'.repeat(101), 'tooLong', 100],
      ['stationSerialNumber', 'x'.repeat(100), 'x'.repeat(101), 'tooLong', 100],
      ['stationVendor', 'x'.repeat(100), 'x'.repeat(101), 'tooLong', 100],
      ['stationUsesUnits', 'x'.repeat(20), 'x'.repeat(21), 'tooLong', 20],
      ['connectorType', 'CCS2', 'x'.repeat(51), 'tooLong', 50],
      ['evseId', '1', '0', 'tooSmall', 1],
      ['evseId', '2147483647', '2147483648', 'tooLarge', 2147483647],
      ['connectorId', '1', '0', 'tooSmall', 1],
      ['connectorId', '2147483647', '2147483648', 'tooLarge', 2147483647],
      ['maxCurrentAmps', '0', '-1', 'tooSmall', 0],
      ['maxPowerKw', '0', '-1', 'tooSmall', 0],
      ['maxPowerKw', '10000', '10000.1', 'tooLarge', 10000],
      ['maxCurrentAmps', '1000', '1001', 'tooLarge', 1000],
      ['maxCurrentAmps', '31.5', '31.55', 'tooManyDecimals', 1],
    ] as const) {
      expect(problemOf({ [column]: last }), `${column} ${last.slice(0, 9)}`).toBeNull();
      expect(problemOf({ [column]: next })).toMatchObject({ reason, column, limit });
    }
  });

  it('names a missing name, a word for a number and a value that is not in the list', () => {
    expect(problemOf({ siteName: '' })).toEqual({ reason: 'missing', column: 'siteName' });
    expect(problemOf({ maxPowerKw: 'fast' })).toEqual({
      reason: 'notANumber',
      column: 'maxPowerKw',
      value: 'fast',
    });
    for (const cells of [{ evseId: '1.5' }, { connectorId: '1.5' }]) {
      expect(problemOf(cells)).toMatchObject({ reason: 'notWhole', value: '1.5' });
    }
    for (const cells of [{ connectorType: 'CCS3' }, { stationStatus: 'broken' }]) {
      expect(problemOf(cells)).toMatchObject({ reason: 'notInList' });
    }
  });

  it('takes the type Unknown of an older export as no type', () => {
    expect(readSiteImportRow({ siteName: 'A', connectorType: 'Unknown' })).toEqual({
      values: { siteName: 'A' },
    });
  });

  it('shortens a long value it names', () => {
    expect(problemOf({ stationModel: 'x'.repeat(5000) })).toMatchObject({
      value: `${'x'.repeat(80)}...`,
    });
  });
});

describe('the texts of the problems', () => {
  it('names the row in English for the API', () => {
    expect(siteImportProblemText({ row: 2, reason: 'missing', column: 'siteName' })).toBe(
      'Row 2: missing siteName',
    );
    expect(siteImportProblemText({ row: null, reason: 'siteExists', value: 'A' })).toBe(
      'Site "A" already exists, skipped',
    );
    expect(
      siteImportProblemText({ row: 3, reason: 'ratingNeeded', value: 'S-1, EVSE 2', limit: 1 }),
    ).toBe('Row 3: connector 1 of S-1, EVSE 2 needs a maxPowerKw or a maxCurrentAmps above 0');
  });

  it('has a text for every reason in every language of the CSMS', () => {
    for (const language of ['en', 'de', 'es', 'zh', 'zh-TW']) {
      const file = new URL(`../../../csms/src/i18n/locales/${language}.json`, import.meta.url);
      const texts = JSON.parse(readFileSync(file, 'utf8')) as {
        sites: { importProblems: Record<string, string> };
      };
      expect(Object.keys(texts.sites.importProblems).sort(), language).toEqual(
        [...SITE_IMPORT_REASONS].sort(),
      );
    }
  });
});
