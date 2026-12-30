// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

const errors = vi.hoisted(() => {
  class DuplicateTokenError extends Error {}
  class VehicleShapedCardError extends Error {}
  class FleetCardTypeNotAllowedError extends Error {}
  class VehicleIdTokenInUseError extends Error {}
  class FleetCardDeactivatedError extends Error {}
  class TokenReactivationBlockedError extends Error {}
  class PncContractTokenError extends Error {}
  class FleetCardDriverNotMemberError extends Error {}
  class TokenDriverNotFoundError extends Error {}
  class TokenDriverInactiveError extends Error {}
  class FleetCardNotBillableError extends Error {}
  return {
    DuplicateTokenError,
    VehicleShapedCardError,
    FleetCardTypeNotAllowedError,
    VehicleIdTokenInUseError,
    FleetCardDeactivatedError,
    TokenReactivationBlockedError,
    PncContractTokenError,
    FleetCardDriverNotMemberError,
    TokenDriverNotFoundError,
    TokenDriverInactiveError,
    FleetCardNotBillableError,
    createToken: vi.fn(),
    createFleetCards: vi.fn(),
  };
});

vi.mock('../services/token.service.js', () => errors);
vi.mock('@evtivity/database', () => ({ db: {}, drivers: {}, fleetDrivers: {} }));

import {
  FLEET_CARD_IMPORT_MAX_ROWS,
  FLEET_CARD_IMPORT_TEMPLATE,
} from '@evtivity/lib/fleet-card-import';
import { importFleetCards, type FleetCardImportDeps } from '../services/fleet-card-import.js';
import type { NewFleetCardOutcome } from '../services/token.service.js';

const scope = { fleetId: 'flt_1', byFleetUser: false };
const fleetUserScope = { fleetId: 'flt_1', byFleetUser: true };
const actor = { type: 'operator', userId: 'usr_1' } as const;

type Outcome = NewFleetCardOutcome;
/** The cards of the file reach the service in one call; `outcomeOf` says what becomes of each. */
const cardsBy = (outcomeOf: (idToken: string) => Outcome = () => 'created') =>
  vi.fn<FleetCardImportDeps['createCards']>((cards) =>
    Promise.resolve(cards.map((card) => outcomeOf(card.idToken))),
  );

function deps(
  members: Record<string, string> = {},
  createCards: FleetCardImportDeps['createCards'] = cardsBy(),
  createCard = vi.fn(() => Promise.reject(new Error('one card by itself'))),
): FleetCardImportDeps {
  return {
    memberEmails: () => Promise.resolve(new Map(Object.entries(members))),
    createCards,
    createCard: createCard,
  };
}

describe('importFleetCards', () => {
  it('answers a fleet user a value registered outside its fleet as not valid, never as registered', async () => {
    const createCards = cardsBy((idToken) => (idToken === 'TAKEN' ? 'token_exists' : 'created'));
    const csv = ['idToken,tokenType,label', 'TAKEN,,', 'CARD-2,,', 'CARD-2,,'].join('\n');
    const asFleetUser = await importFleetCards(fleetUserScope, csv, actor, deps({}, createCards));
    expect(asFleetUser.refused).toEqual([
      { row: 2, field: 'idToken', reason: 'invalid' },
      // A repeat within the file says nothing about other fleets.
      { row: 4, field: 'idToken', reason: 'duplicate' },
    ]);
    const asOperator = await importFleetCards(scope, csv, actor, deps({}, createCards));
    expect(asOperator.refused[0]).toEqual({ row: 2, field: 'idToken', reason: 'duplicate' });
  });

  it('refuses a fleet user every card type but ISO14443 and ISO15693, and writes nothing for them', async () => {
    const createCards = cardsBy();
    const csv = [
      'idToken,tokenType,label',
      'CARD-1,,',
      'CARD-2,ISO15693,',
      'CARD-3,KeyCode,',
      'CARD-4,eMAID,',
      'CARD-5,Local,',
    ].join('\n');
    const result = await importFleetCards(fleetUserScope, csv, actor, deps({}, createCards));
    expect(result.created).toBe(2);
    expect(result.refused).toEqual([
      { row: 4, field: 'tokenType', reason: 'invalid' },
      { row: 5, field: 'tokenType', reason: 'invalid' },
      { row: 6, field: 'tokenType', reason: 'invalid' },
    ]);
    expect(createCards.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ idToken: 'CARD-1', tokenType: 'ISO14443' }),
      expect.objectContaining({ idToken: 'CARD-2', tokenType: 'ISO15693' }),
    ]);
  });

  it('gives every valid row to the token service in one call, with the fleet scope', async () => {
    const createCards = cardsBy();
    const csv =
      '﻿Card Value,Type,Label,Member Email\r\nCARD-1,,Van 1,\r\n"CARD,2",ISO15693,,Lee@Example.com\r\n\r\n';
    const result = await importFleetCards(
      scope,
      csv,
      actor,
      deps({ 'lee@example.com': 'drv_lee' }, createCards),
    );
    expect(result).toEqual({ created: 2, turnedOn: 0, refused: [] });
    expect(createCards.mock.calls).toEqual([
      [
        [
          { idToken: 'CARD-1', tokenType: 'ISO14443', label: 'Van 1', driverId: null },
          { idToken: 'CARD,2', tokenType: 'ISO15693', label: null, driverId: 'drv_lee' },
        ],
        actor,
        scope,
      ],
    ]);
  });

  it('refuses rows by line, field and reason without the value, and keeps the others', async () => {
    const outcomes: Record<string, Outcome> = {
      ...{ TAKEN: 'token_exists', 'VID:ABC': 'vehicle_id_in_use', GONE: 'not_member' },
    };
    const createCards = cardsBy((idToken) => outcomes[idToken] ?? 'created');
    const csv = [
      'idToken,tokenType,label,memberEmail',
      ',ISO14443,,',
      'CARD-1,Central,,',
      'CARD-2,,,nobody@example.com',
      'TAKEN,,,',
      'VID:ABC,,,',
      'CARD-3,,Bad‮label,',
      'CARD-4,,,',
      'CARD-4,,,',
      'GONE,,,lee@example.com',
    ].join('\n');
    const result = await importFleetCards(
      scope,
      csv,
      actor,
      deps({ 'lee@example.com': 'drv_lee' }, createCards),
    );
    expect(result.created).toBe(1);
    expect(result.refused).toEqual([
      { row: 2, field: 'idToken', reason: 'missing' },
      { row: 3, field: 'tokenType', reason: 'invalid' },
      { row: 4, field: 'memberEmail', reason: 'not_found' },
      { row: 5, field: 'idToken', reason: 'duplicate' },
      { row: 6, field: 'idToken', reason: 'invalid' },
      { row: 7, field: 'label', reason: 'invalid' },
      { row: 9, field: 'idToken', reason: 'duplicate' },
      { row: 10, field: 'memberEmail', reason: 'not_found' },
    ]);
    expect(JSON.stringify(result)).not.toContain('nobody@example.com');
    expect(JSON.stringify(result)).not.toContain('TAKEN');
  });

  it('refuses a file over the size cap, over the row cap or without an idToken column', async () => {
    const big = `idToken\n${'x'.repeat(512 * 1024)}`;
    await expect(importFleetCards(scope, big, actor, deps())).rejects.toThrow('512 KB');
    const many = `idToken\n${Array.from({ length: FLEET_CARD_IMPORT_MAX_ROWS + 1 }, (_, i) => `C-${String(i)}`).join('\n')}`;
    await expect(importFleetCards(scope, many, actor, deps())).rejects.toThrow('2000 rows');
    await expect(importFleetCards(scope, 'label\nVan 1\n', actor, deps())).rejects.toThrow(
      'no idToken column',
    );
    await expect(importFleetCards(scope, '', actor, deps())).rejects.toThrow('empty');
  });

  it('refuses a file in which a stray quote joins rows, and adds nothing', async () => {
    const createCards = cardsBy();
    const csv = 'idToken,label\nCARD-1,Van 1\n"CARD-2,Van 2\n"CARD-3",Van 3';
    await expect(importFleetCards(scope, csv, actor, deps({}, createCards))).rejects.toMatchObject({
      statusCode: 400,
      details: { field: 'csv', row: 3 },
    });
    expect(createCards).not.toHaveBeenCalled();
  });

  it('stops on an error the import does not expect', async () => {
    const createCards = vi.fn(() => Promise.reject(new Error('database down')));
    await expect(
      importFleetCards(scope, 'idToken\nCARD-1\n', actor, deps({}, createCards)),
    ).rejects.toThrow('database down');
  });

  it('refuses each row with a member email for a fleet user, before any lookup, and adds the rest', async () => {
    const createCards = cardsBy();
    const memberEmails = vi.fn(() => Promise.resolve(new Map([['lee@example.com', 'drv_lee']])));
    const csv = 'idToken,memberEmail\nX1,lee@example.com\nX2,bob@example.com\nX3,\n';
    const result = await importFleetCards(fleetUserScope, csv, actor, {
      ...deps({}, createCards),
      memberEmails,
    });
    // A member's address and a stranger's read the same (security case 449).
    expect(result).toEqual({
      created: 1,
      turnedOn: 0,
      refused: [
        { row: 2, field: 'memberEmail', reason: 'not_allowed' },
        { row: 3, field: 'memberEmail', reason: 'not_allowed' },
      ],
    });
    expect(memberEmails).not.toHaveBeenCalled();
    expect(createCards).toHaveBeenCalledTimes(1);
  });

  it('imports a fleet user file whose member email column is empty', async () => {
    const createCards = cardsBy();
    const result = await importFleetCards(
      fleetUserScope,
      'idToken,memberEmail\nX1,\n',
      actor,
      deps({}, createCards),
    );
    expect(result).toEqual({ created: 1, turnedOn: 0, refused: [] });
  });

  it('stops the whole file when the fleet does not bill on account', async () => {
    const createCards = vi.fn(() => Promise.reject(new errors.FleetCardNotBillableError()));
    await expect(
      importFleetCards(scope, 'idToken\nCARD-1\nCARD-2\n', actor, deps({}, createCards)),
    ).rejects.toBeInstanceOf(errors.FleetCardNotBillableError);
    expect(createCards).toHaveBeenCalledTimes(1);
  });

  it('ships a template the import reads', async () => {
    const createCards = cardsBy();
    const result = await importFleetCards(
      scope,
      FLEET_CARD_IMPORT_TEMPLATE,
      actor,
      deps({ 'driver@example.com': 'drv_1' }, createCards),
    );
    expect(result).toEqual({ created: 2, turnedOn: 0, refused: [] });
  });

  it('sends 2,000 rows in one call, and the same file again adds nothing', async () => {
    const stored = new Set<string>();
    const createCards = vi.fn<FleetCardImportDeps['createCards']>((cards) =>
      Promise.resolve(
        cards.map(({ idToken }) => {
          if (stored.has(idToken)) return 'token_exists';
          stored.add(idToken);
          return 'created';
        }),
      ),
    );
    const csv = `idToken\n${Array.from({ length: 2000 }, (_, i) => `C-${String(i)}`).join('\n')}`;
    expect(await importFleetCards(scope, csv, actor, deps({}, createCards))).toEqual({
      ...{ created: 2000, turnedOn: 0, refused: [] },
    });
    expect(createCards).toHaveBeenCalledTimes(1);
    const again = await importFleetCards(scope, csv, actor, deps({}, createCards));
    expect(again.created).toBe(0);
    expect(again.refused).toHaveLength(2000);
    expect(again.refused[1999]).toEqual({ row: 2001, field: 'idToken', reason: 'duplicate' });
  });

  it('turns a card its member holds on again by itself, and names its refusal in file order', async () => {
    const outcomes: Record<string, Outcome> = {
      ...{ OFF: 'stored_off', GONE: 'stored_off', DELETED: 'stored_off', TAKEN: 'token_exists' },
    };
    // DELETED: somebody deleted the card since it was read, so it is stored as a new one.
    const createCard = vi.fn(
      ({ idToken }: { idToken: string }, _actor: unknown, options: { onTurnedOn?: () => void }) => {
        if (idToken === 'GONE') return Promise.reject(new errors.FleetCardDeactivatedError());
        if (idToken === 'OFF') options.onTurnedOn?.();
        return Promise.resolve({ id: 'dtk_x' });
      },
    );
    const lines = ['GONE,lee@example.com', 'OFF,lee@example.com', 'TAKEN,', 'NEW,'];
    const csv = ['idToken,memberEmail', ...lines, 'DELETED,lee@example.com'].join('\n');
    const result = await importFleetCards(scope, csv, actor, {
      ...deps(
        { 'lee@example.com': 'drv_lee' },
        cardsBy((idToken) => outcomes[idToken] ?? 'created'),
      ),
      createCard: createCard as unknown as FleetCardImportDeps['createCard'],
    });
    expect(result).toEqual({
      created: 2,
      turnedOn: 1,
      refused: [
        { row: 2, field: 'idToken', reason: 'invalid' },
        { row: 4, field: 'idToken', reason: 'duplicate' },
      ],
    });
    expect(createCard).toHaveBeenCalledTimes(3);
  });

  it('refuses a fleet user the shape of a vehicle id before the token service', async () => {
    const createCards = cardsBy();
    const result = await importFleetCards(
      ...([fleetUserScope, 'idToken\nVID:001122334455\nCARD-1\n', actor] as const),
      deps({}, createCards),
    );
    expect(result).toEqual({
      ...{ created: 1, turnedOn: 0, refused: [{ row: 2, field: 'idToken', reason: 'invalid' }] },
    });
    expect(createCards.mock.calls[0]?.[0]).toHaveLength(1);
  });
});
