// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type postgres from 'postgres';
import {
  REFUSED_TOKEN_STOP_REASON,
  isControllerMember,
  mayNeedRefusedTokenStop,
  stopRefusedLateTransaction,
} from '../../../handlers/v2_1/refused-late-transaction-stop.js';

const logger = pino({ level: 'silent' });

/** A tagged-template sql fake that answers each query in turn and records its text. */
function fakeSql(answers: (unknown[] | Error)[]): { sql: postgres.Sql; queries: string[] } {
  const queries: string[] = [];
  const fn = (strings: TemplateStringsArray): Promise<unknown[]> => {
    queries.push(strings.join('?'));
    const next = answers.shift() ?? [];
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return { sql: fn as unknown as postgres.Sql, queries };
}

describe('mayNeedRefusedTokenStop', () => {
  const member = (): Promise<boolean> => Promise.resolve(true);
  const notMember = (): Promise<boolean> => Promise.resolve(false);

  it('stops a refused token of a controller member or an offline event, never an Ended', async () => {
    expect(await mayNeedRefusedTokenStop({ eventType: 'Started' }, 'Blocked', member)).toBe(true);
    expect(
      await mayNeedRefusedTokenStop({ eventType: 'Updated', offline: true }, 'Invalid', notMember),
    ).toBe(true);
    expect(await mayNeedRefusedTokenStop({ eventType: 'Ended' }, 'Blocked', member)).toBe(false);
  });

  it('leaves accepted, NoCredit and direct online events to the station', async () => {
    expect(await mayNeedRefusedTokenStop({ eventType: 'Started' }, 'Accepted', member)).toBe(false);
    expect(await mayNeedRefusedTokenStop({ eventType: 'Started' }, 'NoCredit', member)).toBe(false);
    expect(await mayNeedRefusedTokenStop({ eventType: 'Started' }, 'Blocked', notMember)).toBe(
      false,
    );
  });

  it('leaves a charge scope or usage limit refusal to the payment gate (PP-I1)', async () => {
    for (const reason of ['card_charge_scope', 'usage_limit']) {
      expect(
        await mayNeedRefusedTokenStop(
          { eventType: 'Started', offline: true },
          'NotAtThisLocation',
          member,
          reason,
        ),
      ).toBe(false);
    }
    expect(
      await mayNeedRefusedTokenStop(
        { eventType: 'Started', offline: true },
        'NotAtThisLocation',
        member,
        null,
      ),
    ).toBe(true);
  });

  it('reads the membership only for a refused token', async () => {
    const read = vi.fn(member);
    await mayNeedRefusedTokenStop({ eventType: 'Started' }, 'Accepted', read);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('isControllerMember', () => {
  it('reads local_controller_id and counts a failed read as a member', async () => {
    expect(await isControllerMember(fakeSql([[{ member: true }]]).sql, 'st1', logger)).toBe(true);
    expect(await isControllerMember(fakeSql([[{ member: false }]]).sql, 'st1', logger)).toBe(false);
    expect(await isControllerMember(fakeSql([new Error('down')]).sql, 'st1', logger)).toBe(true);
    expect(await isControllerMember(fakeSql([]).sql, null, logger)).toBe(false);
  });
});

describe('stopRefusedLateTransaction', () => {
  const deps = (
    sql: postgres.Sql,
    requestStop = vi.fn().mockResolvedValue({ status: 'Accepted' }),
  ) => ({
    sql,
    logger,
    waitForSession: vi.fn().mockResolvedValue(true),
    requestStop,
  });

  it('sends one stop from the call that claimed the active session', async () => {
    const { sql, queries } = fakeSql([[{ id: 'sess-1' }]]);
    const d = deps(sql);
    expect(await stopRefusedLateTransaction(d, 'CS-1', 'st1', 'tx-1')).toBe(true);
    expect(d.waitForSession).toHaveBeenCalledOnce();
    expect(d.requestStop).toHaveBeenCalledWith('CS-1', 'tx-1');
    expect(queries[0]).toContain('stopped_reason IS NULL');
    expect(queries[0]).toContain("status = 'active'");
  });

  it('sends nothing when the session is already claimed or ended', async () => {
    const { sql } = fakeSql([[]]);
    const d = deps(sql);
    expect(await stopRefusedLateTransaction(d, 'CS-1', 'st1', 'tx-1')).toBe(false);
    expect(d.requestStop).not.toHaveBeenCalled();
  });

  it('releases the claim when the send fails, so a later event tries again', async () => {
    const { sql, queries } = fakeSql([[{ id: 'sess-1' }], []]);
    const d = deps(sql, vi.fn().mockRejectedValue(new Error('not connected')));
    expect(await stopRefusedLateTransaction(d, 'CS-1', 'st1', 'tx-1')).toBe(false);
    expect(queries).toHaveLength(2);
    expect(queries[1]).toContain('stopped_reason = NULL');
  });

  it('releases the claim when the station answers Rejected, so a later event tries again (PP-L1)', async () => {
    const { sql, queries } = fakeSql([[{ id: 'sess-1' }], []]);
    const d = deps(sql, vi.fn().mockResolvedValue({ status: 'Rejected' }));
    expect(await stopRefusedLateTransaction(d, 'CS-1', 'st1', 'tx-1')).toBe(false);
    expect(queries).toHaveLength(2);
    expect(queries[1]).toContain('stopped_reason = NULL');
  });

  it('never throws on a database error', async () => {
    const { sql } = fakeSql([new Error('down')]);
    const d = deps(sql);
    expect(await stopRefusedLateTransaction(d, 'CS-1', 'st1', 'tx-1')).toBe(false);
    expect(d.requestStop).not.toHaveBeenCalled();
  });

  it('claims with the DeAuthorized stopped reason', () => {
    expect(REFUSED_TOKEN_STOP_REASON).toBe('DeAuthorized');
  });
});
