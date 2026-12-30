// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, type Mock } from 'vitest';
import type { EventBus, DomainEvent, PubSubClient } from '@evtivity/lib';
import { isDcConnector } from '@evtivity/lib/connector-power';
import { chargingNeedsProfileId } from '@evtivity/load-rules/charging-profile-ids';

// SQL mock: records every tagged-template call (strings + interpolated values)
// and returns configurable results per call index. `count` is derived so
// handlers that branch on `.count` (WHERE EXISTS inserts, conditional UPDATEs)
// can be exercised.
const sqlCalls: Array<{ strings: string[]; values: unknown[] }> = [];
let sqlResults: Array<unknown[]> = [];
let sqlCallIndex = 0;
let sqlErrors: Map<number, Error> = new Map();
let sqlCountOverrides: Map<number, number> = new Map();
// The kind and site a boot reads to find a Local Controller, by text; null: queued results.
let bootedKind: Record<string, unknown> | null = null;

/** Marker for results whose `.count` should be 0 (no-match insert/update). */
const EMPTY = Object.assign([] as unknown[], { __zeroCount: true });

/** Fails the lock of the load management row of a site. */
let lockedRowError: Error | null = null;
/** The locked load management row of a site; null: the queued results answer. */
let lockedRow: Record<string, unknown> | null = null;

function createSqlMock() {
  const sqlFn = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> => {
    // The time limit of a transaction takes none of the queued results.
    if (strings.join('?').includes("set_config('lock_timeout'")) return Promise.resolve([]);
    sqlCalls.push({ strings: [...strings], values });
    // The resend check (TransactionProjector.isResentEvent) answers by text,
    // outside the queued results: no event is a resend unless a test says so.
    if (strings.join('?').includes('AND te.seq_no = ?')) {
      return Promise.resolve(Object.assign([], { count: 0 }));
    }
    // The late Ended check (TransactionProjector.recordLateEnded) answers the
    // same way: no session has ended through another Ended.
    if (strings.join('?').includes("te.event_type = 'ended'")) {
      return Promise.resolve(Object.assign([], { count: 0 }));
    }
    if (bootedKind != null && strings.join('?').includes('SELECT kind, site_id')) {
      return Promise.resolve(Object.assign([bootedKind], { count: 1 }));
    }
    if (lockedRowError != null && strings.join('?').includes('FOR UPDATE OF slm')) {
      return Promise.reject(lockedRowError);
    }
    if (lockedRow != null && strings.join('?').includes('FOR UPDATE OF slm')) {
      return Promise.resolve(Object.assign([lockedRow], { count: 1 }));
    }
    // The stations of load management events (applyStationLimitEvents), outside the
    // queued results too: every station named is at sit_1, on a circuit.
    if (strings.join('?').includes('AS on_circuit')) {
      const named = (values[0] as string[]).map((id) => ({
        id,
        station_id: 'CS-1',
        site_id: 'sit_1',
        on_circuit: true,
      }));
      return Promise.resolve(Object.assign(named, { count: named.length }));
    }
    // One statement stores every sample of a message; the queued results hold one each.
    const samples = storedSamples(strings, values);
    const idx = sqlCallIndex;
    sqlCallIndex += samples?.length ?? 1;
    const error = sqlErrors.get(idx);
    if (error != null) return Promise.reject(error);
    const result = sqlResults[idx] ?? [];
    const isZero = (result as unknown as { __zeroCount?: boolean }).__zeroCount === true;
    if (samples != null && !isZero && sqlCountOverrides.get(idx) !== 0) {
      return Promise.resolve(samples.map((sample) => ({ ...sample })));
    }
    const count =
      sqlCountOverrides.get(idx) ?? (isZero ? 0 : result.length > 0 ? result.length : 1);
    const resultWithCount = Object.assign([...result], { count });
    return Promise.resolve(resultWithCount);
  };
  (sqlFn as unknown as { json: (v: unknown) => unknown }).json = (v) => v;
  (sqlFn as unknown as { unsafe: (text: string) => string }).unsafe = (text) => text;
  // Transactions run on the same mock, so their statements are recorded in order.
  (sqlFn as unknown as { begin: (fn: (tx: unknown) => unknown) => unknown }).begin = (fn) =>
    fn(sqlFn);
  return Object.assign(sqlFn, { options: { max: 20 } }) as unknown;
}

class MockPostgresError extends Error {
  code: string;
  constructor(code: string) {
    super('PostgresError');
    this.code = code;
  }
}

// Jobs the projections add to the worker queues themselves (station screens,
// maintenance re-assert, station-watch alerts), kept as [job name, JSON data]
// rows in add order.
// The inventory report requester has its own tests; here only its triggers.
const inventoryReports = vi.hoisted(() => ({
  request: vi.fn(),
  recordAnswer: vi.fn(),
  recordPart: vi.fn(),
}));
// Decided by the database alone: integration v21 108.
vi.mock('../server/session-lifecycle/reused-transaction.js', () => ({
  REUSED_TRANSACTION_ID_EVENT: 'TransactionIdReused',
  reusedTransaction: () => Promise.resolve(null),
  noteUnrecordedSettlement: () => Promise.resolve(),
}));
vi.mock('../server/inventory-report.js', () => ({
  InventoryReportRequester: class {
    request = inventoryReports.request;
    stop = vi.fn();
  },
  recordInventoryReportAnswer: inventoryReports.recordAnswer,
  recordInventoryReportPart: inventoryReports.recordPart,
}));
// What the controller is asked after its boot has its own tests (local-controller.test.ts).
const mockSyncLocalController = vi.hoisted(() => vi.fn());
vi.mock('../server/local-controller.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/local-controller.js')>()),
  syncLocalControllerAfterBoot: mockSyncLocalController,
}));
const queuedJobs = vi.hoisted(() => [] as Array<[string, string]>);
vi.mock('@evtivity/lib/job-queues', () => ({
  jobQueue: () => ({
    add: (name: string, data: unknown) => {
      queuedJobs.push([name, JSON.stringify(data)]);
      return Promise.resolve();
    },
    addBulk: () => Promise.resolve(),
  }),
}));
function jobsNamed(name: string): Array<[string, string]> {
  return queuedJobs.filter((j) => j[0] === name);
}

vi.mock('postgres', () => {
  const factory = () => createSqlMock();
  factory.PostgresError = MockPostgresError;
  return { default: factory };
});

const mockIsRoamingEnabled = vi.fn().mockResolvedValue(false);

// The payment service (@evtivity/payments): the gate's hold, the settlement on
// Ended, and the NotifySettlement record. The mode classification stays real.
const mockAuthorizeSessionHold = vi.fn();
const mockLinkGuestSessionToCharging = vi.fn();
const mockSettleSessionPayment = vi.fn();
const mockRecordTerminalSettlement = vi.fn();
const mockDispatchFleetCreditNotices = vi.fn().mockResolvedValue(null);
const mockReadFleetCreditLimit = vi.fn().mockResolvedValue(null);
// The shared reservation services (@evtivity/services): the reservation
// projections themselves are covered in event-projections-reservations.test.ts.
const mockCancelHoldsForStationOutage = vi.fn().mockResolvedValue(0);
const mockExpireStationReportedReservation = vi.fn().mockResolvedValue(false);
const mockApplyReservationCancellation = vi.fn().mockResolvedValue({
  cancelled: false,
  statusBefore: null,
  feeChargedCents: 0,
  feeChargeFailed: false,
  feeCurrency: null,
});
const mockNotifyReservationDriver = vi.fn().mockResolvedValue(undefined);
const mockMarkLimitChecksOutOfDate = vi.fn().mockResolvedValue(true);
const mockPushFreeVendOnReady = vi.fn().mockResolvedValue(false);
vi.mock('@evtivity/services/free-vend-push', () => ({
  pushFreeVendOnReady: (...args: unknown[]) => mockPushFreeVendOnReady(...args) as unknown,
}));
vi.mock('@evtivity/services/station-limit-check-marks', () => ({
  markStationLimitChecksOutOfDate: (...args: unknown[]) =>
    mockMarkLimitChecksOutOfDate(...args) as unknown,
}));
vi.mock('@evtivity/services/reservation-expiry', () => ({
  cancelHoldsForStationOutage: (...args: unknown[]) =>
    mockCancelHoldsForStationOutage(...args) as unknown,
  expireStationReportedReservation: (...args: unknown[]) =>
    mockExpireStationReportedReservation(...args) as unknown,
}));
vi.mock('@evtivity/services/reservation-cancel', () => ({
  applyReservationCancellation: (...args: unknown[]) =>
    mockApplyReservationCancellation(...args) as unknown,
}));
vi.mock('@evtivity/services/reservation-notify', () => ({
  notifyReservationDriver: (...args: unknown[]) => mockNotifyReservationDriver(...args) as unknown,
  cancelReasonNoticeFlags: () => ({}),
}));

const mockFleetCreditNoticesClaimed = vi.fn().mockResolvedValue(false);
// No credit left by default: the ceiling stays and the cost loop stops at it.
const mockChargeUnderLimits = vi.fn();
vi.mock('@evtivity/payments', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchFleetCreditLimitNotices: (...args: unknown[]) =>
    mockDispatchFleetCreditNotices(...args) as unknown,
  authorizeSessionHold: (...args: unknown[]) => mockAuthorizeSessionHold(...args) as unknown,
  linkGuestSessionToCharging: (...args: unknown[]) => {
    mockLinkGuestSessionToCharging(...args);
    return Promise.resolve(null);
  },
  settleSessionPayment: (...args: unknown[]) => mockSettleSessionPayment(...args) as unknown,
  recordTerminalSettlement: (...args: unknown[]) =>
    mockRecordTerminalSettlement(...args) as unknown,
}));
const mockPaymentContext = { registry: {}, logger: {} };
// Each payment step names itself on the payment audit rows.
const SETTLE_PAYMENT_CONTEXT = {
  ...mockPaymentContext,
  actor: { actor: 'ocpp', actorLabel: 'session-settlement' },
};
// The settlement options of a first run that can still be retried.
const SETTLE_OPTIONS = { rethrowConnectionErrors: true, resumeAdjustment: false };
vi.mock('../lib/payments.js', () => ({
  paymentRegistry: {},
  paymentContext: () => mockPaymentContext,
  driverPayment: () => Promise.resolve({ kind: 'ready' }),
}));
const mockIsAutoDisableOnCritical = vi.fn().mockResolvedValue(false);
const mockWriteAudit = vi.fn().mockResolvedValue(undefined);
const mockWriteReservationAudit = vi.fn().mockResolvedValue(undefined);
// Plan values that make the boot push send nothing unless a test sets them.
const NO_PUSH_VALUES = {
  heartbeatInterval: 900,
  csmsPingInterval: 120,
  clockAlignedInterval: -1,
  alignedMeasurands: '',
  txEndedMeasurands: '',
  ac: { meterValueInterval: 0, sampledMeasurands: '' },
  dc: { meterValueInterval: 0, sampledMeasurands: '' },
};
function planValues(v: {
  meterValueInterval?: number;
  clockAlignedInterval?: number;
  sampledMeasurands?: string;
  alignedMeasurands?: string;
  txEndedMeasurands?: string;
}): typeof NO_PUSH_VALUES {
  const charging = {
    meterValueInterval: v.meterValueInterval ?? 0,
    sampledMeasurands: v.sampledMeasurands ?? '',
  };
  return {
    ...NO_PUSH_VALUES,
    clockAlignedInterval: v.clockAlignedInterval ?? -1,
    alignedMeasurands: v.alignedMeasurands ?? '',
    txEndedMeasurands: v.txEndedMeasurands ?? '',
    ac: charging,
    dc: charging,
  };
}
const mockGetDataPlanValues = vi.fn().mockResolvedValue(NO_PUSH_VALUES);
// The station's data plan state; the protocol is set per test.
let planProtocol: string | null = null;
const mockReadStationDataPlans = vi.fn((ids: string[]) =>
  Promise.resolve(
    new Map(
      ids.map((id) => [
        id,
        { plan: 'wifi_or_wired', chargingKind: 'ac', ocppProtocol: planProtocol },
      ]),
    ),
  ),
);
const mockIsSiteFreeVend = vi.fn().mockResolvedValue(false);
const mockIsSplitBilling = vi.fn().mockResolvedValue(false);

// The one cost assembly (@evtivity/database session-pricing), mocked per test.
// By default every priced session costs 15.00 (net 15.00, no tax).
function costBreakdown(grossCents: number, taxRate = 0, taxCents = 0) {
  const netCents = grossCents - taxCents;
  return {
    basis: 'net' as const,
    netCents,
    taxCents,
    grossCents,
    taxLines: grossCents === 0 ? [] : [{ taxRate, netCents, taxCents }],
    components: null,
  };
}
const mockPriceSessionAt = vi.fn().mockResolvedValue(costBreakdown(1500));
const mockStoreRunningCost = vi.fn().mockResolvedValue(true);
// session-pricing's own settings readers, so the real module loads without a database.
vi.mock('../../../database/src/lib/idling-setting.js', () => ({
  getIdlingGracePeriodMinutes: vi.fn().mockResolvedValue(0),
}));
vi.mock('../../../database/src/lib/pricing-settings.js', () => ({
  isSplitBillingEnabled: vi.fn().mockResolvedValue(false),
}));

// The firmware campaign helpers write their completion audit through the
// audit module directly.
vi.mock('../../../database/src/lib/audit.js', () => ({
  writeAudit: (...args: unknown[]) => mockWriteAudit(...args) as unknown,
}));

const mockMarkSitePlanStale = vi.hoisted(() => vi.fn());
const mockRecordAllocationReply = vi.hoisted(() => vi.fn());

vi.mock('@evtivity/database', async () => ({
  // The session audit of a CSMS stop or fault (tested in payment-stop.test.ts).
  writeCsmsSessionAudit: vi.fn().mockResolvedValue(undefined),
  // The depot plan writes (tested in database charging-plan-state.test.ts).
  markSitePlanStale: mockMarkSitePlanStale,
  // The allocation log reply write (tested on a real database, integration 190).
  recordAllocationEntryReply: mockRecordAllocationReply,
  // The real firmware update and campaign progress writes, on the mocked client.
  ...(await vi.importActual<Record<string, unknown>>(
    '../../../database/src/lib/firmware-updates.js',
  )),
  ...(await vi.importActual<Record<string, unknown>>(
    '../../../database/src/lib/firmware-campaign-endings.js',
  )),
  // The real load management state writes (a station's reply to its load
  // management limit, a resend after a clear or boot), on the mocked client.
  ...(await vi.importActual<Record<string, unknown>>(
    '../../../database/src/lib/load-management-state.js',
  )),
  // The session end request channel and reasons.
  ...(await vi.importActual<Record<string, unknown>>(
    '../../../database/src/lib/session-end-request.js',
  )),
  // The real status entry point, running on the mocked client.
  ...(await vi.importActual<Record<string, unknown>>(
    '../../../database/src/lib/station-status.js',
  )),
  // The real driver availability rule (station-watch alert).
  ...(await vi.importActual<Record<string, unknown>>('@evtivity/lib/charger-status/sql')),
  // The real station-watch check, running on the mocked client.
  ...(await vi.importActual<Record<string, unknown>>('../../../database/src/lib/station-watch.js')),
  // The real session pricing writes (tariff snapshot, segments, final cost),
  // running on the mocked client. The cost itself comes from mockPriceSessionAt.
  ...(await vi.importActual<Record<string, unknown>>(
    '../../../database/src/lib/session-pricing.js',
  )),
  ...(await import('./helpers/session-measurement-fake.js')).sessionMeasurementFake(),
  // The session meter summary UPDATE (tested on a real database, integration v21 64).
  applySessionMeterSummary: vi.fn().mockResolvedValue(false),
  // The session phase writes (tested in database session-phases.test.ts).
  ...(await vi.importActual<Record<string, unknown>>(
    '../../../database/src/lib/session-phases.js',
  )),
  recordSessionPhases: vi.fn().mockResolvedValue(false),
  recordReportedPhaseCount: vi.fn().mockResolvedValue(false),
  // The real tariff resolver, running on the mocked client.
  ...(await vi.importActual<Record<string, unknown>>(
    '../../../database/src/lib/tariff-resolution.js',
  )),
  // The real raw timestamp readers (reservation rows).
  ...(await vi.importActual<Record<string, unknown>>('../../../database/src/lib/raw-timestamp.js')),
  // The real Postgres error readers (the projection retry classifies errors).
  ...(await vi.importActual<Record<string, unknown>>('../../../database/src/lib/pg-errors.js')),
  ...(await vi.importActual<Record<string, unknown>>(
    '../../../database/src/lib/pg-lock-timeout.js',
  )),
  getCompanyTaxBasis: vi.fn().mockResolvedValue('net'),
  priceSessionAt: (...args: unknown[]) => mockPriceSessionAt(...args) as unknown,
  storeRunningCost: (...args: unknown[]) => mockStoreRunningCost(...args) as unknown,
  client: createSqlMock(),
  isRoamingEnabled: mockIsRoamingEnabled,
  getIdlingGracePeriodMinutes: vi.fn().mockResolvedValue(0),
  isSplitBillingEnabled: mockIsSplitBilling,
  getOfflineCommandTtlHours: vi.fn().mockResolvedValue(24),
  getDataPlanValues: mockGetDataPlanValues,
  readStationDataPlans: mockReadStationDataPlans,
  writeReservationAudit: mockWriteReservationAudit,
  reservationDiffChanged: vi.fn().mockReturnValue(false),
  writeAudit: mockWriteAudit,
  firmwareCampaignAuditLog: { __table: 'firmware_campaign_audit_log' },
  stationAuditLog: { __table: 'station_audit_log' },
  isAutoDisableOnCriticalEnabled: mockIsAutoDisableOnCritical,
  isSiteFreeVendEnabledByStation: mockIsSiteFreeVend,
  getCompanyCurrency: vi.fn().mockResolvedValue('USD'),
  getCompanyPriceDisplay: vi.fn().mockResolvedValue('net'),
  readFleetCreditLimit: (...args: unknown[]) => mockReadFleetCreditLimit(...args) as unknown,
  readUsageLimits: vi.fn().mockResolvedValue(null),
  fleetCreditNoticesClaimed: (...args: unknown[]) =>
    mockFleetCreditNoticesClaimed(...args) as unknown,
  chargeUnderLimits: (...args: unknown[]) => mockChargeUnderLimits(...args) as unknown,
  getFleetCreditReservationCents: vi.fn().mockResolvedValue(50),
}));

const mockDispatchOcpp = vi.fn().mockResolvedValue(undefined);
const mockDispatchDriver = vi.fn().mockResolvedValue(undefined);
const mockDispatchSystem = vi.fn().mockResolvedValue(undefined);

vi.mock('../server/notification-dispatcher.js', () => ({
  dispatchOcppNotification: mockDispatchOcpp,
  dispatchDriverNotification: mockDispatchDriver,
  dispatchSystemNotification: mockDispatchSystem,
  ALL_TEMPLATES_DIRS: ['/mock/templates'],
}));

const mockLoggerWarn = vi.fn();
const mockLoggerError = vi.fn();
const mockLoggerDebug = vi.fn();

const mockDecryptString = vi.fn().mockReturnValue('sk_test_decrypted');

vi.mock('@evtivity/lib', async () => {
  const actual = await vi.importActual<typeof import('@evtivity/lib')>('@evtivity/lib');
  const child = {
    info: vi.fn(),
    warn: mockLoggerWarn,
    error: mockLoggerError,
    debug: mockLoggerDebug,
  };
  return {
    ...actual,
    decryptString: mockDecryptString,
    createLogger: () => ({
      info: vi.fn(),
      warn: mockLoggerWarn,
      error: mockLoggerError,
      debug: mockLoggerDebug,
      child: () => child,
    }),
  };
});

const mockHandleCsrSigned = vi.fn().mockResolvedValue(undefined);
const mockHandleInstallCertificateResult = vi.fn().mockResolvedValue(undefined);

vi.mock('../services/pki/certificate-projections.js', () => ({
  handleCsrSigned: mockHandleCsrSigned,
  handleInstallCertificateResult: mockHandleInstallCertificateResult,
}));

const mockComputeAndSendChargingProfile = vi.fn().mockResolvedValue(undefined);

vi.mock('../services/charging-profile-computer.js', () => ({
  computeAndSendChargingProfile: mockComputeAndSendChargingProfile,
}));

function createMockEventBus() {
  const subscribers = new Map<string, Array<(event: DomainEvent) => Promise<void>>>();
  // Work no projection waits for (a recompute request); `emit` waits for it too.
  const tracked = new Set<Promise<unknown>>();
  return {
    subscribe(eventType: string, handler: (event: DomainEvent) => Promise<void>) {
      const handlers = subscribers.get(eventType) ?? [];
      handlers.push(handler);
      subscribers.set(eventType, handlers);
    },
    async emit(eventType: string, event: DomainEvent) {
      const handlers = subscribers.get(eventType) ?? [];
      for (const handler of handlers) {
        await handler(event);
      }
      while (tracked.size > 0) await Promise.all(tracked);
    },
    track: <T>(work: Promise<T>) => {
      tracked.add(work);
      const end = () => tracked.delete(work);
      work.then(end, end);
      return work;
    },
    publish: vi.fn(),
    subscribers,
  } as unknown as EventBus & {
    emit: (eventType: string, event: DomainEvent) => Promise<void>;
    subscribers: Map<string, Array<(event: DomainEvent) => Promise<void>>>;
  };
}

function setupSqlResults(...results: unknown[][]) {
  sqlResults = results;
  sqlCallIndex = 0;
  sqlCalls.length = 0;
}

function makeDomainEvent(
  eventType: string,
  aggregateId: string,
  payload: Record<string, unknown>,
): DomainEvent {
  return {
    eventType,
    aggregateType: 'ChargingStation',
    aggregateId,
    payload,
    occurredAt: new Date(),
  };
}

/** Find a recorded SQL call whose concatenated template matches a regex. */
function findSql(re: RegExp): { strings: string[]; values: unknown[] } | undefined {
  return sqlCalls.find((c) => re.test(c.strings.join(' ')));
}

describe('Event projections - coverage round 2', () => {
  let eventBus: ReturnType<typeof createMockEventBus>;
  let mockPubSub: PubSubClient;
  // The csms_events refresh notices of one type, parsed.
  const csmsEvents = (eventType: string): Array<Record<string, unknown>> =>
    (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => c[0] === 'csms_events')
      .map((c) => JSON.parse(c[1] as string) as Record<string, unknown>)
      .filter((m) => m['eventType'] === eventType);
  const stationRefresh = (eventType: string) => [
    { eventType, stationId: expect.any(String), siteId: null, sessionId: null },
  ];
  const timerCallbacks: Array<() => void> = [];

  // The first import loads the whole projection module graph, which under coverage on a busy
  // machine took longer than one test's 5 s timeout. Load it once here so setup() reads it
  // from the module cache.
  beforeAll(async () => {
    await import('../server/event-projections.js');
  }, 30_000);

  beforeEach(() => {
    vi.useFakeTimers();
    timerCallbacks.length = 0;
    vi.stubGlobal(
      'setInterval',
      vi.fn((fn: () => void) => {
        timerCallbacks.push(fn);
        return { id: timerCallbacks.length, unref: vi.fn(), ref: vi.fn() };
      }),
    );

    eventBus = createMockEventBus();
    sqlCalls.length = 0;
    sqlResults = [];
    sqlCallIndex = 0;
    sqlErrors = new Map();
    sqlCountOverrides = new Map();
    vi.clearAllMocks();
    queuedJobs.length = 0;
    mockIsRoamingEnabled.mockResolvedValue(false);
    mockIsAutoDisableOnCritical.mockResolvedValue(false);
    mockGetDataPlanValues.mockResolvedValue(NO_PUSH_VALUES);
    planProtocol = null;
    mockIsSiteFreeVend.mockResolvedValue(false);
    mockIsSplitBilling.mockResolvedValue(false);
    mockDecryptString.mockReturnValue('sk_test_decrypted');
    mockAuthorizeSessionHold.mockResolvedValue({
      outcome: 'authorized',
      paymentRecordId: 1,
      paymentId: 'pi_test',
    });
    mockSettleSessionPayment.mockResolvedValue({ mode: 'none' });
    mockRecordTerminalSettlement.mockResolvedValue('recorded');
    process.env['SETTINGS_ENCRYPTION_KEY'] = 'test-encryption-key-32chars!!!!!';

    mockPubSub = {
      publish: vi.fn().mockResolvedValue(undefined),
      subscribe: vi.fn().mockResolvedValue({ unsubscribe: vi.fn() }),
      close: vi.fn().mockResolvedValue(undefined),
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete process.env['SETTINGS_ENCRYPTION_KEY'];
  });

  async function setup() {
    const { registerProjections } = await import('../server/event-projections.js');
    registerProjections(eventBus, mockPubSub);
  }

  async function emit(type: string, aggregateId: string, payload: Record<string, unknown>) {
    await eventBus.emit(type, makeDomainEvent(type, aggregateId, payload));
  }

  // STA = a resolved charging_stations row for resolveStationUuid()
  const STA = [{ id: 'sta_0001' }];

  // ---- Infra: timers + safeSubscribe error handling ----

  describe('registration infrastructure', () => {
    it('registers periodic timers and they run without throwing', async () => {
      await setup();
      // setInterval registers cache sweeps (4 caches), queue cleanup, plus
      // reservation-expiry and offline-queue-cleanup timers.
      expect(timerCallbacks.length).toBeGreaterThan(0);
      // Fire every captured timer callback; none should throw.
      for (const cb of timerCallbacks) {
        expect(() => cb()).not.toThrow();
      }
    });

    it('safeSubscribe logs and swallows handler errors', async () => {
      await setup();
      // BatterySwap resolves the station then inserts; force the insert to throw.
      setupSqlResults(STA);
      sqlErrors.set(1, new Error('insert failed'));
      await emit('ocpp.BatterySwap', 'CS-1', { eventType: 'BatterySwapStarted' });
      expect(mockLoggerError).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 'ocpp.BatterySwap' }),
        'Event projection failed',
      );
    });

    // A foreign key violation as postgres.js reports it.
    const fkViolation = (table: string) =>
      Object.assign(
        new Error(`insert or update on table "${table}" violates foreign key constraint`),
        { code: '23503', constraint_name: `${table}_station_id_fkey` },
      );

    it('logs a message log whose station was deleted meanwhile at debug, not error', async () => {
      await setup();
      // The INSERT ... WHERE EXISTS saw the station, then its FK check waited for
      // the DELETE and failed once it committed. The station lookup finds nothing.
      setupSqlResults([], []);
      sqlErrors.set(0, fkViolation('ocpp_message_logs'));

      await emit('ocpp.MessageLog', 'CS-GONE', {
        stationId: 'CS-GONE',
        stationDbId: 'sta_gone',
        direction: 'inbound',
        messageType: 2,
        messageId: 'm-1',
        action: 'Heartbeat',
        payload: {},
      });

      expect(sqlCalls).toHaveLength(2);
      expect(sqlCalls[1]?.strings.join('?')).toContain(
        'SELECT 1 FROM charging_stations WHERE station_id =',
      );
      expect(sqlCalls[1]?.values).toEqual(['CS-GONE']);
      expect(mockLoggerError).not.toHaveBeenCalledWith(
        expect.anything(),
        'Event projection failed',
      );
      expect(mockLoggerDebug).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: 'ocpp.MessageLog',
          stationId: 'CS-GONE',
          errorCode: '23503',
          constraint: 'ocpp_message_logs_station_id_fkey',
        }),
        'Event projection skipped: the station no longer exists',
      );
    });

    it('forgets the cached id of a deleted station', async () => {
      await setup();
      // BatterySwap resolves (and caches) the station, then its INSERT fails.
      setupSqlResults(STA, [], []);
      sqlErrors.set(1, fkViolation('battery_swap_events'));
      await emit('ocpp.BatterySwap', 'CS-1', { eventType: 'BatterySwapStarted' });
      expect(mockLoggerError).not.toHaveBeenCalled();

      // The next event looks the station up again instead of using the cache.
      sqlErrors = new Map();
      setupSqlResults([]);
      await emit('ocpp.BatterySwap', 'CS-1', { eventType: 'BatterySwapEnded' });
      expect(sqlCalls[0]?.strings.join('?')).toContain(
        'SELECT id FROM charging_stations WHERE station_id =',
      );
      expect(sqlCalls).toHaveLength(1);
    });

    it('still logs a foreign key violation at error when the station exists', async () => {
      await setup();
      setupSqlResults(STA, [], [{ '?column?': 1 }]);
      sqlErrors.set(1, fkViolation('battery_swap_events'));

      await emit('ocpp.BatterySwap', 'CS-1', { eventType: 'BatterySwapStarted' });

      expect(mockLoggerError).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 'ocpp.BatterySwap', errorCode: '23503' }),
        'Event projection failed',
      );
      expect(mockLoggerDebug).not.toHaveBeenCalledWith(
        expect.anything(),
        'Event projection skipped: the station no longer exists',
      );
    });

    it('logs the foreign key violation at error when the station lookup fails', async () => {
      await setup();
      setupSqlResults(STA);
      sqlErrors.set(1, fkViolation('battery_swap_events'));
      sqlErrors.set(2, new Error('lookup failed'));

      await emit('ocpp.BatterySwap', 'CS-1', { eventType: 'BatterySwapStarted' });

      expect(mockLoggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ stationId: 'CS-1' }),
        'Station lookup after a failed projection failed',
      );
      expect(mockLoggerError).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 'ocpp.BatterySwap', errorCode: '23503' }),
        'Event projection failed',
      );
    });

    it('never treats another error as a deleted station', async () => {
      await setup();
      setupSqlResults(STA, [], []);
      sqlErrors.set(1, Object.assign(new Error('not null violation'), { code: '23502' }));

      await emit('ocpp.BatterySwap', 'CS-1', { eventType: 'BatterySwapStarted' });

      // No station lookup ran: only the resolve and the failed INSERT.
      expect(sqlCalls).toHaveLength(2);
      expect(mockLoggerError).toHaveBeenCalledWith(
        expect.objectContaining({ errorCode: '23502' }),
        'Event projection failed',
      );
    });

    it('logs each retry at warn and the given-up projection at error with its station', async () => {
      await setup();
      // Heartbeat with stationDbId: its UPDATE is the first statement of every attempt.
      const timeout = () =>
        Object.assign(new Error('write CONNECT_TIMEOUT localhost:5433'), {
          code: 'CONNECT_TIMEOUT',
        });
      for (const idx of [0, 1, 2]) sqlErrors.set(idx, timeout());

      const done = emit('ocpp.Heartbeat', 'CS-1', { stationDbId: 'sta_0001' });
      await vi.advanceTimersByTimeAsync(10_000);
      await done;

      const retries = mockLoggerWarn.mock.calls.filter(
        (c: unknown[]) => c[1] === 'Event projection lost its database connection; retrying',
      );
      expect(retries).toHaveLength(2);
      expect(retries[0]?.[0]).toMatchObject({
        eventType: 'ocpp.Heartbeat',
        stationId: 'CS-1',
        attempt: 1,
        errorCode: 'CONNECT_TIMEOUT',
      });
      expect(mockLoggerError).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: 'ocpp.Heartbeat',
          stationId: 'CS-1',
          attempts: 3,
          errorCode: 'CONNECT_TIMEOUT',
        }),
        'Event projection failed',
      );
    });

    it('sweeps expired cache + stale queue entries and re-resolves after lazy delete', async () => {
      await setup();
      // Seed the station-id cache and the per-station queue via one event.
      setupSqlResults(STA, []);
      await emit('ocpp.BatterySwap', 'CS-1', { eventType: 'X' });
      sqlCalls.length = 0;

      // Advance past both the 5-minute cache TTL and the 10-minute queue stale
      // threshold so the periodic sweeps actually delete entries.
      vi.advanceTimersByTime(11 * 60 * 1000);
      for (const cb of timerCallbacks) cb();

      // After the cache was swept, the next event must re-resolve the station
      // from the DB (cache miss), proving the entry was evicted.
      setupSqlResults(STA, []);
      await emit('ocpp.BatterySwap', 'CS-1', { eventType: 'Y' });
      expect(findSql(/FROM charging_stations WHERE station_id/)).toBeDefined();
    });
  });

  // ---- Tail handlers: station-not-found early return ----

  describe('unresolvable station early-return branches', () => {
    const handlers: Array<[string, Record<string, unknown>]> = [
      ['ocpp.NotifyEvent', { eventData: [] }],
      ['ocpp.NotifyMonitoringReport', { requestId: 1 }],
      ['ocpp.ReportChargingProfiles', {}],
      ['ocpp.NotifyChargingLimit', { chargingLimit: { chargingLimitSource: 'EMS' } }],
      ['ocpp.ClearedChargingLimit', { chargingLimitSource: 'EMS' }],
      ['ocpp.NotifyReport', { reportData: [] }],
      ['ocpp.NotifyCustomerInformation', { requestId: 1 }],
      ['ocpp.LogStatusNotification', { status: 'Idle' }],
      ['ocpp.DiagnosticsStatus', { status: 'Idle' }],
      ['command.SetChargingProfile', { response: { status: 'Accepted' }, request: {} }],
      ['command.GetChargingProfiles', { response: { status: 'NoProfiles' }, request: {} }],
      ['command.GetVariables', { response: {} }],
      ['command.GetConfiguration', { response: {} }],
      ['command.UpdateFirmware', { request: {} }],
      ['command.GetLog', { request: {} }],
      ['command.GetDiagnostics', { request: {} }],
      ['ocpp.NotifyEVChargingNeeds', { evseId: 1, chargingNeeds: {} }],
      ['ocpp.NotifyEVChargingSchedule', {}],
      ['ocpp.BatterySwap', {}],
      ['ocpp.NotifyPeriodicEventStream', {}],
      ['ocpp.VatNumberValidation', {}],
      ['ocpp.NotifyAllowedEnergyTransfer', {}],
      ['ocpp.NotifyDERAlarm', {}],
      ['ocpp.NotifyDERStartStop', {}],
      ['ocpp.ReportDERControl', {}],
      ['ocpp.SecurityEventNotification', { type: 'X' }],
      ['ocpp.NotifyDisplayMessages', { messageInfo: [] }],
    ];

    for (const [type, payload] of handlers) {
      it(`${type} stops after resolveStationUuid returns null`, async () => {
        await setup();
        setupSqlResults([]); // resolveStationUuid -> no row
        await emit(type, 'CS-UNKNOWN', payload);
        // Only the resolveStationUuid lookup ran, nothing else.
        expect(sqlCalls.length).toBe(1);
        expect(findSql(/FROM charging_stations WHERE station_id/)).toBeDefined();
      });
    }
  });

  // ---- ocpp.BootNotification ----

  describe('ocpp.BootNotification', () => {
    it('refreshes the open pages once the report of a booted Local Controller is stored', async () => {
      await setup();
      setupSqlResults(STA);
      bootedKind = { kind: 'local_controller', site_id: 'sit_0001' };
      const statusEvents = (): unknown[] =>
        (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls
          .filter(([channel]) => channel === 'csms_events')
          .map(([, payload]) => JSON.parse(payload as string) as { eventType: string })
          .filter((event) => event.eventType === 'station.status');
      let stored = (): void => undefined;
      mockSyncLocalController.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          stored = resolve;
        }),
      );
      try {
        await emit('ocpp.BootNotification', 'LC-1', {});
        const before = statusEvents().length;
        stored();
        await vi.waitFor(() => {
          expect(statusEvents()).toHaveLength(before + 1);
        });
        expect(statusEvents().at(-1)).toMatchObject({
          stationId: 'sta_0001',
          siteId: 'sit_0001',
        });
      } finally {
        bootedKind = null;
      }
    });

    it('returns when station unresolvable', async () => {
      await setup();
      setupSqlResults([]);
      await emit('ocpp.BootNotification', 'CS-X', {});
      // Only station lookups, plus the load management resend mark and
      // recompute (their own subscriptions, keyed by the OCPP identity).
      expect(
        sqlCalls
          .filter((c) => !c.strings.join('').includes('site_load_management'))
          .every((c) => c.strings.join('').includes('SELECT')),
      ).toBe(true);
      expect(sqlCalls.some((c) => c.strings.join('').includes('UPDATE site_load_management'))).toBe(
        true,
      );
    });

    it('moves the limit records to unknown before it nulls applied_at of the site', async () => {
      await setup();
      setupSqlResults(STA);
      await emit('ocpp.BootNotification', 'CS-1', {});
      const at = (re: RegExp): number => sqlCalls.findIndex((c) => re.test(c.strings.join(' ')));
      const records = at(/FOR UPDATE OF slm/);
      const stale = at(/SET applied_at = NULL\s+FROM charging_stations/);
      expect(records).toBeGreaterThanOrEqual(0);
      expect(stale).toBeGreaterThan(records);
    });

    it('marks the site for a resend also when the boot could not be recorded', async () => {
      await setup();
      setupSqlResults(STA);
      lockedRowError = Object.assign(new Error('closed'), { code: 'CONNECTION_CLOSED' });
      try {
        await emit('ocpp.BootNotification', 'CS-1', {});
      } finally {
        lockedRowError = null;
      }
      const statements = sqlCalls.map((c) => c.strings.join(' '));
      expect(statements.some((s) => /SET applied_allocations/.test(s))).toBe(false);
      expect(statements.some((s) => /SET applied_at = NULL\s+FROM charging_stations/.test(s))).toBe(
        true,
      );
    });

    it('marks the Charging Limit Check out of date when a boot reports another firmware', async () => {
      planProtocol = 'ocpp2.1';
      await setup();
      setupSqlResults(
        STA,
        [],
        [{ onboarding_status: 'accepted', firmware_version: '0.9' }],
        [],
        [],
        [],
        [],
        [],
        [{ site_id: null }],
        [{ ocpp_protocol: 'ocpp2.1' }],
      );
      await emit('ocpp.BootNotification', 'CS-1', { firmwareVersion: '1.0', model: 'M' });
      expect(mockMarkLimitChecksOutOfDate).toHaveBeenCalledWith(expect.anything(), 'sta_0001');
    });

    it('accepted station: leaves availability alone and pushes 2.1 SetVariables config', async () => {
      mockGetDataPlanValues.mockResolvedValue(
        planValues({
          meterValueInterval: 60,
          clockAlignedInterval: 900,
          sampledMeasurands: 'Energy.Active.Import.Register,Temperature',
          alignedMeasurands: 'Voltage',
          txEndedMeasurands: 'Energy.Active.Import.Register',
        }),
      );
      planProtocol = 'ocpp2.1';
      await setup();
      setupSqlResults(
        STA, // resolveStationUuid
        [], // UPDATE charging_stations started_at
        [{ onboarding_status: 'accepted', firmware_version: '1.0' }], // SELECT onboarding_status
        [], // UPDATE charging_stations (accepted)
        [], // reset the status report timestamps (new ordering epoch)
        [], // UPDATE charging_sessions: mark the active sessions for the boot check
        [], // UPDATE firmware_state (a reboot ends an install)
        [], // SELECT charging_stations FOR UPDATE (availability lock)
        [], // availability recompute (unchanged)
        [{ site_id: null }], // resolveSiteId
        [{ ocpp_protocol: 'ocpp2.1' }], // SELECT protocol (station message refresh)
      );
      await emit('ocpp.BootNotification', 'CS-1', {
        firmwareVersion: '1.0',
        model: 'M',
        vendorName: 'Acme',
      });
      expect(findSql(/SET started_at = now\(\)/)?.values).toContain('sta_0001');
      expect(mockMarkLimitChecksOutOfDate).not.toHaveBeenCalled();
      // A reboot marks the station's active sessions for the boot check.
      expect(findSql(/SET boot_check_at = now\(\) - make_interval/)?.values).toContain('sta_0001');
      // Boot never sets availability directly: it only recomputes it from its
      // inputs, so a disable or fault survives a reboot.
      expect(findSql(/availability = 'available'/)).toBeUndefined();
      expect(findSql(/SET availability = .*IS DISTINCT FROM/s)).toBeDefined();
      // A reboot starts a new status ordering epoch for the station and its connectors.
      const epoch = findSql(/SET status_reported_at = NULL/);
      expect(epoch?.strings.join('')).toContain('SET reported_status_at = NULL');
      // A reboot ends an install, so only an 'installing' state is cleared.
      expect(findSql(/SET firmware_state = NULL.*firmware_state = 'installing'/s)).toBeDefined();
      const cmds = (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c) => c[0] === 'ocpp_commands',
      );
      // TxUpdatedInterval, TxUpdatedMeasurands, TxEndedMeasurands, Aligned Interval, Aligned Measurands
      expect(cmds.length).toBe(5);
      // Temperature filtered out of 2.1 measurands
      const txMeas = cmds.find((c) => (c[1] as string).includes('TxUpdatedMeasurands'));
      expect(txMeas?.[1]).not.toContain('Temperature');
      // station screen refresh queued for 2.1
      const refresh = jobsNamed('station-message-refresh');
      expect(refresh.length).toBe(1);
    });

    it('accepted 2.0.1 station: pushes the 2.x SetVariables config with 2.0.1 measurands', async () => {
      mockGetDataPlanValues.mockResolvedValue(
        planValues({
          meterValueInterval: 60,
          clockAlignedInterval: 900,
          sampledMeasurands: 'Energy.Active.Import.Register,Temperature,Power.Active.Setpoint',
          alignedMeasurands: 'Voltage',
          txEndedMeasurands: 'Energy.Active.Import.Register',
        }),
      );
      planProtocol = 'ocpp2.0.1';
      await setup();
      setupSqlResults(
        STA,
        [{ onboarding_status: 'accepted' }],
        [],
        [],
        [],
        [],
        [],
        [{ site_id: null }],
        [{ ocpp_protocol: 'ocpp2.0.1' }], // SELECT protocol (station message refresh)
      );
      await emit('ocpp.BootNotification', 'CS-1', {
        firmwareVersion: '1.0',
        model: 'M',
        vendorName: 'Acme',
      });
      const cmds = (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls
        .filter((c) => c[0] === 'ocpp_commands')
        .map((c) => JSON.parse(c[1] as string) as Record<string, unknown>);
      expect(cmds).toHaveLength(5);
      expect(cmds.every((c) => c['action'] === 'SetVariables')).toBe(true);
      expect(cmds.every((c) => c['version'] === 'ocpp2.0.1')).toBe(true);
      // Temperature is 1.6 only and Power.Active.Setpoint 2.1 only.
      const txMeas = cmds.find((c) => JSON.stringify(c).includes('TxUpdatedMeasurands'));
      expect(JSON.stringify(txMeas)).toContain('"attributeValue":"Energy.Active.Import.Register"');
    });

    it('accepted 2.0.1 station: sends no measurand list the 2.0.1 filter emptied', async () => {
      // Both 2.1 only (or 1.6 only): nothing a 2.0.1 station can take.
      mockGetDataPlanValues.mockResolvedValue(
        planValues({
          meterValueInterval: 60,
          clockAlignedInterval: 900,
          sampledMeasurands: 'Power.Active.Setpoint,Temperature',
          alignedMeasurands: 'Voltage',
          txEndedMeasurands: 'Energy.Active.Import.Register',
        }),
      );
      planProtocol = 'ocpp2.0.1';
      await setup();
      setupSqlResults(
        STA,
        [{ onboarding_status: 'accepted' }],
        [],
        [],
        [],
        [],
        [],
        [{ site_id: null }],
        [{ ocpp_protocol: 'ocpp2.0.1' }],
      );
      await emit('ocpp.BootNotification', 'CS-1', {
        firmwareVersion: '1.0',
        model: 'M',
        vendorName: 'Acme',
      });
      const cmds = (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls
        .filter((c) => c[0] === 'ocpp_commands')
        .map((c) => JSON.stringify(JSON.parse(c[1] as string)));
      expect(cmds).toHaveLength(4);
      expect(cmds.some((c) => c.includes('TxUpdatedMeasurands'))).toBe(false);
      expect(cmds.some((c) => c.includes('TxEndedMeasurands'))).toBe(true);
    });

    it('pending station: updates hardware only, no availability change', async () => {
      planProtocol = 'ocpp1.6';
      await setup();
      setupSqlResults(
        STA,
        [{ onboarding_status: 'pending' }],
        [], // UPDATE (pending branch)
        [{ site_id: null }], // resolveSiteId
        [{ ocpp_protocol: 'ocpp1.6' }], // station message refresh check (1.6 -> no publish)
      );
      await emit('ocpp.BootNotification', 'CS-1', { model: 'M' });
      // The pending UPDATE does not include availability assignment
      const upd = findSql(/UPDATE charging_stations/);
      expect(upd?.strings.join(' ')).not.toContain("availability = 'available'");
    });

    it('Cellular DC 2.1 station: sends the plan DC values and idle interval 0', async () => {
      const { DATA_PLAN_DEFAULTS } = await import('@evtivity/lib');
      mockGetDataPlanValues.mockResolvedValue(DATA_PLAN_DEFAULTS.cellular);
      mockReadStationDataPlans.mockImplementationOnce((ids: string[]) =>
        Promise.resolve(
          new Map(
            ids.map((id) => [
              id,
              { plan: 'cellular', chargingKind: 'dc', ocppProtocol: 'ocpp2.1' },
            ]),
          ),
        ),
      );
      await setup();
      setupSqlResults(
        STA,
        [{ onboarding_status: 'accepted' }],
        [],
        [],
        [],
        [],
        [],
        [{ site_id: null }],
        [{ ocpp_protocol: 'ocpp2.1' }], // station message refresh
      );
      await emit('ocpp.BootNotification', 'CS-1', {});
      expect(mockGetDataPlanValues).toHaveBeenCalledWith('cellular');
      const cmds = (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls
        .filter((c) => c[0] === 'ocpp_commands')
        .map((c) => JSON.stringify(JSON.parse(c[1] as string)));
      expect(cmds.some((c) => c.includes('"TxUpdatedInterval"') && c.includes('"60"'))).toBe(true);
      expect(cmds.some((c) => c.includes('"TxUpdatedMeasurands"') && c.includes('SoC'))).toBe(true);
      expect(
        cmds.some((c) => c.includes('"AlignedDataCtrlr"') && c.includes('"attributeValue":"0"')),
      ).toBe(true);
      expect(cmds.some((c) => c.includes('"Measurands"') && c.includes('AlignedDataCtrlr'))).toBe(
        false,
      );
      expect(cmds.some((c) => c.includes('HeartbeatInterval'))).toBe(false);
    });

    it('1.6 station: pushes ChangeConfiguration commands', async () => {
      mockGetDataPlanValues.mockResolvedValue(
        planValues({
          meterValueInterval: 30,
          clockAlignedInterval: 600,
          sampledMeasurands: 'Energy.Active.Import.Register',
          alignedMeasurands: 'Voltage',
          txEndedMeasurands: 'Energy.Active.Import.Register',
        }),
      );
      planProtocol = 'ocpp1.6';
      await setup();
      setupSqlResults(
        STA,
        [{ onboarding_status: 'accepted' }],
        [],
        [], // reset the status report timestamps (new ordering epoch)
        [], // UPDATE firmware_state (a reboot ends an install)
        [], // SELECT charging_stations FOR UPDATE (availability lock)
        [], // availability recompute
        [{ site_id: null }],
        [{ ocpp_protocol: 'ocpp1.6' }], // station message check
      );
      await emit('ocpp.BootNotification', 'CS-1', {});
      const cmds = (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c) => c[0] === 'ocpp_commands',
      );
      expect(cmds.length).toBe(5);
      expect(cmds.every((c) => (c[1] as string).includes('ChangeConfiguration'))).toBe(true);
    });

    it('config-push errors are swallowed (fail-open warn)', async () => {
      mockGetDataPlanValues.mockRejectedValueOnce(new Error('settings down'));
      await setup();
      setupSqlResults(
        STA,
        [{ onboarding_status: 'accepted' }],
        [],
        [], // reset the status report timestamps (new ordering epoch)
        [], // UPDATE firmware_state (a reboot ends an install)
        [], // SELECT charging_stations FOR UPDATE (availability lock)
        [], // availability recompute
        [{ site_id: null }],
        [{ ocpp_protocol: 'ocpp2.1' }], // station message refresh check
      );
      await emit('ocpp.BootNotification', 'CS-1', {});
      expect(mockLoggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ stationId: 'CS-1' }),
        'Failed to push OCPP configuration on boot',
      );
    });
  });

  // ---- ocpp.NotifyMonitoringReport ----

  describe('ocpp.NotifyMonitoringReport', () => {
    it('inserts a monitoring_reports row with monitor JSONB', async () => {
      await setup();
      setupSqlResults(STA, []);
      await emit('ocpp.NotifyMonitoringReport', 'CS-1', {
        requestId: 42,
        seqNo: 3,
        generatedAt: '2026-01-01T00:00:00Z',
        tbc: true,
        monitor: [{ id: 1 }],
      });
      const ins = findSql(/INSERT INTO monitoring_reports/);
      expect(ins).toBeDefined();
      expect(ins?.values).toEqual(['sta_0001', 42, 3, '2026-01-01T00:00:00Z', true, [{ id: 1 }]]);
    });

    it('passes null monitor when monitor is absent', async () => {
      await setup();
      setupSqlResults(STA, []);
      await emit('ocpp.NotifyMonitoringReport', 'CS-1', { requestId: 7, generatedAt: 't' });
      const ins = findSql(/INSERT INTO monitoring_reports/);
      expect(ins?.values).toEqual(['sta_0001', 7, 0, 't', false, null]);
    });
  });

  // ---- ocpp.ReportChargingProfiles ----

  describe('ocpp.ReportChargingProfiles', () => {
    it('deletes prior request rows and inserts station_reported profile', async () => {
      await setup();
      setupSqlResults(STA, [], []);
      await emit('ocpp.ReportChargingProfiles', 'CS-1', {
        evseId: 2,
        requestId: 9,
        chargingLimitSource: 'EMS',
        tbc: false,
        chargingProfile: [{ id: 5 }],
      });
      expect(findSql(/DELETE FROM charging_profiles/)).toBeDefined();
      const ins = findSql(/INSERT INTO charging_profiles .* 'station_reported'/s);
      expect(ins).toBeDefined();
      expect(ins?.values).toContain(2);
      expect(ins?.values).toContain(9);
      expect(ins?.values).toContain('EMS');
    });

    it('keeps the created time of profiles the station still holds', async () => {
      await setup();
      setupSqlResults(
        STA,
        [
          { created_at: '2026-12-02 00:00:00+00', same: false },
          { created_at: '2026-12-01 00:00:00+00', same: true },
        ],
        [],
      );
      await emit('ocpp.ReportChargingProfiles', 'CS-1', {
        evseId: 0,
        requestId: 9,
        chargingLimitSource: 'CSO',
        tbc: false,
        chargingProfile: [{ id: 4242 }],
      });
      const ins = findSql(/INSERT INTO charging_profiles .* 'station_reported'/s);
      expect(ins?.values).toContain('2026-12-01 00:00:00+00');
      expect(ins?.values).not.toContain('2026-12-02 00:00:00+00');
    });
  });

  // ---- ocpp.NotifyChargingLimit / ocpp.ClearedChargingLimit (K27) ----

  describe('ocpp.NotifyChargingLimit', () => {
    it('stores a local generation limit as a LocalGeneration entry, replacing the older one', async () => {
      await setup();
      setupSqlResults(STA, [], [], [{ site_id: 'sit_1' }]);
      const schedule = {
        id: 1,
        chargingRateUnit: 'W',
        chargingSchedulePeriod: [{ startPeriod: 0, limit: 2000 }],
      };
      await emit('ocpp.NotifyChargingLimit', 'CS-1', {
        evseId: 1,
        chargingLimit: { chargingLimitSource: 'EMS', isLocalGeneration: true },
        chargingSchedule: [schedule],
      });
      const del = findSql(/DELETE FROM charging_profiles.*notifiedChargingLimit/s);
      expect(del?.values).toContain('EMS');
      expect(del?.values).toContain(1);
      const ins = findSql(/INSERT INTO charging_profiles .* 'station_reported'/s);
      expect(ins?.values).toContain('EMS');
      const stored = JSON.stringify(ins?.values);
      expect(stored).toContain('"chargingProfilePurpose":"LocalGeneration"');
      expect(stored).toContain('"isLocalGeneration":true');
      expect(stored).toContain('"limit":2000');
    });

    it('stores a limit without isLocalGeneration as an external constraint', async () => {
      await setup();
      setupSqlResults(STA, [], [], [{ site_id: 'sit_1' }]);
      await emit('ocpp.NotifyChargingLimit', 'CS-1', {
        chargingLimit: { chargingLimitSource: 'SO', isGridCritical: true },
      });
      const stored = JSON.stringify(findSql(/INSERT INTO charging_profiles/)?.values);
      expect(stored).toContain('"chargingProfilePurpose":"ChargingStationExternalConstraints"');
      expect(stored).toContain('"isLocalGeneration":false');
      expect(stored).toContain('"isGridCritical":true');
    });

    it('stores nothing without a limit source', async () => {
      await setup();
      setupSqlResults(STA);
      await emit('ocpp.NotifyChargingLimit', 'CS-1', { chargingLimit: {} });
      expect(findSql(/INSERT INTO charging_profiles/)).toBeUndefined();
    });
  });

  describe('ocpp.ClearedChargingLimit', () => {
    it('removes the notified limits of the source', async () => {
      await setup();
      setupSqlResults(STA, [], [{ site_id: 'sit_1' }]);
      await emit('ocpp.ClearedChargingLimit', 'CS-1', { chargingLimitSource: 'EMS', evseId: 2 });
      const del = findSql(/DELETE FROM charging_profiles.*notifiedChargingLimit/s);
      expect(del?.values).toContain('EMS');
      expect(del?.values).toContain(2);
    });
  });

  // ---- command.ClearChargingProfile ----

  describe('command.ClearChargingProfile', () => {
    it('removes the matching stored profiles of the station and notifies', async () => {
      await setup();
      setupSqlResults(STA, [], [{ site_id: 'sit_1' }]);
      await emit('command.ClearChargingProfile', 'CS-1', {
        request: {
          chargingProfileCriteria: { chargingProfilePurpose: 'TxDefaultProfile', evseId: 2 },
        },
        response: { status: 'Accepted' },
      });
      const del = findSql(/DELETE FROM charging_profiles/);
      expect(del?.strings.join(' ')).toContain('jsonb_path_exists');
      expect(del?.values).toContain(2);
      expect(mockPubSub.publish).toHaveBeenCalledWith(
        'csms_events',
        expect.stringContaining('station.chargingProfiles'),
      );
    });

    it('changes nothing when the station did not accept', async () => {
      await setup();
      setupSqlResults(STA);
      await emit('command.ClearChargingProfile', 'CS-1', {
        request: { chargingProfileId: 1 },
        response: { status: 'Unknown' },
      });
      expect(findSql(/DELETE FROM charging_profiles/)).toBeUndefined();
    });
  });

  it('gives a kept profile its first time after a clear removed the row it shared', async () => {
    await setup();
    const kept = { id: 4242, chargingProfilePurpose: 'ChargingStationExternalConstraints' };
    const row = {
      source: 'station_reported',
      evse_id: 0,
      profile_data: [{ id: 5 }, kept],
      created_at: '2026-12-01 00:00:00+00',
    };
    setupSqlResults(STA, [row, { ...row, source: 'csms_set', created_at: 'x' }], []);
    await emit('command.ClearChargingProfile', 'CS-1', {
      request: { chargingProfileCriteria: { chargingProfilePurpose: 'ChargingStationMaxProfile' } },
      response: { status: 'Accepted' },
    });
    setupSqlResults([], []);
    await emit('command.GetChargingProfiles', 'CS-1', {
      request: { requestId: 9, chargingProfile: {} },
      response: { status: 'Accepted' },
    });
    setupSqlResults([], [], []);
    await emit('ocpp.ReportChargingProfiles', 'CS-1', {
      evseId: 0,
      requestId: 9,
      chargingLimitSource: 'CSO',
      tbc: false,
      chargingProfile: [kept],
    });
    // The rows the times are looked up in: only what the station had reported.
    const looked = findSql(/jsonb_to_recordset/);
    expect(JSON.stringify(looked?.values)).toContain('2026-12-01 00:00:00+00');
    expect(JSON.stringify(looked?.values)).not.toContain('csms_set');
  });

  // ---- command.GetChargingProfiles ----

  describe('command.GetChargingProfiles', () => {
    it('drops every stored station profile when the station has none', async () => {
      await setup();
      setupSqlResults(STA, []);
      await emit('command.GetChargingProfiles', 'CS-1', {
        request: { requestId: 3, chargingProfile: {} },
        response: { status: 'NoProfiles' },
      });
      const del = findSql(/DELETE FROM charging_profiles/);
      expect(del?.strings.join(' ')).toContain("source = 'station_reported'");
      expect(del?.strings.join(' ')).not.toContain('request_id');
    });

    it('drops rows of earlier requests when the station accepted', async () => {
      await setup();
      setupSqlResults(STA, []);
      await emit('command.GetChargingProfiles', 'CS-1', {
        request: { requestId: 4, evseId: 1, chargingProfile: {} },
        response: { status: 'Accepted' },
      });
      const del = findSql(/DELETE FROM charging_profiles/);
      expect(del?.strings.join(' ')).toContain('request_id IS DISTINCT FROM');
      expect(del?.values).toContain(4);
      expect(del?.values).toContain(1);
    });

    it('keeps the stored rows when the request filtered by profile criteria', async () => {
      await setup();
      setupSqlResults(STA);
      await emit('command.GetChargingProfiles', 'CS-1', {
        request: { requestId: 5, chargingProfile: { chargingProfilePurpose: 'TxProfile' } },
        response: { status: 'NoProfiles' },
      });
      expect(findSql(/DELETE FROM charging_profiles/)).toBeUndefined();
    });
  });

  // ---- ocpp.NotifyReport ----

  describe('inventory report triggers', () => {
    it('records every NotifyReport part, also a last part without data', async () => {
      await setup();
      setupSqlResults(STA);
      await emit('ocpp.NotifyReport', 'CS-1', { requestId: 7, seqNo: 2, tbc: false });
      expect(inventoryReports.recordPart).toHaveBeenCalledWith(
        expect.anything(),
        'sta_0001',
        7,
        false,
      );
    });

    it('records a GetBaseReport answer', async () => {
      await setup();
      setupSqlResults(STA);
      const request = { requestId: 3, reportBase: 'FullInventory' };
      await emit('command.GetBaseReport', 'CS-1', {
        request,
        response: { status: 'NotSupported' },
      });
      expect(inventoryReports.recordAnswer).toHaveBeenCalledWith(
        expect.anything(),
        'sta_0001',
        request,
        { status: 'NotSupported' },
      );
    });

    it('asks again after a boot, not after a reconnect without one', async () => {
      await setup();
      setupSqlResults(STA);
      await emit('station.Ready', 'CS-1', { stationDbId: 'sta_0001', afterBoot: false });
      expect(inventoryReports.request).not.toHaveBeenCalled();
      setupSqlResults(STA);
      await emit('station.Ready', 'CS-1', { stationDbId: 'sta_0001', afterBoot: true });
      expect(inventoryReports.request).toHaveBeenCalledWith('sta_0001', 'boot');
    });
  });

  describe('Free Vend template of a connecting station', () => {
    const connectedAt = '2026-12-27T12:00:00.000Z';
    beforeEach(() => {
      mockPushFreeVendOnReady.mockClear();
    });

    it('is handed over once per connection without a boot, and once per accepted boot', async () => {
      await setup();
      const at = new Date(connectedAt);
      setupSqlResults(STA);
      await emit('station.Ready', 'CS-1', {
        stationDbId: 'sta_0001',
        afterBoot: false,
        connectedAt,
      });
      expect(mockPushFreeVendOnReady.mock.calls).toEqual([
        ['sta_0001', { connectedAt: at, bootAt: null }, mockPubSub],
      ]);
      mockPushFreeVendOnReady.mockClear();
      setupSqlResults(STA);
      await emit('station.Ready', 'CS-1', {
        stationDbId: 'sta_0001',
        afterBoot: true,
        connectedAt,
      });
      expect(mockPushFreeVendOnReady).not.toHaveBeenCalled();
      setupSqlResults(STA);
      await emit('station.BootAccepted', 'CS-1', { stationDbId: 'sta_0001', connectedAt });
      expect(mockPushFreeVendOnReady.mock.calls).toEqual([
        ['sta_0001', { connectedAt: at, bootAt: expect.any(Date) }, mockPubSub],
      ]);
    });

    it('drains the queue at the accepted boot, for what the station refused before it', async () => {
      await setup();
      setupSqlResults(STA);
      await emit('station.BootAccepted', 'CS-1', { stationDbId: 'sta_0001', connectedAt });
      expect(sqlCalls.some((c) => c.strings.join('?').includes("SET status = 'sent'"))).toBe(true);
    });

    it('never holds or fails the projection', async () => {
      await setup();
      mockPushFreeVendOnReady.mockRejectedValueOnce(new Error('db down'));
      setupSqlResults(STA);
      await expect(
        emit('station.Ready', 'CS-1', { stationDbId: 'sta_0001', afterBoot: false, connectedAt }),
      ).resolves.not.toThrow();
    });
  });

  describe('ocpp.NotifyReport', () => {
    it('returns early when reportData is empty', async () => {
      await setup();
      setupSqlResults(STA);
      await emit('ocpp.NotifyReport', 'CS-1', { reportData: [] });
      // resolveStationUuid, then resolveSiteId for the Configurations tab refresh.
      expect(sqlCalls.length).toBe(2);
      expect(csmsEvents('station.configurations')).toEqual(
        stationRefresh('station.configurations'),
      );
    });

    it('keeps a failed site lookup of the refresh notice inside the notice', async () => {
      await setup();
      setupSqlResults(STA);
      sqlErrors.set(1, new Error('lookup failed'));
      await emit('ocpp.NotifyReport', 'CS-1', { reportData: [] });
      expect(csmsEvents('station.configurations')).toEqual([]);
      expect(mockLoggerError).not.toHaveBeenCalled();
    });

    it('logs the projection error, not the notice lookup error, when both fail', async () => {
      await setup();
      setupSqlResults(STA);
      sqlErrors.set(1, new Error('insert failed'));
      sqlErrors.set(2, new Error('lookup failed'));
      await emit('command.UpdateFirmware', 'CS-1', {
        request: { requestId: 5, firmware: { location: 'https://fw' } },
      });
      expect(mockLoggerError).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 'command.UpdateFirmware', error: 'insert failed' }),
        'Event projection failed',
      );
    });

    it('refreshes the Configurations tab only on the last part of a report', async () => {
      await setup();
      setupSqlResults(STA);
      await emit('ocpp.NotifyReport', 'CS-1', { reportData: [], tbc: true });
      expect(csmsEvents('station.configurations')).toEqual([]);
    });

    it('skips entries missing component / variable / variableAttribute', async () => {
      await setup();
      setupSqlResults(STA);
      await emit('ocpp.NotifyReport', 'CS-1', {
        reportData: [
          { variable: { name: 'X' } }, // no component
          { component: { name: 'C' } }, // no variable
          { component: { name: 'C' }, variable: { name: 'V' } }, // no variableAttribute
        ],
      });
      // resolveStationUuid and the refresh's resolveSiteId; no inserts
      expect(sqlCalls.length).toBe(2);
    });

    it('upserts a station_configuration and auto-fills connector type', async () => {
      await setup();
      setupSqlResults(STA, [], []);
      await emit('ocpp.NotifyReport', 'CS-1', {
        reportData: [
          {
            component: { name: 'Connector', evse: { id: 1, connectorId: 1 } },
            variable: { name: 'ConnectorType' },
            variableAttribute: [{ type: 'Actual', value: 'cCCS2' }],
          },
        ],
      });
      expect(findSql(/INSERT INTO station_configurations/)).toBeDefined();
      const upd = findSql(/UPDATE connectors\s+SET connector_type/);
      expect(upd).toBeDefined();
      expect(upd?.values).toContain('CCS2');
    });

    it('keeps a reported cGBT-DC connector DC (its tariff is the DC one)', async () => {
      await setup();
      setupSqlResults(STA, [], []);
      await emit('ocpp.NotifyReport', 'CS-1', {
        reportData: [
          {
            component: { name: 'Connector', evse: { id: 1, connectorId: 1 } },
            variable: { name: 'ConnectorType' },
            variableAttribute: [{ type: 'Actual', value: 'cGBT-DC' }],
          },
        ],
      });
      const upd = findSql(/UPDATE connectors\s+SET connector_type/);
      expect(upd?.values).toContain('cGBT-DC');
      expect(isDcConnector({ connectorType: 'cGBT-DC', maxPowerKw: null })).toBe(true);
    });

    it('stores non-primitive attribute value as null', async () => {
      await setup();
      setupSqlResults(STA, []);
      await emit('ocpp.NotifyReport', 'CS-1', {
        reportData: [
          {
            component: { name: 'Foo' },
            variable: { name: 'Bar' },
            variableAttribute: [{ value: { nested: true } }],
          },
        ],
      });
      const ins = findSql(/INSERT INTO station_configurations/);
      expect(ins?.values).toContain(null);
    });

    it('keeps variable instances apart (ItemsPerMessage[GetReport] vs [GetVariables])', async () => {
      await setup();
      setupSqlResults(STA, [], []);
      await emit('ocpp.NotifyReport', 'CS-1', {
        reportData: [
          {
            component: { name: 'DeviceDataCtrlr' },
            variable: { name: 'ItemsPerMessage', instance: 'GetReport' },
            variableAttribute: [{ type: 'Actual', value: '10' }],
          },
          {
            component: { name: 'DeviceDataCtrlr' },
            variable: { name: 'ItemsPerMessage', instance: 'GetVariables' },
            variableAttribute: [{ type: 'Actual', value: '4' }],
          },
        ],
      });
      const inserts = sqlCalls.filter((c) =>
        /INSERT INTO station_configurations/.test(c.strings.join(' ')),
      );
      expect(inserts).toHaveLength(2);
      for (const ins of inserts) {
        const text = ins.strings.join(' ');
        expect(text).toContain("(COALESCE(instance, ''))");
        expect(text).toContain("(COALESCE(variable_instance, ''))");
      }
      expect(inserts[0]?.values).toEqual(expect.arrayContaining(['GetReport', '10']));
      expect(inserts[1]?.values).toEqual(expect.arrayContaining(['GetVariables', '4']));
    });
  });

  // ---- ocpp.NotifyCustomerInformation ----

  describe('ocpp.NotifyCustomerInformation', () => {
    it('inserts a customer_information_reports row', async () => {
      await setup();
      setupSqlResults(STA, []);
      await emit('ocpp.NotifyCustomerInformation', 'CS-1', {
        requestId: 3,
        seqNo: 1,
        generatedAt: 'when',
        tbc: true,
        data: 'blob',
      });
      const ins = findSql(/INSERT INTO customer_information_reports/);
      expect(ins?.values).toEqual(['sta_0001', 3, 1, 'when', true, 'blob']);
    });
  });

  // ---- ocpp.LogStatusNotification ----

  describe('ocpp.LogStatusNotification', () => {
    it('updates an existing log_uploads row when requestId matches', async () => {
      await setup();
      setupSqlResults(STA, [{}]); // UPDATE count=1
      await emit('ocpp.LogStatusNotification', 'CS-1', {
        status: 'Uploading',
        requestId: 11,
        statusInfo: { reasonCode: 'x' },
      });
      expect(findSql(/UPDATE log_uploads/)).toBeDefined();
      expect(findSql(/INSERT INTO log_uploads/)).toBeUndefined();
    });

    it('inserts when requestId present but no row updated', async () => {
      await setup();
      setupSqlResults(STA, EMPTY); // UPDATE count=0
      await emit('ocpp.LogStatusNotification', 'CS-1', { status: 'Uploaded', requestId: 12 });
      expect(findSql(/INSERT INTO log_uploads/)).toBeDefined();
    });

    it('inserts a fresh row when requestId is absent', async () => {
      await setup();
      setupSqlResults(STA, []);
      await emit('ocpp.LogStatusNotification', 'CS-1', { status: 'BadMessage' });
      const ins = findSql(/INSERT INTO log_uploads/);
      expect(ins).toBeDefined();
      expect(ins?.values).toContain('BadMessage');
    });
  });

  // ---- ocpp.DiagnosticsStatus (1.6) ----

  describe('ocpp.DiagnosticsStatus', () => {
    it('updates the most recent log_uploads row', async () => {
      await setup();
      setupSqlResults(STA, [{}]); // UPDATE count=1
      await emit('ocpp.DiagnosticsStatus', 'CS-1', { status: 'Uploaded' });
      expect(findSql(/UPDATE log_uploads/)).toBeDefined();
      expect(findSql(/INSERT INTO log_uploads/)).toBeUndefined();
    });

    it('inserts a DiagnosticsLog row when no prior upload exists, mapping unknown status', async () => {
      await setup();
      setupSqlResults(STA, EMPTY);
      await emit('ocpp.DiagnosticsStatus', 'CS-1', { status: 'WeirdStatus' });
      const ins = findSql(/INSERT INTO log_uploads/);
      expect(ins).toBeDefined();
      expect(ins?.values).toContain('WeirdStatus');
    });
  });

  // ---- command.SetChargingProfile ----

  describe('command.SetChargingProfile', () => {
    const planRequest = {
      evseId: 1,
      chargingProfile: {
        id: 1_500_000_000,
        stackLevel: 1,
        chargingProfilePurpose: 'TxProfile',
        chargingProfileKind: 'Absolute',
        transactionId: 'tx-1',
      },
    };

    it('replans no depot for a refused TxProfile: the depot plan sends none', async () => {
      await setup();
      setupSqlResults(STA);
      await emit('command.SetChargingProfile', 'CS-1', {
        response: { status: 'Rejected' },
        request: planRequest,
      });
      expect(mockMarkSitePlanStale).not.toHaveBeenCalledWith(
        expect.anything(),
        'profile_rejected',
        expect.anything(),
        expect.anything(),
      );
    });

    it('does nothing when station did not Accept', async () => {
      await setup();
      setupSqlResults(STA);
      await emit('command.SetChargingProfile', 'CS-1', {
        response: { status: 'Rejected' },
        request: {},
      });
      expect(sqlCalls.length).toBe(1);
    });

    it('deletes prior csms_set profile by id and inserts new', async () => {
      await setup();
      setupSqlResults(STA, [], []);
      await emit('command.SetChargingProfile', 'CS-1', {
        response: { status: 'Accepted' },
        request: { evseId: 1, csChargingProfiles: { id: 77 } },
      });
      const del = findSql(/DELETE FROM charging_profiles/);
      expect(del).toBeDefined();
      expect(del?.values).toContain(77);
      expect(findSql(/INSERT INTO charging_profiles .* 'csms_set'/s)).toBeDefined();
    });

    it('reads the id and connector of a native 1.6 request', async () => {
      await setup();
      setupSqlResults(STA, [], []);
      await emit('command.SetChargingProfile', 'CS-1', {
        response: { status: 'Accepted' },
        request: { connectorId: 2, csChargingProfiles: { chargingProfileId: 9, stackLevel: 0 } },
      });
      const del = findSql(/DELETE FROM charging_profiles/);
      expect(del?.values).toContain(9);
      const ins = findSql(/INSERT INTO charging_profiles .* 'csms_set'/s);
      expect(ins?.values).toContain(2);
    });

    it('inserts without delete when profile id is absent', async () => {
      await setup();
      setupSqlResults(STA, []);
      await emit('command.SetChargingProfile', 'CS-1', {
        response: { status: 'Accepted' },
        request: { chargingProfile: {} },
      });
      expect(findSql(/DELETE FROM charging_profiles/)).toBeUndefined();
      expect(findSql(/INSERT INTO charging_profiles/)).toBeDefined();
    });

    const loadManagementRequest = (unit: string) => ({
      evseId: 0,
      chargingProfile: {
        id: 1_000_000_000,
        stackLevel: 1,
        chargingProfilePurpose: 'ChargingStationMaxProfile',
        chargingProfileKind: 'Absolute',
        chargingSchedule: [
          { id: 1, chargingRateUnit: unit, chargingSchedulePeriod: [{ startPeriod: 0, limit: 7 }] },
        ],
      },
    });

    it('records a rejected load management limit (the station becomes a fixed load)', async () => {
      await setup();
      setupSqlResults(
        STA,
        [{ site_id: 'sit_1' }], // the site's queue
        [
          {
            site_id: 'sit_1',
            applied_allocations: [
              {
                stationDbId: 'sta_0001',
                allocatedKw: 7,
                limit: { state: 'awaiting', commandId: 'cmd-1', sentKw: 7, mightKw: 9 },
              },
            ],
            station_id: 'CS-1',
            on_circuit: true,
          },
        ],
        [],
      );
      await emit('command.SetChargingProfile', 'CS-1', {
        response: { status: 'Rejected' },
        request: loadManagementRequest('W'),
        commandId: 'cmd-1',
      });
      expect(findSql(/FOR UPDATE OF slm/)?.values).toContainEqual(['sit_1']);
      // A refusal waits for its backoff: it nulls no applied_at and asks for no recompute.
      const upd = findSql(/UPDATE site_load_management/);
      expect(upd?.strings.join('')).not.toContain('applied_at');
      expect(upd?.values[0]).toEqual([
        {
          stationDbId: 'sta_0001',
          allocatedKw: 7,
          rejectedUnits: ['W'],
          limit: {
            state: 'refused',
            commandId: 'cmd-1',
            sentKw: 7,
            mightKw: null,
            refusals: 1,
            retryAfterMs: expect.any(Number),
          },
        },
      ]);
      expect(findSql(/INSERT INTO charging_profiles/)).toBeUndefined();
    });

    it('records an error reply to the load management limit like a rejection', async () => {
      await setup();
      setupSqlResults(
        STA,
        [{ site_id: 'sit_1' }], // the site's queue
        [
          {
            site_id: 'sit_1',
            applied_allocations: [
              {
                stationDbId: 'sta_0001',
                allocatedKw: 7,
                limit: { state: 'awaiting', commandId: 'cmd-1', sentKw: 7, mightKw: 9 },
              },
            ],
            station_id: 'CS-1',
            on_circuit: true,
          },
        ],
        [],
      );
      await emit('command.SetChargingProfile', 'CS-1', {
        error: 'NotSupported',
        request: loadManagementRequest('A'),
        commandId: 'cmd-1',
      });
      const upd = findSql(/UPDATE site_load_management/);
      expect((upd?.values[0] as Array<Record<string, unknown>>)[0]).toMatchObject({
        rejectedUnits: ['A'],
        limit: { state: 'refused' },
      });
    });

    it('accepts the load management limit of the command the record waits on', async () => {
      await setup();
      setupSqlResults(
        STA,
        [],
        [],
        [{ site_id: null }],
        [
          {
            site_id: 'sit_1',
            applied_allocations: [
              {
                stationDbId: 'sta_0001',
                allocatedKw: 7,
                limit: { state: 'awaiting', commandId: 'cmd-1', sentKw: 7, mightKw: 9 },
              },
            ],
            station_id: 'CS-1',
            on_circuit: true,
          },
        ],
        [],
      );
      await emit('command.SetChargingProfile', 'CS-1', {
        response: { status: 'Accepted' },
        request: loadManagementRequest('A'),
        commandId: 'cmd-1',
      });
      expect(findSql(/INSERT INTO charging_profiles/)).toBeDefined();
      const upd = findSql(/UPDATE site_load_management SET applied_allocations/);
      expect(upd?.values[0]).toEqual([
        {
          stationDbId: 'sta_0001',
          allocatedKw: 7,
          limit: {
            state: 'accepted',
            commandId: 'cmd-1',
            sentKw: 7,
            mightKw: 7,
            acceptedAtMs: expect.any(Number),
          },
          acceptedUnits: ['A'],
        },
      ]);
      // The unit the station proved stays on the station (B4a).
      const proven = findSql(/SET load_limit_rate_units/);
      expect(proven?.values).toContain('A');
    });

    it('routes the reply to a unit box TxDefaultProfile to the default of its EVSE', async () => {
      await setup();
      const awaiting = { state: 'awaiting', commandId: 'cmd-d', sentKw: 2.9, mightKw: 1 };
      setupSqlResults(
        STA,
        [],
        [],
        [{ site_id: null }],
        [
          {
            site_id: 'sit_1',
            applied_allocations: [
              {
                stationDbId: 'sta_0001',
                allocatedKw: 7,
                limit: { state: 'accepted', commandId: 'cmd-1', sentKw: 7, mightKw: 7 },
                evseDefaults: [{ evseNumber: 3, limit: awaiting }],
              },
            ],
            station_id: 'CS-1',
            on_circuit: true,
          },
        ],
        [],
      );
      await emit('command.SetChargingProfile', 'CS-1', {
        response: { status: 'Accepted' },
        request: {
          evseId: 3,
          chargingProfile: {
            id: 1_000_000_004,
            stackLevel: 1,
            chargingProfilePurpose: 'TxDefaultProfile',
            chargingProfileKind: 'Absolute',
            chargingSchedule: [{ id: 1, chargingRateUnit: 'A', chargingSchedulePeriod: [] }],
          },
        },
        commandId: 'cmd-d',
      });
      const upd = findSql(/UPDATE site_load_management SET applied_allocations/);
      expect(upd?.values[0]).toEqual([
        {
          stationDbId: 'sta_0001',
          allocatedKw: 7,
          limit: { state: 'accepted', commandId: 'cmd-1', sentKw: 7, mightKw: 7 },
          evseDefaults: [
            {
              evseNumber: 3,
              limit: {
                state: 'accepted',
                commandId: 'cmd-d',
                sentKw: 2.9,
                mightKw: 2.9,
                acceptedAtMs: expect.any(Number),
              },
            },
          ],
        },
      ]);
    });

    it('stores the reply on the allocation log entry of the command', async () => {
      mockRecordAllocationReply.mockResolvedValue(1);
      await setup();
      setupSqlResults(STA, [], [], [{ site_id: null }], []);
      await emit('command.SetChargingProfile', 'CS-1', {
        response: { status: 'Accepted' },
        request: loadManagementRequest('A'),
        commandId: 'cmd-a',
      });
      setupSqlResults(STA, []);
      await emit('command.SetChargingProfile', 'CS-1', {
        response: { status: 'Rejected' },
        request: loadManagementRequest('A'),
        commandId: 'cmd-r',
      });
      setupSqlResults(STA);
      await emit('command.SetChargingProfile', 'CS-1', {
        error: 'No response',
        notSent: true,
        request: loadManagementRequest('A'),
        commandId: 'cmd-n',
      });
      expect(mockRecordAllocationReply.mock.calls.map((c) => c.slice(1))).toEqual([
        ['sta_0001', 'cmd-a', 'accepted'],
        ['sta_0001', 'cmd-r', 'rejected'],
        ['sta_0001', 'cmd-n', 'not_sent'],
      ]);
    });

    // Issue 76 queue fix, L1: a limit replaced in the OCPP server's queue before it
    // was sent moves no record (it belongs to the newer send): never lost, no backoff.
    it('moves no limit record for a limit replaced before it was sent (L1)', async () => {
      mockRecordAllocationReply.mockResolvedValue(1);
      await setup();
      setupSqlResults(STA);
      await emit('command.SetChargingProfile', 'CS-1', {
        error: 'replaced by a newer SetChargingProfile',
        replaced: true,
        request: loadManagementRequest('A'),
        commandId: 'cmd-old',
      });
      expect(mockRecordAllocationReply.mock.calls.map((c) => c.slice(1))).toEqual([
        ['sta_0001', 'cmd-old', 'not_sent'],
      ]);
      // Only the station lookup ran: no site row was read or locked for a record.
      expect(sqlCalls.filter((c) => /site_load_management/.test(c.strings.join(' ')))).toEqual([]);
    });

    it('stores no allocation reply for an event without a command id', async () => {
      await setup();
      setupSqlResults(STA, [], [], [{ site_id: null }], []);
      await emit('command.SetChargingProfile', 'CS-1', {
        response: { status: 'Accepted' },
        request: loadManagementRequest('A'),
      });
      expect(mockRecordAllocationReply).not.toHaveBeenCalled();
    });

    it('keeps handling the reply when the allocation log write fails', async () => {
      mockRecordAllocationReply.mockRejectedValueOnce(new Error('db down'));
      await setup();
      setupSqlResults(
        STA,
        [{ site_id: 'sit_1' }], // the site's queue
        [
          {
            site_id: 'sit_1',
            applied_allocations: [
              {
                stationDbId: 'sta_0001',
                allocatedKw: 7,
                limit: { state: 'awaiting', commandId: 'cmd-x', sentKw: 7, mightKw: 9 },
              },
            ],
            station_id: 'CS-1',
            on_circuit: true,
          },
        ],
        [],
      );
      await emit('command.SetChargingProfile', 'CS-1', {
        response: { status: 'Rejected' },
        request: loadManagementRequest('W'),
        commandId: 'cmd-x',
      });
      expect(mockLoggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ commandId: 'cmd-x' }),
        'Recording the reply on the load allocation log failed',
      );
      expect(findSql(/UPDATE site_load_management/)).toBeDefined();
    });

    it('does not record replies to other profiles', async () => {
      await setup();
      setupSqlResults(STA, []);
      await emit('command.SetChargingProfile', 'CS-1', {
        response: { status: 'Rejected' },
        request: {
          evseId: 0,
          chargingProfile: {
            id: 1_000_000_000,
            stackLevel: 0,
            chargingProfilePurpose: 'ChargingStationMaxProfile',
            chargingSchedule: [{ id: 1, chargingRateUnit: 'W' }],
          },
        },
      });
      expect(findSql(/UPDATE site_load_management/)).toBeUndefined();
    });
  });

  describe('load management resend marks', () => {
    it('a clear that can remove the load management profile marks its site for a resend', async () => {
      await setup();
      setupSqlResults(
        STA,
        // The station reported no MaxExternalConstraintsId: its limit has the base id.
        [],
        [],
        [{ site_id: 'sit_1' }],
        [
          {
            site_id: 'sit_1',
            applied_allocations: [
              {
                stationDbId: 'sta_0001',
                allocatedKw: 7,
                limit: { state: 'awaiting', commandId: 'cmd-1', sentKw: 7, mightKw: 9 },
              },
            ],
            station_id: 'CS-1',
            on_circuit: true,
          },
        ],
        [],
      );
      await emit('command.ClearChargingProfile', 'CS-1', {
        request: { chargingProfileId: 1_000_000_000 },
        response: { status: 'Accepted' },
      });
      // The waiting send went out after the clear: it keeps its command, unbounded, and the site resends.
      const upd = findSql(/UPDATE site_load_management/);
      expect(upd?.strings.join('')).toContain('applied_at = NULL');
      expect((upd?.values[0] as Array<Record<string, unknown>>)[0]?.['limit']).toEqual({
        state: 'awaiting',
        commandId: 'cmd-1',
        mightKw: null,
        sentKw: 7,
      });
    });

    const clearingCredit = [
      {
        site_id: 'sit_1',
        applied_allocations: [
          {
            stationDbId: 'sta_0001',
            allocatedKw: 7,
            limit: { state: 'accepted', commandId: 'cmd-1', sentKw: 7, mightKw: 7 },
            credit: {
              limit: { state: 'awaiting', commandId: 'clr-1', mightKw: null },
              until: '9999-12-31T23:59:59.000Z',
            },
          },
        ],
        station_id: 'CS-1',
        on_circuit: true,
      },
    ];

    it.each(['Accepted', 'Unknown'])(
      'drops an unknown credit when its own clear is answered %s, and keeps the station limit (B3)',
      async (status) => {
        await setup();
        // A further site row read would let a station limit reset write a second time.
        setupSqlResults(
          STA,
          [{ site_id: 'sit_1' }], // the site's queue
          clearingCredit,
          [],
          [],
          [],
          clearingCredit,
          [],
        );
        await emit('command.ClearChargingProfile', 'CS-1', {
          request: { chargingProfileId: 1_000_000_001 },
          response: { status },
          commandId: 'clr-1',
        });
        const updates = sqlCalls.filter((c) =>
          /UPDATE site_load_management/.test(c.strings.join(' ')),
        );
        // One write: the credit goes, the station limit stays, no resend is asked.
        expect(updates).toHaveLength(1);
        expect(updates[0]?.strings.join('')).not.toContain('applied_at = NULL');
        const [written] = updates[0]?.values[0] as Array<Record<string, unknown>>;
        expect(written).not.toHaveProperty('credit');
        expect(written?.['limit']).toEqual(clearingCredit[0]?.applied_allocations[0]?.limit);
      },
    );

    it('refuses an unknown credit with a backoff when its clear fails (B3, R6)', async () => {
      await setup();
      setupSqlResults(STA, [{ site_id: 'sit_1' }], clearingCredit, []);
      await emit('command.ClearChargingProfile', 'CS-1', {
        request: { chargingProfileId: 1_000_000_001 },
        error: 'CALLERROR InternalError: busy',
        commandId: 'clr-1',
      });
      const upd = findSql(/UPDATE site_load_management/);
      const [written] = upd?.values[0] as Array<Record<string, unknown>>;
      // A failed clear is a refusal: no bound, backed off (R6).
      expect((written?.['credit'] as Record<string, unknown>)['limit']).toMatchObject({
        state: 'refused',
        mightKw: null,
        refusals: 1,
        retryAfterMs: expect.any(Number),
      });
      expect(findSql(/DELETE FROM charging_profiles/)).toBeUndefined();
    });

    it('a clear of an EVSE limit TxProfile id marks nothing (review 8)', async () => {
      await setup();
      setupSqlResults(STA, [], [], [{ site_id: 'sit_1' }]);
      await emit('command.ClearChargingProfile', 'CS-1', {
        request: { chargingProfileId: chargingNeedsProfileId('CS-1', 'tx-1') },
        response: { status: 'Accepted' },
      });
      expect(findSql(/UPDATE site_load_management/)).toBeUndefined();
    });

    it('reads the station id before the delete and fails closed when it cannot (final review, Low 2)', async () => {
      const managed = [
        {
          site_id: 'sit_1',
          applied_allocations: [
            {
              stationDbId: 'sta_0001',
              allocatedKw: 7,
              limit: { state: 'accepted', commandId: 'cmd-1', sentKw: 7, mightKw: 7 },
            },
          ],
          station_id: 'CS-1',
          on_circuit: true,
        },
      ];
      // A known MaxExternalConstraintsId of 0: an id above the base is not the station's.
      await setup();
      setupSqlResults(STA, [], [], [{ site_id: 'sit_1' }], managed, []);
      await emit('command.ClearChargingProfile', 'CS-1', {
        request: { chargingProfileId: 1_000_000_005 },
        response: { status: 'Accepted' },
      });
      expect(findSql(/UPDATE site_load_management/)).toBeUndefined();
      const lookup = findSql(/MaxExternalConstraintsId/);
      expect(lookup?.strings.join('')).toContain("component = 'SmartChargingCtrlr'");
      expect(lookup?.strings.join('')).toContain("attribute_type = 'Actual'");
      const lookupAt = sqlCalls.findIndex((c) =>
        /MaxExternalConstraintsId/.test(c.strings.join('')),
      );
      const deleteAt = sqlCalls.findIndex((c) =>
        /DELETE FROM charging_profiles/.test(c.strings.join('')),
      );
      expect(lookupAt).toBeLessThan(deleteAt);
    });

    it('treats any id from the load management id up as the station limit when the id read fails (final review, Low 2)', async () => {
      const managed = [
        {
          site_id: 'sit_1',
          applied_allocations: [
            {
              stationDbId: 'sta_0001',
              allocatedKw: 7,
              limit: { state: 'accepted', commandId: 'cmd-1', sentKw: 7, mightKw: 7 },
            },
          ],
          station_id: 'CS-1',
          on_circuit: true,
        },
      ];
      await setup();
      setupSqlResults(STA, [], [], [{ site_id: 'sit_1' }], managed, []);
      sqlErrors.set(1, new Error('connection lost'));
      await emit('command.ClearChargingProfile', 'CS-1', {
        request: { chargingProfileId: 1_000_000_005 },
        response: { status: 'Accepted' },
      });
      const upd = findSql(/UPDATE site_load_management/);
      // An unknown record keeps no sent value: it counts with no bound.
      expect((upd?.values[0] as Array<Record<string, unknown>>)[0]?.['limit']).toEqual({
        state: 'unknown',
        mightKw: null,
      });
    });

    it('a clear of another profile marks nothing', async () => {
      await setup();
      setupSqlResults(STA, [], [{ site_id: 'sit_1' }]);
      await emit('command.ClearChargingProfile', 'CS-1', {
        request: {
          chargingProfileCriteria: {
            chargingProfilePurpose: 'ChargingStationMaxProfile',
            stackLevel: 0,
          },
        },
        response: { status: 'Accepted' },
      });
      expect(findSql(/UPDATE site_load_management/)).toBeUndefined();
    });

    it('a boot marks the site of the station for a resend', async () => {
      await setup();
      setupSqlResults(
        STA,
        [{ onboarding_status: 'pending' }],
        [],
        [{ site_id: null }],
        [{ ocpp_protocol: 'ocpp1.6' }],
        [{ ocpp_protocol: 'ocpp1.6' }],
      );
      await emit('ocpp.BootNotification', 'CS-1', {});
      const upd = findSql(/UPDATE site_load_management/);
      expect(upd?.strings.join('')).toContain('cs.circuit_id IS NOT NULL');
      expect(upd?.values).toContainEqual(['CS-1']);
    });

    it('a boot that changed its record asks for no second mark', async () => {
      await setup();
      setupSqlResults(STA);
      lockedRow = {
        site_id: 'sit_1',
        applied_allocations: [
          {
            stationId: 'CS-1',
            stationDbId: 'sta_0001',
            allocatedKw: 7,
            limit: { state: 'accepted', commandId: 'cmd-1', sentKw: 7, mightKw: 7 },
          },
        ],
        now_ms: 0,
      };
      try {
        await emit('ocpp.BootNotification', 'CS-1', {});
      } finally {
        lockedRow = null;
      }
      const updates = sqlCalls
        .map((c) => c.strings.join(' '))
        .filter((s) => /SET applied_at = NULL|applied_at = NULL/.test(s));
      expect(updates).toHaveLength(1);
      expect(updates[0]).toContain('SET applied_allocations');
    });
  });

  // ---- command.GetVariables ----

  describe('command.GetVariables', () => {
    it('returns when getVariableResult missing', async () => {
      await setup();
      setupSqlResults(STA);
      await emit('command.GetVariables', 'CS-1', { response: {} });
      expect(sqlCalls.length).toBe(1);
      expect(csmsEvents('station.configurations')).toEqual([]);
    });

    it('skips non-Accepted and missing component/variable, upserts accepted', async () => {
      await setup();
      setupSqlResults(STA, []);
      await emit('command.GetVariables', 'CS-1', {
        response: {
          getVariableResult: [
            { attributeStatus: 'Rejected' },
            { attributeStatus: 'Accepted' }, // missing component
            { attributeStatus: 'Accepted', component: { name: 'C' } }, // missing variable
            {
              attributeStatus: 'Accepted',
              component: { name: 'C', evse: { id: 1, connectorId: 2 } },
              variable: { name: 'V' },
              attributeType: 'Actual',
              attributeValue: 5,
            },
          ],
        },
      });
      const ins = findSql(/INSERT INTO station_configurations/);
      expect(ins).toBeDefined();
      expect(ins?.values).toContain('GetVariables');
      expect(ins?.values).toContain('5');
      expect(csmsEvents('station.configurations')).toEqual(
        stationRefresh('station.configurations'),
      );
    });
  });

  // ---- command.GetConfiguration ----

  describe('command.GetConfiguration', () => {
    it('returns when configurationKey missing', async () => {
      await setup();
      setupSqlResults(STA);
      await emit('command.GetConfiguration', 'CS-1', { response: {} });
      expect(sqlCalls.length).toBe(1);
    });

    it('skips empty keys and upserts populated ones', async () => {
      await setup();
      setupSqlResults(STA, []);
      await emit('command.GetConfiguration', 'CS-1', {
        response: {
          configurationKey: [
            { key: '', value: 'x' },
            { key: 'HeartbeatInterval', value: 300 },
          ],
        },
      });
      const ins = findSql(/INSERT INTO station_configurations/);
      expect(ins).toBeDefined();
      expect(ins?.values).toContain('GetConfiguration');
      expect(ins?.values).toContain('HeartbeatInterval');
      expect(ins?.values).toContain('300');
      expect(csmsEvents('station.configurations')).toEqual(
        stationRefresh('station.configurations'),
      );
    });
  });

  // ---- command.UpdateFirmware ----

  describe('command.UpdateFirmware', () => {
    it('upserts with 2.1 firmware.location when requestId present', async () => {
      await setup();
      setupSqlResults(STA, []);
      await emit('command.UpdateFirmware', 'CS-1', {
        request: {
          requestId: 5,
          firmware: { location: 'https://fw', retrieveDateTime: '2026-01-01T00:00:00Z' },
        },
      });
      const ins = findSql(/INSERT INTO firmware_updates/);
      expect(ins).toBeDefined();
      expect(ins?.values).toContain('https://fw');
      expect(ins?.strings.join(' ')).toMatch(/ON CONFLICT/);
      expect(csmsEvents('station.firmware')).toEqual(stationRefresh('station.firmware'));
    });

    it('takes over the 1.6 report row of this command instead of a second open row', async () => {
      await setup();
      // The adopt UPDATE matched the report row written before the command result.
      setupSqlResults(STA, [{ id: 'fw-1' }]);
      await emit('command.UpdateFirmware', 'CS-1', {
        request: { location: 'ftp://fw', retrieveDate: '2026-02-02T00:00:00Z' },
        timedOut: true,
      });
      const adopt = findSql(/firmware_url = 'unknown'/);
      expect(adopt?.values).toContain('ftp://fw');
      expect(findSql(/INSERT INTO firmware_updates/)).toBeUndefined();
      expect(findSql(/command_timed_out_at/)).toBeUndefined();
    });

    it('uses 1.6 location and inserts without conflict clause when requestId null', async () => {
      await setup();
      // No report row of this command to take over.
      setupSqlResults(STA, EMPTY);
      await emit('command.UpdateFirmware', 'CS-1', {
        request: { location: 'ftp://fw', retrieveDate: '2026-02-02T00:00:00Z' },
      });
      const ins = findSql(/INSERT INTO firmware_updates/);
      expect(ins).toBeDefined();
      expect(ins?.values).toContain('ftp://fw');
      expect(ins?.strings.join(' ')).not.toMatch(/ON CONFLICT/);
    });

    it.each(['Rejected', 'InvalidCertificate', 'RevokedCertificate'])(
      'ends a refused update (%s) as Rejected and fails its campaign station',
      async (status) => {
        await setup();
        setupSqlResults(
          STA,
          [], // upsert firmware_updates
          [{ campaign_id: 'fwc_1' }], // UPDATE firmware_updates SET status = 'Rejected'
          [], // UPDATE firmware_campaign_stations
          EMPTY, // UPDATE firmware_campaigns (other stations still open)
        );
        await emit('command.UpdateFirmware', 'CS-1', {
          request: { requestId: 5, firmware: { location: 'https://fw' } },
          response: { status, statusInfo: { reasonCode: 'CertNotValid' } },
        });
        const rejected = findSql(/SET status = 'Rejected'/);
        expect(rejected?.values).toContainEqual({
          reasonCode: status,
          additionalInfo: 'CertNotValid',
        });
        const station = findSql(/UPDATE firmware_campaign_stations/);
        expect(station?.values).toContain('failed');
        expect(station?.values).toContain(status);
        expect(findSql(/UPDATE firmware_campaigns\s+SET status = 'completed'/)).toBeDefined();
      },
    );

    it('ends an update the station answered with an error as CommandFailed', async () => {
      await setup();
      setupSqlResults(STA, [], [{ campaign_id: null }]);
      await emit('command.UpdateFirmware', 'CS-1', {
        request: { requestId: 6, firmware: { location: 'https://fw' } },
        error: 'NotSupported',
      });
      const rejected = findSql(/SET status = 'Rejected'/);
      expect(rejected?.values).toContainEqual({
        reasonCode: 'CommandFailed',
        additionalInfo: 'NotSupported',
      });
      // No campaign: nothing else is written.
      expect(findSql(/UPDATE firmware_campaign_stations/)).toBeUndefined();
    });

    it.each([
      ['Accepted', { requestId: 7, firmware: { location: 'https://fw' } }, { status: 'Accepted' }],
      ['the empty answer of OCPP 1.6', { location: 'ftp://fw' }, {}],
    ])('records an accepted update (%s), leaves it open and tells the pages', async (...args) => {
      const [, request, response] = args;
      await setup();
      const noReport = 'requestId' in request ? [] : [EMPTY];
      setupSqlResults(STA, ...noReport, [], [{ campaign_id: 'fwc_1' }]);
      await emit('command.UpdateFirmware', 'CS-1', { request, response });
      expect(findSql(/SET accepted_at = now\(\)/)?.values).toContain(
        'requestId' in request ? 7 : null,
      );
      expect(findSql(/SET status = 'Rejected'/)).toBeUndefined();
      expect(findSql(/firmware_campaign_stations/)).toBeUndefined();
      expect(csmsEvents('firmwareCampaign.stationUpdated')).toHaveLength(1);
    });

    it.each([
      ['a refusal', { response: { status: 'Rejected' } }],
      ['an error', { error: 'NotSupported' }],
      ['no answer', { timedOut: true }],
      ['a command still queued', {}],
    ])('records no acceptance for %s', async (_name, result) => {
      await setup();
      setupSqlResults(STA, []);
      await emit('command.UpdateFirmware', 'CS-1', {
        request: { requestId: 7, firmware: { location: 'https://fw' } },
        ...result,
      });
      expect(findSql(/SET accepted_at/)).toBeUndefined();
    });

    it('fails the campaign station of the update an AcceptedCanceled cancelled', async () => {
      await setup();
      setupSqlResults(
        STA,
        [], // upsert firmware_updates
        [], // UPDATE firmware_updates SET accepted_at
        [{ campaign_id: 'fwc_old' }], // open campaign updates of the station
        [], // UPDATE firmware_campaign_stations
        EMPTY, // UPDATE firmware_campaigns
      );
      await emit('command.UpdateFirmware', 'CS-1', {
        request: { requestId: 8, firmware: { location: 'https://fw' } },
        response: { status: 'AcceptedCanceled' },
      });
      const open = findSql(/SELECT DISTINCT campaign_id FROM firmware_updates/);
      expect(open?.values).toContain(8);
      const station = findSql(/UPDATE firmware_campaign_stations/);
      expect(station?.values).toContain('fwc_old');
      expect(station?.values).toContain('AcceptedCanceled');
      expect(findSql(/SET status = 'Rejected'/)).toBeUndefined();
    });
  });

  // ---- command.GetLog / command.GetDiagnostics ----

  describe('command.GetLog and GetDiagnostics', () => {
    it('GetLog inserts a log_uploads row with remoteLocation', async () => {
      await setup();
      setupSqlResults(STA, EMPTY, []); // no row a status notification started
      await emit('command.GetLog', 'CS-1', {
        request: { requestId: 1, logType: 'DiagnosticsLog', log: { remoteLocation: 'https://x' } },
      });
      const ins = findSql(/INSERT INTO log_uploads/);
      expect(ins?.values).toContain('https://x');
    });

    it('GetDiagnostics inserts a DiagnosticsLog row', async () => {
      await setup();
      setupSqlResults(STA, EMPTY, []); // no row a status notification started
      await emit('command.GetDiagnostics', 'CS-1', { request: { location: 'ftp://d' } });
      const ins = findSql(/INSERT INTO log_uploads/);
      expect(ins?.values).toContain('ftp://d');
    });

    it('GetLog completes the row its Uploading started instead of inserting', async () => {
      await setup();
      setupSqlResults(STA, [{}]); // UPDATE count=1
      await emit('command.GetLog', 'CS-1', {
        request: { requestId: 3, logType: 'DiagnosticsLog', log: { remoteLocation: 'ftp://l/' } },
      });
      expect(findSql(/UPDATE log_uploads/)?.values).toEqual(
        expect.arrayContaining(['ftp://l/', 3]),
      );
      expect(findSql(/INSERT INTO log_uploads/)).toBeUndefined();
    });
  });

  // ---- command.SetDisplayMessage / command.ClearDisplayMessage ----

  describe('command.SetDisplayMessage', () => {
    it('marks the pending row accepted on Accepted and notifies the dashboard', async () => {
      await setup();
      setupSqlResults(STA, [], [{ site_id: 'site_1' }]);
      await emit('command.SetDisplayMessage', 'CS-1', {
        request: { message: { id: 4 } },
        response: { status: 'Accepted' },
      });
      const upd = findSql(/UPDATE display_messages/);
      expect(upd?.strings.join('?')).toContain("status = 'pending'");
      expect(upd?.values).toEqual(expect.arrayContaining(['accepted', 'sta_0001', 4]));
      expect(mockPubSub.publish).toHaveBeenCalledWith(
        'csms_events',
        expect.stringContaining('displayMessage.updated'),
      );
    });

    it('marks the pending row rejected on any other status', async () => {
      await setup();
      setupSqlResults(STA, []);
      await emit('command.SetDisplayMessage', 'CS-1', {
        request: { message: { id: 4 } },
        response: { status: 'NotSupportedPriority' },
      });
      expect(findSql(/UPDATE display_messages/)?.values).toContain('rejected');
    });

    it('does not notify when no pending row matched', async () => {
      await setup();
      setupSqlResults(STA, EMPTY);
      await emit('command.SetDisplayMessage', 'CS-1', {
        request: { message: { id: 9000 } },
        response: { status: 'Accepted' },
      });
      expect(findSql(/UPDATE display_messages/)).toBeDefined();
      expect(mockPubSub.publish).not.toHaveBeenCalledWith('csms_events', expect.anything());
    });

    it('ignores a reply without a message id or status', async () => {
      await setup();
      setupSqlResults();
      await emit('command.SetDisplayMessage', 'CS-1', { request: {}, response: {} });
      expect(sqlCalls.length).toBe(0);
    });

    it('stops when the station is unknown', async () => {
      await setup();
      setupSqlResults([]);
      await emit('command.SetDisplayMessage', 'CS-X', {
        request: { message: { id: 4 } },
        response: { status: 'Accepted' },
      });
      expect(findSql(/UPDATE display_messages/)).toBeUndefined();
    });
  });

  describe('command.ClearDisplayMessage', () => {
    it('marks a pending or accepted row cleared on Accepted and notifies', async () => {
      await setup();
      setupSqlResults(STA, [], [{ site_id: 'site_1' }]);
      await emit('command.ClearDisplayMessage', 'CS-1', {
        request: { id: 4 },
        response: { status: 'Accepted' },
      });
      const upd = findSql(/UPDATE display_messages/);
      expect(upd?.strings.join('?')).toContain("SET status = 'cleared'");
      expect(upd?.strings.join('?')).toContain("status IN ('pending', 'accepted')");
      expect(upd?.values).toEqual(expect.arrayContaining(['sta_0001', 4]));
      expect(mockPubSub.publish).toHaveBeenCalledWith(
        'csms_events',
        expect.stringContaining('displayMessage.updated'),
      );
    });

    it.each(['Unknown', 'Rejected'])('keeps the row on %s', async (status) => {
      await setup();
      setupSqlResults();
      await emit('command.ClearDisplayMessage', 'CS-1', {
        request: { id: 4 },
        response: { status },
      });
      expect(sqlCalls.length).toBe(0);
    });

    it('does not notify when the row is already cleared', async () => {
      await setup();
      setupSqlResults(STA, EMPTY);
      await emit('command.ClearDisplayMessage', 'CS-1', {
        request: { id: 4 },
        response: { status: 'Accepted' },
      });
      expect(mockPubSub.publish).not.toHaveBeenCalledWith('csms_events', expect.anything());
    });

    it('stops when the station is unknown', async () => {
      await setup();
      setupSqlResults([]);
      await emit('command.ClearDisplayMessage', 'CS-X', {
        request: { id: 4 },
        response: { status: 'Accepted' },
      });
      expect(findSql(/UPDATE display_messages/)).toBeUndefined();
    });
  });

  // ---- ocpp.NotifyEVChargingNeeds / Schedule ----

  describe('ocpp.NotifyEVChargingNeeds', () => {
    it('upserts charging needs, notifies, and computes profile', async () => {
      await setup();
      setupSqlResults(STA, [], [{ site_id: 'site-1' }], []);
      await emit('ocpp.NotifyEVChargingNeeds', 'CS-1', {
        evseId: 2,
        maxScheduleTuples: 4,
        chargingNeeds: {
          departureTime: 'dt',
          requestedEnergyTransfer: 'AC',
          controlMode: 'ScheduledControl',
        },
        transactionId: 'tx-1',
      });
      expect(findSql(/INSERT INTO ev_charging_needs/)).toBeDefined();
      expect(mockPubSub.publish).toHaveBeenCalledWith('csms_events', expect.any(String));
      expect(mockComputeAndSendChargingProfile).toHaveBeenCalled();
    });

    it('logs error when profile computation throws', async () => {
      await setup();
      mockComputeAndSendChargingProfile.mockRejectedValueOnce(new Error('boom'));
      setupSqlResults(STA, [], [{ site_id: null }]);
      await emit('ocpp.NotifyEVChargingNeeds', 'CS-1', {
        evseId: 1,
        chargingNeeds: {},
        transactionId: 'tx-1',
      });
      expect(mockLoggerError).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.any(Error) }),
        'ISO 15118 profile computation failed',
      );
    });
  });

  describe('ocpp.NotifyEVChargingSchedule', () => {
    it('inserts an ev_charging_schedules row', async () => {
      await setup();
      setupSqlResults(STA, []);
      await emit('ocpp.NotifyEVChargingSchedule', 'CS-1', {
        evseId: 3,
        timeBase: 'tb',
        chargingSchedule: { periods: [] },
      });
      const ins = findSql(/INSERT INTO ev_charging_schedules/);
      expect(ins?.values).toContain(3);
      expect(ins?.values).toContain('tb');
    });
  });

  // ---- command.Queued (offline queue) ----

  describe('command.Queued', () => {
    it('inserts an offline_command_queue row with TTL', async () => {
      await setup();
      setupSqlResults([]);
      await emit('command.Queued', 'CS-1', {
        commandId: 'cmd-1',
        stationId: 'CS-1',
        action: 'Reset',
        payload: { type: 'Hard' },
        version: 'ocpp2.1',
      });
      const ins = findSql(/INSERT INTO offline_command_queue/);
      expect(ins).toBeDefined();
      expect(ins?.values).toContain('cmd-1');
      expect(ins?.values).toContain('Reset');
      expect(ins?.values).toContain('24 hours');
      // Only for a station that still exists (FK to charging_stations.station_id).
      expect(ins?.strings.join('?')).toMatch(
        /WHERE EXISTS \(SELECT 1 FROM charging_stations WHERE station_id = \?\)/,
      );
    });

    function messageLogEvents(): Record<string, unknown>[] {
      return (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls
        .filter((c: unknown[]) => c[0] === 'csms_events')
        .map((c: unknown[]) => JSON.parse(String(c[1])) as Record<string, unknown>)
        .filter((e) => e.eventType === 'ocpp.message');
    }

    it('refreshes the message log, which lists the command as Queued', async () => {
      await setup();
      setupSqlResults([], [{ id: 'sta_q1' }], [{ site_id: 'site-q' }]);
      await emit('command.Queued', 'CS-Q1', {
        commandId: 'cmd-2',
        stationId: 'CS-Q1',
        action: 'ClearCache',
        payload: {},
        version: 'ocpp2.1',
      });
      expect(messageLogEvents()).toEqual([
        expect.objectContaining({ stationId: 'sta_q1', siteId: 'site-q' }),
      ]);
    });

    it('sends no refresh when nothing was queued (a deleted station, a repeat)', async () => {
      await setup();
      setupSqlResults(Object.assign([], { __zeroCount: true }));
      await emit('command.Queued', 'CS-Q2', {
        commandId: 'cmd-3',
        stationId: 'CS-Q2',
        action: 'ClearCache',
        payload: {},
        version: 'ocpp2.1',
      });
      expect(messageLogEvents()).toEqual([]);
    });
  });

  // ---- ocpp.NotifyPeriodicEventStream ----

  describe('OCPP 2.1 stub persistence', () => {
    it('NotifyPeriodicEventStream inserts a row', async () => {
      await setup();
      setupSqlResults(STA, []);
      await emit('ocpp.NotifyPeriodicEventStream', 'CS-1', { id: 7, data: [{ v: 1 }] });
      const ins = findSql(/INSERT INTO periodic_event_streams/);
      expect(ins?.values).toContain(7);
    });
  });

  // ---- ocpp.StatusNotification ----

  describe('ocpp.StatusNotification', () => {
    it('returns when station unresolvable', async () => {
      await setup();
      setupSqlResults([]);
      await emit('ocpp.StatusNotification', 'CS-X', {
        evseId: 1,
        connectorId: 1,
        connectorStatus: 'Available',
      });
      // The last one is the site lookup of the recompute request.
      expect(sqlCalls.length).toBe(2);
    });

    it('auto-creates EVSE + connector when EVSE missing', async () => {
      await setup();
      setupSqlResults(
        STA, // resolveStationUuid
        [], // SELECT evses -> none
        [{ id: 'evs_new' }], // INSERT evses RETURNING
        [{ id: 'con_new' }], // INSERT connectors RETURNING
        [{ site_id: null }], // resolveSiteId
      );
      await emit('ocpp.StatusNotification', 'CS-1', {
        evseId: 2,
        connectorId: 1,
        connectorStatus: 'Available',
      });
      expect(findSql(/INSERT INTO evses/)).toBeDefined();
      expect(findSql(/INSERT INTO connectors/)).toBeDefined();
      expect(findSql(/INSERT INTO port_status_log/)).toBeDefined();
      // 1.6 station -> no GetBaseReport command
      const cmds = (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c) => c[0] === 'ocpp_commands',
      );
      expect(cmds.length).toBe(0);
    });

    it('auto-create asks the requester for the inventory report', async () => {
      await setup();
      setupSqlResults(
        STA,
        [], // SELECT evses
        [{ id: 'evs_new' }],
        [{ id: 'con_new' }],
        [],
        [],
        [{ site_id: null }],
        [{ ocpp_protocol: 'ocpp2.1' }], // station screen refresh branch
      );
      await emit('ocpp.StatusNotification', 'CS-1', {
        evseId: 3,
        connectorId: 1,
        connectorStatus: 'Available',
      });
      expect(inventoryReports.request).toHaveBeenCalledWith(STA[0]?.id, 'discovered');
      const cmds = (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c) => c[0] === 'ocpp_commands',
      );
      expect(cmds).toHaveLength(0);
    });

    it('a status of a known connector asks for no inventory report', async () => {
      await setup();
      setupSqlResults(
        STA,
        [{ id: 'evs_1' }],
        [{ previous_status: 'available', applied: true }],
        [{ site_id: null }],
      );
      await emit('ocpp.StatusNotification', 'CS-1', {
        evseId: 1,
        connectorId: 1,
        connectorStatus: 'Available',
      });
      expect(inventoryReports.request).not.toHaveBeenCalled();
    });

    it('returns when auto-create EVSE insert hits stale station (WHERE EXISTS 0)', async () => {
      await setup();
      setupSqlResults(
        STA,
        [], // SELECT evses none
        EMPTY, // INSERT evses RETURNING -> length 0
      );
      await emit('ocpp.StatusNotification', 'CS-1', {
        evseId: 4,
        connectorId: 1,
        connectorStatus: 'Available',
      });
      expect(findSql(/INSERT INTO connectors/)).toBeUndefined();
    });

    it('updates existing connector and skips port log on no-op transition', async () => {
      await setup();
      setupSqlResults(
        STA,
        [{ id: 'evs_1' }], // SELECT evses
        [{ previous_status: 'available', applied: true }], // guarded UPDATE connectors (same status)
        [{ site_id: null }], // resolveSiteId
      );
      await emit('ocpp.StatusNotification', 'CS-1', {
        evseId: 1,
        connectorId: 1,
        connectorStatus: 'Available',
      });
      // No status change -> no port_status_log row: the guarded write logs
      // only a change, and no separate log statement runs.
      expect(findSql(/^\s*INSERT INTO port_status_log/)).toBeUndefined();
      expect(findSql(/prev\.status::text IS DISTINCT FROM/)).toBeDefined();
      expect(findSql(/UPDATE connectors c\s+SET status/)).toBeDefined();
    });

    it('logs transition and auto-creates connector when connector row missing', async () => {
      await setup();
      setupSqlResults(
        STA,
        [{ id: 'evs_1' }], // SELECT evses
        [], // guarded UPDATE connectors -> no row (length 0)
        [{ id: 'con_2' }], // INSERT connectors RETURNING
        [{ site_id: null }], // resolveSiteId
      );
      await emit('ocpp.StatusNotification', 'CS-1', {
        evseId: 1,
        connectorId: 2,
        connectorStatus: 'Faulted',
      });
      expect(findSql(/INSERT INTO port_status_log/)).toBeDefined();
      expect(findSql(/INSERT INTO connectors/)).toBeDefined();
    });

    it('pushes OCPI location when siteId present and roaming enabled', async () => {
      mockIsRoamingEnabled.mockResolvedValue(true);
      await setup();
      setupSqlResults(
        STA,
        [{ id: 'evs_1' }],
        [{ previous_status: 'occupied', applied: true }], // guarded UPDATE connectors
        [], // SELECT charging_stations FOR UPDATE (availability lock)
        [], // UPDATE charging_stations (connector fault reconciliation)
        [{ site_id: 'site-9' }], // resolveSiteId
      );
      await emit('ocpp.StatusNotification', 'CS-1', {
        evseId: 1,
        connectorId: 1,
        connectorStatus: 'Occupied',
      });
      const ocpi = (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c) => c[0] === 'ocpi_push',
      );
      expect(ocpi.length).toBe(1);
    });

    it('1.6 idle detection: SuspendedEV sets idle_started_at and sends no notice at the period start', async () => {
      await setup();
      setupSqlResults(
        STA,
        [{ id: 'evs_1' }],
        [{ previous_status: 'charging', applied: true }], // guarded UPDATE connectors
        [], // SELECT charging_stations FOR UPDATE (availability lock)
        [], // UPDATE charging_stations (connector fault reconciliation)
        [{ site_id: null }], // resolveSiteId
        [], // SELECT the active session with an open idle period (JB-2): none yet
        [], // UPDATE charging_sessions set idle_started_at
      );
      await emit('ocpp.StatusNotification', 'CS-1', {
        evseId: 1,
        connectorId: 1,
        connectorStatus: 'SuspendedEV',
        timestamp: '2026-01-01T00:00:00Z',
      });
      expect(findSql(/UPDATE charging_sessions\s+SET idle_started_at/)).toBeDefined();
      // The notice waits until the period lasted 60 s.
      expect(findSql(/WITH claimed AS/)).toBeUndefined();
      expect(mockDispatchDriver).not.toHaveBeenCalled();
    });

    it('1.6 idle detection: a later status notifies from the due claim before it ends the period', async () => {
      await setup();
      setupSqlResults(
        STA,
        [{ id: 'evs_1' }],
        [{ previous_status: 'suspended_ev', applied: true }], // guarded UPDATE connectors
        [], // SELECT charging_stations FOR UPDATE (availability lock)
        [], // UPDATE charging_stations (connector fault reconciliation)
        [{ site_id: null }], // resolveSiteId
        [], // UPDATE charging_sessions: clear the boot check (1.6 in-use status)
        [{ id: 'ses_1', transaction_id: 'tx_1', idle_notice_open: true }], // SELECT the active session
        // dispatchDueIdlingNotification: the claim (period open for 60 s or more)
        [
          {
            driver_id: 'drv_1',
            idle_started_at: '2026-01-01T00:00:00Z',
            idle_fee_price_per_minute: '0.05',
            currency: 'USD',
            site_name: 'Site A',
          },
        ],
        [], // UPDATE charging_sessions: close the period
      );
      await emit('ocpp.StatusNotification', 'CS-1', {
        evseId: 1,
        connectorId: 1,
        connectorStatus: 'Charging',
        timestamp: '2026-01-01T00:02:00Z',
      });
      const claimIndex = sqlCalls.findIndex((c) => c.strings.join('?').includes('WITH claimed AS'));
      const closeIndex = sqlCalls.findIndex((c) =>
        c.strings.join('?').includes('SET idle_minutes = idle_minutes'),
      );
      expect(claimIndex).toBeGreaterThan(-1);
      expect(closeIndex).toBeGreaterThan(claimIndex);
      expect(sqlCalls[claimIndex]?.values).toContain('2026-01-01T00:02:00Z');
      expect(mockDispatchDriver).toHaveBeenCalledWith(
        expect.anything(),
        'session.IdlingStarted',
        'drv_1',
        expect.objectContaining({ transactionId: 'tx_1', stationId: 'CS-1' }),
        expect.anything(),
        expect.anything(),
      );
    });

    it('1.6 resume: Charging clears idle_started_at and accrues idle_minutes', async () => {
      await setup();
      setupSqlResults(
        STA,
        [{ id: 'evs_1' }],
        [{ previous_status: 'suspended_ev', applied: true }], // guarded UPDATE connectors
        [{ site_id: null }], // resolveSiteId
        // station screen refresh: Charging is not in STATION_MESSAGE_RELEVANT? It is not.
        [], // UPDATE charging_sessions resume
      );
      await emit('ocpp.StatusNotification', 'CS-1', {
        evseId: 1,
        connectorId: 1,
        connectorStatus: 'Charging',
        timestamp: '2026-01-01T00:10:00Z',
      });
      expect(findSql(/SET idle_minutes = idle_minutes/)).toBeDefined();
    });
  });

  // ---- ocpp.MeterValues cost loop + CostUpdated ----

  describe('ocpp.MeterValues', () => {
    it('returns when station unresolvable', async () => {
      await setup();
      setupSqlResults([]);
      await emit('ocpp.MeterValues', 'CS-X', { stationId: 'CS-X', meterValues: [] });
      expect(sqlCalls.length).toBe(1);
    });

    it('buffers transaction-scoped values when no session is found', async () => {
      await setup();
      setupSqlResults(
        STA, // resolveStationUuid
        [], // resolveMeterValueSession by transactionId -> none
        [], // allowCompleted -> none
        [], // by station active -> none
      );
      await emit('ocpp.MeterValues', 'CS-1', {
        stationId: 'CS-1',
        evseId: 0,
        transactionId: 'tx-buf',
        source: 'TransactionEvent',
        meterValues: [{ sampledValue: [{ value: 1 }] }],
      });
      // Buffered: no meter_values insert
      expect(findSql(/INSERT INTO meter_values/)).toBeUndefined();
    });

    it('returns when meterValues is absent', async () => {
      await setup();
      setupSqlResults(STA, [{ id: 'ses_1' }]);
      await emit('ocpp.MeterValues', 'CS-1', {
        stationId: 'CS-1',
        evseId: 0,
        transactionId: 'tx-1',
        source: 'TransactionEvent',
      });
      expect(findSql(/INSERT INTO meter_values/)).toBeUndefined();
    });

    it('inserts energy reading, updates cost, and dispatches CostUpdated (2.1)', async () => {
      mockGetDataPlanValues.mockResolvedValue(planValues({ meterValueInterval: 60 }));
      await setup();
      setupSqlResults(
        STA, // 0 resolveStationUuid
        [{ id: 'ses_1' }], // 1 resolveMeterValueSession by transactionId
        [], // 2 INSERT meter_values (count 1, success)
        [{ id: 'ses_mv', energy_delivered_wh: 100, meter_start: '50' }], // 3 prev energy/meter_start
        [{ energy_delivered_wh: 100, meter_start: '50' }], // SELECT register state FOR UPDATE
        [], // 5 UPDATE energy_delivered_wh
        // existingMeterStart='50', prevEnergyWh=100 -> newEnergyWh=1000-50=950, |950-100|>=1 -> energy increased branch
        [], // 6 UPDATE idle accrue (energy increased)
        // active sessions cost loop:
        [
          {
            id: 'ses_1',
            transaction_id: 'tx-1',
            tariff_id: 'trf_1',
            driver_id: 'drv_1',
            started_at: new Date(Date.now() - 3_600_000).toISOString(),
            energy_delivered_wh: 950,
            current_cost_cents: 0,
            currency: 'USD',
            tariff_price_per_kwh: '0.25',
            tariff_price_per_minute: '0',
            tariff_price_per_session: '0',
            tariff_idle_fee_price_per_minute: '0',
            tariff_tax_rate: '0',
            idle_started_at: null,
            idle_minutes: 0,
            ocpp_protocol: 'ocpp2.1',
          },
        ], // 7 active sessions
        [{ site_id: null }], // 8 resolveSiteId
      );
      mockPriceSessionAt.mockResolvedValueOnce(costBreakdown(24));
      await emit('ocpp.MeterValues', 'CS-1', {
        stationId: 'CS-1',
        evseId: 0,
        transactionId: 'tx-1',
        source: 'TransactionEvent',
        meterValues: [
          {
            timestamp: '2026-01-01T01:00:00Z',
            sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: 1000 }],
          },
        ],
      });
      expect(findSql(/INSERT INTO meter_values/)).toBeDefined();
      expect(mockStoreRunningCost).toHaveBeenCalledWith(
        expect.anything(),
        'ses_1',
        expect.objectContaining({ grossCents: 24 }),
      );
      const cost = (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c) => c[0] === 'ocpp_commands' && (c[1] as string).includes('CostUpdated'),
      );
      expect(cost.length).toBe(1);
    });

    it.each([
      ['MeterValues', 1],
      ['TransactionEvent', 0],
    ])(
      'a %s reading of a session publishes %i session.updated from the meter projection',
      async (source, count) => {
        mockGetDataPlanValues.mockResolvedValue(planValues({ meterValueInterval: 60 }));
        await setup();
        setupSqlResults(
          STA, // 0 resolveStationUuid
          [{ id: 'ses_1' }], // 1 resolveMeterValueSession by transactionId
          [], // 2 INSERT meter_values (count 1, success)
          [{ id: 'ses_mv', energy_delivered_wh: 100, meter_start: '50' }], // 3 prev energy/meter_start
          [{ energy_delivered_wh: 100, meter_start: '50' }], // SELECT register state FOR UPDATE
          [], // 5 UPDATE energy_delivered_wh
          // existingMeterStart='50', prevEnergyWh=100 -> newEnergyWh=1000-50=950, |950-100|>=1 -> energy increased branch
          [], // 6 UPDATE idle accrue (energy increased)
          // active sessions cost loop:
          [
            {
              id: 'ses_1',
              transaction_id: 'tx-1',
              tariff_id: 'trf_1',
              driver_id: 'drv_1',
              started_at: new Date(Date.now() - 3_600_000).toISOString(),
              energy_delivered_wh: 950,
              current_cost_cents: 0,
              currency: 'USD',
              tariff_price_per_kwh: '0.25',
              tariff_price_per_minute: '0',
              tariff_price_per_session: '0',
              tariff_idle_fee_price_per_minute: '0',
              tariff_tax_rate: '0',
              idle_started_at: null,
              idle_minutes: 0,
              ocpp_protocol: 'ocpp2.1',
            },
          ], // 7 active sessions
          [{ site_id: null }], // 8 resolveSiteId
        );
        mockPriceSessionAt.mockResolvedValueOnce(costBreakdown(24));
        await emit('ocpp.MeterValues', 'CS-1', {
          stationId: 'CS-1',
          evseId: 0,
          transactionId: 'tx-1',
          source,
          meterValues: [
            {
              timestamp: '2026-01-01T01:00:00Z',
              sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: 1000 }],
            },
          ],
        });
        // The session page refreshes on OCPP 1.6 meter values (sessions:read);
        // a TransactionEvent reading is announced by the transaction projector.
        const updates = (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls
          .filter((c) => c[0] === 'csms_events')
          .map((c) => JSON.parse(c[1] as string) as Record<string, unknown>)
          .filter((m) => m['eventType'] === 'session.updated');
        expect(updates).toEqual(
          count === 0
            ? []
            : [
                {
                  eventType: 'session.updated',
                  stationId: expect.any(String),
                  siteId: null,
                  sessionId: 'ses_1',
                },
              ],
        );
      },
    );

    it('inserts energy reading, updates cost, and dispatches CostUpdated (2.0.1)', async () => {
      mockGetDataPlanValues.mockResolvedValue(planValues({ meterValueInterval: 60 }));
      await setup();
      setupSqlResults(
        STA, // 0 resolveStationUuid
        [{ id: 'ses_1' }], // 1 resolveMeterValueSession by transactionId
        [], // 2 INSERT meter_values (count 1, success)
        [{ id: 'ses_mv', energy_delivered_wh: 100, meter_start: '50' }], // 3 prev energy/meter_start
        [{ energy_delivered_wh: 100, meter_start: '50' }], // SELECT register state FOR UPDATE
        [], // 5 UPDATE energy_delivered_wh
        // existingMeterStart='50', prevEnergyWh=100 -> newEnergyWh=1000-50=950, |950-100|>=1 -> energy increased branch
        [], // 6 UPDATE idle accrue (energy increased)
        // active sessions cost loop:
        [
          {
            id: 'ses_1',
            transaction_id: 'tx-1',
            tariff_id: 'trf_1',
            driver_id: 'drv_1',
            started_at: new Date(Date.now() - 3_600_000).toISOString(),
            energy_delivered_wh: 950,
            current_cost_cents: 0,
            currency: 'USD',
            tariff_price_per_kwh: '0.25',
            tariff_price_per_minute: '0',
            tariff_price_per_session: '0',
            tariff_idle_fee_price_per_minute: '0',
            tariff_tax_rate: '0',
            idle_started_at: null,
            idle_minutes: 0,
            ocpp_protocol: 'ocpp2.0.1',
          },
        ], // 7 active sessions
        [{ site_id: null }], // 8 resolveSiteId
      );
      mockPriceSessionAt.mockResolvedValueOnce(costBreakdown(24));
      await emit('ocpp.MeterValues', 'CS-1', {
        stationId: 'CS-1',
        evseId: 0,
        transactionId: 'tx-1',
        source: 'TransactionEvent',
        meterValues: [
          {
            timestamp: '2026-01-01T01:00:00Z',
            sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: 1000 }],
          },
        ],
      });
      expect(findSql(/INSERT INTO meter_values/)).toBeDefined();
      expect(mockStoreRunningCost).toHaveBeenCalledWith(
        expect.anything(),
        'ses_1',
        expect.objectContaining({ grossCents: 24 }),
      );
      const cost = (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c) => c[0] === 'ocpp_commands' && (c[1] as string).includes('CostUpdated'),
      );
      expect(cost.length).toBe(1);
    });

    describe('prepaid credit (cost ceiling)', () => {
      const costSession = (
        ocppProtocol: string,
        costCeilingCents: number | null,
        currentCostCents = 0,
      ) => ({
        id: 'ses_1',
        transaction_id: '1001',
        tariff_id: 'trf_1',
        driver_id: 'drv_1',
        token_id: 'dtk_1',
        energy_delivered_wh: 950,
        current_cost_cents: currentCostCents,
        cost_ceiling_cents: costCeilingCents,
        idle_started_at: null,
        idle_minutes: 0,
        ocpp_protocol: ocppProtocol,
      });
      // The cost assembly (mocked) bills 24 cents.
      beforeEach(() => {
        mockPriceSessionAt.mockResolvedValue(costBreakdown(24));
      });
      afterEach(() => {
        mockPriceSessionAt.mockResolvedValue(costBreakdown(1500));
      });
      const base = [
        STA, // resolveStationUuid
        [{ id: 'ses_1' }], // resolveMeterValueSession
        [], // INSERT meter_values
        [{ id: 'ses_mv', energy_delivered_wh: 100, meter_start: '50' }], // prev energy/meter_start
        [{ energy_delivered_wh: 100, meter_start: '50' }], // SELECT register state FOR UPDATE
        [], // UPDATE energy_delivered_wh
        [], // UPDATE idle accrue
      ];
      const emitReading = () =>
        emit('ocpp.MeterValues', 'CS-1', {
          stationId: 'CS-1',
          evseId: 0,
          transactionId: '1001',
          source: 'TransactionEvent',
          meterValues: [
            {
              timestamp: '2026-01-01T01:00:00Z',
              sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: 1000 }],
            },
          ],
        });
      const stopCommands = () =>
        (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls.filter(
          (c) => c[0] === 'ocpp_commands' && (c[1] as string).includes('RequestStopTransaction'),
        );

      it('stops an OCPP 1.6 transaction once the cost reaches the credit', async () => {
        await setup();
        setupSqlResults(
          ...base,
          [costSession('ocpp1.6', 20)], // active sessions
          [{ id: 'ses_1' }], // claim the stop
          [{ site_id: null }], // resolveSiteId
        );

        await emitReading();

        const claim = findSql(/stopped_reason IS NULL/);
        expect(claim?.values).toContain('PrepaidCreditExhausted');
        const stops = stopCommands();
        expect(stops).toHaveLength(1);
        expect(JSON.parse(stops[0]?.[1] as string)).toMatchObject({
          stationId: 'CS-1',
          action: 'RequestStopTransaction',
          payload: { transactionId: '1001' },
        });
        // The session is not faulted: the StopTransaction settles the balance.
        expect(findSql(/SET status = 'faulted'/)).toBeUndefined();
      });

      it('sends the stop only once (the session was already claimed)', async () => {
        await setup();
        setupSqlResults(...base, [costSession('ocpp1.6', 20)], [], [{ site_id: null }]);

        await emitReading();

        expect(findSql(/stopped_reason IS NULL/)).toBeDefined();
        expect(stopCommands()).toHaveLength(0);
      });

      it('keeps charging while the cost is below the credit', async () => {
        await setup();
        setupSqlResults(...base, [costSession('ocpp1.6', 5000)], [{ site_id: null }]);

        await emitReading();

        expect(findSql(/stopped_reason IS NULL/)).toBeUndefined();
        expect(stopCommands()).toHaveLength(0);
      });

      it('stops an OCPP 2.0.1 transaction once the cost reaches the credit (no transactionLimit)', async () => {
        await setup();
        setupSqlResults(
          ...base,
          [costSession('ocpp2.0.1', 20)],
          [{ id: 'ses_1' }], // claim the stop
          [{ site_id: null }],
        );

        await emitReading();

        expect(findSql(/stopped_reason IS NULL/)?.values).toContain('PrepaidCreditExhausted');
        expect(stopCommands()).toHaveLength(1);
      });

      it('leaves an OCPP 2.1 transaction to the station limit at the reading that reaches the credit', async () => {
        await setup();
        setupSqlResults(...base, [costSession('ocpp2.1', 24, 20)], [{ site_id: null }]);

        await emitReading();

        expect(findSql(/stopped_reason IS NULL/)).toBeUndefined();
        expect(stopCommands()).toHaveLength(0);
      });

      it('keeps an OCPP 2.1 transaction the station suspended at its cost limit open', async () => {
        await setup();
        setupSqlResults(
          ...base,
          [costSession('ocpp2.1', 24, 24)], // the credit was reached at an earlier reading
          [{ '?column?': 1 }], // the station reported CostLimitReached
          [{ site_id: null }],
        );

        await emitReading();

        expect(findSql(/stopped_reason IS NULL/)).toBeUndefined();
        expect(stopCommands()).toHaveLength(0);
      });

      it('stops an OCPP 2.1 transaction still running past the credit without CostLimitReached', async () => {
        await setup();
        setupSqlResults(
          ...base,
          [costSession('ocpp2.1', 24, 24)],
          [], // no CostLimitReached (the station ignores or does not support maxCost)
          [{ id: 'ses_1' }], // claim the stop
          [{ site_id: null }],
        );

        await emitReading();

        expect(findSql(/stopped_reason IS NULL/)?.values).toContain('PrepaidCreditExhausted');
        expect(stopCommands()).toHaveLength(1);
      });
    });

    describe('guest hold (cost ceiling)', () => {
      const guestSession = (
        ocppProtocol: string,
        costCeilingCents: number | null,
        currentCostCents: number,
      ) => ({
        id: 'ses_1',
        transaction_id: '1001',
        tariff_id: 'trf_1',
        driver_id: null,
        energy_delivered_wh: 950,
        current_cost_cents: currentCostCents,
        cost_ceiling_cents: costCeilingCents,
        idle_started_at: null,
        idle_minutes: 0,
        ocpp_protocol: ocppProtocol,
        token_id: null,
      });
      // The cost assembly (mocked) bills the ceiling: 24 cents.
      beforeEach(() => {
        mockPriceSessionAt.mockResolvedValue({ ...costBreakdown(24), pricedGrossCents: 31 });
      });
      afterEach(() => {
        mockPriceSessionAt.mockResolvedValue(costBreakdown(1500));
      });
      const base = [
        STA, // resolveStationUuid
        [{ id: 'ses_1' }], // resolveMeterValueSession
        [], // INSERT meter_values
        [{ id: 'ses_mv', energy_delivered_wh: 100, meter_start: '50' }], // prev energy/meter_start
        [{ energy_delivered_wh: 100, meter_start: '50' }], // SELECT register state FOR UPDATE
        [], // UPDATE energy_delivered_wh
        [], // UPDATE idle accrue
      ];
      const emitReading = () =>
        emit('ocpp.MeterValues', 'CS-1', {
          stationId: 'CS-1',
          evseId: 0,
          transactionId: '1001',
          source: 'TransactionEvent',
          meterValues: [
            {
              timestamp: '2026-01-01T01:00:00Z',
              sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: 1000 }],
            },
          ],
        });
      const stopCommands = () =>
        (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls.filter(
          (c) => c[0] === 'ocpp_commands' && (c[1] as string).includes('RequestStopTransaction'),
        );

      it('stops an OCPP 1.6 transaction once the cost reaches the hold', async () => {
        await setup();
        setupSqlResults(
          ...base,
          [guestSession('ocpp1.6', 24, 20)], // active sessions
          [{ id: 'ses_1' }], // claim the stop
          [{ site_id: null }], // resolveSiteId
        );

        await emitReading();

        const claim = findSql(/stopped_reason IS NULL/);
        expect(claim?.values).toContain('GuestHoldExhausted');
        const stops = stopCommands();
        expect(stops).toHaveLength(1);
        expect(JSON.parse(stops[0]?.[1] as string)).toMatchObject({
          action: 'RequestStopTransaction',
          payload: { transactionId: '1001' },
        });
        // The station ends the transaction, which settles the hold.
        expect(findSql(/SET status = 'faulted'/)).toBeUndefined();
        expect(findSql(/trigger_reason = 'CostLimitReached'/)).toBeUndefined();
      });

      it('keeps an OCPP 1.6 transaction charging below the hold', async () => {
        await setup();
        setupSqlResults(...base, [guestSession('ocpp1.6', 5000, 20)], [{ site_id: null }]);

        await emitReading();

        expect(findSql(/stopped_reason IS NULL/)).toBeUndefined();
        expect(stopCommands()).toHaveLength(0);
      });

      it('leaves an OCPP 2.1 transaction to the station limit at the reading that reaches the hold', async () => {
        await setup();
        setupSqlResults(...base, [guestSession('ocpp2.1', 24, 20)], [{ site_id: null }]);

        await emitReading();

        expect(findSql(/trigger_reason = 'CostLimitReached'/)).toBeUndefined();
        expect(stopCommands()).toHaveLength(0);
      });

      it('keeps an OCPP 2.1 transaction the station suspended at its cost limit open', async () => {
        await setup();
        setupSqlResults(
          ...base,
          [guestSession('ocpp2.1', 24, 24)], // the hold was reached at an earlier reading
          [{ '?column?': 1 }], // the station reported CostLimitReached
          [{ site_id: null }],
        );

        await emitReading();

        expect(findSql(/trigger_reason = 'CostLimitReached'/)).toBeDefined();
        expect(findSql(/stopped_reason IS NULL/)).toBeUndefined();
        expect(stopCommands()).toHaveLength(0);
      });

      it('stops an OCPP 2.1 transaction still running past the hold without CostLimitReached', async () => {
        await setup();
        setupSqlResults(
          ...base,
          [guestSession('ocpp2.1', 24, 24)],
          [], // no CostLimitReached from the station
          [{ id: 'ses_1' }], // claim the stop
          [{ site_id: null }],
        );

        await emitReading();

        expect(findSql(/stopped_reason IS NULL/)?.values).toContain('GuestHoldExhausted');
        expect(stopCommands()).toHaveLength(1);
      });

      it('does not stop a session without a ceiling', async () => {
        await setup();
        setupSqlResults(...base, [guestSession('ocpp1.6', null, 20)], [{ site_id: null }]);

        await emitReading();

        expect(stopCommands()).toHaveLength(0);
      });
    });

    describe('fleet credit (account cost ceiling, plan S8)', () => {
      // An account driver's RFID card: the session has a token, but the
      // ceiling is the fleet credit it reserved, not a prepaid credit.
      const accountSession = (
        ocppProtocol: string,
        costCeilingCents: number | null,
        currentCostCents: number,
        fleetLimitCents: number | null = 10_000,
      ) => ({
        id: 'ses_1',
        transaction_id: '1001',
        tariff_id: 'trf_1',
        driver_id: 'drv_1',
        token_id: 'dtk_1',
        energy_delivered_wh: 950,
        current_cost_cents: currentCostCents,
        cost_ceiling_cents: costCeilingCents,
        idle_started_at: null,
        idle_minutes: 0,
        ocpp_protocol: ocppProtocol,
        billing_mode: 'account',
        billing_fleet_id: 'flt_1',
        fleet_credit_limit_cents: fleetLimitCents,
        money_limited: fleetLimitCents != null,
      });
      const credit = (level: 'ok' | 'warning' | 'reached') => ({
        fleetId: 'flt_1',
        fleetName: 'Acme',
        limitCents: 10_000,
        warningPercent: 80,
        exposure: {
          unbilledCents: 0,
          invoicedCents: 0,
          runningCents: 24,
          totalCents: 24,
          currency: 'USD',
        },
        level,
        remainingCents: 0,
      });
      beforeEach(() => {
        mockPriceSessionAt.mockResolvedValue(costBreakdown(24));
        mockReadFleetCreditLimit.mockReset();
        mockReadFleetCreditLimit.mockResolvedValue(credit('ok'));
        mockDispatchFleetCreditNotices.mockClear();
        mockFleetCreditNoticesClaimed.mockReset();
        mockFleetCreditNoticesClaimed.mockResolvedValue(false);
        mockChargeUnderLimits.mockReset();
        mockChargeUnderLimits.mockResolvedValue({ breakdown: costBreakdown(24), stopFor: null });
      });
      afterEach(() => {
        mockPriceSessionAt.mockResolvedValue(costBreakdown(1500));
      });
      const base = [
        STA, // resolveStationUuid
        [{ id: 'ses_1' }], // resolveMeterValueSession
        [], // INSERT meter_values
        [{ id: 'ses_mv', energy_delivered_wh: 100, meter_start: '50' }], // prev energy/meter_start
        [{ energy_delivered_wh: 100, meter_start: '50' }], // SELECT register state FOR UPDATE
        [], // UPDATE energy_delivered_wh
        [], // UPDATE idle accrue
      ];
      const emitReading = () =>
        emit('ocpp.MeterValues', 'CS-1', {
          stationId: 'CS-1',
          evseId: 0,
          transactionId: '1001',
          source: 'TransactionEvent',
          meterValues: [
            {
              timestamp: '2026-01-01T01:00:00Z',
              sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: 1000 }],
            },
          ],
        });
      const stopCommands = () =>
        (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls.filter(
          (c) => c[0] === 'ocpp_commands' && (c[1] as string).includes('RequestStopTransaction'),
        );

      it.each(['ocpp1.6', 'ocpp2.1'])(
        'stops an %s transaction when the limit decides so',
        async (protocol) => {
          mockChargeUnderLimits.mockResolvedValue({
            breakdown: costBreakdown(20),
            stopFor: 'fleet_credit',
          });
          await setup();
          setupSqlResults(
            ...base,
            [accountSession(protocol, 20, 0)], // active sessions
            [{ id: 'ses_1', driver_id: 'drv_1' }], // claim the stop
            [], // station message settings
            [{ driver_id: 'drv_1', fleet_name: 'Acme', site_name: null }], // notice read
            [{ site_id: null }], // resolveSiteId
          );

          await emitReading();

          // The price is stored by the limit, up to what it leaves.
          expect(mockChargeUnderLimits).toHaveBeenCalledWith(
            expect.anything(),
            'ses_1',
            expect.objectContaining({ grossCents: 24 }),
            { measuredAt: expect.any(Date) as Date, stopAt: expect.any(Date) as Date },
          );
          expect(findSql(/stopped_reason IS NULL/)?.values).toContain('AccountCreditLimit');
          expect(stopCommands()).toHaveLength(1);
          // Billed up to the limit, not faulted: the station's end settles it.
          expect(findSql(/SET status = 'faulted'/)).toBeUndefined();
        },
      );

      it('goes on while the limit leaves room, whatever its ceiling says', async () => {
        await setup();
        setupSqlResults(...base, [accountSession('ocpp1.6', 20, 0)], [{ site_id: null }]);

        await emitReading();

        expect(findSql(/stopped_reason IS NULL/)).toBeUndefined();
        expect(stopCommands()).toHaveLength(0);
      });

      it('sends the fleet credit notices when the running cost passes the warning', async () => {
        mockReadFleetCreditLimit.mockResolvedValue(credit('warning'));
        await setup();
        setupSqlResults(...base, [accountSession('ocpp1.6', 5000, 0)], [{ site_id: null }]);

        await emitReading();
        await vi.waitFor(() => {
          expect(mockDispatchFleetCreditNotices).toHaveBeenCalledTimes(1);
        });

        expect(mockReadFleetCreditLimit).toHaveBeenCalledWith(expect.anything(), 'flt_1');
        expect(mockDispatchFleetCreditNotices.mock.calls[0]?.[0]).toMatchObject({
          fleetId: 'flt_1',
          level: 'warning',
        });
        expect(stopCommands()).toHaveLength(0);
      });

      it('sends no fleet notice below the warning', async () => {
        await setup();
        setupSqlResults(...base, [accountSession('ocpp1.6', 5000, 0)], [{ site_id: null }]);

        await emitReading();
        await vi.waitFor(() => {
          expect(mockReadFleetCreditLimit).toHaveBeenCalledTimes(1);
        });

        expect(mockDispatchFleetCreditNotices).not.toHaveBeenCalled();
      });

      it('reads no fleet credit for a fleet without a limit or an unchanged cost', async () => {
        await setup();
        setupSqlResults(...base, [accountSession('ocpp1.6', null, 0, null)], [{ site_id: null }]);
        await emitReading();

        await setup();
        setupSqlResults(...base, [accountSession('ocpp1.6', 5000, 24)], [{ site_id: null }]);
        await emitReading();

        expect(mockReadFleetCreditLimit).not.toHaveBeenCalled();
      });
    });

    it('flat energy reading marks session idle (Power not changing)', async () => {
      await setup();
      setupSqlResults(
        STA, // 0
        [{ id: 'ses_1' }], // 1 session
        [], // 2 INSERT meter_values
        [
          {
            id: 'ses_mv',
            energy_delivered_wh: 100,
            meter_start: '50',
            last_rise_at: '2026-01-01T00:59:00Z',
          },
        ], // 3 prev
        [{ energy_delivered_wh: 100, meter_start: '50', last_rise_at: '2026-01-01T00:59:00Z' }], // SELECT register state FOR UPDATE
        [], // 5 UPDATE energy
        // newEnergyWh = 150-50 = 100 == prevEnergyWh -> flat -> mark idle
        [], // 6 UPDATE idle_started_at
        [], // 7 active sessions (empty)
        [{ site_id: null }], // 8 resolveSiteId
      );
      await emit('ocpp.MeterValues', 'CS-1', {
        stationId: 'CS-1',
        evseId: 0,
        transactionId: 'tx-1',
        source: 'TransactionEvent',
        meterValues: [
          {
            timestamp: '2026-01-01T01:00:00Z',
            sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: 150 }],
          },
        ],
      });
      const idleUpdate = sqlCalls.find(
        (c) =>
          /SET idle_started_at/.test(c.strings.join(' ')) &&
          /idle_started_at IS NULL/.test(c.strings.join(' ')),
      );
      expect(idleUpdate).toBeDefined();
      // A reading older than the newest status of the EVSE (offline replay) opens nothing.
      expect(idleUpdate!.strings.join('?')).toContain('c.status_reported_at > ?::timestamptz');
      expect(idleUpdate!.values).toContain('2026-01-01T01:00:00Z');
    });

    it('Power.Active.Import = 0 marks idle; nonzero accrues idle', async () => {
      await setup();
      setupSqlResults(
        STA,
        [{ id: 'ses_1' }], // session
        [], // INSERT meter_values
        [], // UPDATE idle_started_at (power 0)
        [], // active sessions empty
        [{ site_id: null }], // resolveSiteId
      );
      await emit('ocpp.MeterValues', 'CS-1', {
        stationId: 'CS-1',
        evseId: 0,
        transactionId: 'tx-1',
        source: 'TransactionEvent',
        meterValues: [
          {
            timestamp: '2026-01-01T01:00:00Z',
            sampledValue: [{ measurand: 'Power.Active.Import', value: 0 }],
          },
        ],
      });
      const idleOpen = findSql(/SET idle_started_at/);
      expect(idleOpen).toBeDefined();
      // A reading older than the newest status of the EVSE (offline replay) opens nothing.
      expect(idleOpen!.strings.join('?')).toContain('c.status_reported_at > ?::timestamptz');
    });

    it('a nonzero power reading closes an idle period only when it is not older than the status', async () => {
      await setup();
      setupSqlResults(
        STA,
        [{ id: 'ses_1' }], // session
        [], // INSERT meter_values
        [], // UPDATE idle_minutes (power resumed)
        [], // active sessions empty
        [{ site_id: null }], // resolveSiteId
      );
      await emit('ocpp.MeterValues', 'CS-1', {
        stationId: 'CS-1',
        evseId: 0,
        transactionId: 'tx-1',
        source: 'TransactionEvent',
        meterValues: [
          {
            timestamp: '2026-01-01T01:00:00Z',
            sampledValue: [{ measurand: 'Power.Active.Import', value: 7000 }],
          },
        ],
      });
      const idleClose = findSql(/SET idle_minutes/);
      expect(idleClose).toBeDefined();
      expect(idleClose!.strings.join('?')).toContain('c.status_reported_at > ?::timestamptz');
    });

    it('re-resolves station and re-inserts when first meter_values insert conflicts', async () => {
      await setup();
      setupSqlResults(
        STA, // resolveStationUuid
        [{ id: 'ses_1' }], // session
        EMPTY, // INSERT meter_values count 0 (conflict / stale)
        STA, // re-resolveStationUuid after invalidate
        [], // 2nd INSERT meter_values
        [], // active sessions empty
        [{ site_id: null }], // resolveSiteId
      );
      await emit('ocpp.MeterValues', 'CS-1', {
        stationId: 'CS-1',
        evseId: 0,
        transactionId: 'tx-1',
        source: 'TransactionEvent',
        meterValues: [{ timestamp: 't', sampledValue: [{ measurand: 'Voltage', value: 230 }] }],
      });
      // Two meter_values insert statements recorded
      const inserts = sqlCalls.filter((c) => /INSERT INTO meter_values/.test(c.strings.join(' ')));
      expect(inserts.length).toBe(2);
    });
  });

  // ---- ocpp.FirmwareStatusNotification ----

  describe('ocpp.FirmwareStatusNotification', () => {
    it('clears the firmware state on Installed and upserts firmware (2.1 path), no campaign', async () => {
      await setup();
      // firmware upsert, firmware_state UPDATE, availability recompute (unchanged)
      setupSqlResults(STA, [{ campaign_id: null }], [], []);
      await emit('ocpp.FirmwareStatusNotification', 'CS-1', { status: 'Installed', requestId: 5 });
      expect(findSql(/SET firmware_state = /)?.values[0]).toBeNull();
      expect(findSql(/SET availability = /)).toBeDefined();
      expect(findSql(/INSERT INTO firmware_updates .* ON CONFLICT/s)).toBeDefined();
      // No campaign linked -> no campaign station update
      expect(findSql(/UPDATE firmware_campaign_stations/)).toBeUndefined();
    });

    it('marks the Charging Limit Check out of date on Installed only', async () => {
      await setup();
      mockMarkLimitChecksOutOfDate.mockClear();
      setupSqlResults(STA, [{ campaign_id: null }], [], []);
      await emit('ocpp.FirmwareStatusNotification', 'CS-1', { status: 'Installed', requestId: 5 });
      expect(mockMarkLimitChecksOutOfDate).toHaveBeenCalledWith(expect.anything(), 'sta_0001');
      mockMarkLimitChecksOutOfDate.mockClear();
      setupSqlResults(STA, [{ campaign_id: null }], []);
      await emit('ocpp.FirmwareStatusNotification', 'CS-1', {
        status: 'Downloading',
        requestId: 6,
      });
      expect(mockMarkLimitChecksOutOfDate).not.toHaveBeenCalled();
    });

    it('records a failed install on InstallationFailed', async () => {
      await setup();
      setupSqlResults(STA, [{ campaign_id: null }], [], []);
      await emit('ocpp.FirmwareStatusNotification', 'CS-1', {
        status: 'InstallationFailed',
        requestId: 6,
      });
      expect(findSql(/SET firmware_state = /)?.values[0]).toBe('failed');
    });

    // The clock ended the update (CommandTimeout), but the station runs it.
    it.each([
      ['Installing', 'installing', false],
      ['InstallationFailed', 'failed', false],
      ['Installed', null, true],
    ])('sets the station state on a late %s and changes no campaign', async (...args) => {
      const [status, state, outOfDate] = args;
      await setup();
      mockMarkLimitChecksOutOfDate.mockClear();
      // The upsert finds a finished update, the late report is recorded.
      setupSqlResults(STA, EMPTY, [{}], [], []);
      await emit('ocpp.FirmwareStatusNotification', 'CS-1', { status, requestId: 9 });
      expect(findSql(/lateStatus/)?.values).toContain(status);
      expect(findSql(/SET firmware_state = /)?.values[0]).toBe(state);
      expect(mockMarkLimitChecksOutOfDate).toHaveBeenCalledTimes(outOfDate ? 1 : 0);
      expect(findSql(/UPDATE firmware_campaign_stations/)).toBeUndefined();
    });

    it('ignores a late report on an update that finished', async () => {
      await setup();
      setupSqlResults(STA, EMPTY, EMPTY);
      await emit('ocpp.FirmwareStatusNotification', 'CS-1', { status: 'Installing', requestId: 9 });
      expect(findSql(/lateStatus/)).toBeDefined();
      expect(findSql(/SET firmware_state = /)).toBeUndefined();
    });

    it('records an install in progress on Installing', async () => {
      await setup();
      setupSqlResults(STA, [{ campaign_id: null }], [], []);
      await emit('ocpp.FirmwareStatusNotification', 'CS-1', {
        status: 'Installing',
        requestId: 7,
      });
      expect(findSql(/SET firmware_state = /)?.values[0]).toBe('installing');
    });

    it.each(['Idle', 'DownloadFailed'])(
      'ends an install in progress on %s but keeps a failed install',
      async (status) => {
        await setup();
        // Idle persists nothing; DownloadFailed upserts its row first.
        setupSqlResults(
          STA,
          ...(status === 'Idle' ? [] : [[{ campaign_id: null }]]),
          [],
          [],
          [{ id: 'sta_1' }],
          [{ site_id: null }],
        );
        await emit('ocpp.FirmwareStatusNotification', 'CS-1', { status, requestId: 11 });
        const clear = findSql(/SET firmware_state = NULL/);
        expect(clear?.strings.join(' ')).toContain("firmware_state = 'installing'");
        expect(findSql(/SET firmware_state = 'failed'/)).toBeUndefined();
        const published = (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls.map(
          (c) => c[1] as string,
        );
        expect(published.some((p) => p.includes('station.status'))).toBe(true);
      },
    );

    it('leaves the firmware state alone for a download in progress', async () => {
      await setup();
      setupSqlResults(STA, [{ campaign_id: null }]);
      await emit('ocpp.FirmwareStatusNotification', 'CS-1', {
        status: 'Downloading',
        requestId: 12,
      });
      expect(findSql(/SET firmware_state/)).toBeUndefined();
      expect(findSql(/SET availability/)).toBeUndefined();
    });

    it('ignores a late report for a finished update (P5)', async () => {
      await setup();
      // The upsert's terminal guard matched nothing: the row already finished, and not by the clock.
      setupSqlResults(STA, [], EMPTY);
      await emit('ocpp.FirmwareStatusNotification', 'CS-1', {
        status: 'Installing',
        requestId: 13,
      });
      const upsert = findSql(/INSERT INTO firmware_updates .* ON CONFLICT/s);
      expect(upsert?.strings.join(' ')).toMatch(/<> ALL/);
      expect(findSql(/SET firmware_state/)).toBeUndefined();
      expect(findSql(/firmware_campaign_stations/)).toBeUndefined();
    });

    it('persists nothing for Idle, which belongs to no update', async () => {
      await setup();
      setupSqlResults(STA, [], [], []);
      await emit('ocpp.FirmwareStatusNotification', 'CS-1', { status: 'Idle' });
      expect(findSql(/firmware_updates/)).toBeUndefined();
    });

    it('records the statusInfo and maps InstallRebooting to installing', async () => {
      await setup();
      setupSqlResults(STA, [{ campaign_id: 'fwc_3' }], [], EMPTY);
      await emit('ocpp.FirmwareStatusNotification', 'CS-1', {
        status: 'InstallRebooting',
        requestId: 14,
        statusInfo: { reasonCode: 'Reboot' },
      });
      const upsert = findSql(/INSERT INTO firmware_updates .* ON CONFLICT/s);
      expect(JSON.stringify(upsert?.values)).toContain('Reboot');
      expect(findSql(/UPDATE firmware_campaign_stations/)?.values).toContain('installing');
    });

    it('1.6 path: updates most recent non-terminal firmware row', async () => {
      await setup();
      setupSqlResults(STA, EMPTY, [{ campaign_id: null }]); // no late report, UPDATE returns a row
      await emit('ocpp.FirmwareStatusNotification', 'CS-1', { status: 'Downloading' });
      expect(findSql(/UPDATE firmware_updates\s+SET status/)).toBeDefined();
      expect(findSql(/INSERT INTO firmware_updates/)).toBeUndefined();
    });

    it('1.6 path: inserts when no non-terminal row exists', async () => {
      await setup();
      setupSqlResults(STA, EMPTY, []); // no late report, UPDATE returns empty (length 0)
      await emit('ocpp.FirmwareStatusNotification', 'CS-1', { status: 'Downloaded' });
      expect(findSql(/INSERT INTO firmware_updates/)).toBeDefined();
    });

    it('updates campaign station status and auto-completes campaign with audit', async () => {
      await setup();
      setupSqlResults(
        STA,
        [{ campaign_id: 'fwc_1' }], // upsert firmware_updates RETURNING
        [], // UPDATE charging_stations firmware_state (Installed)
        [], // SELECT charging_stations FOR UPDATE (availability lock)
        [], // availability recompute (unchanged)
        [], // UPDATE firmware_campaign_stations
        [{ id: 'fwc_1' }], // UPDATE firmware_campaigns RETURNING (completed)
      );
      await emit('ocpp.FirmwareStatusNotification', 'CS-1', { status: 'Installed', requestId: 9 });
      expect(findSql(/UPDATE firmware_campaign_stations/)).toBeDefined();
      expect(findSql(/UPDATE firmware_campaigns\s+SET status = 'completed'/)).toBeDefined();
      expect(mockWriteAudit).toHaveBeenCalledWith(
        expect.objectContaining({ idColumn: 'campaign_id' }),
        expect.objectContaining({ action: 'completed', actor: 'ocpp' }),
      );
      const publishes = (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls.map(
        (c) => c[1] as string,
      );
      expect(publishes.some((p) => p.includes('firmwareCampaign.completed'))).toBe(true);
    });

    it('updates campaign station status but does not complete when stations pending', async () => {
      await setup();
      setupSqlResults(
        STA,
        [{ campaign_id: 'fwc_2' }], // upsert RETURNING
        [], // UPDATE firmware_state (DownloadFailed ends an install in progress)
        [], // SELECT charging_stations FOR UPDATE (availability lock)
        [], // availability recompute (unchanged)
        [], // UPDATE firmware_campaign_stations
        EMPTY, // UPDATE firmware_campaigns -> count 0 (not all terminal)
      );
      await emit('ocpp.FirmwareStatusNotification', 'CS-1', {
        status: 'DownloadFailed',
        requestId: 10,
      });
      expect(findSql(/UPDATE firmware_campaign_stations/)).toBeDefined();
      expect(mockWriteAudit).not.toHaveBeenCalled();
      expect(csmsEvents('station.firmware')).toEqual(stationRefresh('station.firmware'));
    });
  });

  // ---- ocpp.SecurityEventNotification critical auto-disable ----

  describe('ocpp.SecurityEventNotification', () => {
    it('inserts a security_event and notifies for a non-critical type', async () => {
      await setup();
      setupSqlResults(STA, [], [{ site_id: 'site-1' }]);
      await emit('ocpp.SecurityEventNotification', 'CS-1', {
        type: 'StartupOfTheDevice',
        timestamp: 't',
      });
      expect(findSql(/INSERT INTO security_events/)).toBeDefined();
      // non-critical -> no disable
      expect(findSql(/SET disabled_reason = 'security'/)).toBeUndefined();
    });

    it('auto-disables station and writes audit when critical and toggle enabled', async () => {
      mockIsAutoDisableOnCritical.mockResolvedValue(true);
      await setup();
      setupSqlResults(
        STA,
        [], // INSERT security_events
        [{ availability: 'available', disabled_reason: null }], // prior state
        [], // UPDATE disabled_reason
        [], // SELECT charging_stations FOR UPDATE (availability lock)
        [{ id: 'sta_1' }], // availability recompute (changed)
        [{ site_id: 'site-1' }], // resolveSiteId (station.status)
        [{ site_id: 'site-1' }], // resolveSiteId (station.securityEvent)
      );
      // FirmwareSignatureVerificationFailed is a critical security event
      await emit('ocpp.SecurityEventNotification', 'CS-1', {
        type: 'InvalidFirmwareSignature',
        timestamp: 't',
      });
      expect(findSql(/SET disabled_reason = 'security'/)).toBeDefined();
      const published = (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls.map(
        (c) => c[1] as string,
      );
      expect(published.some((p) => p.includes('station.status'))).toBe(true);
      const command = (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls.find(
        (c) => c[0] === 'ocpp_commands',
      );
      expect(JSON.parse(command?.[1] as string)).toMatchObject({
        stationId: 'CS-1',
        action: 'ChangeAvailability',
        payload: { operationalStatus: 'Inoperative' },
      });
      expect(mockWriteAudit).toHaveBeenCalledWith(
        { table: { __table: 'station_audit_log' }, idColumn: 'station_id' },
        expect.objectContaining({
          action: 'updated',
          actor: 'system',
          before: { availability: 'available' },
          after: { availability: 'unavailable' },
        }),
        undefined,
        expect.anything(),
      );
    });

    it('critical but already disabled: no audit', async () => {
      mockIsAutoDisableOnCritical.mockResolvedValue(true);
      await setup();
      setupSqlResults(
        STA,
        [], // INSERT
        [{ availability: 'unavailable', disabled_reason: 'operator' }], // already disabled
        [{ site_id: null }],
      );
      await emit('ocpp.SecurityEventNotification', 'CS-1', {
        type: 'InvalidFirmwareSignature',
      });
      expect(mockWriteAudit).not.toHaveBeenCalled();
      // Already disabled: the station was told when that happened.
      expect(
        (mockPubSub.publish as ReturnType<typeof vi.fn>).mock.calls.some(
          (c) => c[0] === 'ocpp_commands',
        ),
      ).toBe(false);
    });

    it('critical but toggle disabled: no flip', async () => {
      mockIsAutoDisableOnCritical.mockResolvedValue(false);
      await setup();
      setupSqlResults(STA, [], [{ site_id: null }]);
      await emit('ocpp.SecurityEventNotification', 'CS-1', { type: 'InvalidFirmwareSignature' });
      expect(findSql(/SET disabled_reason = 'security'/)).toBeUndefined();
    });
  });

  // ---- ocpp.NotifySettlement ----

  describe('ocpp.NotifySettlement', () => {
    it('skips when required fields missing', async () => {
      await setup();
      setupSqlResults();
      await emit('ocpp.NotifySettlement', 'CS-1', { transactionId: 'tx-1' });
      expect(sqlCalls.length).toBe(0);
      expect(mockLoggerWarn).toHaveBeenCalled();
    });

    it('returns when session not found', async () => {
      await setup();
      setupSqlResults([]); // session lookup empty
      await emit('ocpp.NotifySettlement', 'CS-1', { transactionId: 'tx-1', settlementAmount: 10 });
      expect(mockRecordTerminalSettlement).not.toHaveBeenCalled();
    });

    it('inserts payment record, notifies SSE and driver', async () => {
      await setup();
      setupSqlResults(
        [{ id: 'ses_1', driver_id: 'drv_1', station_id: 'sta_1', currency: 'USD' }], // session lookup
        [{ name: 'Site A' }], // resolveSiteName
      );
      await emit('ocpp.NotifySettlement', 'CS-1', {
        transactionId: 'tx-1',
        settlementAmount: 12.5,
      });
      expect(mockRecordTerminalSettlement).toHaveBeenCalledWith(
        {
          sessionId: 'ses_1',
          driverId: 'drv_1',
          currency: 'USD',
          capturedCents: 1250, // 12.50 -> cents
          status: undefined,
          statusInfo: null,
          pspRef: null,
        },
        expect.objectContaining({ actor: { actor: 'ocpp', actorLabel: 'NotifySettlement' } }),
      );
      expect(mockDispatchDriver).toHaveBeenCalledWith(
        expect.anything(),
        'session.PaymentReceived',
        'drv_1',
        expect.objectContaining({ amountCents: 1250 }),
        expect.anything(),
        expect.anything(),
      );
      expect(mockDispatchDriver).toHaveBeenCalledWith(
        expect.anything(),
        'payment.Complete',
        'drv_1',
        expect.anything(),
        expect.anything(),
        expect.anything(),
      );
    });

    it('ignores duplicate settlement (the session already has a record)', async () => {
      mockRecordTerminalSettlement.mockResolvedValueOnce(false);
      await setup();
      setupSqlResults([{ id: 'ses_1', driver_id: 'drv_1', station_id: 'sta_1' }]);
      await emit('ocpp.NotifySettlement', 'CS-1', { transactionId: 'tx-1', settlementAmount: 5 });
      expect(mockRecordTerminalSettlement).toHaveBeenCalledTimes(1);
      expect(mockDispatchDriver).not.toHaveBeenCalled();
      expect(mockLoggerWarn).toHaveBeenCalledWith(
        { transactionId: 'tx-1', sessionId: 'ses_1' },
        'Duplicate NotifySettlement ignored; payment already exists for session',
      );
      expect(
        (mockPubSub.publish as Mock<PubSubClient['publish']>).mock.calls.some((c) =>
          c[1].includes('payment.settled'),
        ),
      ).toBe(false);
    });

    it('anonymous session: inserts but no driver notification', async () => {
      await setup();
      setupSqlResults([{ id: 'ses_2', driver_id: null, station_id: 'sta_1' }]);
      await emit('ocpp.NotifySettlement', 'CS-1', { transactionId: 'tx-2', settlementAmount: 3 });
      expect(mockRecordTerminalSettlement).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'ses_2', driverId: null, capturedCents: 300 }),
        expect.objectContaining({ actor: { actor: 'ocpp', actorLabel: 'NotifySettlement' } }),
      );
      expect(mockDispatchDriver).not.toHaveBeenCalled();
    });
  });

  // ---- ocpp.TransactionEvent Ended: settlement (second subscriber) ----

  describe('ocpp.TransactionEvent Ended settlement', () => {
    // Drive ONLY the settlement subscriber; the payment service is mocked, so
    // its SQL stream is the session lookup and the receipt's site name.

    function endedEvent() {
      return makeDomainEvent('ocpp.TransactionEvent', 'CS-1', {
        stationId: 'CS-1',
        eventType: 'Ended',
        transactionId: 'tx-cap',
        triggerReason: 'StopAuthorized',
      });
    }

    async function emitEndedSecondOnly(...secondSqlResults: unknown[][]) {
      await setup();
      // Run only the settlement subscriber (index 1) to control its SQL stream.
      const handlers = eventBus.subscribers.get('ocpp.TransactionEvent') ?? [];
      const second = handlers[1];
      expect(second).toBeDefined();
      setupSqlResults(...secondSqlResults);
      await second?.(endedEvent());
    }

    const sessionRow = (overrides: Record<string, unknown> = {}) => ({
      id: 'ses_1',
      final_cost_cents: 1500,
      currency: 'EUR',
      station_uuid: 'sta_1',
      station_ocpp_id: 'CS-1',
      site_id: 'site_1',
      ...overrides,
    });
    const captured = (overrides: Record<string, unknown> = {}) => ({
      mode: 'card',
      status: 'captured',
      paymentRecordId: 1,
      driverId: 'drv_1',
      capturedCents: 1500,
      shortfallCents: 0,
      ...overrides,
    });
    const driverCalls = (eventType: string) =>
      mockDispatchDriver.mock.calls.filter((c: unknown[]) => c[1] === eventType);
    const csmsEvents = () =>
      (mockPubSub.publish as Mock<PubSubClient['publish']>).mock.calls
        .filter((c) => c[0] === 'csms_events')
        .map((c) => JSON.parse(c[1]) as Record<string, unknown>);

    it('returns when session not found', async () => {
      await emitEndedSecondOnly([]); // session lookup empty
      expect(mockSettleSessionPayment).not.toHaveBeenCalled();
    });

    it('settles the session through the payment service', async () => {
      await emitEndedSecondOnly([sessionRow()]);
      expect(mockSettleSessionPayment).toHaveBeenCalledWith(
        'ses_1',
        SETTLE_PAYMENT_CONTEXT,
        SETTLE_OPTIONS,
      );
      // Nothing to settle (the default outcome): no notification.
      expect(mockDispatchDriver).not.toHaveBeenCalled();
    });

    it('captured and recorded: sends the receipt in the session currency', async () => {
      mockSettleSessionPayment.mockResolvedValueOnce(captured({ capturedCents: 1750 }));
      // [] = the session-end notifications find no driver session (notifySessionEnded).
      await emitEndedSecondOnly([sessionRow()], [], [{ name: 'Site A' }]);
      expect(driverCalls('session.PaymentReceived')).toEqual([
        [
          expect.anything(),
          'session.PaymentReceived',
          'drv_1',
          expect.objectContaining({
            siteName: 'Site A',
            stationId: 'CS-1',
            transactionId: 'tx-cap',
            amountCents: 1750,
            currency: 'EUR',
          }),
          ['/mock/templates'],
          mockPubSub,
        ],
      ]);
      const vars = driverCalls('session.PaymentReceived')[0]?.[3] as {
        amountFormatted: { format: (locale: string) => string };
      };
      expect(vars.amountFormatted.format('en-US')).toBe('€17.50');
    });

    it('captured on a station without a row id: receipt without a site name', async () => {
      mockSettleSessionPayment.mockResolvedValueOnce(captured());
      await emitEndedSecondOnly([sessionRow({ station_uuid: null })]);
      expect(findSql(/FROM sites/)).toBeUndefined();
      expect(driverCalls('session.PaymentReceived')[0]?.[3]).toMatchObject({ siteName: '' });
    });

    it('not confirmed yet: no payment notice and no failure notice', async () => {
      mockSettleSessionPayment.mockResolvedValueOnce(captured({ status: 'unconfirmed' }));
      await emitEndedSecondOnly([sessionRow()]);
      expect(driverCalls('session.PaymentReceived')).toHaveLength(0);
      expect(driverCalls('payment.CaptureFailed')).toHaveLength(0);
    });

    it('failed: notifies CaptureFailed with the final cost and the reason', async () => {
      mockSettleSessionPayment.mockResolvedValueOnce({
        mode: 'card',
        status: 'failed',
        paymentRecordId: 1,
        driverId: 'drv_1',
        reason: 'provider boom',
      });
      await emitEndedSecondOnly([sessionRow({ final_cost_cents: 500, currency: 'USD' })]);
      const calls = driverCalls('payment.CaptureFailed');
      expect(calls).toHaveLength(1);
      expect(calls[0]?.[2]).toBe('drv_1');
      const vars = calls[0]?.[3] as {
        stationId: string;
        transactionId: string;
        reason: string;
        amountFormatted: { format: (locale: string) => string };
      };
      expect(vars).toMatchObject({
        stationId: 'CS-1',
        transactionId: 'tx-cap',
        reason: 'provider boom',
      });
      expect(vars.amountFormatted.format('en-US')).toBe('$5.00');
      expect(driverCalls('session.PaymentReceived')).toHaveLength(0);
    });

    it('failed: a dispatch that throws is logged and the settlement continues', async () => {
      mockSettleSessionPayment.mockResolvedValueOnce({
        mode: 'card',
        status: 'failed',
        paymentRecordId: 1,
        driverId: 'drv_1',
        reason: 'provider boom',
      });
      mockDispatchDriver.mockImplementationOnce(() => {
        throw new Error('dispatch boom');
      });
      await emitEndedSecondOnly([sessionRow()]);
      expect(mockLoggerDebug).toHaveBeenCalledWith(
        expect.objectContaining({ driverId: 'drv_1', transactionId: 'tx-cap' }),
        'CaptureFailed notification dispatch failed; continuing',
      );
    });

    it('prepaid: reports the settlement and the token balance change', async () => {
      mockSettleSessionPayment.mockResolvedValueOnce({
        mode: 'prepaid',
        tokenId: 'dtk_1',
        debitedCents: 1500,
        balanceCents: 500,
      });
      await emitEndedSecondOnly([sessionRow()]);
      const events = csmsEvents();
      expect(events).toContainEqual({ eventType: 'token.changed', tokenId: 'dtk_1' });
      expect(events.find((e) => e['eventType'] === 'payment.settled')).toMatchObject({
        sessionId: 'ses_1',
        siteId: 'site_1',
      });
      expect(mockDispatchDriver).not.toHaveBeenCalled();
    });

    it('prepaid: a failed token.changed publish is logged and ignored', async () => {
      mockSettleSessionPayment.mockResolvedValueOnce({
        mode: 'prepaid',
        tokenId: 'dtk_1',
        debitedCents: 1500,
        balanceCents: 500,
      });
      await setup();
      vi.mocked(mockPubSub.publish).mockImplementation((_channel, message) =>
        message.includes('token.changed')
          ? Promise.reject(new Error('redis down'))
          : Promise.resolve(),
      );
      const second = (eventBus.subscribers.get('ocpp.TransactionEvent') ?? [])[1];
      setupSqlResults([sessionRow({ site_id: null })]);
      await second?.(endedEvent());
      expect(mockLoggerDebug).toHaveBeenCalledWith(
        { err: expect.any(Error) },
        'token.changed SSE publish failed; continuing',
      );
    });

    it.each([
      { mode: 'card', status: 'cancelled', paymentRecordId: 1, recorded: true },
      { mode: 'guest' },
      { mode: 'none' },
    ])('sends nothing for outcome %o', async (outcome) => {
      mockSettleSessionPayment.mockResolvedValueOnce(outcome);
      await emitEndedSecondOnly([sessionRow()]);
      expect(mockSettleSessionPayment).toHaveBeenCalledTimes(1);
      expect(mockDispatchDriver).not.toHaveBeenCalled();
      expect(csmsEvents()).toHaveLength(0);
    });
  });

  // ---- ocpp.TransactionEvent Ended: carbon + reservation transition (first subscriber) ----

  describe('ocpp.TransactionEvent Ended carbon footprint', () => {
    async function emitEndedFirstOnly(...firstSqlResults: unknown[][]) {
      await setup();
      const handlers = eventBus.subscribers.get('ocpp.TransactionEvent') ?? [];
      const first = handlers[0];
      expect(first).toBeDefined();
      setupSqlResults(...firstSqlResults);
      await first?.(
        makeDomainEvent('ocpp.TransactionEvent', 'CS-1', {
          eventType: 'Ended',
          stationId: 'CS-1',
          transactionId: 'tx-carbon',
          seqNo: 3,
          triggerReason: 'EVDeparted',
          timestamp: '2026-01-01T01:00:00Z',
        }),
      );
    }

    it('computes CO2 avoided and transitions reservation to used', async () => {
      await emitEndedFirstOnly(
        [{ id: 'sta_1' }], // 0 resolveStationId
        [], // 1 failed payment_records -> none
        [], // SELECT the active session with an open idle period (JB-2 due notice): none
        [], // 2 UPDATE charging_sessions CASE
        [
          {
            id: 'ses_1',
            evse_id: null,
            status: 'completed',
            tariff_id: null, // skip cost calc
            current_cost_cents: 0,
            started_at: '2026-01-01T00:00:00Z',
            ended_at: '2026-01-01T01:00:00Z',
            energy_delivered_wh: 5000,
            currency: 'USD',
            tariff_price_per_kwh: null,
            tariff_price_per_minute: null,
            tariff_price_per_session: null,
            tariff_idle_fee_price_per_minute: null,
            tariff_tax_rate: null,
            idle_started_at: null,
            idle_minutes: 0,
            reservation_id: 'rsv_1',
          },
        ], // 3 SELECT sessionRows
        [], // 4 INSERT transaction_events
        [{ site_id: null }], // 5 resolveSiteId (the session has no site of its own)
        [{ carbon_region_code: 'US-CAL', carbon_intensity_kg_per_kwh: '0.2' }], // 6 carbon query
        [], // 7 UPDATE co2_avoided_kg
        [], // 8 UPDATE reservations 'used'
        [
          {
            driver_id: null,
            energy_delivered_wh: 5000,
            final_cost_cents: 0,
            currency: 'USD',
            started_at: '2026-01-01T00:00:00Z',
            ended_at: '2026-01-01T01:00:00Z',
            status: 'completed',
          },
        ], // 9 endedDriverRows
        [], // 10 publishStationMessageTransaction protocol lookup
      );
      const co2 = findSql(/UPDATE charging_sessions SET co2_avoided_kg/);
      expect(co2).toBeDefined();
      expect(findSql(/UPDATE reservations SET status = 'used'/)).toBeDefined();
    });

    it('logs warning when region set but intensity factor missing', async () => {
      await emitEndedFirstOnly(
        [{ id: 'sta_1' }],
        [], // SELECT payment_records (no failed payment)
        [], // SELECT the active session with an open idle period (JB-2 due notice): none
        [],
        [
          {
            id: 'ses_1',
            evse_id: null,
            status: 'completed',
            tariff_id: null,
            current_cost_cents: 0,
            started_at: '2026-01-01T00:00:00Z',
            ended_at: '2026-01-01T01:00:00Z',
            energy_delivered_wh: 5000,
            currency: 'USD',
            idle_started_at: null,
            idle_minutes: 0,
            reservation_id: null,
          },
        ],
        [], // INSERT transaction_events
        [{ site_id: null }], // resolveSiteId (the session has no site of its own)
        [{ carbon_region_code: 'US-XYZ', carbon_intensity_kg_per_kwh: null }], // region but no factor
        [
          {
            driver_id: null,
            status: 'completed',
            started_at: '2026-01-01T00:00:00Z',
            ended_at: '2026-01-01T01:00:00Z',
          },
        ], // endedDriverRows
        [], // station message protocol lookup
      );
      expect(mockLoggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ regionCode: 'US-XYZ' }),
        'Carbon intensity factor missing for region; CO2 calculation skipped',
      );
      expect(findSql(/UPDATE charging_sessions SET co2_avoided_kg/)).toBeUndefined();
    });

    it('swallows carbon query failure (fail-open warn)', async () => {
      await setup();
      const handlers = eventBus.subscribers.get('ocpp.TransactionEvent') ?? [];
      const first = handlers[0];
      setupSqlResults(
        [{ id: 'sta_1' }],
        [], // SELECT payment_records (no failed payment)
        [], // SELECT the active session with an open idle period (JB-2 due notice): none
        [],
        [
          {
            id: 'ses_1',
            evse_id: null,
            status: 'completed',
            tariff_id: null,
            started_at: '2026-01-01T00:00:00Z',
            ended_at: '2026-01-01T01:00:00Z',
            energy_delivered_wh: 5000,
            currency: 'USD',
            idle_started_at: null,
            idle_minutes: 0,
            reservation_id: null,
          },
        ],
        [], // INSERT transaction_events
      );
      // resolveSiteId (6, the session has no site of its own), then the
      // carbon query (7) throws; endedDriverRows (8), station message protocol (9)
      sqlResults[6] = [{ site_id: null }];
      sqlErrors.set(7, new Error('carbon table missing'));
      sqlResults[8] = [
        {
          driver_id: null,
          status: 'completed',
          started_at: '2026-01-01T00:00:00Z',
          ended_at: '2026-01-01T01:00:00Z',
        },
      ];
      sqlResults[9] = [];
      await first?.(
        makeDomainEvent('ocpp.TransactionEvent', 'CS-1', {
          eventType: 'Ended',
          stationId: 'CS-1',
          transactionId: 'tx-carbon-err',
          seqNo: 3,
          triggerReason: 'EVDeparted',
          timestamp: '2026-01-01T01:00:00Z',
        }),
      );
      expect(mockLoggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.any(Error) }),
        'Failed to compute CO2 avoided',
      );
    });
  });
});

/** The samples an INSERT INTO meter_values stores, null for any other statement. */
function storedSamples(
  strings: TemplateStringsArray | string[],
  values: unknown[],
): Record<string, unknown>[] | null {
  if (!strings.join('?').includes('INSERT INTO meter_values')) return null;
  return values.find((value) => Array.isArray(value)) as Record<string, unknown>[];
}
