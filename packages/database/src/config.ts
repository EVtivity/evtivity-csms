// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { z } from 'zod';
import { connectionName } from '@evtivity/lib';
import { holdNoticesUntilCommit } from './lib/after-commit.js';

const dbConfigSchema = z.object({
  DATABASE_URL: z.url().default('postgres://evtivity:evtivity@localhost:5433/evtivity'),
  DB_POOL_MAX: z.coerce.number().int().positive().default(20),
  DB_POOL_IDLE_TIMEOUT: z.coerce.number().int().nonnegative().default(30),
  DB_POOL_MAX_LIFETIME: z.coerce.number().int().positive().default(300),
});

const dbConfig = dbConfigSchema.parse(process.env);

const connectionString = dbConfig.DATABASE_URL;

/**
 * Connection pool configuration.
 *
 * max: Maximum connections in the pool. Default 20 balances typical API/OCPP
 *      workloads without exhausting PostgreSQL's default max_connections (100).
 *      Tune per deployment: (max_connections - superuser_reserved) / num_pods.
 * idle_timeout: Seconds before idle connections are closed. Prevents holding
 *               connections during low-traffic periods.
 * max_lifetime: Seconds before a connection is retired regardless of activity.
 *               Prevents issues with stale connections behind load balancers
 *               or PgBouncer.
 * application_name: `evtivity@<version>`, so pg_stat_activity tells this
 *                   release's processes from older ones (the provider-switch
 *                   guard of @evtivity/payments relies on it).
 */
const client = postgres(connectionString, {
  connection: { application_name: connectionName() },
  // postgres.js 4 leaves parameter types to the server by default, which turns a Date in an
  // untyped spot (date_trunc, interval arithmetic, jsonb_build_object) into a query error.
  infer: true,
  onnotice: () => {},
  max: dbConfig.DB_POOL_MAX,
  idle_timeout: dbConfig.DB_POOL_IDLE_TIMEOUT,
  max_lifetime: dbConfig.DB_POOL_MAX_LIFETIME,
});

// Refresh notices announced inside a transaction wait for its commit.
holdNoticesUntilCommit(client);

export const db = drizzle(client);

// drizzle-orm/postgres-js overrides postgres-js serializers with `(v) => v`
// for date/timestamp OIDs and json/jsonb (114, 3802). Raw `client`-tag
// callers bind Date/Object directly and trip Buffer.byteLength(Object).
// It also replaces the array OIDs 1182 (date[]), 1185 (timestamptz[]),
// 1115 (timestamp[]) and 1231 (numeric[]: pg_type typelem 1700, not a date
// type), and postgres-js then keeps those instead of installing its own array
// serializer. A scalar date serializer on numeric[] turned `[525]` into
// "0525-01-01T...", a malformed array literal, so each array OID gets an
// array literal serializer over its element serializer.

/** Scalar date and time OIDs (pg_type): timestamptz, date, time, timestamp. */
export const DATE_OIDS = ['1184', '1082', '1083', '1114'] as const;
/** Date array OIDs (pg_type): date[], timestamptz[], timestamp[]. */
export const DATE_ARRAY_OIDS = ['1182', '1185', '1115'] as const;
/** numeric[] (pg_type OID 1231, element numeric 1700). */
export const NUMERIC_ARRAY_OID = '1231';

const dateToIso = (x: unknown): string =>
  typeof x === 'string' ? x : (x instanceof Date ? x : new Date(x as string)).toISOString();

/**
 * An undefined array element is a caller bug, never a NULL: postgres.js's own array
 * serializer throws UNDEFINED_VALUE there (no `transform.undefined` is set), so the
 * replacement does the same instead of storing NULL unseen.
 */
const undefinedArrayElement = (): Error =>
  Object.assign(new Error('Undefined values are not allowed'), { code: 'UNDEFINED_VALUE' });

const quoteArrayElement = (value: string): string =>
  '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

/** Serializes a JS array (nested arrays included) to a Postgres array literal. */
const arrayLiteral =
  (element: (x: unknown) => string) =>
  (x: unknown): string => {
    if (!Array.isArray(x)) return typeof x === 'string' ? x : element(x);
    const items = x.map((item: unknown): string => {
      if (item === undefined) throw undefinedArrayElement();
      if (item === null) return 'null';
      if (Array.isArray(item)) return arrayLiteral(element)(item);
      return quoteArrayElement(element(item));
    });
    return '{' + items.join(',') + '}';
  };

const serializers = client.options.serializers as Record<string, (x: unknown) => string>;
for (const oid of DATE_OIDS) serializers[oid] = dateToIso;
for (const oid of DATE_ARRAY_OIDS) serializers[oid] = arrayLiteral(dateToIso);
serializers[NUMERIC_ARRAY_OID] = arrayLiteral((x) => String(x));

const jsonStringify = (x: unknown): string => (typeof x === 'string' ? x : JSON.stringify(x));
for (const oid of ['114', '3802'] as const) serializers[oid] = jsonStringify;

export { client };
