// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  CONNECTOR_MAX_POWER_REQUIRED_MESSAGE,
  OPERATOR_CONNECTOR_TYPES,
} from './connector-power.js';

/**
 * The columns of the site import and what each takes. The API checks every row by itself with
 * them, so one wrong row never refuses the others.
 */
interface TextColumn {
  kind: 'text';
  max: number;
  required?: true;
  oneOf?: readonly string[];
}
interface NumberColumn {
  kind: 'number';
  min: number;
  max: number;
  /** Decimals a value may have; 0 means whole numbers. */
  decimals?: number;
}

const HIGHEST_ID = 2_147_483_647;

export const SITE_IMPORT_COLUMNS = {
  siteName: { kind: 'text', max: 255, required: true },
  stationId: { kind: 'text', max: 255 },
  stationModel: { kind: 'text', max: 100 },
  stationSerialNumber: { kind: 'text', max: 100 },
  stationStatus: { kind: 'text', max: 20, oneOf: ['available', 'unavailable', 'faulted'] },
  evseId: { kind: 'number', min: 1, max: HIGHEST_ID, decimals: 0 },
  connectorId: { kind: 'number', min: 1, max: HIGHEST_ID, decimals: 0 },
  // An export names the type a station never reported; it comes back as no type.
  connectorType: { kind: 'text', max: 50, oneOf: OPERATOR_CONNECTOR_TYPES },
  maxPowerKw: { kind: 'number', min: 0, max: 10_000 },
  maxCurrentAmps: { kind: 'number', min: 0, max: 1000, decimals: 1 },
  stationVendor: { kind: 'text', max: 100 },
  stationUsesUnits: { kind: 'text', max: 20 },
} as const satisfies Record<string, TextColumn | NumberColumn>;

export type SiteImportColumn = keyof typeof SITE_IMPORT_COLUMNS;

/** Whether a column of the file holds numbers. */
export function isSiteImportNumber(column: string): boolean {
  return (
    Object.hasOwn(SITE_IMPORT_COLUMNS, column) &&
    SITE_IMPORT_COLUMNS[column as SiteImportColumn].kind === 'number'
  );
}

/** Why a row, or a part of it, was not imported. The CSMS has a text for each in every language. */
export const SITE_IMPORT_REASONS = [
  'missing',
  'tooLong',
  'notInList',
  'notANumber',
  'notWhole',
  'tooManyDecimals',
  'tooSmall',
  'tooLarge',
  'powerNeeded',
  'ratingNeeded',
  'evseWithoutStation',
  'connectorWithoutEvse',
  'usesUnitsValue',
  'noSiteAccess',
  'siteExists',
  'vendorUnknown',
  'stationNotImportable',
  'stationIdSigns',
  'stationInController',
  'reportedByStation',
  'unitsOff',
  'unitsInUse',
  'stationExists',
  'evseExists',
  'connectorExists',
] as const;
export type SiteImportReason = (typeof SITE_IMPORT_REASONS)[number];

export interface SiteImportProblem {
  /** The row of the file, 1 for the first one after the header; null when it is about no single row. */
  row: number | null;
  reason: SiteImportReason;
  column?: SiteImportColumn;
  /** The value the file holds, or the name it is about. */
  value?: string;
  /** The limit the value breaks. */
  limit?: number;
}

export type SiteImportCells = Partial<Record<SiteImportColumn, unknown>>;
export type SiteImportValues = Partial<Record<SiteImportColumn, string | number>>;

const shorten = (text: string): string => (text.length > 80 ? `${text.slice(0, 80)}...` : text);

/** The values of a row, or the first thing that is wrong with it. An empty cell is no value. */
export function readSiteImportRow(
  cells: SiteImportCells,
): { values: SiteImportValues } | { problem: Omit<SiteImportProblem, 'row'> } {
  const values: SiteImportValues = {};
  for (const [name, spec] of Object.entries(SITE_IMPORT_COLUMNS)) {
    const column = name as SiteImportColumn;
    const cell = cells[column];
    const text =
      typeof cell === 'string'
        ? cell
        : typeof cell === 'number' || typeof cell === 'boolean'
          ? String(cell)
          : '';
    const refuse = (
      reason: SiteImportReason,
      limit?: number,
    ): { problem: Omit<SiteImportProblem, 'row'> } => ({
      problem: {
        reason,
        column,
        ...(text !== '' && { value: shorten(text) }),
        ...(limit != null && { limit }),
      },
    });
    if (text.trim() === '') {
      if ('required' in spec) return refuse('missing');
      continue;
    }
    if (spec.kind === 'text') {
      if (text.length > spec.max) return refuse('tooLong', spec.max);
      if ('oneOf' in spec && !(spec.oneOf as readonly string[]).includes(text)) {
        return refuse('notInList');
      }
      if (column !== 'connectorType' || text !== 'Unknown') values[column] = text;
      continue;
    }
    const number = Number(text);
    if (!Number.isFinite(number)) return refuse('notANumber');
    if (number < spec.min) return refuse('tooSmall', spec.min);
    if (number > spec.max) return refuse('tooLarge', spec.max);
    if ('decimals' in spec) {
      const factor = 10 ** spec.decimals;
      if (Math.abs(number * factor - Math.round(number * factor)) > 1e-9) {
        return spec.decimals === 0 ? refuse('notWhole') : refuse('tooManyDecimals', spec.decimals);
      }
    }
    values[column] = number;
  }
  return { values };
}

/** The problem in English, for the API; the CSMS shows its own text. */
export function siteImportProblemText(problem: SiteImportProblem): string {
  const { row, reason, column = 'siteName', value = '', limit = 0 } = problem;
  const n = String(limit);
  const texts: Record<SiteImportReason, string> = {
    missing: `missing ${column}`,
    tooLong: `${column}: at most ${n} characters`,
    notInList: `invalid ${column} "${value}"`,
    notANumber: `${column}: "${value}" is not a number`,
    notWhole: `${column}: "${value}" is not a whole number`,
    tooManyDecimals: `${column}: "${value}" has more than ${n} decimal`,
    tooSmall: `${column}: ${value} is below ${n}`,
    tooLarge: `${column}: ${value} is above ${n}`,
    powerNeeded: `maxPowerKw: ${CONNECTOR_MAX_POWER_REQUIRED_MESSAGE}`,
    ratingNeeded: `connector ${n} of ${value} needs a maxPowerKw or a maxCurrentAmps above 0`,
    evseWithoutStation: 'evseId provided without stationId',
    connectorWithoutEvse: 'connectorId provided without evseId',
    usesUnitsValue: 'stationUsesUnits must be true, false or empty',
    noSiteAccess: `no access to site "${value}"`,
    siteExists: `Site "${value}" already exists, skipped`,
    vendorUnknown: `vendor "${value}" not found`,
    stationNotImportable: `station "${value}" cannot be imported`,
    stationIdSigns: `stationId "${value}": use 1 to 128 letters, digits and * - _ = : + | @ . so the station can connect`,
    stationInController: `station "${value}" belongs to a local controller; remove it from its controller before moving it to another site`,
    reportedByStation: `${column}: the station reports it when it boots, so it cannot be changed`,
    unitsOff:
      'stationUsesUnits: station units are turned off (Enable Station Units in Settings > Integrations & Features)',
    unitsInUse: 'stationUsesUnits: the station has units: delete them before turning it off',
    stationExists: `Station "${value}" already exists, skipped`,
    evseExists: `EVSE ${n} on station "${value}" already exists, skipped`,
    connectorExists: `Connector ${n} of station "${value}" already exists, skipped`,
  };
  return row == null ? texts[reason] : `Row ${String(row)}: ${texts[reason]}`;
}
