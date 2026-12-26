// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import { resolveNotificationTestSinkUrl } from '@evtivity/lib/notification-test-sink';
import { resolvePaymentTerminalTestBaseUrl } from '@evtivity/lib/payment-terminal-env';

const schema = z.object({
  // Decrypts *Enc settings (the Stripe secret key for the capture retry).
  SETTINGS_ENCRYPTION_KEY: z.string().min(1),
  // OCTT conformance runs started from the dashboard connect to the OCPP
  // server and call the API here. Helm and CDK set the in-cluster addresses.
  OCPP_SERVER_URL: z.url().default('ws://localhost:7103'),
  API_BASE_URL: z.url().default('http://localhost:7102'),
  // The CSMS address the AI insight action digest email links to (`<CSMS_URL>/ai/insights`)
  // and the notice of payments that need attention.
  // Helm (shared ConfigMap) and CDK already pass it to the worker, as to the API.
  CSMS_URL: z.url().default('http://localhost:7100'),
  // Allows the simulated (test) payment provider in this process (D-T1). Default:
  // on when NODE_ENV is development or test, off otherwise (unset included: the
  // service images set production).
  PAYMENTS_ALLOW_SIMULATED: z
    .enum(['true', 'false'])
    .default(['development', 'test'].includes(process.env['NODE_ENV'] ?? '') ? 'true' : 'false')
    .transform((v) => v === 'true'),
  // OCTT conformance runs started from the dashboard: the URL at which the OCPP
  // server reaches the Test System OCSP responder the worker starts for the run
  // (it listens on the URL's port on all interfaces). Unset or empty: the OCSP
  // tests (TC_C_50, TC_C_51, TC_C_52, TC_M_24) are skipped.
  OCTT_OCSP_RESPONDER_URL: z.preprocess((v) => (v === '' ? undefined : v), z.url().optional()),
  // Notification test sink (local development only, off by default): driver SMS
  // and push go to NOTIFICATIONS_TEST_SINK_URL instead of Twilio and Expo. The
  // URL needs NOTIFICATIONS_ALLOW_TEST_SINK=true, which only NODE_ENV development
  // or test accepts (resolveNotificationTestSinkUrl below). Helm and CDK refuse both.
  NOTIFICATIONS_ALLOW_TEST_SINK: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  NOTIFICATIONS_TEST_SINK_URL: z.preprocess((v) => (v === '' ? undefined : v), z.url().optional()),
  // The deployment portal address: the fallback of the Company Portal URL for
  // portal links, and always the base of links that carry a token, such as the
  // payment terminal receipt link `<PORTAL_URL>/guest-session/<token>`.
  PORTAL_URL: z.string().default('http://localhost:7101'),
  // Allows the simulated payment terminal provider (features/payment-terminals.md).
  // Default: on when NODE_ENV is development or test, off otherwise (unset included).
  PAYMENT_TERMINALS_ALLOW_SIMULATED: z
    .enum(['true', 'false'])
    .default(['development', 'test'].includes(process.env['NODE_ENV'] ?? '') ? 'true' : 'false')
    .transform((v) => v === 'true'),
  // The payment terminal provider mock (development and test only). Helm and CDK refuse it.
  PAYMENT_TERMINAL_TEST_BASE_URL: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.url().optional(),
  ),
  // Allows simulated battery and solar readings in the load management cycle
  // (features/load-management.md). Default: on when NODE_ENV
  // is development or test, off otherwise (unset included).
  // The port of the worker's Prometheus endpoint (`/metrics`, BullMQ queue
  // depth), inside the container network only: Compose publishes no port for
  // it. Unset: no endpoint; Compose sets it with the
  // monitoring profile, Helm only while monitoring is enabled, CDK always
  // (its port is open to the observability security group only).
  WORKER_METRICS_PORT: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.coerce.number().int().min(1).max(65535).optional(),
  ),
  ENERGY_ASSETS_ALLOW_SIMULATED: z
    .enum(['true', 'false'])
    .default(['development', 'test'].includes(process.env['NODE_ENV'] ?? '') ? 'true' : 'false')
    .transform((v) => v === 'true'),
});

export type WorkerConfig = z.infer<typeof schema>;

export const config = schema.parse(process.env);

/**
 * Development relaxations (private AI base URLs) need NODE_ENV development.
 * Unset counts as production, as in the API.
 */
export function allowsDevelopmentRelaxations(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['NODE_ENV'] === 'development';
}

// Refuses the notification test sink unless NODE_ENV is development or test
// (unset included), or without the allow flag, so the process does not start
// (the senders check again, P11).
resolveNotificationTestSinkUrl(process.env);

// Refuses the payment terminal mock URL unless NODE_ENV is development or test.
resolvePaymentTerminalTestBaseUrl(process.env);
