// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

// Every database call is logged in order, so tests can check what ran inside
// the transaction and in which order (lock, conflict check, write).
interface DbEvent {
  kind: 'lock' | 'lockRow' | 'nextval' | 'select' | 'insert' | 'update';
  table?: string;
  inTx: boolean;
  where?: unknown;
  set?: Record<string, unknown>;
  values?: Record<string, unknown>;
  orderBy?: unknown;
}

const h = vi.hoisted(() => {
  class MockAppError extends Error {
    constructor(
      message: string,
      public statusCode: number,
      public code: string,
    ) {
      super(message);
    }
  }
  const stored: unknown = undefined;
  return {
    MockAppError,
    events: [] as DbEvent[],
    selectQueues: new Map<string, unknown[][]>(),
    updateQueue: [] as unknown[][],
    /** The row a locked read finds: a queued one, else the row last loaded or written. */
    lockedQueue: [] as unknown[][],
    /** Whether the driver is active when a transaction reads him under his lock. */
    lockedDriverActive: true,
    stored,
    settings: { enabled: true, maxHours: 24, activeSessionCheckHours: 0 },
    underMaintenance: false,
    publish: vi.fn(async (..._args: unknown[]) => undefined),
    publishOcppCommand: vi.fn(async (..._args: unknown[]) => undefined),
    sendOcppCommandAndWait: vi.fn(),
    applyCancel: vi.fn(),
    maintenanceCheck: vi.fn(async (..._args: unknown[]) => undefined),
    writeAudit: vi.fn(async (..._args: unknown[]) => undefined),
    feeTerms: vi.fn(async () => ({ feePerMinute: '0.50' })),
    notify: vi.fn(async (..._args: unknown[]) => undefined),
  };
});

vi.mock('drizzle-orm', () => {
  const op =
    (name: string) =>
    (...args: unknown[]) => ({ __op: name, args });
  const sqlTag = (strings: TemplateStringsArray, ...values: unknown[]) => ({
    __sqlText: strings.join('?'),
    values,
  });
  return {
    and: op('and'),
    or: op('or'),
    eq: op('eq'),
    ne: op('ne'),
    gt: op('gt'),
    inArray: op('inArray'),
    isNull: op('isNull'),
    desc: op('desc'),
    sql: Object.assign(sqlTag, { raw: vi.fn(), join: vi.fn() }),
  };
});

vi.mock('@evtivity/database', () => {
  // Tables: any column reads as "<table>.<column>".
  const table = (name: string) => {
    const target: Record<string | symbol, unknown> = { __table: name };
    return new Proxy(target, {
      get: (t, prop) => (prop in t ? t[prop] : `${name}.${String(prop)}`),
    });
  };

  const makeDb = (inTx: boolean): Record<string, unknown> => {
    const select = () => {
      const ev: DbEvent = { kind: 'select', inTx };
      const chain: Record<string, unknown> = {
        from: (tbl: { __table: string }) => {
          ev.table = tbl.__table;
          return chain;
        },
        innerJoin: () => chain,
        where: (w: unknown) => {
          ev.where = w;
          return chain;
        },
        orderBy: (o: unknown) => {
          ev.orderBy = o;
          return chain;
        },
        limit: () => chain,
        for: () => {
          h.events.push({ ...ev, kind: 'lockRow' });
          if (ev.table === 'drivers') return Promise.resolve([{ isActive: h.lockedDriverActive }]);
          return Promise.resolve(h.lockedQueue.shift() ?? [h.stored]);
        },
        then: (resolve: (v: unknown) => unknown) => {
          h.events.push(ev);
          const queue = h.selectQueues.get(ev.table ?? '');
          const rows = queue?.shift() ?? [];
          const loadedRow = (rows[0] as { reservation?: unknown } | undefined)?.reservation;
          if (loadedRow != null) h.stored = loadedRow;
          return Promise.resolve(rows).then(resolve);
        },
      };
      return chain;
    };
    const insert = (tbl: { __table: string }) => {
      const ev: DbEvent = { kind: 'insert', table: tbl.__table, inTx };
      const chain = {
        values: (v: Record<string, unknown>) => {
          ev.values = v;
          return chain;
        },
        returning: () => {
          h.events.push(ev);
          return Promise.resolve([
            {
              id: 'rsv_new',
              createdAt: new Date(),
              updatedAt: new Date(),
              stationAckAt: null,
              ...ev.values,
            },
          ]);
        },
      };
      return chain;
    };
    const update = (tbl: { __table: string }) => {
      const ev: DbEvent = { kind: 'update', table: tbl.__table, inTx };
      const chain: Record<string, unknown> = {
        set: (s: Record<string, unknown>) => {
          ev.set = s;
          return chain;
        },
        where: (w: unknown) => {
          ev.where = w;
          return chain;
        },
        returning: () => {
          h.events.push(ev);
          const rows = h.updateQueue.shift() ?? [];
          if (rows[0] != null) h.stored = rows[0];
          return Promise.resolve(rows);
        },
        then: (resolve: (v: unknown) => unknown) => {
          h.events.push(ev);
          return Promise.resolve(undefined).then(resolve);
        },
      };
      return chain;
    };
    const execute = (q: { __sqlText: string; values: unknown[] }) => {
      if (q.__sqlText.includes('pg_advisory_xact_lock')) {
        h.events.push({ kind: 'lock', inTx, values: { key: q.values[0] } });
        return Promise.resolve([]);
      }
      if (q.__sqlText.includes('nextval')) {
        h.events.push({ kind: 'nextval', inTx });
        return Promise.resolve([{ next_val: '42' }]);
      }
      return Promise.resolve([]);
    };
    return { select, insert, update, execute };
  };

  const db = {
    ...makeDb(false),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(makeDb(true)),
  };

  return {
    db,
    chargingStations: table('chargingStations'),
    connectors: table('connectors'),
    driverPaymentMethods: table('driverPaymentMethods'),
    drivers: table('drivers'),
    driverTokens: table('driverTokens'),
    evses: table('evses'),
    fleetDrivers: table('fleetDrivers'),
    reservations: table('reservations'),
    sites: table('sites'),
    getReservationSettings: async () => h.settings,
    isStationLevelUnavailable: (s: {
      disabledReason: string | null;
      firmwareState: string | null;
      reportedStatus: string | null;
    }) =>
      s.disabledReason != null ||
      s.firmwareState != null ||
      s.reportedStatus === 'unavailable' ||
      s.reportedStatus === 'faulted',
    snapshotReservationFeeTerms: h.feeTerms,
    writeReservationAudit: h.writeAudit,
  };
});

vi.mock('@evtivity/lib', () => ({
  AppError: h.MockAppError,
  StationRefusedError: class extends h.MockAppError {
    constructor(
      message: string,
      statusCode: number,
      code: string,
      readonly stationAnswer: string,
    ) {
      super(message, statusCode, code);
    }
  },
  publishOcppCommand: h.publishOcppCommand,
  OCPP_VERSION_MISMATCH: 'OCPP_VERSION_MISMATCH',
}));
vi.mock('@evtivity/lib/pubsub-instance', () => ({ getPubSub: () => ({ publish: h.publish }) }));
const refreshBooking = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
vi.mock('../fleet-reservation-status.js', () => ({
  refreshFleetReservationStatuses: refreshBooking,
}));
vi.mock('../ocpp-command.js', () => ({ sendOcppCommandAndWait: h.sendOcppCommandAndWait }));
vi.mock('../reservation-cancel.js', () => ({ applyReservationCancellation: h.applyCancel }));
vi.mock('../maintenance-check.js', () => ({
  assertNoMaintenanceConflict: h.maintenanceCheck,
  isUnderMaintenance: () => Promise.resolve(h.underMaintenance),
}));
vi.mock('../reservation-notify.js', async () => {
  const actual = await vi.importActual<typeof import('../reservation-notify.js')>(
    '../reservation-notify.js',
  );
  return {
    notifyReservationDriver: h.notify,
    cancelReasonNoticeFlags: actual.cancelReasonNoticeFlags,
  };
});

import {
  assertNewReservationsAllowed,
  assertReservationsAllowed,
  assertReservationWindow,
  cancelReservationWithStation,
  publishCancelReservation,
  resendStoredHold,
  createReservation,
  dispatchReservation,
  reassignReservation,
  reserveNowPayload,
  reserveNowToken,
  updateReservation,
  reserveNowMatchesStoredHold,
  reserveNowTerms,
} from '../reservation.service.js';
import type { ReservationRow, ReservationStation } from '../reservation.service.js';

const HOUR = 3_600_000;

/** What every caller says when the station did not answer. */
const NO_ANSWER =
  'The station did not answer, so the reservation was not made or changed. Try again in a moment.';
/** An edit asks without the offline queue, and handles a refusal itself. */
const ASKS = { noQueue: true, callerSettles: true };

const station: ReservationStation = {
  id: 'sta_1',
  stationId: 'CS-1',
  siteId: 'sit_1',
  isOnline: true,
  reservationsEnabled: true,
  disabledReason: null,
  firmwareState: null,
  reportedStatus: null,
};

const operator = { kind: 'operator', userId: 'usr_1' } as const;

function queue(table: string, ...results: unknown[][]): void {
  const q = h.selectQueues.get(table) ?? [];
  q.push(...results);
  h.selectQueues.set(table, q);
}

/** The selects a create with a driver and an EVSE runs before the transaction. */
function queueCreateLookups(opts: { latestToken?: string | null } = {}): void {
  queue('sites', [{ reservationsEnabled: true }]);
  queue('evses', [{ id: 'evs_1' }]);
  queue('drivers', [{ id: 'drv_1', isActive: true }]);
  queue('driverPaymentMethods', [{ id: 'pm_1' }]);
  // Read again under its lock, in the transaction of the insert.
  h.lockedQueue.push([{ id: 'pm_1' }]);
  queue('driverTokens', opts.latestToken === null ? [] : [{ id: opts.latestToken ?? 'tok_9' }]);
}

function row(overrides: Partial<ReservationRow> = {}): ReservationRow {
  return {
    id: 'rsv_1',
    reservationId: 42,
    stationId: 'sta_1',
    evseId: 'evs_1',
    driverId: 'drv_1',
    tokenId: 'tok_1',
    status: 'active',
    startsAt: null,
    expiresAt: new Date(Date.now() + HOUR),
    createdAt: new Date(Date.now() - 60_000),
    updatedAt: new Date(),
    stationAckAt: new Date(),
    fleetReservationId: null,
    ...overrides,
  } as ReservationRow;
}

function flatten(cond: unknown): string {
  return JSON.stringify(cond);
}

const cancelled = {
  cancelled: true,
  statusBefore: 'active',
  feeChargedCents: 0,
  feeChargeFailed: false,
  feeCurrency: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.sendOcppCommandAndWait.mockReset();
  h.events.length = 0;
  h.selectQueues.clear();
  h.updateQueue.length = 0;
  h.lockedQueue.length = 0;
  h.lockedDriverActive = true;
  h.stored = undefined;
  h.settings.enabled = true;
  h.settings.maxHours = 24;
  h.settings.activeSessionCheckHours = 0;
  h.underMaintenance = false;
  h.applyCancel.mockResolvedValue(cancelled);
});

// ---------------------------------------------------------------------------

describe('createReservation', () => {
  it('TC-RES-01: takes the per-station advisory lock, then checks overlap and inserts in the same transaction', async () => {
    queueCreateLookups();
    const created = await createReservation({
      station,
      evseOcppId: 1,
      driverId: 'drv_1',
      expiresAt: new Date(Date.now() + HOUR),
      actor: operator,
    });
    const tx = h.events.filter((e) => e.inTx);
    expect(tx.map((e) => `${e.kind}${e.table != null ? `:${e.table}` : ''}`)).toEqual([
      'lock',
      // The driver cannot be turned off, nor the payment method removed until the reservation is there.
      'lockRow:drivers',
      'lockRow:driverPaymentMethods',
      'select:reservations',
      'nextval',
      'insert:reservations',
    ]);
    expect(tx[0]?.values).toEqual({ key: 'reservation:sta_1' });
    expect(created.status).toBe('active');
    expect(created.reservationId).toBe(42);
    expect(h.writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'created', actor: 'operator', actorUserId: 'usr_1' }),
      // After the commit, on the pool: a failed audit insert cannot abort the create.
      undefined,
      undefined,
    );
    expect(h.publish).toHaveBeenCalledWith(
      'csms_events',
      expect.stringContaining('reservation.changed'),
    );
  });

  it('TC-RES-01: the overlap check counts scheduled and station-wide holds of the station', async () => {
    queueCreateLookups();
    await createReservation({
      station,
      evseOcppId: 1,
      driverId: 'drv_1',
      expiresAt: new Date(Date.now() + HOUR),
      actor: operator,
    });
    const check = h.events.find((e) => e.inTx && e.kind === 'select');
    const where = flatten(check?.where);
    expect(where).toContain('["reservations.status",["active","scheduled"]]');
    expect(where).toContain('"__op":"isNull","args":["reservations.evseId"]');
    expect(where).toContain('"reservations.stationId","sta_1"');
  });

  it('TC-RES-01: an overlapping hold answers 409 RESERVATION_CONFLICT and inserts nothing', async () => {
    queueCreateLookups();
    queue('reservations', [{ id: 'rsv_other' }]);
    await expect(
      createReservation({
        station,
        evseOcppId: 1,
        driverId: 'drv_1',
        expiresAt: new Date(Date.now() + HOUR),
        actor: operator,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'RESERVATION_CONFLICT' });
    expect(h.events.some((e) => e.kind === 'insert')).toBe(false);
    expect(h.writeAudit).not.toHaveBeenCalled();
  });

  it('TC-RES-01: a future start is scheduled, and may target an offline station', async () => {
    queueCreateLookups();
    const startsAt = new Date(Date.now() + 2 * HOUR);
    const created = await createReservation({
      station: { ...station, isOnline: false },
      evseOcppId: 1,
      driverId: 'drv_1',
      startsAt,
      expiresAt: new Date(Date.now() + 3 * HOUR),
      actor: operator,
    });
    expect(created.status).toBe('scheduled');
    expect(created.startsAt).toEqual(startsAt);
  });

  it('takes a start of a few minutes ago as now, and stores the moment of the save', async () => {
    queueCreateLookups();
    const before = Date.now();
    const created = await createReservation({
      station,
      evseOcppId: 1,
      driverId: 'drv_1',
      startsAt: new Date(before - 4 * 60_000),
      expiresAt: new Date(before + HOUR),
      actor: operator,
    });
    expect(created.status).toBe('active');
    expect(created.startsAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect(created.startsAt?.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('TC-RES-01: an immediate hold on an offline station answers 400 STATION_OFFLINE', async () => {
    await expect(
      createReservation({
        station: { ...station, isOnline: false },
        driverId: null,
        expiresAt: new Date(Date.now() + HOUR),
        actor: operator,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'STATION_OFFLINE' });
  });

  it('refuses every create while reservations are off system-wide', async () => {
    h.settings.enabled = false;
    for (const actor of [operator, { kind: 'driver', driverId: 'drv_1' } as const]) {
      queueCreateLookups();
      await expect(
        createReservation({
          station,
          evseOcppId: 1,
          driverId: 'drv_1',
          expiresAt: new Date(Date.now() + HOUR),
          actor,
        }),
      ).rejects.toMatchObject({ statusCode: 403, code: 'RESERVATION_DISABLED' });
    }
    expect(h.events.some((e) => e.inTx)).toBe(false);
  });

  it('TC-RES-01: the window rules run before any write', async () => {
    await expect(
      createReservation({
        station,
        driverId: null,
        expiresAt: new Date(Date.now() + 30_000),
        actor: operator,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'RESERVATION_WINDOW_TOO_SHORT' });
    await expect(
      createReservation({
        station,
        driverId: null,
        expiresAt: new Date(Date.now() + 30 * HOUR),
        actor: operator,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'RESERVATION_TOO_LONG',
      maxHours: expect.any(Number) as number,
    });
    expect(h.events.some((e) => e.inTx)).toBe(false);
  });

  it('TC-RES-01: a driver without a default payment method answers 400 PAYMENT_METHOD_REQUIRED', async () => {
    queue('sites', [{ reservationsEnabled: true }]);
    queue('drivers', [{ id: 'drv_1', isActive: true }]);
    queue('driverPaymentMethods', []);
    await expect(
      createReservation({
        station,
        driverId: 'drv_1',
        expiresAt: new Date(Date.now() + HOUR),
        actor: operator,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'PAYMENT_METHOD_REQUIRED' });
  });

  it('reserves a whole station while one of its EVSEs is free (H01.FR.11)', async () => {
    h.settings.activeSessionCheckHours = 2;
    queue('sites', [{ reservationsEnabled: true }]);
    queue('connectors', [
      { evseId: 'evs_1', status: 'reserved' },
      { evseId: 'evs_2', status: 'available' },
    ]);
    const created = await createReservation({
      station,
      driverId: null,
      expiresAt: new Date(Date.now() + HOUR),
      actor: operator,
    });
    expect(created.status).toBe('active');
  });

  it.each([
    ['unavailable for the window of now', 'unavailable', HOUR, null, undefined],
    ['out of service at once', 'unavailable', 0, null, 'STATION_NO_FREE_CONNECTOR'],
    ['disabled by hand as well', 'unavailable', HOUR, 'operator', 'STATION_NO_FREE_CONNECTOR'],
    ['still charging a car', 'occupied', HOUR, null, 'STATION_NO_FREE_CONNECTOR'],
  ])(
    'during maintenance, a later time at a station %s',
    async (_name, status, inMs, disabledReason, code) => {
      h.settings.activeSessionCheckHours = 3;
      h.underMaintenance = true;
      queue('sites', [{ reservationsEnabled: true }]);
      queue('connectors', [{ evseId: 'evs_1', status }]);
      queue('chargingStations', [{ disabledReason }]);
      const create = createReservation({
        station,
        driverId: null,
        ...(inMs > 0 && { startsAt: new Date(Date.now() + inMs) }),
        expiresAt: new Date(Date.now() + 2 * HOUR),
        actor: operator,
      });
      if (code == null) expect((await create).status).toBe('scheduled');
      else await expect(create).rejects.toMatchObject({ statusCode: 409, code });
    },
  );

  it.each([
    ['held until the later start', 'reserved', [['evs_1', 60]], 60, undefined],
    ['held for the whole station until then', 'reserved', [[null, 30]], 60, undefined],
    ['held beyond the later start', 'reserved', [['evs_1', 90]], 60, 'EVSE_ALREADY_RESERVED'],
    [
      'held by two, one beyond it',
      'reserved',
      [
        ['evs_1', 30],
        [null, 90],
      ],
      60,
      'EVSE_ALREADY_RESERVED',
    ],
    ['held on another EVSE only', 'reserved', [['evs_2', 30]], 60, 'EVSE_ALREADY_RESERVED'],
    ['reserved without a known reservation', 'reserved', [], 60, 'EVSE_ALREADY_RESERVED'],
    ['held, for a start of now', 'reserved', [['evs_1', 30]], 0, 'EVSE_ALREADY_RESERVED'],
    ['charging a car, whatever is reserved', 'occupied', [['evs_1', 30]], 60, 'EVSE_IN_USE'],
  ] as const)('an EVSE %s', async (_name, status, holds, startsInMinutes, code) => {
    h.settings.activeSessionCheckHours = 3;
    queue('sites', [{ reservationsEnabled: true }]);
    queue('evses', [{ id: 'evs_1' }]);
    queue('connectors', [{ evseId: 'evs_1', status }]);
    const now = Date.now();
    queue(
      'reservations',
      holds.map(([evseId, endsIn]) => ({ evseId, expiresAt: new Date(now + endsIn * 60_000) })),
    );
    const create = createReservation({
      station,
      evseOcppId: 1,
      driverId: null,
      ...(startsInMinutes > 0 && { startsAt: new Date(now + startsInMinutes * 60_000) }),
      expiresAt: new Date(now + 3 * HOUR),
      actor: operator,
    });
    if (code == null) expect((await create).status).toBe('scheduled');
    else await expect(create).rejects.toMatchObject({ statusCode: 409, code });
  });

  it('refuses a whole station when every EVSE has a connector in use', async () => {
    h.settings.activeSessionCheckHours = 2;
    queue('sites', [{ reservationsEnabled: true }]);
    queue('connectors', [
      { evseId: 'evs_1', status: 'available' },
      { evseId: 'evs_1', status: 'occupied' },
      { evseId: 'evs_2', status: 'reserved' },
    ]);
    await expect(
      createReservation({
        station,
        driverId: null,
        expiresAt: new Date(Date.now() + HOUR),
        actor: operator,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'STATION_NO_FREE_CONNECTOR' });
  });

  it('TC-RES-01: a fleet slot requires fleet membership', async () => {
    queue('sites', [{ reservationsEnabled: true }]);
    queue('drivers', [{ id: 'drv_1', isActive: true }]);
    queue('fleetDrivers', []);
    await expect(
      createReservation({
        station,
        driverId: 'drv_1',
        expiresAt: new Date(Date.now() + HOUR),
        actor: operator,
        fleet: { fleetId: 'flt_1', fleetReservationId: 'frs_1' },
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'DRIVER_NOT_FLEET_MEMBER' });
  });

  it('TC-RES-02: binds the driver latest active token when no token is given', async () => {
    queueCreateLookups({ latestToken: 'tok_latest' });
    const created = await createReservation({
      station,
      evseOcppId: 1,
      driverId: 'drv_1',
      expiresAt: new Date(Date.now() + HOUR),
      actor: operator,
    });
    expect(created.tokenId).toBe('tok_latest');
    const tokenSelect = h.events.find((e) => e.table === 'driverTokens');
    expect(flatten(tokenSelect?.where)).toContain('["driverTokens.isActive",true]');
    expect(tokenSelect?.orderBy).toEqual({ __op: 'desc', args: ['driverTokens.updatedAt'] });
  });

  it('TC-RES-02: tokenId null binds no token; a driver without tokens binds none', async () => {
    queue('sites', [{ reservationsEnabled: true }]);
    queue('drivers', [{ id: 'drv_1', isActive: true }]);
    queue('driverPaymentMethods', [{ id: 'pm_1' }]);
    h.lockedQueue.push([{ id: 'pm_1' }]);
    const explicitNone = await createReservation({
      station,
      driverId: 'drv_1',
      tokenId: null,
      expiresAt: new Date(Date.now() + HOUR),
      actor: operator,
    });
    expect(explicitNone.tokenId).toBeNull();
    expect(h.events.some((e) => e.table === 'driverTokens')).toBe(false);

    queueCreateLookups({ latestToken: null });
    const noTokens = await createReservation({
      station,
      evseOcppId: 1,
      driverId: 'drv_1',
      expiresAt: new Date(Date.now() + HOUR),
      actor: operator,
    });
    expect(noTokens.tokenId).toBeNull();
  });

  it('TC-RES-02: an explicit token of another driver answers 400 VALIDATION_ERROR', async () => {
    queue('sites', [{ reservationsEnabled: true }]);
    queue('drivers', [{ id: 'drv_1', isActive: true }]);
    queue('driverPaymentMethods', [{ id: 'pm_1' }]);
    queue('driverTokens', [{ id: 'tok_x', driverId: 'drv_other' }]);
    await expect(
      createReservation({
        station,
        driverId: 'drv_1',
        tokenId: 'tok_x',
        expiresAt: new Date(Date.now() + HOUR),
        actor: operator,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
  });
});

// ---------------------------------------------------------------------------

describe('reserveNowToken and reserveNowPayload', () => {
  it('TC-RES-02: a bound token is sent with its own idToken and type', async () => {
    queue('driverTokens', [{ idToken: '04A1B2C3', type: 'ISO14443' }]);
    await expect(reserveNowToken({ tokenId: 'tok_1', driverId: 'drv_1' })).resolves.toEqual({
      idToken: { idToken: '04A1B2C3', type: 'ISO14443' },
    });
  });

  it('TC-RES-02: a driver without a token gets the driver id as a Central token', async () => {
    await expect(reserveNowToken({ tokenId: null, driverId: 'drv_1' })).resolves.toEqual({
      idToken: { idToken: 'drv_1', type: 'Central' },
    });
  });

  it('TC-RES-02: a hold without a driver gets the operator Central token', async () => {
    await expect(reserveNowToken({ tokenId: null, driverId: null })).resolves.toEqual({
      idToken: { idToken: 'operator', type: 'Central' },
    });
  });

  it('TC-RES-02: the payload carries the OCPP id, expiry, bound token and EVSE number', async () => {
    const expiresAt = new Date('2026-10-11T12:00:00Z');
    queue('driverTokens', [{ idToken: '04A1B2C3', type: 'ISO14443' }]);
    queue('evses', [{ evseId: 2 }]);
    await expect(
      reserveNowPayload({
        reservationId: 42,
        expiresAt,
        evseId: 'evs_1',
        tokenId: 'tok_1',
        driverId: 'drv_1',
      }),
    ).resolves.toEqual({
      id: 42,
      expiryDateTime: '2026-10-11T12:00:00.000Z',
      idToken: { idToken: '04A1B2C3', type: 'ISO14443' },
      evseId: 2,
    });
  });
});

// ---------------------------------------------------------------------------

describe('dispatchReservation', () => {
  const opts = { stationOcppId: 'CS-1', siteId: 'sit_1', notifyCreated: true };

  it('TC-RES-04: a ReserveNow timeout cancels in the database first (station_no_response), then publishes CancelReservation', async () => {
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      error: 'No response within 35s',
      timedOut: true,
    });
    const outcome = await dispatchReservation(row(), opts);
    // The caller gets words for a person; the text of the wait stays in the audit note.
    expect(outcome).toEqual({
      kind: 'no_response',
      error:
        'The station did not answer, so the reservation was not made or changed. Try again in a moment.',
    });
    expect(h.applyCancel).toHaveBeenCalledWith(
      expect.objectContaining({
        reservationDbId: 'rsv_1',
        actor: 'system',
        reason: 'station_no_response',
        auditAction: 'station_rejected',
        chargeFee: false,
        note: 'No response within 35s',
      }),
    );
    expect(h.publishOcppCommand).toHaveBeenCalledWith(expect.anything(), {
      stationId: 'CS-1',
      action: 'CancelReservation',
      payload: { reservationId: 42 },
    });
    expect(h.applyCancel.mock.invocationCallOrder[0]).toBeLessThan(
      h.publishOcppCommand.mock.invocationCallOrder[0] as number,
    );
    expect(h.notify).toHaveBeenCalledWith(
      'reservation.Cancelled',
      expect.objectContaining({ reservationOcppId: 42, stationOcppId: 'CS-1' }),
      { cancellationFeeFormatted: '', stationNoResponse: true },
      opts,
    );
    expect(h.events.some((e) => e.kind === 'update')).toBe(false);
  });

  it('TC-RES-04: a command queued for an offline station counts as no response', async () => {
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      error: 'Station offline, command queued',
      queued: true,
    });
    const outcome = await dispatchReservation(row(), opts);
    expect(outcome.kind).toBe('no_response');
    expect(h.applyCancel).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'station_no_response' }),
    );
    expect(h.publishOcppCommand).toHaveBeenCalledTimes(1);
  });

  it('TC-RES-04: the OCPP server timeout (timedOut) is no answer, not a station failure', async () => {
    const error = 'Timeout waiting for response to ReserveNow (m1)';
    h.sendOcppCommandAndWait.mockResolvedValueOnce({ commandId: 'c1', error, timedOut: true });
    const outcome = await dispatchReservation(row(), opts);
    expect(outcome).toEqual({ kind: 'no_response', error: NO_ANSWER });
  });

  it('TC-RES-04: an error the station answered is a failure and frees nothing there', async () => {
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      error: 'CALLERROR x',
      callError: true,
    });
    const outcome = await dispatchReservation(row(), opts);
    expect(outcome).toMatchObject({ kind: 'failed', error: 'CALLERROR x' });
  });

  it('TC-RES-04: a rollback another path already won sends no driver notice', async () => {
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      error: 'No response within 35s',
      timedOut: true,
    });
    h.applyCancel.mockResolvedValueOnce({ ...cancelled, cancelled: false, statusBefore: null });
    await dispatchReservation(row(), opts);
    expect(h.publishOcppCommand).toHaveBeenCalledTimes(1);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('TC-RES-05: Accepted records the station ack and notifies reservation.Created', async () => {
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      response: { status: 'Accepted' },
    });
    const outcome = await dispatchReservation(row(), opts);
    expect(outcome).toEqual({ kind: 'accepted' });
    const ack = h.events.find((e) => e.kind === 'update');
    expect(ack?.set).toEqual({ stationAckAt: expect.any(Date), updatedAt: expect.any(Date) });
    expect(flatten(ack?.where)).toContain('["reservations.status","active"]');
    expect(h.notify).toHaveBeenCalledWith(
      'reservation.Created',
      expect.objectContaining({ reservationDbId: 'rsv_1', reservationOcppId: 42 }),
      {},
      opts,
    );
    expect(h.applyCancel).not.toHaveBeenCalled();
  });

  it('TC-RES-05: the ReserveNow carries the bound token', async () => {
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      response: { status: 'Accepted' },
    });
    queue('driverTokens', [{ idToken: '04A1B2C3', type: 'ISO14443' }]);
    queue('evses', [{ evseId: 1 }]);
    await dispatchReservation(row(), opts);
    expect(h.sendOcppCommandAndWait).toHaveBeenCalledWith(
      'CS-1',
      'ReserveNow',
      expect.objectContaining({
        id: 42,
        idToken: { idToken: '04A1B2C3', type: 'ISO14443' },
        evseId: 1,
      }),
    );
  });

  it('TC-RES-05: Occupied cancels as station_rejected_occupied without a fee or a CancelReservation', async () => {
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      response: { status: 'Occupied' },
    });
    const outcome = await dispatchReservation(row(), opts);
    expect(outcome).toEqual({
      kind: 'rejected',
      status: 'Occupied',
      reason: 'station_rejected_occupied',
    });
    expect(h.applyCancel).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'station_rejected_occupied',
        auditAction: 'station_rejected',
        chargeFee: false,
        actor: 'system',
      }),
    );
    expect(h.applyCancel.mock.calls[0]?.[0]).not.toHaveProperty('note');
    expect(h.publishOcppCommand).not.toHaveBeenCalled();
    expect(h.events.some((e) => e.kind === 'update')).toBe(false);
    expect(h.notify).toHaveBeenCalledWith(
      'reservation.Cancelled',
      expect.anything(),
      { cancellationFeeFormatted: '', portInUse: true },
      opts,
    );
  });

  it('TC-RES-05: Rejected or Faulted cancel as station_rejected_other', async () => {
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      response: { status: 'Faulted' },
    });
    const outcome = await dispatchReservation(row(), opts);
    expect(outcome).toMatchObject({ kind: 'rejected', reason: 'station_rejected_other' });
  });

  it('TC-RES-05: a send error that is not a timeout cancels as station_no_response and still sends CancelReservation', async () => {
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      error: 'Internal error sending command',
    });
    const outcome = await dispatchReservation(row(), opts);
    expect(outcome).toEqual({ kind: 'no_response', error: NO_ANSWER });
    expect(h.applyCancel).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'station_no_response' }),
    );
    expect(h.publishOcppCommand).toHaveBeenCalledTimes(1);
  });

  it('a ReserveNow refused for OCPP 2.0.1 cancels as a rejection and sends no CancelReservation', async () => {
    const error =
      'ReserveNow cannot be sent to an OCPP 2.0.1 station: idToken.type DirectPayment is not an OCPP 2.0.1 token type';
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      error,
      code: 'OCPP_VERSION_MISMATCH',
    });
    const outcome = await dispatchReservation(row(), opts);
    expect(outcome).toEqual({ kind: 'failed', error });
    expect(h.applyCancel).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'station_rejected_other', note: error }),
    );
    // Nothing reached the station, so there is no hold to cancel there.
    expect(h.publishOcppCommand).not.toHaveBeenCalled();
  });

  it('TC-RES-05: a scheduled reservation publishes reservation_schedule with its delay and sends no ReserveNow', async () => {
    const startsAt = new Date(Date.now() + HOUR);
    const outcome = await dispatchReservation(row({ status: 'scheduled', startsAt }), opts);
    expect(outcome).toEqual({ kind: 'scheduled' });
    expect(h.sendOcppCommandAndWait).not.toHaveBeenCalled();
    const [channel, message] = h.publish.mock.calls[0] as [string, string];
    expect(channel).toBe('reservation_schedule');
    const parsed = JSON.parse(message) as { reservationDbId: string; delayMs: number };
    expect(parsed.reservationDbId).toBe('rsv_1');
    expect(parsed.delayMs).toBeGreaterThan(HOUR - 5_000);
    expect(parsed.delayMs).toBeLessThanOrEqual(HOUR);
    expect(h.notify).toHaveBeenCalledWith('reservation.Created', expect.anything(), {}, opts);
  });

  it('TC-RES-05: a failed reservation_schedule publish is logged, not thrown (the cron activates it)', async () => {
    h.publish.mockRejectedValueOnce(new Error('redis down'));
    const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const outcome = await dispatchReservation(
      row({ status: 'scheduled', startsAt: new Date(Date.now() + HOUR) }),
      { ...opts, logger },
    );
    expect(outcome).toEqual({ kind: 'scheduled' });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reservationId: 'rsv_1' }),
      expect.stringContaining('reservation_schedule publish failed'),
    );
  });

  it('TC-RES-05: notifyCreated false sends no Created notice', async () => {
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      response: { status: 'Accepted' },
    });
    await dispatchReservation(row(), { ...opts, notifyCreated: false });
    expect(h.notify).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------

describe('cancelReservationWithStation', () => {
  const base = {
    reservationDbId: 'rsv_1',
    siteId: 'sit_1',
    driverId: 'drv_1',
    startsAt: new Date(),
    createdAt: new Date(),
    actor: 'operator' as const,
    reason: 'operator_manual' as const,
    chargeFee: false as const,
    stationOcppId: 'CS-1',
    reservationOcppId: 42,
  };

  it('TC-RES-09: cancels in the database before sending CancelReservation', async () => {
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      response: { status: 'Accepted' },
    });
    const result = await cancelReservationWithStation({ ...base, waitForStation: true });
    expect(result).toEqual(cancelled);
    expect(h.applyCancel).toHaveBeenCalledWith(
      expect.not.objectContaining({ stationOcppId: expect.anything() }),
    );
    expect(h.sendOcppCommandAndWait).toHaveBeenCalledWith('CS-1', 'CancelReservation', {
      reservationId: 42,
    });
    expect(h.applyCancel.mock.invocationCallOrder[0]).toBeLessThan(
      h.sendOcppCommandAndWait.mock.invocationCallOrder[0] as number,
    );
    expect(h.writeAudit).not.toHaveBeenCalled();
  });

  it('sends CancelReservation to the station the reservation is at by now', async () => {
    h.applyCancel.mockResolvedValueOnce({ ...cancelled, stationOcppId: 'CS-2' });
    await cancelReservationWithStation({ ...base, waitForStation: false });
    expect(h.publishOcppCommand).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ stationId: 'CS-2' }),
    );
  });

  it('TC-RES-09: a scheduled hold never reached the station and sends nothing', async () => {
    h.applyCancel.mockResolvedValueOnce({ ...cancelled, statusBefore: 'scheduled' });
    await cancelReservationWithStation({ ...base, waitForStation: true });
    expect(h.sendOcppCommandAndWait).not.toHaveBeenCalled();
    expect(h.publishOcppCommand).not.toHaveBeenCalled();
  });

  it('TC-RES-09: a lost cancel (another path won) sends nothing', async () => {
    h.applyCancel.mockResolvedValueOnce({ ...cancelled, cancelled: false, statusBefore: null });
    const result = await cancelReservationWithStation({ ...base, waitForStation: false });
    expect(result.cancelled).toBe(false);
    expect(h.publishOcppCommand).not.toHaveBeenCalled();
  });

  it('TC-RES-09: without waiting, the winner of an active hold publishes CancelReservation', async () => {
    await cancelReservationWithStation({ ...base, waitForStation: false });
    expect(h.publishOcppCommand).toHaveBeenCalledWith(expect.anything(), {
      stationId: 'CS-1',
      action: 'CancelReservation',
      payload: { reservationId: 42 },
    });
    expect(h.sendOcppCommandAndWait).not.toHaveBeenCalled();
  });

  it.each([
    [
      { response: { status: 'Rejected' } },
      'station_rejected',
      'CancelReservation answered Rejected',
    ],
    [{ error: 'No response within 35s' }, 'station_no_response', 'No response within 35s'],
    [
      { error: 'Station offline, command queued', queued: true },
      'station_offline',
      'Station offline, command queued',
    ],
  ])(
    'TC-RES-10: a %j answer audits station_cancel_failed (%s) and returns a warning',
    async (answer, reason, notes) => {
      h.sendOcppCommandAndWait.mockResolvedValueOnce({ commandId: 'c1', ...answer });
      const result = await cancelReservationWithStation({ ...base, waitForStation: true });
      expect(result).toEqual({ ...cancelled, warning: 'station_cancel_failed' });
      expect(h.writeAudit).toHaveBeenCalledWith(
        {
          reservationId: 'rsv_1',
          action: 'station_cancel_failed',
          actor: 'system',
          reason,
          notes,
        },
        undefined,
        undefined,
      );
    },
  );
});

// ---------------------------------------------------------------------------

function loaded(r: ReservationRow, over: Partial<ReservationStation> = {}) {
  return [
    {
      reservation: r,
      stationOcppId: 'CS-1',
      siteId: 'sit_1',
      station: { ...station, ...over },
    },
  ];
}

describe('updateReservation: moving the start', () => {
  const scheduled = (over: Partial<ReservationRow> = {}): ReservationRow =>
    row({
      status: 'scheduled',
      startsAt: new Date(Date.now() + 5 * HOUR),
      expiresAt: new Date(Date.now() + 6 * HOUR),
      ...over,
    });
  const move = (startsAt: Date, expiresAt?: Date) =>
    updateReservation({
      reservationDbId: 'rsv_1',
      changes: { startsAt, ...(expiresAt != null ? { expiresAt } : {}) },
      actor: operator,
    });

  it('stores the new start, moves the activation, tells the driver and audits both times', async () => {
    const existing = scheduled({ driverId: 'drv_1' });
    const startsAt = new Date(Date.now() + 3 * HOUR);
    queue('reservations', loaded(existing));
    queue('sites', [{ reservationsEnabled: true }]);
    h.updateQueue.push([{ ...existing, startsAt }]);
    await move(startsAt);

    const update = h.events.find((e) => e.kind === 'update');
    // Only the start: another edit's end is never written back.
    expect(update?.set).toEqual({ startsAt, updatedAt: expect.any(Date) as Date });
    expect(h.maintenanceCheck).toHaveBeenCalledWith('sta_1', startsAt, existing.expiresAt);
    const schedule = h.publish.mock.calls.find(([channel]) => channel === 'reservation_schedule');
    const message = JSON.parse(schedule?.[1] as string) as { delayMs: number };
    expect(message.delayMs).toBeGreaterThan(3 * HOUR - 5_000);
    expect(message.delayMs).toBeLessThanOrEqual(3 * HOUR);
    expect(h.sendOcppCommandAndWait).not.toHaveBeenCalled();
    expect(h.notify).toHaveBeenCalledWith(
      'reservation.Created',
      expect.objectContaining({ driverId: 'drv_1', startsAt, expiresAt: existing.expiresAt }),
      {},
      expect.anything(),
    );
    expect(h.writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ startsAtBefore: existing.startsAt, startsAtAfter: startsAt }),
      undefined,
      undefined,
    );
  });

  it('refuses a new start once the station holds the reservation, the current start is no change', async () => {
    const active = row({ status: 'active' });
    queue('reservations', loaded(active));
    await expect(move(new Date(Date.now() + 2 * HOUR))).rejects.toMatchObject({
      statusCode: 409,
      code: 'RESERVATION_START_FIXED',
    });
    expect(h.events.some((e) => e.kind === 'update')).toBe(false);

    queue('reservations', loaded(active));
    h.updateQueue.push([active]);
    await expect(move(active.startsAt ?? active.createdAt)).resolves.toBeDefined();
  });

  it('loses to an activation that ran meanwhile, and to a cancel', async () => {
    const startsAt = new Date(Date.now() + 3 * HOUR);
    for (const [status, code] of [
      ['active', 'RESERVATION_START_FIXED'],
      ['cancelled', 'RESERVATION_NOT_ACTIVE'],
    ] as const) {
      queue('reservations', loaded(scheduled()));
      queue('sites', [{ reservationsEnabled: true }]);
      // The locked read finds only a live row.
      h.lockedQueue.push(status === 'active' ? [scheduled({ status })] : []);
      await expect(move(startsAt)).rejects.toMatchObject({ statusCode: 409, code });
    }
    expect(h.publish).not.toHaveBeenCalledWith('reservation_schedule', expect.anything());
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('moves the start while new reservations are off system-wide', async () => {
    h.settings.enabled = false;
    const existing = scheduled({ driverId: 'drv_1' });
    const startsAt = new Date(Date.now() + 3 * HOUR);
    queue('reservations', loaded(existing));
    queue('sites', [{ reservationsEnabled: true }]);
    h.updateQueue.push([{ ...existing, startsAt }]);
    await move(startsAt);
    expect(h.events.find((e) => e.kind === 'update')?.set).toMatchObject({ startsAt });
  });

  it('runs the checks of a create on the new window', async () => {
    const refused = async (
      startsAt: Date,
      code: string,
      over: Partial<ReservationStation> = {},
      expiresAt?: Date,
    ): Promise<void> => {
      queue('reservations', loaded(scheduled(), over));
      queue('sites', [{ reservationsEnabled: true }]);
      await expect(move(startsAt, expiresAt)).rejects.toMatchObject({ code });
    };
    await refused(new Date(Date.now() - 6 * 60_000), 'RESERVATION_STARTS_IN_PAST');
    await refused(new Date(Date.now() + 7 * HOUR), 'RESERVATION_WINDOW_TOO_SHORT');
    await refused(
      new Date(Date.now() + 1 * HOUR),
      'RESERVATION_TOO_LONG',
      {},
      new Date(Date.now() + 90 * HOUR),
    );
    await refused(new Date(Date.now() - 1_000), 'STATION_OFFLINE', { isOnline: false });
    await refused(new Date(Date.now() + 3 * HOUR), 'RESERVATION_DISABLED', {
      reservationsEnabled: false,
    });
    h.maintenanceCheck.mockRejectedValueOnce(
      new h.MockAppError('maintenance', 409, 'RESERVATION_DURING_MAINTENANCE'),
    );
    await refused(new Date(Date.now() + 3 * HOUR), 'RESERVATION_DURING_MAINTENANCE');
    expect(h.events.some((e) => e.kind === 'update')).toBe(false);
  });

  it('checks maintenance for a longer window, never for a shorter one', async () => {
    const existing = row();
    const later = new Date(existing.expiresAt.getTime() + 60_000);
    queue('reservations', loaded(existing));
    h.maintenanceCheck.mockRejectedValueOnce(
      new h.MockAppError('maintenance', 409, 'RESERVATION_DURING_MAINTENANCE'),
    );
    await expect(
      updateReservation({
        reservationDbId: 'rsv_1',
        changes: { expiresAt: later },
        actor: operator,
      }),
    ).rejects.toMatchObject({ code: 'RESERVATION_DURING_MAINTENANCE' });
    h.maintenanceCheck.mockClear();
    queue('reservations', loaded(existing));
    h.updateQueue.push([existing]);
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      response: { status: 'Accepted' },
    });
    await updateReservation({
      reservationDbId: 'rsv_1',
      changes: { expiresAt: new Date(existing.expiresAt.getTime() - 60_000) },
      actor: operator,
    });
    expect(h.maintenanceCheck).not.toHaveBeenCalled();
  });
});

describe('updateReservation: a change that needs the station at once', () => {
  const NOW = (): Date => new Date(Date.now() + 20_000);
  const scheduled = (over: Partial<ReservationRow> = {}): ReservationRow =>
    row({
      status: 'scheduled',
      stationAckAt: null,
      startsAt: new Date(Date.now() + 5 * HOUR),
      expiresAt: new Date(Date.now() + 6 * HOUR),
      ...over,
    });
  const startNow = (startsAt = NOW()) =>
    updateReservation({ reservationDbId: 'rsv_1', changes: { startsAt }, actor: operator });
  const cancels = (): unknown[] =>
    h.publishOcppCommand.mock.calls
      .map((c) => c[1] as { action: string; payload: unknown })
      .filter((c) => c.action === 'CancelReservation')
      .map((c) => c.payload);
  const accepted = { commandId: 'c1', response: { status: 'Accepted' } };

  it('is asked for with the new values and stored as active after Accepted', async () => {
    const existing = scheduled({ fleetReservationId: 'frv_1' });
    const startsAt = NOW();
    queue('reservations', loaded(existing));
    queue('sites', [{ reservationsEnabled: true }]);
    h.sendOcppCommandAndWait.mockImplementationOnce(async () => {
      expect(h.events.some((e) => e.kind === 'update')).toBe(false);
      return accepted;
    });
    h.updateQueue.push([{ ...existing, startsAt, status: 'active' }]);
    await startNow(startsAt);
    expect(h.events.find((e) => e.kind === 'update')?.set).toMatchObject({
      startsAt,
      status: 'active',
      stationAckAt: expect.any(Date) as Date,
    });
    // It is there already: no activation job.
    expect(h.publish).not.toHaveBeenCalledWith('reservation_schedule', expect.anything());
    expect(refreshBooking).toHaveBeenCalledWith(['frv_1'], undefined);
    expect(h.writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ statusBefore: 'scheduled', statusAfter: 'active' }),
      undefined,
      undefined,
    );
    expect(h.notify).toHaveBeenCalledWith(
      'reservation.Created',
      expect.objectContaining({ startsAt }),
      {},
      expect.anything(),
    );
  });

  it.each([
    ['refused', { response: { status: 'Rejected' } }, 502, 'RESERVATION_REJECTED', 0],
    ['a CALLERROR', { error: 'x', callError: true }, 502, 'RESERVATION_REJECTED', 0],
    ['no answer', { error: 'x', timedOut: true }, 504, 'RESERVATION_TIMEOUT', 1],
    ['a lost answer', { error: 'x', replyLost: true }, 504, 'RESERVATION_TIMEOUT', 1],
    ['not sent', { error: 'x' }, 504, 'RESERVATION_TIMEOUT', 1],
    ['offline since', { error: 'x', offline: true }, 400, 'STATION_OFFLINE', 0],
  ])('leaves the reservation as it was: %s', async (_name, answer, statusCode, code, freed) => {
    queue('reservations', loaded(scheduled()));
    queue('sites', [{ reservationsEnabled: true }]);
    h.sendOcppCommandAndWait.mockResolvedValueOnce({ commandId: 'c1', ...answer });
    await expect(startNow()).rejects.toMatchObject({ statusCode, code });
    expect(h.events.some((e) => e.kind === 'update')).toBe(false);
    expect(h.applyCancel).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.writeAudit).not.toHaveBeenCalled();
    // A late Accepted is undone at the station.
    expect(cancels()).toHaveLength(freed);
  });

  it('is refused at once at an offline station, also for a start in a few minutes', async () => {
    for (const ahead of [20_000, 4 * 60_000]) {
      queue('reservations', loaded(scheduled(), { isOnline: false }));
      await expect(startNow(new Date(Date.now() + ahead))).rejects.toMatchObject({
        statusCode: 400,
        code: 'STATION_OFFLINE',
      });
    }
    expect(h.sendOcppCommandAndWait).not.toHaveBeenCalled();
    expect(h.events.some((e) => e.kind === 'update')).toBe(false);
  });

  it('refuses a change of a running reservation at an offline station before it writes', async () => {
    queue('reservations', loaded(row(), { isOnline: false }));
    await expect(
      updateReservation({
        reservationDbId: 'rsv_1',
        changes: { expiresAt: new Date(Date.now() + 2 * HOUR) },
        actor: operator,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'STATION_OFFLINE' });
    expect(h.events.some((e) => e.kind === 'update')).toBe(false);
  });

  it('asks nobody for a window somebody else has', async () => {
    queue('reservations', loaded(scheduled()), [{ id: 'rsv_other' }]);
    queue('sites', [{ reservationsEnabled: true }]);
    await expect(startNow()).rejects.toMatchObject({ code: 'RESERVATION_CONFLICT' });
    expect(h.sendOcppCommandAndWait).not.toHaveBeenCalled();
  });

  it('frees the station when the reservation was cancelled while it was asked', async () => {
    queue('reservations', loaded(scheduled()));
    queue('sites', [{ reservationsEnabled: true }]);
    h.sendOcppCommandAndWait.mockResolvedValueOnce(accepted);
    // Live when the station is asked; then the write's locked read and the one of the clean-up.
    h.lockedQueue.push([scheduled()], [], []);
    await expect(startNow()).rejects.toMatchObject({ code: 'RESERVATION_NOT_ACTIVE' });
    expect(cancels()).toEqual([{ reservationId: 42 }]);
  });

  it('sends the stored hold again when the worker activated it meanwhile', async () => {
    const existing = scheduled({ startsAt: NOW() });
    const active = { ...existing, status: 'active' } as ReservationRow;
    queue('evses', [{ id: 'evs_2' }]);
    // The load and the overlap check; then the second try.
    queue('reservations', loaded(existing), [], loaded(active));
    // Before the station is asked, the write, the re-send.
    h.lockedQueue.push([existing], [active], [active]);
    h.sendOcppCommandAndWait.mockResolvedValueOnce(accepted);
    queue('evses', [{ evseId: 2 }], [{ evseId: 1 }], []);
    await expect(
      updateReservation({ reservationDbId: 'rsv_1', changes: { evseOcppId: 2 }, actor: operator }),
    ).rejects.toMatchObject({ code: 'EVSE_NOT_FOUND' });
    expect(cancels()).toEqual([]);
    expect(h.publishOcppCommand).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'ReserveNow' }),
    );
  });
});

describe('updateReservation', () => {
  it('TC-RES-18: validates a new expiry like create', async () => {
    queue('reservations', loaded(row()));
    await expect(
      updateReservation({
        reservationDbId: 'rsv_1',
        changes: { expiresAt: new Date(Date.now() + 20_000) },
        actor: operator,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'RESERVATION_EXPIRES_TOO_SOON' });
    queue('reservations', loaded(row()));
    await expect(
      updateReservation({
        reservationDbId: 'rsv_1',
        changes: { expiresAt: new Date(Date.now() + 48 * HOUR) },
        actor: operator,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'RESERVATION_TOO_LONG',
      maxHours: expect.any(Number) as number,
    });
    expect(h.events.some((e) => e.kind === 'update')).toBe(false);
  });

  it('TC-RES-18: a terminal reservation answers 400 RESERVATION_NOT_ACTIVE, an unknown one 404', async () => {
    queue('reservations', loaded(row({ status: 'expired' })));
    await expect(
      updateReservation({ reservationDbId: 'rsv_1', changes: {}, actor: operator }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'RESERVATION_NOT_ACTIVE' });
    await expect(
      updateReservation({ reservationDbId: 'rsv_x', changes: {}, actor: operator }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'RESERVATION_NOT_FOUND' });
  });

  it('TC-RES-18: checks scheduled and station-wide conflicts under the station lock, excluding itself', async () => {
    queue('reservations', loaded(row()), [{ id: 'rsv_other' }]);
    await expect(
      updateReservation({
        reservationDbId: 'rsv_1',
        changes: { expiresAt: new Date(Date.now() + 2 * HOUR) },
        actor: operator,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'RESERVATION_CONFLICT' });
    const tx = h.events.filter((e) => e.inTx);
    // The last select reads the number of the connector for the answer.
    expect(tx.map((e) => e.kind)).toEqual(['lock', 'lockRow', 'select', 'select']);
    expect(tx[0]?.values).toEqual({ key: 'reservation:sta_1' });
    const where = flatten(tx[2]?.where);
    expect(where).toContain('["reservations.status",["active","scheduled"]]');
    expect(where).toContain('"__op":"isNull","args":["reservations.evseId"]');
    expect(where).toContain('"__op":"ne","args":["reservations.id","rsv_1"]');
  });

  it('TC-RES-18: a row cancelled meanwhile (the locked read finds no live row) answers 409 RESERVATION_NOT_ACTIVE', async () => {
    queue('reservations', loaded(row()));
    h.lockedQueue.push([]);
    await expect(
      updateReservation({
        reservationDbId: 'rsv_1',
        changes: { expiresAt: new Date(Date.now() + 2 * HOUR) },
        actor: operator,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'RESERVATION_NOT_ACTIVE' });
    expect(h.events.some((e) => e.kind === 'update')).toBe(false);
    const locked = h.events.find((e) => e.kind === 'lockRow');
    expect(flatten(locked?.where)).toContain('["reservations.status",["active","scheduled"]]');
    // A concurrent reassign moved it: the edit's EVSE belongs to the old station.
    expect(flatten(locked?.where)).toContain('["reservations.stationId","sta_1"]');
    expect(h.sendOcppCommandAndWait).not.toHaveBeenCalled();
  });

  it('TC-RES-18: an active edit re-sends ReserveNow with the same id and audits the change', async () => {
    const existing = row();
    const newExpiry = new Date(Date.now() + 2 * HOUR);
    queue('reservations', loaded(existing));
    h.updateQueue.push([{ ...existing, expiresAt: newExpiry }]);
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      response: { status: 'Accepted' },
    });
    const updated = await updateReservation({
      reservationDbId: 'rsv_1',
      changes: { expiresAt: newExpiry },
      actor: operator,
    });
    expect(updated.expiresAt).toEqual(newExpiry);
    expect(h.sendOcppCommandAndWait).toHaveBeenCalledWith(
      'CS-1',
      'ReserveNow',
      expect.objectContaining({ id: 42, expiryDateTime: newExpiry.toISOString() }),
      undefined,
      ASKS,
    );
    expect(h.writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'updated',
        expiresAtBefore: existing.expiresAt,
        expiresAtAfter: newExpiry,
        statusBefore: 'active',
        statusAfter: 'active',
      }),
      undefined,
      undefined,
    );
    expect(h.publish).toHaveBeenCalledWith(
      'csms_events',
      expect.stringContaining('reservation.changed'),
    );
  });

  it('asks the station before an active edit is stored, so a refusal writes nothing', async () => {
    queue('reservations', loaded(row()));
    h.sendOcppCommandAndWait.mockImplementationOnce(async () => {
      expect(h.events.some((e) => e.kind === 'update')).toBe(false);
      return { commandId: 'c1', response: { status: 'Rejected' } };
    });
    await expect(
      updateReservation({
        reservationDbId: 'rsv_1',
        changes: { expiresAt: new Date(Date.now() + 2 * HOUR) },
        actor: operator,
      }),
    ).rejects.toMatchObject({
      statusCode: 502,
      code: 'RESERVATION_REJECTED',
      stationAnswer: 'Rejected',
    });
    expect(h.events.some((e) => e.kind === 'update')).toBe(false);
    expect(h.writeAudit).not.toHaveBeenCalled();
    // The station keeps the hold it had.
    expect(h.publishOcppCommand).not.toHaveBeenCalled();
  });

  it('starts over from the stored row when another edit came first', async () => {
    const first = row({
      status: 'scheduled',
      startsAt: new Date(Date.now() + 5 * HOUR),
      expiresAt: new Date(Date.now() + 6 * HOUR),
    });
    const moved = { ...first, startsAt: new Date(Date.now() + 2 * HOUR) };
    const newExpiry = new Date(Date.now() + 7 * HOUR);
    queue('reservations', loaded(first), loaded(moved));
    h.lockedQueue.push([moved], [moved]);
    h.updateQueue.push([{ ...moved, expiresAt: newExpiry }]);
    await updateReservation({
      reservationDbId: 'rsv_1',
      changes: { expiresAt: newExpiry },
      actor: operator,
    });
    const updates = h.events.filter((e) => e.kind === 'update');
    expect(updates.map((u) => u.set)).toEqual([
      { expiresAt: newExpiry, updatedAt: expect.any(Date) as Date },
    ]);
    // Checked against the moved start.
    expect(h.maintenanceCheck).toHaveBeenLastCalledWith('sta_1', moved.startsAt, newExpiry);
  });

  it('TC-RES-18: an edit without an answer writes nothing and re-sends the stored hold, audited', async () => {
    const existing = row();
    queue('reservations', loaded(existing));
    // resolveEvse, the edit payload, then the re-sent stored payload.
    queue('evses', [{ id: 'evs_2' }], [{ evseId: 2 }], [{ evseId: 1 }]);
    queue(
      'driverTokens',
      [{ idToken: 'RFID-1', type: 'ISO14443' }],
      [{ idToken: 'RFID-1', type: 'ISO14443' }],
    );
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      error: 'No response within 35s',
      timedOut: true,
    });
    await expect(
      updateReservation({ reservationDbId: 'rsv_1', changes: { evseOcppId: 2 }, actor: operator }),
    ).rejects.toMatchObject({ statusCode: 504, code: 'RESERVATION_TIMEOUT' });
    expect(h.events.some((e) => e.kind === 'update')).toBe(false);
    expect(h.publishOcppCommand).toHaveBeenCalledWith(expect.anything(), {
      stationId: 'CS-1',
      action: 'ReserveNow',
      payload: {
        id: 42,
        expiryDateTime: existing.expiresAt.toISOString(),
        idToken: { idToken: 'RFID-1', type: 'ISO14443' },
        evseId: 1,
      },
    });
    expect(h.writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        reservationId: 'rsv_1',
        action: 'updated',
        actor: 'system',
        notes: expect.stringContaining('ReserveNow re-sent with the stored values'),
      }),
      undefined,
      undefined,
    );
  });

  it('TC-RES-18: reserveNowMatchesStoredHold compares a 2.1 or 1.6 request with the stored hold', async () => {
    const stored = row({ evseId: 'evs_1' });
    const expiry = stored.expiresAt.toISOString();
    const lookups = (): void => {
      queue('reservations', [stored]);
      queue('driverTokens', [{ idToken: 'RFID-1', type: 'ISO14443' }]);
      queue('evses', [{ evseId: 1 }]);
    };
    lookups();
    expect(
      await reserveNowMatchesStoredHold('rsv_1', {
        id: 42,
        expiryDateTime: expiry,
        evseId: 1,
        idToken: { idToken: 'RFID-1', type: 'ISO14443' },
      }),
    ).toBe(true);
    lookups();
    expect(
      await reserveNowMatchesStoredHold('rsv_1', {
        reservationId: 42,
        expiryDate: new Date(stored.expiresAt.getTime() + HOUR).toISOString(),
        connectorId: 1,
        idTag: 'RFID-1',
      }),
    ).toBe(false);
    lookups();
    expect(
      await reserveNowMatchesStoredHold('rsv_1', {
        reservationId: 42,
        expiryDate: expiry,
        connectorId: 2,
        idTag: 'RFID-1',
      }),
    ).toBe(false);
  });

  it('reserveNowTerms reads the 2.1 and the 1.6 form alike', () => {
    const expiry = '2026-10-11T12:00:00.000Z';
    expect(
      reserveNowTerms({ id: 1, expiryDateTime: expiry, evseId: 2, idToken: { idToken: 'A' } }),
    ).toEqual({ expiresAtMs: Date.parse(expiry), evseId: 2, idToken: 'A' });
    expect(
      reserveNowTerms({ reservationId: 1, expiryDate: expiry, connectorId: 2, idTag: 'A' }),
    ).toEqual({ expiresAtMs: Date.parse(expiry), evseId: 2, idToken: 'A' });
    // Any EVSE: absent in 2.1, connector 0 in 1.6.
    expect(reserveNowTerms({ connectorId: 0 }).evseId).toBeNull();
  });

  it('TC-RES-18: a scheduled edit is a database update only', async () => {
    const existing = row({ status: 'scheduled', startsAt: new Date(Date.now() + HOUR) });
    const newExpiry = new Date(Date.now() + 3 * HOUR);
    queue('reservations', loaded(existing));
    h.updateQueue.push([{ ...existing, expiresAt: newExpiry }]);
    await updateReservation({
      reservationDbId: 'rsv_1',
      changes: { expiresAt: newExpiry },
      actor: operator,
    });
    expect(h.sendOcppCommandAndWait).not.toHaveBeenCalled();
    expect(h.writeAudit).toHaveBeenCalledTimes(1);
  });

  it('TC-RES-18: a new driver never keeps the previous driver card', async () => {
    const existing = row();
    queue('reservations', loaded(existing));
    queue('driverTokens', [{ id: 'tok_new' }]);
    queue('drivers', [{ id: 'drv_2', isActive: true }]);
    queue('driverPaymentMethods', [{ id: 'pm_2' }]);
    h.updateQueue.push([{ ...existing, driverId: 'drv_2', tokenId: 'tok_new' }]);
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      response: { status: 'Accepted' },
    });
    await updateReservation({
      reservationDbId: 'rsv_1',
      changes: { driverId: 'drv_2' },
      actor: operator,
    });
    const update = h.events.find((e) => e.kind === 'update');
    expect(update?.set).toMatchObject({ driverId: 'drv_2', tokenId: 'tok_new' });
  });
});

// ---------------------------------------------------------------------------

describe('a driver who is turned off', () => {
  const inactive = { statusCode: 409, code: 'DRIVER_INACTIVE' };
  const create = () =>
    createReservation({
      station,
      evseOcppId: 1,
      driverId: 'drv_1',
      expiresAt: new Date(Date.now() + HOUR),
      actor: operator,
    });
  const written = () => h.events.filter((e) => e.kind === 'insert' || e.kind === 'update');

  it('gets no reservation', async () => {
    queue('sites', [{ reservationsEnabled: true }]);
    queue('evses', [{ id: 'evs_1' }]);
    queue('drivers', [{ id: 'drv_1', isActive: false }]);
    await expect(create()).rejects.toMatchObject(inactive);
    expect(h.events.some((e) => e.inTx)).toBe(false);
  });

  it('gets none either when he is turned off while it is made', async () => {
    queueCreateLookups();
    h.lockedDriverActive = false;
    await expect(create()).rejects.toMatchObject(inactive);
    expect(written()).toEqual([]);
  });

  it.each([
    ['before the edit', false, true],
    ['during the edit', true, false],
  ])('takes over no reservation of another driver, turned off %s', async (_when, before, then) => {
    queue('reservations', loaded(row()));
    queue('driverTokens', [{ id: 'tok_new' }]);
    queue('drivers', [{ id: 'drv_2', isActive: before }]);
    queue('driverPaymentMethods', [{ id: 'pm_2' }]);
    h.lockedDriverActive = then;
    h.sendOcppCommandAndWait.mockResolvedValue({
      commandId: 'c1',
      response: { status: 'Accepted' },
    });
    await expect(
      updateReservation({
        reservationDbId: 'rsv_1',
        changes: { driverId: 'drv_2' },
        actor: operator,
      }),
    ).rejects.toMatchObject(inactive);
    expect(written()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe('reassignReservation', () => {
  const newStation: ReservationStation = {
    ...station,
    id: 'sta_2',
    stationId: 'CS-2',
    siteId: 'sit_2',
  };

  function cancelTargets(): string[] {
    return h.publishOcppCommand.mock.calls
      .map((c) => c[1] as { stationId: string; action: string })
      .filter((c) => c.action === 'CancelReservation')
      .map((c) => c.stationId);
  }

  it('TC-RES-19: an active hold gets ReserveNow on the new station, moves under its lock, then CancelReservation on the old station', async () => {
    const existing = row();
    queue('drivers', [{ isActive: true }]);
    queue('reservations', loaded(existing));
    queue('sites', [{ reservationsEnabled: true }]);
    queue('evses', [{ id: 'evs_9' }]);
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      response: { status: 'Accepted' },
    });
    h.updateQueue.push([{ ...existing, stationId: 'sta_2', evseId: 'evs_9' }]);
    const result = await reassignReservation({
      reservationDbId: 'rsv_1',
      newStation,
      newEvseOcppId: 1,
      actor: operator,
    });
    expect(result.previousStationOcppId).toBe('CS-1');
    expect(h.sendOcppCommandAndWait).toHaveBeenCalledWith(
      'CS-2',
      'ReserveNow',
      expect.objectContaining({ id: 42 }),
      undefined,
      ASKS,
    );
    const tx = h.events.filter((e) => e.inTx);
    // The move, then the old station is told under the lock of the row.
    expect(tx.map((e) => e.kind)).toEqual([
      'lock',
      'lockRow',
      'lockRow',
      'select',
      'update',
      'lockRow',
    ]);
    expect(tx[0]?.values).toEqual({ key: 'reservation:sta_2' });
    expect(tx[4]?.set).toMatchObject({
      stationId: 'sta_2',
      evseId: 'evs_9',
      stationAckAt: expect.any(Date),
    });
    expect(flatten(tx[4]?.where)).toContain('["reservations.status","active"]');
    expect(flatten(tx[4]?.where)).toContain('["reservations.stationId","sta_1"]');
    expect(cancelTargets()).toEqual(['CS-1']);
    const changed = h.publish.mock.calls.filter((c) => c[0] === 'csms_events');
    expect(changed).toHaveLength(2);
  });

  it('moves an existing reservation while new ones are off system-wide', async () => {
    h.settings.enabled = false;
    const existing = row();
    queue('drivers', [{ isActive: true }]);
    queue('reservations', loaded(existing));
    queue('sites', [{ reservationsEnabled: true }]);
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      response: { status: 'Accepted' },
    });
    h.updateQueue.push([{ ...existing, stationId: 'sta_2' }]);
    const result = await reassignReservation({
      reservationDbId: 'rsv_1',
      newStation,
      actor: operator,
    });
    expect(result.reservation.stationId).toBe('sta_2');
  });

  it('TC-RES-19: when the guard loses (cancelled meanwhile) the new station gets CancelReservation and it answers 409', async () => {
    const existing = row();
    queue('drivers', [{ isActive: true }]);
    queue('reservations', loaded(existing));
    queue('sites', [{ reservationsEnabled: true }]);
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      response: { status: 'Accepted' },
    });
    h.updateQueue.push([]);
    await expect(
      reassignReservation({ reservationDbId: 'rsv_1', newStation, actor: operator }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'RESERVATION_NOT_ACTIVE' });
    expect(cancelTargets()).toEqual(['CS-2']);
    expect(h.writeAudit).not.toHaveBeenCalled();
  });

  it('TC-RES-19: a conflict on the new station cancels the new hold and answers 409 RESERVATION_CONFLICT', async () => {
    const existing = row();
    queue('drivers', [{ isActive: true }]);
    queue('reservations', loaded(existing), [{ id: 'rsv_other' }]);
    queue('sites', [{ reservationsEnabled: true }]);
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      response: { status: 'Accepted' },
    });
    await expect(
      reassignReservation({ reservationDbId: 'rsv_1', newStation, actor: operator }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'RESERVATION_CONFLICT' });
    expect(h.events.some((e) => e.kind === 'update')).toBe(false);
    expect(cancelTargets()).toEqual(['CS-2']);
  });

  it('TC-RES-19: a refused ReserveNow answers 400 RESERVATION_REJECTED and moves nothing', async () => {
    queue('drivers', [{ isActive: true }]);
    queue('reservations', loaded(row()));
    queue('sites', [{ reservationsEnabled: true }]);
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      response: { status: 'Occupied' },
    });
    await expect(
      reassignReservation({ reservationDbId: 'rsv_1', newStation, actor: operator }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'RESERVATION_REJECTED',
      stationAnswer: 'Occupied',
    });
    expect(h.events.some((e) => e.kind === 'update')).toBe(false);
    expect(cancelTargets()).toEqual([]);
  });

  it('TC-RES-19: an unanswered ReserveNow sends CancelReservation to the new station (a late Accepted)', async () => {
    queue('drivers', [{ isActive: true }]);
    queue('reservations', loaded(row()));
    queue('sites', [{ reservationsEnabled: true }]);
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      error: 'No response within 35s',
      timedOut: true,
    });
    await expect(
      reassignReservation({ reservationDbId: 'rsv_1', newStation, actor: operator }),
    ).rejects.toMatchObject({
      statusCode: 504,
      code: 'RESERVATION_TIMEOUT',
      message: NO_ANSWER,
    });
    expect(cancelTargets()).toEqual(['CS-2']);
  });

  // The same reservation, moved to the same station by two people at once: both ReserveNow
  // carry one id, so a CancelReservation of the loser would remove the hold of the winner.
  it.each([
    ['accepted', { response: { status: 'Accepted' } }, 409, 'RESERVATION_NOT_ACTIVE'],
    ['unanswered', { error: 'x', timedOut: true }, 504, 'RESERVATION_TIMEOUT'],
  ])('never removes the hold of another person who moved it there: %s', async (...given) => {
    const [, answer, statusCode, code] = given;
    const theirs = row({ stationId: 'sta_2', evseId: null });
    queue('drivers', [{ isActive: true }]);
    queue('reservations', loaded(row()));
    queue('sites', [{ reservationsEnabled: true }]);
    h.sendOcppCommandAndWait.mockResolvedValueOnce({ commandId: 'c1', ...answer });
    // The move finds it no longer at the old station (it does not read when unanswered).
    if ('response' in answer) h.lockedQueue.push([]);
    h.lockedQueue.push([theirs]);
    await expect(
      reassignReservation({ reservationDbId: 'rsv_1', newStation, actor: operator }),
    ).rejects.toMatchObject({ statusCode, code });
    expect(cancelTargets()).toEqual([]);
    expect(h.publishOcppCommand).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        stationId: 'CS-2',
        action: 'ReserveNow',
        payload: expect.objectContaining({ expiryDateTime: theirs.expiresAt.toISOString() }),
      }),
    );
  });

  describe('a scheduled reservation that starts now', () => {
    const due = (): ReservationRow =>
      row({ status: 'scheduled', stationAckAt: null, startsAt: new Date(Date.now() + 20_000) });
    const reassign = (over: Partial<ReservationStation> = {}) =>
      reassignReservation({
        reservationDbId: 'rsv_1',
        newStation: { ...newStation, ...over },
        actor: operator,
      });

    it('is active at the new station once it accepts, and nothing goes to the old one', async () => {
      queue('drivers', [{ isActive: true }]);
      queue('reservations', loaded(due()));
      queue('sites', [{ reservationsEnabled: true }]);
      h.sendOcppCommandAndWait.mockResolvedValueOnce({
        commandId: 'c1',
        response: { status: 'Accepted' },
      });
      h.updateQueue.push([{ ...due(), status: 'active', fleetReservationId: 'frv_1' }]);
      await reassign();
      expect(h.events.find((e) => e.kind === 'update')?.set).toMatchObject({
        stationId: 'sta_2',
        status: 'active',
        stationAckAt: expect.any(Date) as Date,
      });
      expect(cancelTargets()).toEqual([]);
      expect(refreshBooking).toHaveBeenCalledWith(['frv_1'], undefined);
    });

    it.each([
      ['refused', { response: { status: 'Occupied' } }, 400, 'RESERVATION_REJECTED', []],
      ['unanswered', { error: 'x', timedOut: true }, 504, 'RESERVATION_TIMEOUT', ['CS-2']],
      ['offline since', { error: 'x', offline: true }, 400, 'STATION_OFFLINE', []],
    ])('stays where it was: %s', async (_name, answer, statusCode, code, freed) => {
      queue('drivers', [{ isActive: true }]);
      queue('reservations', loaded(due()));
      queue('sites', [{ reservationsEnabled: true }]);
      h.sendOcppCommandAndWait.mockResolvedValueOnce({ commandId: 'c1', ...answer });
      await expect(reassign()).rejects.toMatchObject({ statusCode, code });
      expect(h.events.some((e) => e.kind === 'update')).toBe(false);
      expect(cancelTargets()).toEqual(freed);
    });

    it('is refused at once at an offline station', async () => {
      queue('reservations', loaded(due()));
      await expect(reassign({ isOnline: false })).rejects.toMatchObject({
        statusCode: 400,
        code: 'STATION_OFFLINE',
      });
      expect(h.sendOcppCommandAndWait).not.toHaveBeenCalled();
    });

    it('starts over when it was activated at the old station meanwhile', async () => {
      const active = { ...due(), status: 'active' };
      queue('drivers', [{ isActive: true }], [{ isActive: true }]);
      queue('reservations', loaded(due()), loaded(active as ReservationRow));
      queue('sites', [{ reservationsEnabled: true }], [{ reservationsEnabled: true }]);
      h.lockedQueue.push([active], [active]);
      h.sendOcppCommandAndWait.mockResolvedValue({
        commandId: 'c1',
        response: { status: 'Accepted' },
      });
      h.updateQueue.push([{ ...active, stationId: 'sta_2' }]);
      await reassign().finally(() => h.sendOcppCommandAndWait.mockReset());
      // The new station is freed for the second try, then the old one.
      expect(cancelTargets()).toEqual(['CS-2', 'CS-1']);
    });
  });

  it('TC-RES-19: refuses a move within the same station (an EVSE edit goes through PATCH)', async () => {
    queue('drivers', [{ isActive: true }]);
    queue('reservations', loaded(row()));
    await expect(
      reassignReservation({
        reservationDbId: 'rsv_1',
        newStation: station,
        newEvseOcppId: 2,
        actor: operator,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
    expect(h.sendOcppCommandAndWait).not.toHaveBeenCalled();
    expect(cancelTargets()).toEqual([]);
  });

  it('TC-RES-19: a scheduled hold moves with a guarded update and no OCPP command', async () => {
    const existing = row({ status: 'scheduled', startsAt: new Date(Date.now() + HOUR) });
    queue('drivers', [{ isActive: true }]);
    queue('reservations', loaded(existing));
    queue('sites', [{ reservationsEnabled: true }]);
    h.updateQueue.push([{ ...existing, stationId: 'sta_2' }]);
    await reassignReservation({
      reservationDbId: 'rsv_1',
      newStation: { ...newStation, isOnline: false },
      actor: operator,
    });
    expect(h.sendOcppCommandAndWait).not.toHaveBeenCalled();
    expect(cancelTargets()).toEqual([]);
    const update = h.events.find((e) => e.kind === 'update');
    expect(update?.set).not.toHaveProperty('stationAckAt');
    expect(flatten(update?.where)).toContain('["reservations.status","scheduled"]');
  });

  it('TC-RES-19: an active hold cannot move to an offline station', async () => {
    queue('drivers', [{ isActive: true }]);
    queue('reservations', loaded(row()));
    await expect(
      reassignReservation({
        reservationDbId: 'rsv_1',
        newStation: { ...newStation, isOnline: false },
        actor: operator,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'STATION_OFFLINE' });
  });

  it('starts over when an edit changed the window after the new station accepted it', async () => {
    const edited = row({ expiresAt: new Date(Date.now() + 2 * HOUR) });
    queue('drivers', [{ isActive: true }], [{ isActive: true }]);
    queue('reservations', loaded(row()), loaded(edited));
    queue('sites', [{ reservationsEnabled: true }], [{ reservationsEnabled: true }]);
    h.lockedQueue.push([edited], [edited]);
    h.updateQueue.push([{ ...edited, stationId: 'sta_2', evseId: null }]);
    h.sendOcppCommandAndWait.mockResolvedValue({
      commandId: 'c1',
      response: { status: 'Accepted' },
    });
    await reassignReservation({ reservationDbId: 'rsv_1', newStation, actor: operator });
    // The new station lets go of the old window and is asked again with the stored one.
    expect(h.publishOcppCommand.mock.calls.map((c) => c[1])).toEqual([
      expect.objectContaining({ stationId: newStation.stationId, action: 'CancelReservation' }),
      expect.objectContaining({ stationId: 'CS-1', action: 'CancelReservation' }),
    ]);
    expect(h.sendOcppCommandAndWait).toHaveBeenLastCalledWith(
      newStation.stationId,
      'ReserveNow',
      expect.objectContaining({ expiryDateTime: edited.expiresAt.toISOString() }),
      undefined,
      ASKS,
    );
  });

  it.each([
    ['occupied', 'EVSE_IN_USE'],
    ['suspended_ev', 'EVSE_IN_USE'],
    ['reserved', 'EVSE_ALREADY_RESERVED'],
    ['unavailable', 'EVSE_OUT_OF_SERVICE'],
    ['faulted', 'EVSE_OUT_OF_SERVICE'],
    ['unavailable, reserved, occupied', 'EVSE_IN_USE'],
    ['faulted, available, reserved', 'EVSE_ALREADY_RESERVED'],
  ])('TC-RES-19: a new EVSE that is %s answers 409 %s', async (statuses, code) => {
    h.settings.activeSessionCheckHours = 2;
    queue('drivers', [{ isActive: true }]);
    queue('reservations', loaded(row()));
    queue('sites', [{ reservationsEnabled: true }]);
    queue('evses', [{ id: 'evs_9' }]);
    queue(
      'connectors',
      statuses.split(', ').map((status) => ({ status })),
    );
    await expect(
      reassignReservation({
        reservationDbId: 'rsv_1',
        newStation,
        newEvseOcppId: 1,
        actor: operator,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code });
    expect(h.sendOcppCommandAndWait).not.toHaveBeenCalled();
  });

  it('sends nothing to the new station for a driver who is turned off', async () => {
    queue('reservations', loaded(row()));
    queue('drivers', [{ isActive: false }]);
    await expect(
      reassignReservation({ reservationDbId: 'rsv_1', newStation, actor: operator }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'DRIVER_INACTIVE' });
    expect(h.sendOcppCommandAndWait).not.toHaveBeenCalled();
    expect(h.events.some((e) => e.kind === 'update')).toBe(false);
  });

  it('frees the new station again when the driver is turned off during the move', async () => {
    queue('drivers', [{ isActive: true }]);
    queue('reservations', loaded(row()));
    queue('sites', [{ reservationsEnabled: true }]);
    h.lockedDriverActive = false;
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      response: { status: 'Accepted' },
    });
    await expect(
      reassignReservation({ reservationDbId: 'rsv_1', newStation, actor: operator }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'DRIVER_INACTIVE' });
    expect(h.events.some((e) => e.kind === 'update')).toBe(false);
    expect(cancelTargets()).toEqual(['CS-2']);
  });

  it('names the connector asked for that is already reserved', async () => {
    queue('drivers', [{ isActive: true }]);
    // Not due yet: the station is not asked, the conflict is found when the move is stored.
    const later = row({
      status: 'scheduled',
      startsAt: new Date(Date.now() + HOUR),
      expiresAt: new Date(Date.now() + 2 * HOUR),
    });
    queue('reservations', loaded(later), [{ id: 'rsv_other' }]);
    queue('sites', [{ reservationsEnabled: true }]);
    queue('evses', [{ id: 'evs_9' }]);
    await expect(
      reassignReservation({
        reservationDbId: 'rsv_1',
        newStation,
        newEvseOcppId: 3,
        actor: operator,
      }),
    ).rejects.toMatchObject({ code: 'RESERVATION_CONFLICT', connector: 3 });
  });
});

// ---------------------------------------------------------------------------

describe('assertNewReservationsAllowed', () => {
  it('refuses while reservations are off system-wide', async () => {
    h.settings.enabled = false;
    await expect(assertNewReservationsAllowed()).rejects.toMatchObject({
      statusCode: 403,
      code: 'RESERVATION_DISABLED',
      message: 'Reservations are disabled system-wide',
    });
    h.settings.enabled = true;
    await expect(assertNewReservationsAllowed()).resolves.toBeUndefined();
  });
});

describe('assertReservationsAllowed', () => {
  it('refuses when reservations are off at the site or at the station', async () => {
    queue('sites', [{ reservationsEnabled: false }]);
    await expect(assertReservationsAllowed(station)).rejects.toMatchObject({
      message: 'Reservations are disabled for this site',
    });
    await expect(
      assertReservationsAllowed({ ...station, siteId: null, reservationsEnabled: false }),
    ).rejects.toMatchObject({ message: 'Reservations are disabled for this station' });
  });

  it('refuses an unavailable station with 409, and passes without a site row', async () => {
    await expect(
      assertReservationsAllowed({ ...station, siteId: null, reportedStatus: 'faulted' }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'STATION_UNAVAILABLE' });
    await expect(assertReservationsAllowed(station)).resolves.toBeUndefined();
  });
});

describe('assertReservationWindow', () => {
  it('refuses an explicit start in the past only when the start is checked', async () => {
    const startsAt = new Date(Date.now() - 6 * 60_000);
    const window = { startsAt, effectiveStart: startsAt, expiresAt: new Date(Date.now() + HOUR) };
    await expect(
      assertReservationWindow({ ...window, checkStartInPast: true }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'RESERVATION_STARTS_IN_PAST' });
    await expect(
      assertReservationWindow({ ...window, checkStartInPast: false }),
    ).resolves.toBeUndefined();
  });
});

describe('reservation edges', () => {
  const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });

  it('binds an explicit token of the driver on create', async () => {
    queue('sites', [{ reservationsEnabled: true }]);
    queue('drivers', [{ id: 'drv_1', isActive: true }]);
    queue('driverPaymentMethods', [{ id: 'pm_1' }]);
    h.lockedQueue.push([{ id: 'pm_1' }]);
    queue('driverTokens', [{ id: 'tok_own', driverId: 'drv_1' }]);
    const created = await createReservation({
      station,
      driverId: 'drv_1',
      tokenId: 'tok_own',
      expiresAt: new Date(Date.now() + HOUR),
      actor: operator,
    });
    expect(created.tokenId).toBe('tok_own');
  });

  it('refuses a token without a driver', async () => {
    queue('sites', [{ reservationsEnabled: true }]);
    await expect(
      createReservation({
        station,
        driverId: null,
        tokenId: 'tok_own',
        expiresAt: new Date(Date.now() + HOUR),
        actor: operator,
      }),
    ).rejects.toMatchObject({ statusCode: 400, message: 'tokenId requires driverId' });
  });

  it('logs a failed reservation.changed publish and still creates', async () => {
    queueCreateLookups();
    h.publish.mockRejectedValueOnce(new Error('redis down'));
    const log = logger();
    const created = await createReservation({
      station,
      evseOcppId: 1,
      driverId: 'drv_1',
      expiresAt: new Date(Date.now() + HOUR),
      actor: operator,
      logger: log,
    });
    expect(created.status).toBe('active');
    await vi.waitFor(() => {
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.any(Error) }),
        'reservation.changed publish failed',
      );
    });
  });

  it('logs a failed CancelReservation publish instead of throwing', async () => {
    h.publishOcppCommand.mockRejectedValueOnce(new Error('redis down'));
    const log = logger();
    await expect(
      publishCancelReservation({ publish: h.publish } as never, 'CS-1', 42, log),
    ).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ stationOcppId: 'CS-1', reservationOcppId: 42 }),
      'CancelReservation publish failed',
    );
  });

  it('answers false and logs when the stored hold cannot be re-sent', async () => {
    h.lockedQueue.push([row()]);
    h.publishOcppCommand.mockRejectedValueOnce(new Error('redis down'));
    const log = logger();
    const sent = await resendStoredHold('rsv_1', {
      stationDbId: 'sta_1',
      stationOcppId: 'CS-1',
      cause: 'test',
      logger: log,
    });
    expect(sent).toBe(false);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ reservationId: 'rsv_1' }),
      'Telling the station which reservation is stored failed',
    );
    expect(h.writeAudit).not.toHaveBeenCalled();
  });

  it('answers false without a send for a hold that is over or at another station', async () => {
    const here = { stationDbId: 'sta_1', stationOcppId: 'CS-1', cause: 'test' };
    h.lockedQueue.push([], [row({ status: 'cancelled' })], [row({ stationId: 'sta_2' })]);
    for (let i = 0; i < 3; i++) expect(await resendStoredHold('rsv_1', here)).toBe(false);
    expect(h.publishOcppCommand).not.toHaveBeenCalled();
  });

  it('binds an explicit token on edit', async () => {
    const existing = row({ status: 'scheduled', startsAt: new Date(Date.now() + HOUR) });
    queue('reservations', loaded(existing));
    queue('driverTokens', [{ id: 'tok_2', driverId: 'drv_1' }]);
    h.updateQueue.push([{ ...existing, tokenId: 'tok_2' }]);
    await updateReservation({
      reservationDbId: 'rsv_1',
      changes: { tokenId: 'tok_2' },
      actor: operator,
    });
    const update = h.events.find((e) => e.kind === 'update');
    expect(update?.set).toMatchObject({ tokenId: 'tok_2' });
  });

  it('logs why the station did not confirm an edit, with the reservation', async () => {
    queue('reservations', loaded(row()));
    h.sendOcppCommandAndWait.mockResolvedValueOnce({
      commandId: 'c1',
      error: 'No response within 35s',
      timedOut: true,
    });
    const log = logger();
    await expect(
      updateReservation({
        reservationDbId: 'rsv_1',
        changes: { expiresAt: new Date(Date.now() + 2 * HOUR) },
        actor: operator,
        logger: log,
      }),
    ).rejects.toMatchObject({ statusCode: 504, message: NO_ANSWER });
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reservationId: 'rsv_1', error: 'No response within 35s' }),
      expect.any(String),
    );
  });

  it('takes one moment for a start of now: it is not a future start a moment later', async () => {
    queueCreateLookups();
    const real = Date.now;
    // A second read of the clock would be later than the first.
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + 1_000);
    try {
      const created = await createReservation({
        station,
        evseOcppId: 1,
        driverId: 'drv_1',
        startsAt: new Date(real() - 2 * 60_000),
        expiresAt: new Date(real() + HOUR),
        actor: operator,
      });
      expect(created.status).toBe('active');
    } finally {
      clock.mockRestore();
    }
  });
});
