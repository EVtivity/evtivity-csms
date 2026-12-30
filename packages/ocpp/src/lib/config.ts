// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import { servedHostsOf } from '@evtivity/lib/local-controller';
import { proxyEntryProblem } from '@evtivity/lib/trust-proxy';
import { resolveNotificationTestSinkUrl } from '@evtivity/lib/notification-test-sink';

// Compose passes an unset variable as an empty string.
function optionalInt<T extends z.ZodType>(schema: T) {
  return z.preprocess((v) => (v === '' ? undefined : v), schema.optional());
}

// An empty value (compose) counts as unset, so the default applies.
function envString<T extends z.ZodType>(schema: T) {
  return z.preprocess((v) => (v === '' ? undefined : v), schema);
}

/** The addresses the CSMS serves. */
export type ServedAddresses = Pick<
  OcppConfig,
  | 'CSMS_URL'
  | 'PORTAL_URL'
  | 'OCPP_STATION_TLS_URL'
  | 'OCPP_PUBLIC_URL'
  | 'OCPP_SERVER_URL'
  | 'OCPP_TLS_SERVER_URL'
  | 'OCPI_BASE_URL'
>;

/**
 * The lower-case hosts the CSMS serves, as this process's configuration names
 * them: the same addresses the API refuses as a controller DNS name.
 */
export function ocppServedHosts(c: ServedAddresses = config): string[] {
  return servedHostsOf([
    c.CSMS_URL,
    c.PORTAL_URL,
    c.OCPP_STATION_TLS_URL,
    c.OCPP_PUBLIC_URL,
    c.OCPP_SERVER_URL,
    c.OCPP_TLS_SERVER_URL,
    c.OCPI_BASE_URL,
  ]);
}

const schema = z.object({
  OCPP_PORT: z.coerce.number().int().positive(),
  OCPP_HOST: z.string().default('0.0.0.0'),
  OCPP_HEALTH_PORT: z.coerce.number().int().positive().default(8081),
  OCPP_TLS_PORT: z.coerce.number().int().positive().optional(),
  // File paths to PEMs on disk. Used by the Helm chart, which mounts
  // Kubernetes Secret data as files via a volumeMount.
  OCPP_TLS_CERT: z.string().optional(),
  OCPP_TLS_KEY: z.string().optional(),
  OCPP_TLS_CA: z.string().optional(),
  // Inlined PEM strings. Used by the CDK / ECS Fargate path, which pulls
  // PEMs from a Secrets Manager JSON secret and injects each value as an env
  // variable. ECS has no equivalent of a Secret-as-file mount.
  OCPP_TLS_CERT_PEM: z.string().optional(),
  OCPP_TLS_KEY_PEM: z.string().optional(),
  OCPP_TLS_CA_PEM: z.string().optional(),
  DATABASE_URL: z.url().default('postgres://evtivity:evtivity@localhost:5433/evtivity'),
  REDIS_URL: z.url().default('redis://localhost:6379'),
  SETTINGS_ENCRYPTION_KEY: z.string().min(1),
  OCPP_INSTANCE_ID: z.string().optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // Proxies whose X-Forwarded-For and X-Forwarded-Proto count. A /0 entry, or a
  // malformed prefix a loose parser reads as /0, would trust every peer.
  OCPP_TRUSTED_PROXY_CIDRS: z
    .string()
    .default('')
    .superRefine((v, ctx) => {
      for (const entry of v.split(',').map((e) => e.trim())) {
        if (entry === '') continue;
        const problem = proxyEntryProblem(entry);
        if (problem === 'trust-all' || problem === 'cidr') {
          ctx.addIssue({
            code: 'custom',
            message:
              'OCPP_TRUSTED_PROXY_CIDRS must not trust every address (0.0.0.0/0, ::/0) and takes a prefix of 1 to 3 digits after one slash',
          });
          return;
        }
        if (problem === 'address') {
          ctx.addIssue({
            code: 'custom',
            message: 'OCPP_TRUSTED_PROXY_CIDRS holds an invalid address or CIDR',
          });
          return;
        }
      }
    }),
  // WebSocket permessage-deflate (RFC 7692) on the plain and TLS listeners. A
  // station that does not offer it stays uncompressed; false turns it off
  // (for example to read frames while debugging).
  OCPP_WS_COMPRESSION: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  OCPP_MAX_CONNECTIONS_PER_IP: z.coerce.number().int().positive().default(2500),
  // Upgrade requests from one IP (an IPv6 /64) whose authentication is still
  // running. Checked before a connection-auth limiter slot.
  OCPP_MAX_PENDING_AUTH_PER_IP: z.coerce.number().int().positive().default(50),
  OCPP_MAX_MESSAGES_PER_IP_PER_SECOND: z.coerce.number().int().positive().default(5000),
  // Station connection authentications (connection-auth-limiter.ts). Unset or
  // empty: half of DB_POOL_MAX run at once, 1000 wait, for at most 10 s.
  OCPP_AUTH_MAX_CONCURRENT: optionalInt(z.coerce.number().int().positive()),
  OCPP_AUTH_MAX_QUEUED: optionalInt(z.coerce.number().int().nonnegative()),
  OCPP_AUTH_MAX_WAIT_MS: optionalInt(z.coerce.number().int().positive()),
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
  // The public addresses the CSMS serves, with the API's defaults: the Local
  // Controller CA never signs a controller certificate for one of their hosts.
  CSMS_URL: envString(z.string().default('http://localhost:7100')),
  PORTAL_URL: envString(z.string().default('http://localhost:7101')),
  OCPP_STATION_TLS_URL: envString(z.string().optional()),
  OCPP_PUBLIC_URL: envString(z.string().optional()),
  OCPP_SERVER_URL: envString(z.string().default('ws://ocpp:8080')),
  OCPP_TLS_SERVER_URL: envString(z.string().default('wss://ocpp:8443')),
  OCPI_BASE_URL: envString(z.string().optional()),
});

export type OcppConfig = z.infer<typeof schema>;

export const config = schema.parse(process.env);

// Refuses the notification test sink unless NODE_ENV is development or test
// (unset included), or without the allow flag, so the process does not start
// (the senders check again, P11).
resolveNotificationTestSinkUrl(process.env);
