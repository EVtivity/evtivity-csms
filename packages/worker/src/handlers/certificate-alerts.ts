// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { Logger } from 'pino';
import { client } from '@evtivity/database';
import { sendAuthorityAlerts, sendRenewalAlerts } from '@evtivity/services/certificate-alerts';
import type { AlertOptions } from '@evtivity/services/certificate-alerts';
import { ALL_TEMPLATES_DIRS } from '@evtivity/services/template-dirs';
import { config } from '../lib/config.js';

export const certificateAlertOptions = (log: AlertOptions['log']): AlertOptions => ({
  csmsUrl: config.CSMS_URL,
  templatesDirs: ALL_TEMPLATES_DIRS,
  log,
});

/**
 * Cron `certificate-alerts` (daily 07:00): the emails about certificates that were not renewed and
 * about the end of the authority. A batch that stopped and a lost charger are told at once
 * (certificate-install-worker.ts).
 */
export async function certificateAlertsHandler(log: Logger): Promise<void> {
  const options = certificateAlertOptions(log);
  await sendRenewalAlerts(client, options);
  await sendAuthorityAlerts(client, options);
}
