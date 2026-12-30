// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isIsoDay } from '@evtivity/lib/calendar-date';
import { fromZonedInput, zonedDayEnd } from '@evtivity/lib/timezone';

const DATE_TIME =
  /^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * The expiry of an imported RFID card, or null when the text is none. A day alone
 * is valid until its end; a day or a time without an offset counts in the time zone
 * given (the company's).
 */
export function parseImportExpiry(value: string, timeZone: string): Date | null {
  const text = value.trim();
  if (isIsoDay(text)) return zonedDayEnd(text, timeZone);
  const match = DATE_TIME.exec(text);
  const [, day, hour, minute, second, offset] = match ?? [];
  if (day == null || hour == null || minute == null || !isIsoDay(day)) return null;
  const at =
    offset == null
      ? fromZonedInput(`${day}T${hour}:${minute}:${second ?? '00'}`, timeZone)
      : new Date(text.replace(' ', 'T'));
  return Number.isNaN(at.getTime()) ? null : at;
}

/** The status column: true or false in any letter case, empty for active, null for any other word. */
export function parseImportStatus(value: string | boolean | undefined): boolean | null {
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  if (text === '' || text === 'true') return true;
  return text === 'false' ? false : null;
}

/** A value of the file as an error names it: short enough to read. */
export function importedValue(value: string): string {
  const text = value.trim();
  return `"${text.length > 60 ? `${text.slice(0, 60)}…` : text}"`;
}

/** Why a row of the import is refused. The dashboard translates the code with its details. */
export const TOKEN_IMPORT_ROW_CODES = [
  'missing_id_or_type',
  'id_token_too_long',
  'unknown_token_type',
  'invalid_vehicle_id',
  'drivers_write_required',
  'driver_email_too_long',
  'invalid_driver_email',
  'invalid_status',
  'duplicate_row',
  'invalid_expiry',
  'label_too_long',
  'label_characters',
  'driver_not_found',
  'driver_inactive',
  'token_exists',
  'vehicle_id_in_use',
] as const;
export type TokenImportRowCode = (typeof TOKEN_IMPORT_ROW_CODES)[number];

export interface TokenImportRowError {
  /** The row below the header is 1. */
  row: number;
  code: TokenImportRowCode;
  /** The values the text of the code names, or null when it names none. */
  details: Record<string, string | number> | null;
}

/** The refusal in English, for `errors`, which scripts read. */
export function tokenImportRowText({ row, code, details }: TokenImportRowError): string {
  const d = (name: string): string => String(details?.[name] ?? '');
  const atRow = `Row ${String(row)}: `;
  const ofToken = `Row for ${d('idToken')} (${d('tokenType')}): `;
  switch (code) {
    case 'missing_id_or_type':
      return `${atRow}missing idToken or tokenType`;
    case 'id_token_too_long':
      return `${atRow}idToken is longer than ${d('max')} characters`;
    case 'unknown_token_type':
      return `${atRow}unknown tokenType ${d('value')}`;
    case 'invalid_vehicle_id':
      return `${atRow}${d('value')} is not a ${d('tokenType')}`;
    case 'drivers_write_required':
      return `${atRow}linking a card to a driver needs the drivers:write permission`;
    case 'driver_email_too_long':
      return `${atRow}driverEmail is longer than ${d('max')} characters`;
    case 'invalid_driver_email':
      return `${atRow}invalid driverEmail`;
    case 'invalid_status':
      return `${atRow}isActive takes true, false or nothing, not ${d('value')}`;
    case 'duplicate_row':
      return `${atRow}duplicate of an earlier row in this import (${d('idToken')}, ${d('tokenType')})`;
    case 'invalid_expiry':
      return `${atRow}expiresAt ${d('value')} is not a date like 2027-12-31 or 2027-12-31T18:00`;
    case 'label_too_long':
      return `${atRow}label is longer than ${d('max')} characters`;
    case 'label_characters':
      return `${atRow}label contains control or invisible format characters`;
    case 'driver_not_found':
      return `${ofToken}driver not found for email ${d('email')}`;
    case 'driver_inactive':
      return `${ofToken}driver ${d('email')} is inactive`;
    case 'token_exists':
      return `${ofToken}token already exists`;
    case 'vehicle_id_in_use':
      return `${ofToken}another driver's vehicle uses this id`;
  }
}
