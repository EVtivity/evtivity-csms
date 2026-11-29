// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { limitTransition, profiledLimit, type LimitRecord } from '@evtivity/lib/load-limit-state';
import { stationEntryAfterEvent } from '@evtivity/database';
import {
  evseDefaultsMightKw,
  entriesAfterFailures,
  entriesForCuts,
  entriesForRaises,
  entriesWithTxProfileClears,
  hasUnconfirmedLimit,
  isLimitReserved,
  lostDefaultWindow,
  parseAppliedAllocations,
  TX_PROFILE_REPLY_BOUND_MS,
  txProfileClearsDue,
  withExpiredConfirmationWaits,
  withTxProfileSendTimes,
  type AppliedAllocation,
} from '../load-limit-entries.js';
import { chargingNeedsProfileId } from '@evtivity/lib/charging-profile-ids';
import { txProfileSendEvent } from '../tx-profile-record.js';

const NOW = 1_800_000_000_000;

function accepted(kw: number): LimitRecord {
  const sent = limitTransition(profiledLimit(kw), { type: 'send', commandId: 'c0', kw });
  return limitTransition(sent, { type: 'accepted', commandId: 'c0' });
}

function connectorEntry(extra: Partial<AppliedAllocation> = {}): AppliedAllocation {
  return {
    stationId: 'CS-1',
    stationDbId: 'sta_1',
    allocatedKw: 14,
    limit: accepted(14),
    method: 'evse_defaults',
    evseDefaults: [1, 2].map((evseNumber) => ({
      evseNumber,
      unitId: 'unt_box',
      kind: 'ac' as const,
      limitA: 10,
      limitKw: 7,
      rateUnit: 'A' as const,
      ratingKw: 22,
      limit: accepted(7),
    })),
    ...extra,
  };
}

/** Moves a JSON entry through the database writer, as the projections do. */
function after(
  entry: AppliedAllocation,
  ...events: Parameters<typeof stationEntryAfterEvent>[1][]
) {
  let raw = JSON.parse(JSON.stringify(entry)) as Record<string, unknown>;
  for (const event of events) raw = stationEntryAfterEvent(raw, event, NOW);
  const parsed = parseAppliedAllocations([raw]);
  if (parsed?.[0] == null) throw new Error('entry did not parse');
  return parsed[0];
}

const sent = (kw: number | null, commandId = 'tx1') =>
  ({
    type: 'txProfileSent',
    evseNumber: 1,
    profileId: 777,
    transactionId: 'T-1',
    commandId,
    kw,
  }) as const;

describe('TxProfile records (safety spec I8d)', () => {
  it('counts an EVSE at the higher of its TxProfile and its default while a record is pending', () => {
    expect(evseDefaultsMightKw(connectorEntry())).toBe(14);
    expect(evseDefaultsMightKw(after(connectorEntry(), sent(11)))).toBe(18);
    // A TxProfile below its default changes nothing; one of no known bound counts at the rating.
    expect(evseDefaultsMightKw(after(connectorEntry(), sent(3)))).toBe(14);
    expect(evseDefaultsMightKw(after(connectorEntry(), sent(null)))).toBe(29);
  });

  it('keeps the earlier might until the new send is accepted, then holds the accepted one', () => {
    const higher = after(connectorEntry(), sent(11, 'a'), {
      type: 'txProfileReply',
      outcome: 'accepted',
      commandId: 'a',
    });
    const lower = after(higher, sent(4, 'b'));
    expect(evseDefaultsMightKw(lower)).toBe(18);
    const settled = after(lower, { type: 'txProfileReply', outcome: 'accepted', commandId: 'b' });
    expect(evseDefaultsMightKw(settled)).toBe(14);
  });

  it('keeps the station reserved and its box window shut while a record is pending', () => {
    expect(isLimitReserved({ isOnline: true }, connectorEntry(), NOW)).toBe(false);
    const pending = after(connectorEntry(), sent(11));
    expect(isLimitReserved({ isOnline: true }, pending, NOW)).toBe(true);
    // The other EVSE of the box may not be raised above what it holds.
    expect(lostDefaultWindow(pending, NOW).capKw.get(2)).toBe(7);
    expect(lostDefaultWindow(connectorEntry(), NOW).capKw.size).toBe(0);
  });

  it('drops a record when the station ends its transaction, not before', () => {
    const pending = after(connectorEntry(), sent(11));
    expect(
      after(pending, { type: 'txProfileEnded', transactionId: 'T-other' }).txProfiles,
    ).toHaveLength(1);
    expect(
      after(pending, { type: 'txProfileEnded', transactionId: 'T-1' }).txProfiles,
    ).toBeUndefined();
  });

  it('makes a record unknown on a boot and keeps it counted', () => {
    const booted = after(
      connectorEntry(),
      sent(11, 'a'),
      { type: 'txProfileReply', outcome: 'accepted', commandId: 'a' },
      { type: 'boot' },
    );
    expect(booted.txProfiles?.[0]?.limit.state).toBe('unknown');
    expect(booted.txProfiles?.[0]?.profileId).toBe(777);
  });

  it('clears by the exact id only once the send settled, never to a station of another method', () => {
    const inFlight = after(connectorEntry(), sent(11));
    expect(txProfileClearsDue(inFlight, NOW)).toEqual([]);
    const lost = after(inFlight, { type: 'txProfileReply', outcome: 'lost', commandId: 'tx1' });
    expect(txProfileClearsDue(lost, NOW).map((t) => t.profileId)).toEqual([777]);
    expect(hasUnconfirmedLimit(lost, NOW)).toBe(true);
    const stationMax = { ...lost };
    delete stationMax.method;
    expect(txProfileClearsDue(stationMax, NOW)).toEqual([]);
  });

  it('counts an unanswered send as lost past its reply bound (review M1)', () => {
    const inFlight = after(connectorEntry(), sent(11));
    // Stamped with the event's (database) time, never the app clock.
    expect(Math.abs(NOW - Date.now())).toBeGreaterThan(TX_PROFILE_REPLY_BOUND_MS);
    expect(inFlight.txProfiles?.[0]?.sentAtMs).toBe(NOW);
    expect(txProfileClearsDue(inFlight, NOW + TX_PROFILE_REPLY_BOUND_MS - 1)).toEqual([]);
    expect(
      txProfileClearsDue(inFlight, NOW + TX_PROFILE_REPLY_BOUND_MS).map((t) => t.profileId),
    ).toEqual([777]);
    // A record stored before send times stays in flight until a claim stamps it.
    const untimed: AppliedAllocation = {
      ...inFlight,
      txProfiles: (inFlight.txProfiles ?? []).map(({ sentAtMs: _, ...t }) => t),
    };
    expect(txProfileClearsDue(untimed, NOW + TX_PROFILE_REPLY_BOUND_MS * 10)).toEqual([]);
    const stamped = withTxProfileSendTimes(untimed.txProfiles ?? [], NOW + 5_000);
    expect(stamped[0]?.sentAtMs).toBe(NOW + 5_000);
    const later = { ...untimed, txProfiles: stamped };
    expect(txProfileClearsDue(later, NOW + 5_000 + TX_PROFILE_REPLY_BOUND_MS - 1)).toEqual([]);
    expect(txProfileClearsDue(later, NOW + 5_000 + TX_PROFILE_REPLY_BOUND_MS)).toHaveLength(1);
    // A stamp never moves a known send time.
    expect(withTxProfileSendTimes(inFlight.txProfiles ?? [], NOW + 9_000)[0]?.sentAtMs).toBe(NOW);
  });

  it('records the clear in the claim and drops the record on Accepted or Unknown', () => {
    const lost = after(connectorEntry(), sent(11), {
      type: 'txProfileReply',
      outcome: 'lost',
      commandId: 'tx1',
    });
    const claim = entriesWithTxProfileClears(
      [lost],
      [{ stationDbId: 'sta_1', commandId: 'clr1', chargingProfileId: 777 }],
      NOW,
    );
    expect([...claim.recorded]).toEqual(['clr1']);
    const clearing = claim.entries[0] as AppliedAllocation;
    expect(clearing.txProfiles?.[0]?.limit.state).toBe('clearing');
    expect(txProfileClearsDue(clearing, NOW)).toEqual([]);
    // A clear of another id records nothing.
    expect(
      entriesWithTxProfileClears(
        [lost],
        [{ stationDbId: 'sta_1', commandId: 'x', chargingProfileId: 9 }],
        NOW,
      ).recorded.size,
    ).toBe(0);
    // A record whose send is still in flight is not cleared: the send could land after the clear.
    expect(
      entriesWithTxProfileClears(
        [after(connectorEntry(), sent(11))],
        [{ stationDbId: 'sta_1', commandId: 'clr2', chargingProfileId: 777 }],
        NOW,
      ).recorded.size,
    ).toBe(0);
    const refused = after(clearing, {
      type: 'creditClearReply',
      resolved: false,
      commandId: 'clr1',
    });
    expect(refused.txProfiles).toHaveLength(1);
    expect(txProfileClearsDue(refused, NOW)).toEqual([]);
    const cleared = after(clearing, {
      type: 'creditClearReply',
      resolved: true,
      commandId: 'clr1',
    });
    expect(cleared.txProfiles).toBeUndefined();
    expect(isLimitReserved({ isOnline: true }, cleared, NOW)).toBe(false);
  });

  it('keeps the record of an unpublished or expired clear and of the locked row', () => {
    const lost = after(connectorEntry(), sent(11), {
      type: 'txProfileReply',
      outcome: 'lost',
      commandId: 'tx1',
    });
    const clearing = entriesWithTxProfileClears(
      [lost],
      [{ stationDbId: 'sta_1', commandId: 'clr1', chargingProfileId: 777 }],
      NOW,
    ).entries;
    const unpublished = entriesAfterFailures(clearing, [
      {
        stationDbId: 'sta_1',
        commandId: 'clr1',
        target: 'txProfile',
        profileId: 777,
        kind: 'unpublished',
      },
    ]);
    expect(unpublished[0]?.txProfiles?.[0]?.limit.state).toBe('unknown');
    const expired = withExpiredConfirmationWaits(clearing, true, NOW);
    expect(expired[0]?.txProfiles?.[0]?.limit.state).not.toBe('clearing');
    // The cycle's entry never drops a record the locked row holds.
    const fromCycle = { ...connectorEntry() };
    const merged = entriesForCuts([fromCycle], clearing, [], new Set(), NOW);
    expect(merged[0]?.txProfiles?.[0]?.profileId).toBe(777);
  });
});

describe('a TxProfile on a station limited as a whole', () => {
  const stationLimit = (): AppliedAllocation => {
    const entry = connectorEntry();
    delete entry.method;
    delete entry.evseDefaults;
    return entry;
  };
  const held = () =>
    after(stationLimit(), sent(11), {
      type: 'txProfileReply',
      outcome: 'accepted',
      commandId: 'tx1',
    });
  const active = new Set(['T-1']);
  const ended = new Set<string>();

  it('is due a clear only once its transaction ended, never while its session runs', () => {
    expect(txProfileClearsDue(held(), NOW, active)).toEqual([]);
    expect(txProfileClearsDue(held(), NOW, new Set()).map((t) => t.profileId)).toEqual([777]);
    expect(txProfileClearsDue(held(), NOW)).toEqual([]);
  });

  it('stays counted through a dropped clear and is cleared again after the reconnect', () => {
    const claim = entriesWithTxProfileClears(
      [held()],
      [{ stationDbId: 'sta_1', commandId: 'clr1', chargingProfileId: 777 }],
      NOW,
    );
    const clearing = claim.entries[0] as AppliedAllocation;
    expect(clearing.txProfiles?.[0]?.limit.state).toBe('clearing');
    expect(txProfileClearsDue(clearing, NOW, ended)).toEqual([]);
    // The station was offline: the clear never reached it, the record stays counted.
    const dropped = after(clearing, {
      type: 'creditClearReply',
      resolved: false,
      notSent: true,
      commandId: 'clr1',
    });
    expect(dropped.txProfiles).toHaveLength(1);
    // Unknown: the station may still hold it, so it counts until a clear is answered.
    expect(dropped.txProfiles?.[0]?.limit.state).toBe('unknown');
    const later = NOW + 10 * TX_PROFILE_REPLY_BOUND_MS;
    expect(txProfileClearsDue(dropped, later, ended).map((t) => t.profileId)).toEqual([777]);
    const again = entriesWithTxProfileClears(
      [dropped],
      [{ stationDbId: 'sta_1', commandId: 'clr2', chargingProfileId: 777 }],
      later,
    ).entries[0] as AppliedAllocation;
    const cleared = after(again, { type: 'creditClearReply', resolved: true, commandId: 'clr2' });
    expect(cleared.txProfiles).toBeUndefined();
  });
});

describe('load management own TxProfiles (review H3)', () => {
  const ownEvse = {
    sessionId: 'ses_1',
    transactionId: 'T-7',
    evseNumber: 1,
    kind: 'ac' as const,
    limitKw: 9,
    limitA: 13,
    phases: 3,
    rateUnit: 'A' as const,
    limit: accepted(9),
  };
  const profileId = chargingNeedsProfileId('CS-1', 'T-7');

  it('carries its EVSE limits into the ledger on a method change', () => {
    const stationMax = connectorEntry({ evses: [ownEvse] });
    delete stationMax.method;
    delete stationMax.evseDefaults;
    const switched = after(stationMax, { type: 'methodChanged', toEvseDefaults: true });
    expect(switched.evses).toBeUndefined();
    expect(switched.txProfiles).toEqual([
      expect.objectContaining({ evseNumber: 1, profileId, transactionId: 'T-7', mightKw: 9 }),
    ]);
    expect(isLimitReserved({ isOnline: true }, switched, NOW)).toBe(true);
    expect(txProfileClearsDue(switched, NOW).map((t) => t.profileId)).toEqual([profileId]);
  });

  it('keeps a released EVSE limit counted until its clear is answered', () => {
    const entry = connectorEntry({ evses: [ownEvse] });
    const [released] = entriesForRaises(
      [entry],
      [],
      new Set(['sta_1:T-7']),
      NOW,
      new Map(),
      new Map(),
      new Map([['sta_1:T-7', 'rel1']]),
    );
    expect(released?.evses).toBeUndefined();
    const record = released?.txProfiles?.find((t) => t.profileId === profileId);
    expect(record?.limit.state).toBe('clearing');
    expect(record?.limit.pendingClears).toEqual(['rel1']);
    if (released == null) throw new Error('no entry');
    // Counted at its EVSE: the higher of the TxProfile and the default.
    expect(evseDefaultsMightKw(released)).toBe(16);
    const answered = after(released, {
      type: 'creditClearReply',
      resolved: true,
      commandId: 'rel1',
    });
    expect(answered.txProfiles ?? []).toEqual([]);
    const refused = after(released, {
      type: 'creditClearReply',
      resolved: false,
      commandId: 'rel1',
    });
    expect(refused.txProfiles?.[0]?.profileId).toBe(profileId);
  });
});

describe('the ledger of a station-limit station (review L2)', () => {
  it('clears a record only once its transaction is no longer active', () => {
    const stationMax = connectorEntry();
    delete stationMax.method;
    delete stationMax.evseDefaults;
    const settled = after(stationMax, sent(11, 'a'), {
      type: 'txProfileReply',
      outcome: 'accepted',
      commandId: 'a',
    });
    expect(txProfileClearsDue(settled, NOW)).toEqual([]);
    expect(txProfileClearsDue(settled, NOW, new Set(['T-1']))).toEqual([]);
    expect(txProfileClearsDue(settled, NOW, new Set()).map((t) => t.profileId)).toEqual([777]);
  });
});

describe('I8d paths', () => {
  it('a: a session the CSMS ended keeps the TxProfile counted until its clear is confirmed', () => {
    const accepted = after(connectorEntry(), sent(11, 'a'), {
      type: 'txProfileReply',
      outcome: 'accepted',
      commandId: 'a',
    });
    // No station Ended arrived: the record and its count stay, and a clear is due.
    expect(evseDefaultsMightKw(accepted)).toBe(18);
    expect(txProfileClearsDue(accepted, NOW).map((t) => t.profileId)).toEqual([777]);
  });

  it('b: a TxProfile recorded before the method switch is counted and cleared after it', () => {
    const stationMax = connectorEntry();
    delete stationMax.method;
    delete stationMax.evseDefaults;
    const recorded = after(stationMax, sent(11, 'a'));
    expect(txProfileClearsDue(recorded, NOW)).toEqual([]);
    const switched = after(
      recorded,
      { type: 'txProfileReply', outcome: 'accepted', commandId: 'a' },
      { type: 'methodChanged', toEvseDefaults: true },
    );
    expect(switched.txProfiles?.[0]?.profileId).toBe(777);
    expect(isLimitReserved({ isOnline: true }, switched, NOW)).toBe(true);
    expect(txProfileClearsDue(switched, NOW).map((t) => t.profileId)).toEqual([777]);
  });

  it('c: a TxProfile whose reply was lost counts at its might and is cleared', () => {
    const lost = after(connectorEntry(), sent(11), {
      type: 'txProfileReply',
      outcome: 'lost',
      commandId: 'tx1',
    });
    expect(evseDefaultsMightKw(lost)).toBe(18);
    expect(isLimitReserved({ isOnline: true }, lost, NOW)).toBe(true);
    expect(txProfileClearsDue(lost, NOW)).toHaveLength(1);
  });
});

describe('txProfileSendEvent', () => {
  it('reads a 2.1 TxProfile in W and a 1.6 one in A', () => {
    expect(
      txProfileSendEvent(
        {
          evseId: 2,
          chargingProfile: {
            id: 5,
            chargingProfilePurpose: 'TxProfile',
            transactionId: 'T-9',
            chargingSchedule: [
              { chargingRateUnit: 'W', chargingSchedulePeriod: [{ limit: 3000 }, { limit: 7400 }] },
            ],
          },
        },
        'c1',
      ),
    ).toEqual({
      type: 'txProfileSent',
      evseNumber: 2,
      profileId: 5,
      transactionId: 'T-9',
      commandId: 'c1',
      kw: 7.4,
    });
    expect(
      txProfileSendEvent(
        {
          connectorId: 1,
          csChargingProfiles: {
            chargingProfileId: 6,
            chargingProfilePurpose: 'TxProfile',
            transactionId: 42,
            chargingSchedule: { chargingRateUnit: 'A', chargingSchedulePeriod: [{ limit: 16 }] },
          },
        },
        'c2',
      ),
    ).toMatchObject({ evseNumber: 1, profileId: 6, transactionId: '42', kw: null });
  });

  it('counts a 2.1 period with phase limits at the sum of its phases (review M3)', () => {
    const event = (period: Record<string, unknown>) =>
      txProfileSendEvent(
        {
          evseId: 1,
          chargingProfile: {
            id: 5,
            chargingProfilePurpose: 'TxProfile',
            transactionId: 'T-9',
            chargingSchedule: [{ chargingRateUnit: 'W', chargingSchedulePeriod: [period] }],
          },
        },
        'c1',
      );
    expect(event({ limit: 3000, limit_L2: 2000, limit_L3: 1000 })?.kw).toBe(6);
    expect(event({ limit: 3000, limit_L2: 2000 })?.kw).toBe(5);
    expect(event({ limit: 3000, limit_L3: 'x' })?.kw).toBeNull();
    // A negative phase limit would lower the sum: unreadable, counted at the rating.
    expect(event({ limit: 3000, limit_L2: -2000, limit_L3: 1000 })?.kw).toBeNull();
    expect(event({ limit: -3000 })?.kw).toBeNull();
  });

  it('ignores every other purpose', () => {
    expect(
      txProfileSendEvent(
        { evseId: 0, chargingProfile: { id: 1, chargingProfilePurpose: 'TxDefaultProfile' } },
        'c',
      ),
    ).toBeNull();
  });
});
