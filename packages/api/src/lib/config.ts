// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import { resolveNotificationTestSinkUrl } from '@evtivity/lib/notification-test-sink';
import { resolveSimProviderTestBaseUrl } from '@evtivity/lib/sim-test-base-url';
import { resolvePaymentTerminalTestBaseUrl } from '@evtivity/lib/payment-terminal-env';
import { parseTrustProxy } from '@evtivity/lib/trust-proxy';
import { isWeakJwtSecret, MIN_DEPLOYMENT_SECRET_LENGTH } from '@evtivity/lib/deployment-secrets';
import { webauthnRpIdProblem } from './webauthn-rp.js';

const schema = z.object({
  API_PORT: z.coerce.number().int().positive(),
  API_HOST: z.string().default('0.0.0.0'),
  JWT_SECRET: z.string().min(1).default('dev-secret-change-in-production'),
  CORS_ORIGIN: z.string().default('*'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // Unset counts as production: every development relaxation (CORS `*`, private
  // AI base URLs, the simulated payment provider) needs an explicit development.
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(3000),
  RATE_LIMIT_WINDOW: z.string().default('1 minute'),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(30),
  AUTH_RATE_LIMIT_WINDOW: z.string().default('1 minute'),
  // Fleet member invitation limits, counted from the invitation table. At least
  // 1 each, so a limit can be raised but never turned off.
  FLEET_INVITATION_ADDRESS_DAILY_LIMIT: z.coerce.number().int().min(1).max(100).default(5),
  FLEET_INVITATION_USER_HOURLY_LIMIT: z.coerce.number().int().min(1).max(10000).default(20),
  FLEET_INVITATION_FLEET_DAILY_LIMIT: z.coerce.number().int().min(1).max(100000).default(100),
  METRICS_PORT: z.coerce.number().int().positive().default(9091),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  // Required: encryption key for settings storing secrets (Stripe, S3,
  // SSO, reCAPTCHA, PnC). Defaulting to empty meant the API started fine
  // and only failed at runtime when a route tried to decrypt; per the
  // fail-loud-at-critical-edges rule, refuse to start when missing.
  SETTINGS_ENCRYPTION_KEY: z.string().min(1),
  CSMS_URL: z.string().default('http://localhost:7100'),
  PORTAL_URL: z.string().default('http://localhost:7101'),
  COOKIE_DOMAIN: z.string().optional(),
  // WebAuthn relying party ID (a domain, no scheme or port) for passkeys and
  // security keys. Empty (default) uses the host of CSMS_URL for operators and
  // of PORTAL_URL for drivers. A parent domain of both hosts lets the CSMS and
  // the portal share it; one that is not a parent of the portal host serves the
  // CSMS only, and the portal keeps its own host.
  WEBAUTHN_RP_ID: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().optional(),
  ),
  // The way back in for an operator reCAPTCHA locks out: true switches it off for every
  // sign-in, whatever Settings > Security > reCAPTCHA says, until it is removed again.
  RECAPTCHA_DISABLED: z
    .enum(['', 'true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // Proxies in front of the API (Fastify trustProxy): empty (default) trusts
  // none, else a comma-separated list of proxy IPs or CIDRs. Behind it, the client
  // address (rate limits, audit and access logs) and the protocol come from
  // X-Forwarded-For and X-Forwarded-Proto. `true` is refused (spoofable).
  TRUST_PROXY: z
    .string()
    .default('')
    .transform((v, ctx) => {
      try {
        return parseTrustProxy(v);
      } catch (err) {
        ctx.addIssue({ code: 'custom', message: (err as Error).message });
        return z.NEVER;
      }
    }),
  // Public wss:// address stations use for security profiles 2 and 3, without
  // the station identity. Needed to move a connected 2.1 station from plain
  // WebSocket to TLS (OCPP 2.1 A05); unset disables that upgrade.
  OCPP_STATION_TLS_URL: z.url().optional(),
  // The other public address of the OCPP server, when OCPP_STATION_TLS_URL names a load balancer
  // for client certificates: no certificate of the CSMS may carry either host.
  OCPP_PUBLIC_URL: z.preprocess((v) => (v === '' ? undefined : v), z.url().optional()),
  // The OCPP server endpoints the simulators connect to, plain and TLS: the
  // URLs the simulator pairing stores and the only simulator targets the API
  // accepts. The same defaults as the simulator's own config (local dev).
  OCPP_SERVER_URL: z.url().default('ws://ocpp:8080'),
  OCPP_TLS_SERVER_URL: z.url().default('wss://ocpp:8443'),
  // Allows the simulated (test) payment provider in this process (D-T1). Default:
  // on when NODE_ENV is development or test, off otherwise (unset included: the
  // service images set production).
  PAYMENTS_ALLOW_SIMULATED: z
    .enum(['true', 'false'])
    .default(['development', 'test'].includes(process.env['NODE_ENV'] ?? '') ? 'true' : 'false')
    .transform((v) => v === 'true'),
  // Notification test sink (local development only, off by default): driver SMS
  // and push go to NOTIFICATIONS_TEST_SINK_URL instead of Twilio and Expo. The
  // URL needs NOTIFICATIONS_ALLOW_TEST_SINK=true, which only NODE_ENV development
  // or test accepts (resolveNotificationTestSinkUrl below). Helm and CDK refuse both.
  NOTIFICATIONS_ALLOW_TEST_SINK: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  NOTIFICATIONS_TEST_SINK_URL: z.preprocess((v) => (v === '' ? undefined : v), z.url().optional()),
  // SIM provider mock (local development and tests only, off by default): the
  // SIM provider adapters call this base URL instead of the vendor hosts. Only
  // NODE_ENV development or test accepts it (resolveSimProviderTestBaseUrl
  // below). Helm and CDK refuse it.
  SIM_PROVIDER_TEST_BASE_URL: z.preprocess((v) => (v === '' ? undefined : v), z.url().optional()),
  // Allows the simulated payment terminal provider (features/payment-terminals.md),
  // a money-free path an operator with settings access must not turn on. Default:
  // on when NODE_ENV is development or test, off otherwise (unset included).
  PAYMENT_TERMINALS_ALLOW_SIMULATED: z
    .enum(['true', 'false'])
    .default(['development', 'test'].includes(process.env['NODE_ENV'] ?? '') ? 'true' : 'false')
    .transform((v) => v === 'true'),
  // The payment terminal provider mock (development and test only): the ID TECH
  // adapter calls it instead of the PSG hosts (resolvePaymentTerminalTestBaseUrl
  // below). Helm and CDK refuse it.
  PAYMENT_TERMINAL_TEST_BASE_URL: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.url().optional(),
  ),
  // Allows simulated battery and solar readings (`telemetry = 'simulated'`,
  // features/load-management.md): a supply credit no real equipment gives, which
  // an operator with load management access must not turn on.
  // Default: on when NODE_ENV is development or test, off otherwise (unset
  // included). Helm sets false, CDK refuses it in prod.
  ENERGY_ASSETS_ALLOW_SIMULATED: z
    .enum(['true', 'false'])
    .default(['development', 'test'].includes(process.env['NODE_ENV'] ?? '') ? 'true' : 'false')
    .transform((v) => v === 'true'),
});

export type ApiConfig = z.infer<typeof schema>;
export const config = schema.parse(process.env);

// A JWT secret anyone can read signs tokens anyone can forge: refuse a short or
// published value (the unit tests run with their own fixtures).
if (config.NODE_ENV !== 'test' && isWeakJwtSecret(config.JWT_SECRET)) {
  throw new Error(
    `JWT_SECRET must be at least ${String(MIN_DEPLOYMENT_SECRET_LENGTH)} characters and not a published example value: generate one with openssl rand -hex 32`,
  );
}

// A relying party ID the CSMS origin cannot use would fail every passkey
// ceremony, so the process refuses to start instead.
const rpIdProblem = webauthnRpIdProblem(config.WEBAUTHN_RP_ID, config.CSMS_URL);
if (rpIdProblem != null) throw new Error(`WEBAUTHN_RP_ID: ${rpIdProblem}`);

// Refuses the notification test sink unless NODE_ENV is development or test
// (unset included), or without the allow flag, so the process does not start
// (the senders check again, P11).
resolveNotificationTestSinkUrl(process.env);

// Refuses the SIM provider mock URL unless NODE_ENV is development or test, so
// provider credentials can never be sent to it in production.
resolveSimProviderTestBaseUrl(process.env);

// Refuses the payment terminal mock URL unless NODE_ENV is development or test,
// so terminal credentials can never be sent to it in production.
resolvePaymentTerminalTestBaseUrl(process.env);
