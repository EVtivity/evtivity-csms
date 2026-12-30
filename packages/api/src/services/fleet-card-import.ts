// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { storedTokenValue } from '@evtivity/lib/rfid-card-number';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db, drivers, fleetDrivers } from '@evtivity/database';
import { ValidationError } from '@evtivity/lib';
import { isFleetUserCardType, PORTAL_ID_TOKEN_TYPES } from '@evtivity/lib/id-token-types';
import {
  FLEET_CARD_IMPORT_MAX_BYTES,
  FLEET_CARD_IMPORT_MAX_ROWS,
} from '@evtivity/lib/fleet-card-import';
import { cardIdMatchKey, isVehicleShapedTokenValue } from '@evtivity/lib/vehicle-id';
import {
  csvDataRows,
  csvJoinedLine,
  joinedRowMessage,
  readCsvTable,
  tooManyRowsMessage,
} from '@evtivity/lib/csv-parse';
import { tokenLabelProblem } from '../lib/token-label.js';
import * as tokenService from './token.service.js';

export type FleetCardImportField = 'idToken' | 'tokenType' | 'label' | 'memberEmail';
export type FleetCardImportReason =
  | 'missing'
  | 'invalid'
  | 'duplicate'
  | 'not_found'
  | 'not_allowed';

/** A refused row: its line in the file (the header is line 1), the field and why. Never the value. */
export interface FleetCardImportRefusal {
  row: number;
  field: FleetCardImportField;
  reason: FleetCardImportReason;
}

export interface FleetCardImportResult {
  created: number;
  /** Suspended cards of the member that were turned on instead of stored again. */
  turnedOn: number;
  refused: FleetCardImportRefusal[];
}

export interface FleetCardImportDeps {
  /** The active, not erased members of the fleet by lowercased email. */
  memberEmails(fleetId: string): Promise<Map<string, string>>;
  /** Adds the cards in sets of rows. */
  createCards: typeof tokenService.createFleetCards;
  /** Adds one card a member already holds and that is off: it turns on again. */
  createCard: typeof tokenService.createToken;
}

const HEADER_ALIASES: Record<string, FleetCardImportField> = {
  idtoken: 'idToken',
  id_token: 'idToken',
  card: 'idToken',
  card_value: 'idToken',
  value: 'idToken',
  rfid: 'idToken',
  rfid_card: 'idToken',
  tokentype: 'tokenType',
  token_type: 'tokenType',
  type: 'tokenType',
  label: 'label',
  name: 'label',
  memberemail: 'memberEmail',
  member_email: 'memberEmail',
  member: 'memberEmail',
  email: 'memberEmail',
};

class RowRefusal extends Error {
  constructor(
    readonly field: FleetCardImportField,
    readonly reason: FleetCardImportReason,
  ) {
    super(`${field} ${reason}`);
  }
}

function headerKey(cell: string): string {
  return cell
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

async function activeMemberEmails(fleetId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: drivers.id, email: drivers.email })
    .from(fleetDrivers)
    .innerJoin(drivers, eq(drivers.id, fleetDrivers.driverId))
    .where(
      and(
        eq(fleetDrivers.fleetId, fleetId),
        eq(drivers.isActive, true),
        isNull(drivers.erasedAt),
        sql`${drivers.email} IS NOT NULL`,
      ),
    );
  const byEmail = new Map<string, string>();
  for (const row of rows) {
    if (row.email != null) byEmail.set(row.email.trim().toLowerCase(), row.id);
  }
  return byEmail;
}

export const defaultFleetCardImportDeps: FleetCardImportDeps = {
  memberEmails: activeMemberEmails,
  createCards: tokenService.createFleetCards,
  createCard: tokenService.createToken,
};

/** The refusal a token service error stands for, or null for an error the import does not expect. */
function refusalOf(err: unknown, byFleetUser: boolean): RowRefusal | null {
  if (err instanceof RowRefusal) return err;
  // A fleet user never learns that a value is registered outside its fleet (security case 466).
  if (err instanceof tokenService.DuplicateTokenError)
    return new RowRefusal('idToken', byFleetUser ? 'invalid' : 'duplicate');
  if (
    err instanceof tokenService.VehicleShapedCardError ||
    err instanceof tokenService.FleetCardTypeNotAllowedError ||
    err instanceof tokenService.VehicleIdTokenInUseError ||
    err instanceof tokenService.FleetCardDeactivatedError ||
    err instanceof tokenService.TokenReactivationBlockedError ||
    err instanceof tokenService.PncContractTokenError
  ) {
    return new RowRefusal('idToken', 'invalid');
  }
  if (
    err instanceof tokenService.FleetCardDriverNotMemberError ||
    err instanceof tokenService.TokenDriverNotFoundError ||
    err instanceof tokenService.TokenDriverInactiveError
  ) {
    return new RowRefusal('memberEmail', 'not_found');
  }
  return null;
}

/** The refusal of a row the token service did not add. */
function refusalOfOutcome(
  outcome: 'token_exists' | 'vehicle_id_in_use' | 'not_member',
  byFleetUser: boolean,
): RowRefusal {
  if (outcome === 'not_member') return new RowRefusal('memberEmail', 'not_found');
  // A fleet user never learns that a value is registered outside its fleet (security case 466).
  const known = outcome === 'token_exists' && !byFleetUser;
  return new RowRefusal('idToken', known ? 'duplicate' : 'invalid');
}

/**
 * Adds the fleet RFID cards of a CSV file with the checks of a single add, all rows in one
 * transaction and in sets of rows, so a file of 2,000 rows takes seconds. A refused row changes
 * nothing, and the same file again adds nothing: its cards are stored already. Only a card its
 * member holds and that is off goes through the token service by itself, after the others.
 * The caller checked the fleet scope. Only an operator gives cards to members
 * by email (an active member of the fleet); a fleet user's file with a member
 * email is refused whole. A fleet that does not bill on account refuses the
 * file (FleetCardNotBillableError, nothing written). Refused rows name their
 * line, field and reason, never the cell value.
 */
export async function importFleetCards(
  scope: tokenService.FleetCardScope,
  csv: string,
  actor: tokenService.TokenActor,
  deps: FleetCardImportDeps = defaultFleetCardImportDeps,
): Promise<FleetCardImportResult> {
  if (Buffer.byteLength(csv, 'utf8') > FLEET_CARD_IMPORT_MAX_BYTES) {
    throw new ValidationError('The CSV file is larger than 512 KB', { field: 'csv' });
  }
  if (csv.trim() === '') throw new ValidationError('The CSV file is empty', { field: 'csv' });
  const table = readCsvTable(csv);
  const joinedLine = csvJoinedLine(table);
  if (joinedLine != null) {
    throw new ValidationError(joinedRowMessage(joinedLine), { field: 'csv', row: joinedLine });
  }
  const columns = new Map<FleetCardImportField, number>();
  table.columns.forEach((cell, index) => {
    const field = HEADER_ALIASES[headerKey(cell)];
    if (field != null && !columns.has(field)) columns.set(field, index);
  });
  if (!columns.has('idToken')) {
    throw new ValidationError('The CSV file has no idToken column', { field: 'csv' });
  }
  const dataRows = csvDataRows(table);
  if (dataRows.length > FLEET_CARD_IMPORT_MAX_ROWS) {
    throw new ValidationError(tooManyRowsMessage(FLEET_CARD_IMPORT_MAX_ROWS), { field: 'csv' });
  }
  const cellOf = (cells: string[], field: FleetCardImportField): string => {
    const index = columns.get(field);
    return index == null ? '' : (cells[index] ?? '').trim();
  };

  // A fleet user never matches a member by email: a created or refused row
  // would tell it which address belongs to a member (security case 449). It
  // gives cards to members on the RFID Cards tab, where it picks them by name. A row with an
  // address is refused as such, whoever the address belongs to.
  const members: Map<string, string> =
    columns.has('memberEmail') && !scope.byFleetUser
      ? await deps.memberEmails(scope.fleetId)
      : new Map<string, string>();
  const seen = new Set<string>();
  const result: FleetCardImportResult = { created: 0, turnedOn: 0, refused: [] };
  const refuse = (line: number, { field, reason }: RowRefusal): void => {
    result.refused.push({ row: line, field, reason });
  };
  const accepted: { line: number; card: tokenService.NewFleetCard }[] = [];
  for (const { cells, line } of dataRows) {
    try {
      const typeCell = cellOf(cells, 'tokenType');
      const tokenType = typeCell === '' ? 'ISO14443' : typeCell;
      const idToken = storedTokenValue(cellOf(cells, 'idToken'), tokenType);
      if (idToken === '') throw new RowRefusal('idToken', 'missing');
      if (idToken.length > 255) throw new RowRefusal('idToken', 'invalid');
      if (!(PORTAL_ID_TOKEN_TYPES as readonly string[]).includes(tokenType)) {
        throw new RowRefusal('tokenType', 'invalid');
      }
      if (scope.byFleetUser && !isFleetUserCardType(tokenType)) {
        throw new RowRefusal('tokenType', 'invalid');
      }
      const key = `${tokenType}\u0000${cardIdMatchKey(idToken, tokenType)}`;
      if (seen.has(key)) throw new RowRefusal('idToken', 'duplicate');
      const label = cellOf(cells, 'label');
      if (label !== '' && tokenLabelProblem(label) != null) {
        throw new RowRefusal('label', 'invalid');
      }
      const email = cellOf(cells, 'memberEmail').toLowerCase();
      if (email !== '' && scope.byFleetUser) throw new RowRefusal('memberEmail', 'not_allowed');
      let driverId: string | null = null;
      if (email !== '') {
        driverId = members.get(email) ?? null;
        if (driverId == null) throw new RowRefusal('memberEmail', 'not_found');
      }
      seen.add(key);
      // No card of a fleet user has the shape of a vehicle id, as in a single add.
      if (scope.byFleetUser && isVehicleShapedTokenValue(idToken)) {
        throw new RowRefusal('idToken', 'invalid');
      }
      accepted.push({
        line,
        card: { idToken, tokenType, label: label === '' ? null : label, driverId },
      });
    } catch (err) {
      if (!(err instanceof RowRefusal)) throw err;
      refuse(line, err);
    }
  }
  if (accepted.length === 0) return result;

  const outcomes = await deps.createCards(
    accepted.map(({ card }) => card),
    actor,
    scope,
  );
  for (const [i, { line, card }] of accepted.entries()) {
    const outcome = outcomes[i];
    if (outcome == null) throw new Error('A card of the file has no outcome');
    if (outcome === 'created') {
      result.created += 1;
    } else if (outcome === 'stored_off') {
      try {
        const turnedOnBefore = result.turnedOn;
        const token = await deps.createCard(card, actor, {
          fleet: scope,
          onTurnedOn: () => {
            result.turnedOn += 1;
          },
        });
        if (token == null) throw new RowRefusal('idToken', 'invalid');
        // Somebody deleted the card since it was read: it is a new one then.
        if (result.turnedOn === turnedOnBefore) result.created += 1;
      } catch (err) {
        const refusal = refusalOf(err, scope.byFleetUser);
        if (refusal == null) throw err;
        refuse(line, refusal);
      }
    } else {
      refuse(line, refusalOfOutcome(outcome, scope.byFleetUser));
    }
  }
  result.refused.sort((a, b) => a.row - b.row);
  return result;
}
