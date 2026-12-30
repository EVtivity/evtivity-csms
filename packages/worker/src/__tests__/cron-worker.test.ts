// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import type { Job } from 'bullmq';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const mockLog = { info: vi.fn(), error: vi.fn(), warn: vi.fn() };
// withLock stand-in: runs fn unless the test marks the lock as held by
// another replica, in which case a try-once call returns acquired: false.
const lockState = { held: false };
const mockWithLock = vi.fn(
  async (_redis: unknown, _key: string, fn: () => Promise<unknown>, _opts?: unknown) => {
    if (lockState.held) return { acquired: false };
    return { acquired: true, result: await fn() };
  },
);
vi.mock('@evtivity/lib', () => ({
  createLogger: vi.fn(() => mockLog),
  withLock: (...a: Parameters<typeof mockWithLock>) => mockWithLock(...a),
}));
const lockRedis = { lock: 'redis' } as never;

// Capture the Worker processor and the event handlers registered via .on().
let capturedProcessor: ((job: Job) => Promise<void>) | undefined;
const onHandlers = new Map<string, (...args: unknown[]) => void>();
const mockWorkerOn = vi.fn((event: string, handler: (...args: unknown[]) => void) => {
  onHandlers.set(event, handler);
});
const workerCtorCalls: Array<{ name: string; opts: Record<string, unknown> }> = [];

vi.mock('bullmq', () => ({
  Worker: vi.fn(function (
    this: unknown,
    name: string,
    processor: (job: Job) => Promise<void>,
    opts: Record<string, unknown>,
  ) {
    capturedProcessor = processor;
    workerCtorCalls.push({ name, opts });
    return { on: mockWorkerOn };
  }),
}));

// Track every db.update().set().where() call so we can assert the cronjobs
// status transitions written by the processor and the failed listener.
const dbUpdateSet = vi.fn();
const dbUpdateWhere = vi.fn(() => Promise.resolve());
const mockDb = {
  update: vi.fn(() => ({
    set: (values: unknown) => {
      dbUpdateSet(values);
      return { where: dbUpdateWhere };
    },
  })),
};
vi.mock('@evtivity/database', () => ({
  db: mockDb,
  cronjobs: { name: 'name' },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn((a: unknown, b: unknown) => ({ a, b })),
  sql: Object.assign((strings: TemplateStringsArray) => ({ sql: strings.join('') }), {
    raw: vi.fn(),
  }),
}));

const mockLogJobStarted = vi.fn().mockResolvedValue(42);
const mockLogJobCompleted = vi.fn().mockResolvedValue(undefined);
const mockLogJobFailed = vi.fn().mockResolvedValue(undefined);
vi.mock('../job-logger.js', () => ({
  logJobStarted: (...args: unknown[]) => mockLogJobStarted(...args),
  logJobCompleted: (...args: unknown[]) => mockLogJobCompleted(...args),
  logJobFailed: (...args: unknown[]) => mockLogJobFailed(...args),
}));

// Mock every cron handler so we can assert dispatch routing and force failures.
const handlerMocks = {
  chargingProfilePushSweepHandler: vi.fn().mockResolvedValue(undefined),
  reportSchedulerHandler: vi.fn().mockResolvedValue(undefined),
  tariffBoundaryCheckHandler: vi.fn().mockResolvedValue(undefined),
  paymentReconciliationHandler: vi.fn().mockResolvedValue(undefined),
  guestSessionCleanupHandler: vi.fn().mockResolvedValue(undefined),
  chargingProfileReconciliationHandler: vi.fn().mockResolvedValue(undefined),
  configDriftDetectionHandler: vi.fn().mockResolvedValue(undefined),
  staleSessionCleanupHandler: vi.fn().mockResolvedValue(undefined),
  dashboardSnapshotHandler: vi.fn().mockResolvedValue(undefined),
  reservationExpiryCheckHandler: vi.fn().mockResolvedValue(undefined),
  offlineCommandCleanupHandler: vi.fn().mockResolvedValue(undefined),
  certificateExpirationCheckHandler: vi.fn().mockResolvedValue(undefined),
  certificateAlertsHandler: vi.fn().mockResolvedValue(undefined),
  stationMessageChargingRefreshHandler: vi.fn().mockResolvedValue(undefined),
  paymentCaptureRetryHandler: vi.fn().mockResolvedValue(undefined),
  paymentSettlementHandler: vi.fn().mockResolvedValue(undefined),
  auditRetentionPruneHandler: vi.fn().mockResolvedValue(undefined),
  logRetentionPruneHandler: vi.fn().mockResolvedValue(undefined),
  mfaChallengePruneHandler: vi.fn().mockResolvedValue(undefined),
  refreshTokenPruneHandler: vi.fn().mockResolvedValue(undefined),
  stationWatchPruneHandler: vi.fn().mockResolvedValue(undefined),
  maintenanceSchedulerHandler: vi.fn().mockResolvedValue(undefined),
  ocpiLocationSyncHandler: vi.fn().mockResolvedValue(undefined),
  driverTokenExpiryHandler: vi.fn().mockResolvedValue(undefined),
  payoutAccountSyncHandler: vi.fn().mockResolvedValue(undefined),
  processVersionWatchHandler: vi.fn().mockResolvedValue(undefined),
  stationOfflineSweepHandler: vi.fn().mockResolvedValue(undefined),
  conformanceStationSweepHandler: vi.fn().mockResolvedValue(undefined),
  fleetInvoiceRunHandler: vi.fn().mockResolvedValue(undefined),
  aiRetentionPruneHandler: vi.fn().mockResolvedValue(undefined),
  aiNetworkSummaryHandler: vi.fn().mockResolvedValue(undefined),
  aiStuckSessionsHandler: vi.fn().mockResolvedValue(undefined),
  aiTariffAnomaliesHandler: vi.fn().mockResolvedValue(undefined),
  aiProposalSweepHandler: vi.fn().mockResolvedValue(undefined),
  aiProposalDigestHandler: vi.fn().mockResolvedValue(undefined),
  fleetInvitationExpiryHandler: vi.fn().mockResolvedValue(undefined),
  invoiceLetterheadPruneHandler: vi.fn().mockResolvedValue(undefined),
  einvoiceRetryHandler: vi.fn().mockResolvedValue(undefined),
  invoiceLedgerBackfillHandler: vi.fn().mockResolvedValue(undefined),
  aiInsightScanHandler: vi.fn().mockResolvedValue(undefined),
  driverAiSweepHandler: vi.fn().mockResolvedValue(undefined),
  paymentTerminalReconcileHandler: vi.fn().mockResolvedValue(undefined),
  paymentTerminalStatusHandler: vi.fn().mockResolvedValue(undefined),
  departureScheduleExpandHandler: vi.fn().mockResolvedValue(undefined),
  departureCloseHandler: vi.fn().mockResolvedValue(undefined),
  csmsUpdateCheckHandler: vi.fn().mockResolvedValue({ status: 'off' }),
  limitCheckCleanupHandler: vi.fn().mockResolvedValue(undefined),
};

vi.mock('../handlers/report-scheduler.js', () => ({
  reportSchedulerHandler: (...a: unknown[]) => handlerMocks.reportSchedulerHandler(...a),
}));
vi.mock('../handlers/tariff-boundary-check.js', () => ({
  tariffBoundaryCheckHandler: (...a: unknown[]) => handlerMocks.tariffBoundaryCheckHandler(...a),
}));
vi.mock('../handlers/payment-reconciliation.js', () => ({
  paymentReconciliationHandler: (...a: unknown[]) =>
    handlerMocks.paymentReconciliationHandler(...a),
}));
vi.mock('../handlers/guest-session-cleanup.js', () => ({
  guestSessionCleanupHandler: (...a: unknown[]) => handlerMocks.guestSessionCleanupHandler(...a),
}));
vi.mock('../handlers/charging-profile-reconciliation.js', () => ({
  chargingProfileReconciliationHandler: (...a: unknown[]) =>
    handlerMocks.chargingProfileReconciliationHandler(...a),
}));
vi.mock('../handlers/config-drift-detection.js', () => ({
  configDriftDetectionHandler: (...a: unknown[]) => handlerMocks.configDriftDetectionHandler(...a),
}));
vi.mock('../handlers/stale-session-cleanup.js', () => ({
  staleSessionCleanupHandler: (...a: unknown[]) => handlerMocks.staleSessionCleanupHandler(...a),
}));
vi.mock('../handlers/dashboard-snapshot.js', () => ({
  dashboardSnapshotHandler: (...a: unknown[]) => handlerMocks.dashboardSnapshotHandler(...a),
}));
vi.mock('../handlers/reservation-expiry-check.js', () => ({
  reservationExpiryCheckHandler: (...a: unknown[]) =>
    handlerMocks.reservationExpiryCheckHandler(...a),
}));
vi.mock('../handlers/offline-command-cleanup.js', () => ({
  offlineCommandCleanupHandler: (...a: unknown[]) =>
    handlerMocks.offlineCommandCleanupHandler(...a),
}));
vi.mock('../handlers/certificate-alerts.js', () => ({
  certificateAlertsHandler: (...a: unknown[]) => handlerMocks.certificateAlertsHandler(...a),
}));
vi.mock('../handlers/certificate-expiration-check.js', () => ({
  certificateExpirationCheckHandler: (...a: unknown[]) =>
    handlerMocks.certificateExpirationCheckHandler(...a),
}));
vi.mock('../handlers/station-message-charging-refresh.js', () => ({
  stationMessageChargingRefreshHandler: (...a: unknown[]) =>
    handlerMocks.stationMessageChargingRefreshHandler(...a),
}));
vi.mock('../handlers/payment-capture-retry.js', () => ({
  paymentCaptureRetryHandler: (...a: unknown[]) => handlerMocks.paymentCaptureRetryHandler(...a),
}));
vi.mock('../handlers/payment-settlement.js', () => ({
  paymentSettlementHandler: (...a: unknown[]) => handlerMocks.paymentSettlementHandler(...a),
}));
vi.mock('../handlers/audit-retention-prune.js', () => ({
  auditRetentionPruneHandler: (...a: unknown[]) => handlerMocks.auditRetentionPruneHandler(...a),
}));
vi.mock('../handlers/log-retention-prune.js', () => ({
  logRetentionPruneHandler: (...a: unknown[]) => handlerMocks.logRetentionPruneHandler(...a),
}));
vi.mock('../handlers/mfa-challenge-prune.js', () => ({
  mfaChallengePruneHandler: (...a: unknown[]) => handlerMocks.mfaChallengePruneHandler(...a),
}));
vi.mock('../handlers/refresh-token-prune.js', () => ({
  refreshTokenPruneHandler: (...a: unknown[]) => handlerMocks.refreshTokenPruneHandler(...a),
}));
vi.mock('../handlers/station-watch-prune.js', () => ({
  stationWatchPruneHandler: (...a: unknown[]) => handlerMocks.stationWatchPruneHandler(...a),
}));
vi.mock('../handlers/maintenance-scheduler.js', () => ({
  maintenanceSchedulerHandler: (...a: unknown[]) => handlerMocks.maintenanceSchedulerHandler(...a),
}));
vi.mock('../handlers/ocpi-location-sync.js', () => ({
  ocpiLocationSyncHandler: (...a: unknown[]) => handlerMocks.ocpiLocationSyncHandler(...a),
}));
vi.mock('../handlers/driver-token-expiry.js', () => ({
  driverTokenExpiryHandler: (...a: unknown[]) => handlerMocks.driverTokenExpiryHandler(...a),
}));
vi.mock('../handlers/payout-account-sync.js', () => ({
  payoutAccountSyncHandler: (...a: unknown[]) => handlerMocks.payoutAccountSyncHandler(...a),
}));
vi.mock('../handlers/process-version-watch.js', () => ({
  processVersionWatchHandler: (...a: unknown[]) => handlerMocks.processVersionWatchHandler(...a),
}));
vi.mock('../handlers/conformance-station-sweep.js', () => ({
  conformanceStationSweepHandler: (...a: unknown[]) =>
    handlerMocks.conformanceStationSweepHandler(...a),
}));
vi.mock('../handlers/station-offline-sweep.js', () => ({
  stationOfflineSweepHandler: (...a: unknown[]) => handlerMocks.stationOfflineSweepHandler(...a),
}));
vi.mock('../handlers/fleet-invoice-run.js', () => ({
  fleetInvoiceRunHandler: (...a: unknown[]) => handlerMocks.fleetInvoiceRunHandler(...a),
}));
vi.mock('../handlers/payment-terminal-reconcile.js', () => ({
  paymentTerminalReconcileHandler: (...a: unknown[]) =>
    handlerMocks.paymentTerminalReconcileHandler(...a),
}));
vi.mock('../handlers/payment-terminal-status.js', () => ({
  paymentTerminalStatusHandler: (...a: unknown[]) =>
    handlerMocks.paymentTerminalStatusHandler(...a),
}));
vi.mock('../handlers/departure-schedule-expand.js', () => ({
  departureScheduleExpandHandler: (...a: unknown[]) =>
    handlerMocks.departureScheduleExpandHandler(...a),
}));
vi.mock('../handlers/departure-close.js', () => ({
  departureCloseHandler: (...a: unknown[]) => handlerMocks.departureCloseHandler(...a),
}));
vi.mock('../handlers/limit-check-cleanup.js', () => ({
  limitCheckCleanupHandler: (...a: unknown[]) => handlerMocks.limitCheckCleanupHandler(...a),
}));
vi.mock('../handlers/csms-update-check.js', () => ({
  csmsUpdateCheckHandler: (...a: unknown[]) => handlerMocks.csmsUpdateCheckHandler(...a),
}));
vi.mock('../handlers/ai-insight-scan.js', () => ({
  aiInsightScanHandler: (...a: unknown[]) => handlerMocks.aiInsightScanHandler(...a),
}));
vi.mock('../handlers/ai-retention-prune.js', () => ({
  aiRetentionPruneHandler: (...a: unknown[]) => handlerMocks.aiRetentionPruneHandler(...a),
}));
vi.mock('../handlers/ai-network-summary.js', () => ({
  aiNetworkSummaryHandler: (...a: unknown[]) => handlerMocks.aiNetworkSummaryHandler(...a),
}));
vi.mock('../handlers/ai-stuck-sessions.js', () => ({
  aiStuckSessionsHandler: (...a: unknown[]) => handlerMocks.aiStuckSessionsHandler(...a),
}));
vi.mock('../handlers/ai-tariff-anomalies.js', () => ({
  aiTariffAnomaliesHandler: (...a: unknown[]) => handlerMocks.aiTariffAnomaliesHandler(...a),
}));
vi.mock('../handlers/charging-profile-push-sweep.js', () => ({
  chargingProfilePushSweepHandler: (...a: unknown[]) =>
    handlerMocks.chargingProfilePushSweepHandler(...a),
}));

vi.mock('../handlers/ai-proposal-sweep.js', () => ({
  aiProposalSweepHandler: (...a: unknown[]) => handlerMocks.aiProposalSweepHandler(...a),
}));
vi.mock('../handlers/driver-ai-sweep.js', () => ({
  driverAiSweepHandler: (...a: unknown[]) => handlerMocks.driverAiSweepHandler(...a),
}));
vi.mock('../handlers/ai-proposal-digest.js', () => ({
  aiProposalDigestHandler: (...a: unknown[]) => handlerMocks.aiProposalDigestHandler(...a),
}));
vi.mock('../handlers/invoice-letterhead-prune.js', () => ({
  invoiceLetterheadPruneHandler: (...a: unknown[]) =>
    handlerMocks.invoiceLetterheadPruneHandler(...a),
}));
vi.mock('../handlers/einvoice-retry.js', () => ({
  einvoiceRetryHandler: (...a: unknown[]) => handlerMocks.einvoiceRetryHandler(...a),
}));
vi.mock('../handlers/invoice-ledger-backfill.js', () => ({
  invoiceLedgerBackfillHandler: (...a: unknown[]) =>
    handlerMocks.invoiceLedgerBackfillHandler(...a),
}));
vi.mock('../handlers/fleet-invitation-expiry.js', () => ({
  fleetInvitationExpiryHandler: (...a: unknown[]) =>
    handlerMocks.fleetInvitationExpiryHandler(...a),
}));

const migrationsDir = join(import.meta.dirname, '..', '..', '..', 'database', 'src', 'migrations');

// Every cron job name a migration inserts into `cronjobs` (VALUES rows and
// INSERT ... SELECT 'name' forms), minus any a later migration deletes.
function seededCronJobNames(): string[] {
  const names = new Set<string>();
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of files) {
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    for (const stmt of sql.matchAll(/INSERT INTO "?cronjobs"?\s*\([^)]*\)\s*([\s\S]*?);/gi)) {
      const body = stmt[1] ?? '';
      if (/^VALUES/i.test(body)) {
        for (const row of body.matchAll(/\(\s*'([^']+)'/g)) names.add(row[1] as string);
      } else {
        const selected = /^SELECT\s+'([^']+)'/i.exec(body);
        if (selected?.[1] !== undefined) names.add(selected[1]);
      }
    }
    for (const del of sql.matchAll(/DELETE FROM "?cronjobs"?\s+WHERE\s+name\s*=\s*'([^']+)'/gi)) {
      names.delete(del[1] as string);
    }
  }
  return [...names].sort();
}

function makeJob(name: string, data: unknown = {}): Job {
  return { name, data } as unknown as Job;
}

// Imported once, not in the first test: loading the module graph can exceed the 5 s test timeout under load.
let bullmqModule: typeof import('bullmq');
let cronWorkerModule: typeof import('../cron-worker.js');
beforeAll(async () => {
  bullmqModule = await import('bullmq');
  cronWorkerModule = await import('../cron-worker.js');
}, 30_000);

beforeEach(() => {
  capturedProcessor = undefined;
  onHandlers.clear();
  workerCtorCalls.length = 0;
  mockWorkerOn.mockClear();
  mockLog.info.mockClear();
  mockLog.error.mockClear();
  mockLog.warn.mockClear();
  lockState.held = false;
  mockWithLock.mockClear();
  dbUpdateSet.mockClear();
  dbUpdateWhere.mockClear();
  dbUpdateWhere.mockReturnValue(Promise.resolve());
  mockDb.update.mockClear();
  mockLogJobStarted.mockClear();
  mockLogJobStarted.mockResolvedValue(42);
  mockLogJobCompleted.mockClear();
  mockLogJobCompleted.mockResolvedValue(undefined);
  mockLogJobFailed.mockClear();
  mockLogJobFailed.mockResolvedValue(undefined);
  for (const fn of Object.values(handlerMocks)) {
    fn.mockClear();
    fn.mockResolvedValue(undefined);
  }
});

describe('createCronWorker', () => {
  it('creates a BullMQ Worker on the cron-jobs queue with concurrency 1', async () => {
    const { Worker } = bullmqModule;
    const { createCronWorker } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    expect(Worker).toHaveBeenCalledWith(
      'cron-jobs',
      expect.any(Function),
      expect.objectContaining({ concurrency: 1 }),
    );
  });

  it('passes the provided connection through to the Worker', async () => {
    const { createCronWorker } = cronWorkerModule;
    const connection = { host: 'redis-cron' } as never;
    createCronWorker(connection, lockRedis);

    expect(workerCtorCalls[0]?.opts['connection']).toBe(connection);
  });

  it('returns the worker instance', async () => {
    const { createCronWorker } = cronWorkerModule;
    const worker = createCronWorker({}, lockRedis);
    expect(worker).toBeDefined();
    expect(typeof (worker as unknown as { on: unknown }).on).toBe('function');
  });
});

describe('cron-worker processor dispatch', () => {
  it('dispatches a known job name to the matching handler and runs the success path', async () => {
    const { createCronWorker } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    await capturedProcessor?.(makeJob('payment-reconciliation'));

    // Routed to the right handler, and only that handler.
    expect(handlerMocks.paymentReconciliationHandler).toHaveBeenCalledTimes(1);
    expect(handlerMocks.paymentReconciliationHandler).toHaveBeenCalledWith(mockLog);
    expect(handlerMocks.reportSchedulerHandler).not.toHaveBeenCalled();

    // Job log lifecycle: started then completed (no failure).
    expect(mockLogJobStarted).toHaveBeenCalledWith('payment-reconciliation', 'cron-jobs');
    expect(mockLogJobCompleted).toHaveBeenCalledTimes(1);
    expect(mockLogJobCompleted.mock.calls[0]?.[0]).toBe(42);
    expect(typeof mockLogJobCompleted.mock.calls[0]?.[1]).toBe('number');
    expect(mockLogJobFailed).not.toHaveBeenCalled();

    // cronjobs row marked running, then completed.
    const setCalls = dbUpdateSet.mock.calls.map((c) => c[0] as Record<string, unknown>);
    expect(setCalls[0]).toMatchObject({ status: 'running' });
    expect(setCalls[1]).toMatchObject({
      status: 'completed',
      result: { success: true },
      error: null,
    });
  });

  it('routes each registered job name to its own handler', async () => {
    const { createCronWorker } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    const routes: Array<[string, keyof typeof handlerMocks]> = [
      ['report-scheduler', 'reportSchedulerHandler'],
      ['tariff-boundary-check', 'tariffBoundaryCheckHandler'],
      ['guest-session-cleanup', 'guestSessionCleanupHandler'],
      ['stale-session-cleanup', 'staleSessionCleanupHandler'],
      ['dashboard-snapshot', 'dashboardSnapshotHandler'],
      ['maintenance-scheduler', 'maintenanceSchedulerHandler'],
      ['audit-retention-prune', 'auditRetentionPruneHandler'],
      ['payout-account-sync', 'payoutAccountSyncHandler'],
      ['process-version-watch', 'processVersionWatchHandler'],
      ['station-offline-sweep', 'stationOfflineSweepHandler'],
      ['conformance-station-sweep', 'conformanceStationSweepHandler'],
      ['fleet-invoice-run', 'fleetInvoiceRunHandler'],
      ['ai-retention-prune', 'aiRetentionPruneHandler'],
      ['ai-network-summary', 'aiNetworkSummaryHandler'],
      ['ai-stuck-sessions', 'aiStuckSessionsHandler'],
      ['ai-tariff-anomalies', 'aiTariffAnomaliesHandler'],
      ['ai-proposal-sweep', 'aiProposalSweepHandler'],
      ['charging-profile-push-sweep', 'chargingProfilePushSweepHandler'],
      ['ai-proposal-digest', 'aiProposalDigestHandler'],
      ['fleet-invitation-expiry', 'fleetInvitationExpiryHandler'],
      ['invoice-letterhead-prune', 'invoiceLetterheadPruneHandler'],
      ['einvoice-retry', 'einvoiceRetryHandler'],
      ['invoice-ledger-backfill', 'invoiceLedgerBackfillHandler'],
      ['ai-insight-scan', 'aiInsightScanHandler'],
      ['driver-ai-sweep', 'driverAiSweepHandler'],
      ['payment-terminal-reconcile', 'paymentTerminalReconcileHandler'],
      ['payment-terminal-status', 'paymentTerminalStatusHandler'],
      ['departure-schedule-expand', 'departureScheduleExpandHandler'],
      ['departure-close', 'departureCloseHandler'],
      ['csms-update-check', 'csmsUpdateCheckHandler'],
      ['limit-check-cleanup', 'limitCheckCleanupHandler'],
    ];

    for (const [jobName, handlerKey] of routes) {
      await capturedProcessor?.(makeJob(jobName));
      expect(handlerMocks[handlerKey]).toHaveBeenCalledWith(mockLog);
    }
  });

  it('TC-AI-WK-01: has a handler for every cron job the migrations seed', async () => {
    const seeded = seededCronJobNames();
    // Non-vacuous: the migrations seed 22 cron jobs as of migration 0124.
    expect(seeded.length).toBeGreaterThanOrEqual(22);

    const { createCronWorker } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    const missing: string[] = [];
    for (const name of seeded) {
      try {
        await capturedProcessor?.(makeJob(name));
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('No handler registered')) {
          missing.push(name);
        } else {
          throw err;
        }
      }
    }
    expect(missing).toEqual([]);
    expect(mockLogJobStarted).toHaveBeenCalledTimes(seeded.length);
  });

  it('throws for an unknown job name and never starts a job log', async () => {
    const { createCronWorker } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    await expect(capturedProcessor?.(makeJob('does-not-exist'))).rejects.toThrow(
      'No handler registered for cron job: does-not-exist',
    );

    expect(mockLogJobStarted).not.toHaveBeenCalled();
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it('logs failure and rethrows when a handler throws, without marking completed', async () => {
    handlerMocks.dashboardSnapshotHandler.mockRejectedValueOnce(new Error('snapshot boom'));
    const { createCronWorker } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    await expect(capturedProcessor?.(makeJob('dashboard-snapshot'))).rejects.toThrow(
      'snapshot boom',
    );

    // Started, marked running, then failed-logged. Never completed.
    expect(mockLogJobStarted).toHaveBeenCalledTimes(1);
    expect(mockLogJobFailed).toHaveBeenCalledTimes(1);
    expect(mockLogJobFailed.mock.calls[0]?.[0]).toBe(42);
    expect(mockLogJobFailed.mock.calls[0]?.[2]).toBe('snapshot boom');
    expect(mockLogJobCompleted).not.toHaveBeenCalled();

    // Only the "running" status write happened (no "completed" write).
    const setCalls = dbUpdateSet.mock.calls.map((c) => c[0] as Record<string, unknown>);
    expect(setCalls).toHaveLength(1);
    expect(setCalls[0]).toMatchObject({ status: 'running' });
  });

  it('closes the job log as failed when the running status write fails, without running the handler', async () => {
    dbUpdateWhere.mockRejectedValueOnce(new Error('db down'));
    const { createCronWorker } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    await expect(capturedProcessor?.(makeJob('dashboard-snapshot'))).rejects.toThrow('db down');
    expect(mockLogJobStarted).toHaveBeenCalledTimes(1);
    expect(mockLogJobFailed).toHaveBeenCalledTimes(1);
    expect(mockLogJobFailed.mock.calls[0]?.[0]).toBe(42);
    expect(mockLogJobFailed.mock.calls[0]?.[2]).toBe('db down');
    expect(handlerMocks.dashboardSnapshotHandler).not.toHaveBeenCalled();
    expect(mockLogJobCompleted).not.toHaveBeenCalled();
  });

  it('uses "Unknown error" when a handler throws a non-Error', async () => {
    handlerMocks.reportSchedulerHandler.mockRejectedValueOnce('weird');
    const { createCronWorker } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    await expect(capturedProcessor?.(makeJob('report-scheduler'))).rejects.toBe('weird');
    expect(mockLogJobFailed.mock.calls[0]?.[2]).toBe('Unknown error');
  });

  it('swallows a logJobFailed write error but still rethrows the original handler error', async () => {
    handlerMocks.tariffBoundaryCheckHandler.mockRejectedValueOnce(new Error('original'));
    mockLogJobFailed.mockRejectedValueOnce(new Error('log write failed'));
    const { createCronWorker } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    await expect(capturedProcessor?.(makeJob('tariff-boundary-check'))).rejects.toThrow('original');
  });
});

describe('cron-worker per-job lock', () => {
  it('runs each job under its own try-once lock on the lock connection', async () => {
    const { createCronWorker, cronLockKey } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    await capturedProcessor?.(makeJob('dashboard-snapshot'));

    expect(cronLockKey('dashboard-snapshot')).toBe('wkl:cron:dashboard-snapshot');
    expect(mockWithLock).toHaveBeenCalledTimes(1);
    expect(mockWithLock).toHaveBeenCalledWith(
      lockRedis,
      'wkl:cron:dashboard-snapshot',
      expect.any(Function),
      { acquireTimeoutMs: 0 },
    );
    expect(handlerMocks.dashboardSnapshotHandler).toHaveBeenCalledTimes(1);
  });

  it('skips a tick while the previous run of the same job holds the lock', async () => {
    lockState.held = true;
    const { createCronWorker } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    await expect(capturedProcessor?.(makeJob('report-scheduler'))).resolves.toBeUndefined();

    expect(handlerMocks.reportSchedulerHandler).not.toHaveBeenCalled();
    expect(mockLogJobStarted).not.toHaveBeenCalled();
    expect(mockDb.update).not.toHaveBeenCalled();
    expect(mockLog.warn).toHaveBeenCalledWith(
      { jobName: 'report-scheduler' },
      'Cron job skipped: its previous run is still in progress',
    );
  });

  it('does not take a lock for an unknown job name', async () => {
    const { createCronWorker } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    await expect(capturedProcessor?.(makeJob('does-not-exist'))).rejects.toThrow(
      'No handler registered',
    );
    expect(mockWithLock).not.toHaveBeenCalled();
  });
});

describe('cron-worker failed listener', () => {
  it('marks the cronjobs row failed with a truncated error message', async () => {
    const { createCronWorker } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    const failedHandler = onHandlers.get('failed');
    expect(failedHandler).toBeDefined();

    const longMessage = 'x'.repeat(2000);
    failedHandler?.(makeJob('payment-reconciliation'), new Error(longMessage));

    expect(mockLog.error).toHaveBeenCalledWith(
      { jobName: 'payment-reconciliation', err: expect.any(Error) },
      'Cron job failed',
    );

    const setValues = dbUpdateSet.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(setValues['status']).toBe('failed');
    expect((setValues['error'] as string).length).toBe(1000);
  });

  it('falls back to "Unknown error" for a non-Error reason', async () => {
    const { createCronWorker } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    const failedHandler = onHandlers.get('failed');
    failedHandler?.(makeJob('report-scheduler'), 'string-error');

    const setValues = dbUpdateSet.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(setValues['error']).toBe('Unknown error');
  });

  it('ignores a null job', async () => {
    const { createCronWorker } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    const failedHandler = onHandlers.get('failed');
    failedHandler?.(null, new Error('boom'));

    expect(mockLog.error).not.toHaveBeenCalled();
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it('swallows a db update rejection in the failed listener (fail-open)', async () => {
    dbUpdateWhere.mockReturnValueOnce(Promise.reject(new Error('db down')));
    const { createCronWorker } = cronWorkerModule;
    createCronWorker({}, lockRedis);

    const failedHandler = onHandlers.get('failed');
    expect(() => failedHandler?.(makeJob('dashboard-snapshot'), new Error('boom'))).not.toThrow();
    await Promise.resolve();
  });
});
