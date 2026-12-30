// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Worker, type ConnectionOptions, type Queue } from 'bullmq';
import { client } from '@evtivity/database';
import { createLogger } from '@evtivity/lib';
import {
  MAX_INSTALLS_AT_ONCE,
  advanceDueInstalls,
  completeLateInstalls,
} from '@evtivity/services/certificate-install';
import { advanceCertificateBatches } from '@evtivity/services/certificate-batch';
import { sendStopAlerts } from '@evtivity/services/certificate-alerts';
import { startDueRenewals } from '@evtivity/services/certificate-renewal';
import { startSetupInstalls } from '@evtivity/services/controller-setup';
import { syncControllerTrust } from '@evtivity/services/controller-trust';
import { sendOcppCommandAndWait } from '@evtivity/services/ocpp-command';
import type { SendCommand } from '@evtivity/services/station-security-switch';
import { askForRoots } from '@evtivity/services/root-questions';
import { certificateAlertOptions } from './handlers/certificate-alerts.js';
import { QUEUE_NAMES } from './queues.js';

const log = createLogger('certificate-install-worker');

/** Id of the job scheduler and name of its jobs. */
const TICK = 'certificate-installs';
/** The due runs are one indexed read, so a run that is about to go on waits only this long. */
const TICK_MS = 5000;
/** Looks for stations that switched after their run had ended; a job of its own, so an error in it
 *  never keeps the tick from starting runs. */
const LATE = 'certificate-installs-late';
const LATE_MS = 60_000;
/** Moves the batches to their next group, or stops them. */
const BATCHES = 'certificate-batches';
/** Opens the automatic renewals that are due. */
const RENEWALS = 'certificate-renewals';
const RENEWALS_MS = 60_000;
/** The emails about a batch that stopped and a charger that did not come back. */
const ALERTS = 'certificate-stop-alerts';
const ALERTS_MS = 60_000;
/** Asks chargers for their roots after a start or a change. */
const QUESTIONS = 'certificate-root-questions';
const QUESTIONS_MS = 60_000;
/** Brings the Local Controllers the authorities, names and revoked certificates of their chargers. */
const TRUST = 'certificate-controller-trust';
const TRUST_MS = 10_000;

/** Starts the installation on Local Controllers that were set up with a code. */
const SETUP = 'certificate-controller-setup';
const SETUP_MS = 10_000;

/** Never queued for later: the list of then would be an old one. */
const sendNow: SendCommand = (id, action, payload, version) =>
  sendOcppCommandAndWait(id, action, payload, version, { noQueue: true });

/** Registers the jobs. Idempotent. */
export async function scheduleCertificateInstalls(queue: Queue): Promise<void> {
  await queue.upsertJobScheduler(TICK, { every: TICK_MS }, { name: TICK });
  await queue.upsertJobScheduler(BATCHES, { every: TICK_MS }, { name: BATCHES });
  await queue.upsertJobScheduler(RENEWALS, { every: RENEWALS_MS }, { name: RENEWALS });
  await queue.upsertJobScheduler(ALERTS, { every: ALERTS_MS }, { name: ALERTS });
  await queue.upsertJobScheduler(SETUP, { every: SETUP_MS }, { name: SETUP });
  await queue.upsertJobScheduler(TRUST, { every: TRUST_MS }, { name: TRUST });
  await queue.upsertJobScheduler(QUESTIONS, { every: QUESTIONS_MS }, { name: QUESTIONS });
  await queue.upsertJobScheduler(LATE, { every: LATE_MS }, { name: LATE });
}

/**
 * Moves the due certificate installations forward at each tick. All state is in the database, so
 * a lost tick costs nothing. A tick waits for the answers of its stations, so several run at once;
 * how many runs work at the same time is limited in the database, over all workers.
 */
export function createCertificateInstallWorker(
  connection: ConnectionOptions,
): Pick<Worker, 'close'> & { bullmq: Worker } {
  const closing = new AbortController();
  const worker = new Worker(
    QUEUE_NAMES.CERTIFICATE_INSTALLS,
    async (job) => {
      if (job.name === LATE) await completeLateInstalls(client, log);
      else if (job.name === BATCHES) await advanceCertificateBatches(client, log);
      else if (job.name === RENEWALS) await startDueRenewals(client, log);
      else if (job.name === ALERTS) await sendStopAlerts(client, certificateAlertOptions(log));
      else if (job.name === SETUP) await startSetupInstalls(client, log);
      else if (job.name === TRUST) await syncControllerTrust(client, sendNow, log);
      else if (job.name === QUESTIONS) await askForRoots(client, log);
      else await advanceDueInstalls(client, log, closing.signal);
    },
    { connection, concurrency: MAX_INSTALLS_AT_ONCE },
  );
  worker.on('failed', (job, err) => {
    log.error(
      { jobId: job?.id, job: job?.name, error: err },
      'Certificate installation job failed',
    );
  });
  return {
    bullmq: worker,
    close: async () => {
      closing.abort();
      await worker.close();
    },
  };
}
