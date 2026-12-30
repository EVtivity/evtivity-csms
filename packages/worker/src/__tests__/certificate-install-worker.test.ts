// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const created: Array<{
  name: string;
  run: (job: { name: string }) => Promise<void>;
  options: { concurrency: number };
}> = [];
vi.mock('bullmq', () => ({
  Worker: vi.fn(function (
    this: unknown,
    name: string,
    run: (job: { name: string }) => Promise<void>,
    options: { concurrency: number },
  ) {
    created.push({ name, run, options });
    return { on: vi.fn(), close: vi.fn(() => Promise.resolve()) };
  }),
}));
const TICK = { name: 'certificate-installs' };
const completeLate = vi.fn(() => Promise.resolve(0));
const advance = vi.fn((_sql: unknown, _log: unknown, _signal: AbortSignal) => Promise.resolve(1));
vi.mock('@evtivity/services/certificate-install', () => ({
  MAX_INSTALLS_AT_ONCE: 20,
  advanceDueInstalls: advance,
  completeLateInstalls: completeLate,
}));
const advanceBatches = vi.fn(() => Promise.resolve());
vi.mock('@evtivity/services/certificate-batch', () => ({
  advanceCertificateBatches: advanceBatches,
}));
const startRenewals = vi.fn(() => Promise.resolve(0));
vi.mock('@evtivity/services/certificate-renewal', () => ({ startDueRenewals: startRenewals }));
const questions = vi.fn(() => Promise.resolve(0));
vi.mock('@evtivity/services/root-questions', () => ({ askForRoots: questions }));
const stopAlerts = vi.fn(() => Promise.resolve(0));
vi.mock('@evtivity/services/certificate-alerts', () => ({ sendStopAlerts: stopAlerts }));
vi.mock('../handlers/certificate-alerts.js', () => ({ certificateAlertOptions: () => 'options' }));
vi.mock('@evtivity/database', () => ({ client: 'client' }));

const { createCertificateInstallWorker, scheduleCertificateInstalls } =
  await import('../certificate-install-worker.js');

beforeEach(() => {
  created.length = 0;
  advance.mockClear();
  completeLate.mockClear();
});

describe('the certificate installation worker', () => {
  it('moves the due runs forward at each tick, several ticks at once', async () => {
    createCertificateInstallWorker({});
    expect(created[0]).toMatchObject({
      name: 'certificate-installs',
      options: { concurrency: 20 },
    });
    await created[0]?.run(TICK);
    expect(advance).toHaveBeenCalledWith('client', expect.anything(), expect.any(AbortSignal));
  });

  it('looks for late switches in a job of its own, so an error there stops no run', async () => {
    createCertificateInstallWorker({});
    completeLate.mockRejectedValueOnce(new Error('database'));
    await expect(created[0]?.run({ name: 'certificate-installs-late' })).rejects.toThrow();
    expect(advance).not.toHaveBeenCalled();
    await created[0]?.run(TICK);
    expect(advance).toHaveBeenCalledTimes(1);
    expect(completeLate).toHaveBeenCalledTimes(1);
  });

  it('moves the batches on in a job of their own', async () => {
    createCertificateInstallWorker({});
    advanceBatches.mockRejectedValueOnce(new Error('database'));
    await expect(created[0]?.run({ name: 'certificate-batches' })).rejects.toThrow();
    expect(advance).not.toHaveBeenCalled();
  });

  it('starts the automatic renewals once a minute, in a job of their own', async () => {
    createCertificateInstallWorker({});
    await created[0]?.run({ name: 'certificate-renewals' });
    expect(startRenewals).toHaveBeenCalledTimes(1);
    expect(advance).not.toHaveBeenCalled();
    const upsertJobScheduler = vi.fn(() => Promise.resolve());
    await scheduleCertificateInstalls({ upsertJobScheduler } as never);
    expect(upsertJobScheduler).toHaveBeenCalledWith(
      'certificate-renewals',
      { every: 60_000 },
      { name: 'certificate-renewals' },
    );
  });

  it('sends the emails about stops once a minute, in a job of their own', async () => {
    createCertificateInstallWorker({});
    await created[0]?.run({ name: 'certificate-stop-alerts' });
    expect(stopAlerts).toHaveBeenCalledWith('client', 'options');
    expect(advance).not.toHaveBeenCalled();
  });

  it('asks for roots once a minute, in a job of its own', async () => {
    createCertificateInstallWorker({});
    await created[0]?.run({ name: 'certificate-root-questions' });
    expect(questions).toHaveBeenCalledWith('client', expect.anything());
    expect(advance).not.toHaveBeenCalled();
    const upsertJobScheduler = vi.fn(() => Promise.resolve());
    await scheduleCertificateInstalls({ upsertJobScheduler } as never);
    expect(upsertJobScheduler).toHaveBeenCalledWith(
      'certificate-root-questions',
      { every: 60_000 },
      { name: 'certificate-root-questions' },
    );
  });

  it('lets the runs go when it closes, so another worker takes them at once', async () => {
    const worker = createCertificateInstallWorker({});
    await created[0]?.run(TICK);
    const signal = advance.mock.calls[0]?.[2];
    expect(signal?.aborted).toBe(false);
    await worker.close();
    expect(signal?.aborted).toBe(true);
  });

  it('ticks every five seconds and looks for late switches once a minute', async () => {
    const upsertJobScheduler = vi.fn(() => Promise.resolve());
    await scheduleCertificateInstalls({ upsertJobScheduler } as never);
    expect(upsertJobScheduler).toHaveBeenCalledWith(
      'certificate-installs',
      { every: 5000 },
      { name: 'certificate-installs' },
    );
    expect(upsertJobScheduler).toHaveBeenCalledWith(
      'certificate-installs-late',
      { every: 60_000 },
      { name: 'certificate-installs-late' },
    );
    expect(upsertJobScheduler).toHaveBeenCalledWith(
      'certificate-batches',
      { every: 5000 },
      { name: 'certificate-batches' },
    );
  });
});
