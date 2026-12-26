// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  client,
  db,
  siteAuditLog,
  stopAllRunningSiteSimulationRuns,
  writeAudit,
} from '@evtivity/database';
import { getPaymentSettings, type PaymentSettings } from '@evtivity/payments';
import type { ServiceLogger } from '@evtivity/lib';
import { paymentsTestOnly } from '@evtivity/lib/payment-test-mode';
import { config as apiConfig } from './config.js';

/**
 * True when payments cannot move real money (the shared rule the simulator
 * applies too): no provider, the simulated one, Stripe with test keys or the
 * Adyen test environment. An empty Stripe key counts as live.
 */
export function paymentsAreTestOnly(settings: PaymentSettings): boolean {
  return paymentsTestOnly({
    provider: settings.provider,
    stripePublishableKey: settings.stripe.publishableKey,
    stripeSecretKey: settings.stripe.secretKey,
    adyenEnvironment: settings.adyen.environment,
  });
}

/**
 * After a payment setting was saved: stops every running site simulation when
 * payments can now move real money, with a site audit row per run. Fail-open:
 * the setting is already saved, and the simulator stops its cars by itself at
 * its next read of the payment settings.
 */
export async function stopSiteSimulationsOnLivePayments(logger: ServiceLogger): Promise<void> {
  try {
    const settings = await getPaymentSettings(apiConfig.SETTINGS_ENCRYPTION_KEY);
    if (paymentsAreTestOnly(settings)) return;
    const runs = await stopAllRunningSiteSimulationRuns(client);
    for (const run of runs) {
      await writeAudit(
        { table: siteAuditLog, idColumn: 'site_id' },
        {
          entityId: run.siteId,
          entityIdSnapshot: run.siteId,
          action: 'load_management_changed',
          actor: 'system',
          actorLabel: 'payments',
          before: { status: 'running' },
          after: { status: run.status },
          facts: { cars: run.cars, endsAt: run.endsAt },
          notes: 'site simulation stopped: the payment provider can take real payments',
        },
        db,
        logger,
      );
    }
    if (runs.length > 0)
      logger.warn({ runs: runs.length }, 'Site simulations stopped for live payments');
  } catch (err: unknown) {
    logger.warn({ err }, 'Site simulations not stopped after a payment setting change');
  }
}
