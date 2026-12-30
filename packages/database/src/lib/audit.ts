// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AsyncLocalStorage } from 'node:async_hooks';
import { getTableName, is, sql } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import type postgres from 'postgres';
import type { AiAuditVia } from '@evtivity/lib/ai-proposals';
import { createLogger } from '@evtivity/lib';
import { maskUrlPassword } from '@evtivity/ocpp-protocol/secret-config';
import { countLostAuditNotes, listAuditTables } from '@evtivity/lib/audit-metrics';
import { announceCsmsEvent } from '@evtivity/lib/csms-event-announcer';
import { db as defaultDb } from '../config.js';
import * as auditSchema from '../schema/audit.js';

const { localAuthListAuditLog, stationAuditLog } = auditSchema;

listAuditTables(
  Object.values(auditSchema).flatMap((table) => (is(table, PgTable) ? [getTableName(table)] : [])),
);

export type AuditActor = 'operator' | 'driver' | 'api_key' | 'system' | 'ocpp';

export interface WriteAuditArgs {
  /** Live entity ID (text). Set to null when the source row no longer exists. */
  entityId: string | null;
  /** Snapshot of the entity ID. Always set so audit rows survive hard delete. */
  entityIdSnapshot: string;
  /** Per-entity action enum value, e.g. 'updated', 'pushed', 'deleted'. */
  action: string;
  actor: AuditActor;
  actorUserId?: string | null;
  actorDriverId?: string | null;
  actorApiKeyId?: string | null;
  /** Optional free-text label for `system` / `ocpp` actors (e.g. cron name, OCPP message type). */
  actorLabel?: string | null;
  before?: unknown;
  after?: unknown;
  /**
   * What happened with the change beside the fields it changed (the released
   * sessions of a voided invoice, the reply of a station), stored in `after`.
   */
  facts?: Record<string, unknown> | undefined;
  notes?: string | null;
  /** When the change was made, for a note that is stored later. Defaults to the time of the insert. */
  at?: Date;
  /** Defaults to the AI tool call the code runs in (`runWithAuditViaAi`). */
  viaAi?: AuditViaAi | null;
}

/**
 * Where an AI-run change came from: a chat tool call (`conversationId`,
 * `toolCallId`), an MCP call, or a confirmed proposal (`proposalId`,
 * `confirmedBy`). Read stored values with `readAiAuditVia`.
 */
export type AuditViaAi = AiAuditVia;

const viaAiStorage = new AsyncLocalStorage<AuditViaAi>();

/**
 * Runs `fn` as an AI-run request: every audit row written inside it (by the
 * route the tool injects) records `via_ai`. The API's tool executor is the
 * only caller.
 */
export function runWithAuditViaAi<T>(viaAi: AuditViaAi, fn: () => T): T {
  return viaAiStorage.run(viaAi, fn);
}

/** The AI tool call the current code runs in, if any. */
export function currentAuditViaAi(): AuditViaAi | undefined {
  return viaAiStorage.getStore();
}

export type AuditDb = Pick<typeof defaultDb, 'insert'>;

/**
 * The connection pool, never a transaction: only the pool has a `$client`, so handing a transaction
 * to a writer that swallows errors does not compile. PostgreSQL undoes a transaction after a failed
 * statement, whether its error was caught or not: a note would take the change with it.
 */
export type AuditPool = Pick<typeof defaultDb, 'insert' | '$client'>;

/**
 * Map every per-entity audit table to a single physical column name. Each
 * audit table uses `<entity>_id` + `<entity>_id_snapshot` (e.g. `site_id`,
 * `station_id_snapshot`). The helper accepts a Drizzle table object and the
 * entity-id column name so callers don't have to spell the column out.
 */
type AuditTableConfig = {
  table: PgTable;
  /** Column name without the `_snapshot` suffix, e.g. 'site_id'. */
  idColumn: string;
};

// Field names that must NEVER appear in audit before/after JSONB. These are
// password hashes, encrypted secrets, MFA seeds, and API key hashes. Anyone
// with both the audit table and the encryption key (or the time to brute
// force a hash) could otherwise impersonate the entity owner.
const SENSITIVE_AUDIT_FIELDS: ReadonlySet<string> = new Set([
  'passwordHash',
  'password_hash',
  'totpSecretEnc',
  'totp_secret_enc',
  'mfaSecret',
  'mfa_secret',
  'tokenHash',
  'token_hash',
  'basicAuthPasswordHash',
  'basic_auth_password_hash',
  'offeredPasswordHashes',
  'offered_password_hashes',
  'apiKeyHash',
  'api_key_hash',
  'clientCert',
  'client_cert',
  'clientKey',
  'client_key',
  'codeHash',
  'code_hash',
  'sessionToken',
  'session_token',
]);

/**
 * True for a key the audit must never store: a listed field, or any key that
 * names an encrypted-at-rest value (`*Enc` / `*_enc`, design principle P12),
 * such as `partnerRegistrationTokenEnc` or `outbound_token_enc`.
 */
export function isSensitiveAuditKey(key: string): boolean {
  return SENSITIVE_AUDIT_FIELDS.has(key) || key.endsWith('Enc') || key.endsWith('_enc');
}

// A zero byte, or half of a surrogate pair without its other half.
// eslint-disable-next-line no-control-regex -- the zero byte is what is removed
const NOT_STORABLE = /\u0000|\p{Surrogate}/gu;

/**
 * The text without what PostgreSQL refuses in `text` and `jsonb`. Text a person types reaches the
 * audit rows, and one such character would make the insert fail: the change would stay without a
 * trace.
 */
export function storableAuditText(text: string): string {
  return text.replace(NOT_STORABLE, '');
}

const textOrNull = (text: string | null | undefined): string | null =>
  text == null ? null : storableAuditText(text);

/**
 * Returns a redacted copy of `obj` with sensitive fields replaced by the
 * literal string '<redacted>'. Recurses into nested plain objects AND arrays
 * so a sensitive field at any depth is caught (e.g. `before.driver.profile.passwordHash`
 * or `before.tokens[0].tokenHash`). A string keeps everything but the password
 * of a URL userinfo (`ftp://user:[redacted]@host/fw.bin`, a firmware campaign
 * URL). Text and field names lose what PostgreSQL cannot store (`storableAuditText`), before the
 * checks, so such a character never hides a secret from them. Dates and other primitives pass
 * through unchanged.
 */
export function redactAuditPayload(obj: unknown): unknown {
  if (typeof obj === 'string') return maskUrlPassword(storableAuditText(obj));
  if (obj == null || typeof obj !== 'object') return obj;
  if (obj instanceof Date) return obj;
  if (Array.isArray(obj)) return obj.map((item) => redactAuditPayload(item));
  const record = obj as Record<string, unknown>;
  // A setting row ({ key, value }) holds the value of an encrypted setting
  // under `value`: redacted when the key is encrypted at rest (P12), so no
  // ciphertext outlives a rotated secret. An empty value (a cleared secret)
  // holds nothing to hide and stays.
  const entries = Object.entries(record).map(([name, v]) => [storableAuditText(name), v] as const);
  const encryptedSetting = entries.some(
    ([k, v]) => k === 'key' && typeof v === 'string' && isSensitiveAuditKey(storableAuditText(v)),
  );
  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) {
    if (isSensitiveAuditKey(k) || (k === 'value' && encryptedSetting && v != null && v !== '')) {
      out[k] = '<redacted>';
    } else {
      out[k] = redactAuditPayload(v);
    }
  }
  return out;
}

/** The fields of a snapshot, or `never` for none and for one without known fields. */
type SnapshotFields<T> = T extends null | undefined
  ? never
  : T extends readonly unknown[]
    ? never
    : T extends object
      ? string extends keyof T
        ? never
        : keyof T
      : never;

/**
 * Refuses, at compile time, a change whose `before` and `after` hold different
 * fields: the history shows a field that only one side has as set or erased
 * by the change, so a full row beside a partial one read as an edit of forty
 * fields. Read both sides with the same column list; what belongs to the event
 * alone goes into `facts`. A function that takes a change for its callers
 * takes it as `AuditChange<B, A>`, so the check reaches them.
 */
export type SameAuditFields<B, A> = [SnapshotFields<B>] extends [never]
  ? unknown
  : [SnapshotFields<A>] extends [never]
    ? unknown
    : [
          Exclude<SnapshotFields<B>, SnapshotFields<A>>,
          Exclude<SnapshotFields<A>, SnapshotFields<B>>,
        ] extends [never, never]
      ? unknown
      : {
          onlyInBefore: Exclude<SnapshotFields<B>, SnapshotFields<A>>;
          onlyInAfter: Exclude<SnapshotFields<A>, SnapshotFields<B>>;
        };

/** The two sides of a change with the same fields (`SameAuditFields`). */
export interface AuditChange<B, A> {
  before?: B | undefined;
  after?: (A & SameAuditFields<B, A>) | undefined;
  /** What happened with the change beside its fields (`WriteAuditArgs.facts`). */
  facts?: Record<string, unknown> | undefined;
}

type AuditRow<B, A> = Omit<WriteAuditArgs, 'before' | 'after'> & AuditChange<B, A>;

/** The stored columns of one audit row, the same for every drizzle writer below. */
function auditValues<B, A>(
  config: AuditTableConfig,
  args: AuditRow<B, A>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {
    [toCamel(config.idColumn)]: textOrNull(args.entityId),
    [toCamel(`${config.idColumn}_snapshot`)]: storableAuditText(args.entityIdSnapshot),
    action: args.action,
    actor: args.actor,
    actorUserId: args.actorUserId ?? null,
    actorDriverId: args.actorDriverId ?? null,
    actorApiKeyId: args.actorApiKeyId ?? null,
    actorLabel: textOrNull(args.actorLabel),
    // Always strip sensitive fields (password hashes, encrypted secrets,
    // certificate private keys) before persisting. The redactor returns
    // a fresh object so the original entity row passed in by the caller
    // is not mutated.
    before: args.before == null ? null : redactAuditPayload(args.before),
    after:
      args.after == null && args.facts == null
        ? null
        : redactAuditPayload(
            args.facts == null ? args.after : { ...(args.after as object | null), ...args.facts },
          ),
    notes: textOrNull(args.notes),
    viaAi: redactAuditPayload(args.viaAi ?? viaAiStorage.getStore() ?? null),
  };
  if (args.at != null) values['createdAt'] = args.at;
  // A station row keeps the site the station stands at now, so a later move
  // leaves this history with the old site.
  if (STATION_SITE_TABLES.has(config.table)) {
    values['auditSiteId'] =
      args.entityId == null
        ? null
        : sql`(SELECT site_id FROM charging_stations WHERE id = ${args.entityId})`;
  }
  return values;
}

/** Rows in one INSERT, far below the 65,535 values PostgreSQL takes. */
const AUDIT_ROWS_PER_INSERT = 1000;

/**
 * Stores audit rows, 1,000 in one statement, and throws when it fails. For rows that are part of the
 * change itself: in the caller's transaction they commit with the change or not at all.
 */
export async function insertAudits<B, A>(
  db: AuditDb,
  config: AuditTableConfig,
  rows: readonly AuditRow<B, A>[],
): Promise<void> {
  if (rows.length === 0) return;
  // Drizzle insert accepts a values object keyed by camelCase JS field names.
  // We type the helper input loosely so callers don't have to import the
  // narrow per-table type; the runtime shape matches every audit table.
  for (let i = 0; i < rows.length; i += AUDIT_ROWS_PER_INSERT) {
    const part = rows.slice(i, i + AUDIT_ROWS_PER_INSERT);
    await db.insert(config.table).values(part.map((row) => auditValues(config, row)));
  }
  // The Audit page and the History tabs refresh: at once on the pool, at the
  // commit of a caller's transaction (the client's begin holds the notice).
  announceAuditChange();
}

/**
 * One audit row after a change that is stored already: a failure is logged and counted
 * (`audit_notes_lost_total`), never thrown.
 */
export async function writeAudit<B, A>(
  config: AuditTableConfig,
  args: AuditRow<B, A>,
  db: AuditPool = defaultDb,
  logger?: { warn: (obj: unknown, msg?: string) => void },
): Promise<void> {
  try {
    await db.insert(config.table).values(auditValues(config, args) as never);
    announceAuditChange();
  } catch (err) {
    reportLostAuditNotes(err, config, [args], logger);
  }
}

/**
 * Logs and counts notes that could not be stored (`audit_notes_lost_total`), for every writer that
 * keeps the change without them.
 */
export function reportLostAuditNotes(
  err: unknown,
  config: AuditTableConfig,
  rows: readonly Pick<WriteAuditArgs, 'entityIdSnapshot' | 'action'>[],
  logger?: { warn: (obj: unknown, msg?: string) => void },
): void {
  const table = getTableName(config.table);
  countLostAuditNotes(table, rows.length);
  const ids = rows.map((row) => row.entityIdSnapshot);
  (logger ?? createLogger('audit')).warn(
    { err, table, entityId: ids.length === 1 ? ids[0] : ids, action: rows[0]?.action },
    'audit insert failed, the change is kept',
  );
}

/**
 * Refreshes the Audit page and every History tab (`audit.changed` on
 * csms_events, audit:read, all-site users only).
 * Ids only: the notice names no entity, table or actor. Coalesced by the
 * announcer; inside a transaction it waits for the commit.
 */
export function announceAuditChange(): void {
  announceCsmsEvent('audit.changed', { eventType: 'audit.changed' });
}

/**
 * `writeAudit` in a transaction of the plain client: the row and the change are stored together, or
 * neither is. An error ends the transaction of the caller.
 */
export async function writeAuditIn<B, A>(
  tx: postgres.TransactionSql,
  config: AuditTableConfig,
  args: Omit<WriteAuditArgs, 'before' | 'after' | 'at'> & AuditChange<B, A>,
): Promise<void> {
  const json = (value: unknown): string | null => (value == null ? null : JSON.stringify(value));
  const after =
    args.facts == null ? args.after : { ...(args.after as object | null), ...args.facts };
  const stamped = STATION_SITE_TABLES.has(config.table);
  await tx`
    INSERT INTO ${tx(getTableName(config.table))}
      (${tx(config.idColumn)}, ${tx(`${config.idColumn}_snapshot`)}, action, actor, actor_user_id,
       actor_driver_id, actor_api_key_id, actor_label, before, after, notes, via_ai
       ${stamped ? tx`, audit_site_id` : tx``})
    VALUES
      (${textOrNull(args.entityId)}, ${storableAuditText(args.entityIdSnapshot)}, ${args.action}, ${args.actor},
       ${args.actorUserId ?? null}, ${args.actorDriverId ?? null}, ${args.actorApiKeyId ?? null},
       ${textOrNull(args.actorLabel)}, ${json(redactAuditPayload(args.before))}::text::jsonb,
       ${json(redactAuditPayload(after))}::text::jsonb, ${textOrNull(args.notes)},
       ${json(redactAuditPayload(args.viaAi ?? viaAiStorage.getStore()))}::text::jsonb
       ${stamped ? tx`, (SELECT site_id FROM charging_stations WHERE id = ${args.entityId})` : tx``})
  `;
  announceAuditChange();
}

// The audit tables whose rows are stamped with the station's site at write time.
const STATION_SITE_TABLES = new Set<PgTable>([stationAuditLog, localAuthListAuditLog]);

function toCamel(snake: string): string {
  return snake.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}
