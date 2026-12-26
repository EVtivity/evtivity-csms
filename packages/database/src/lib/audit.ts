// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { AiAuditVia } from '@evtivity/lib/ai-proposals';
import { maskUrlPassword } from '@evtivity/ocpp-protocol/secret-config';
import { announceCsmsEvent } from '@evtivity/lib/csms-event-announcer';
import { db as defaultDb } from '../config.js';
import { localAuthListAuditLog, stationAuditLog } from '../schema/audit.js';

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

type AuditDb = Pick<typeof defaultDb, 'insert'>;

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

/**
 * Returns a redacted copy of `obj` with sensitive fields replaced by the
 * literal string '<redacted>'. Recurses into nested plain objects AND arrays
 * so a sensitive field at any depth is caught (e.g. `before.driver.profile.passwordHash`
 * or `before.tokens[0].tokenHash`). A string keeps everything but the password
 * of a URL userinfo (`ftp://user:[redacted]@host/fw.bin`, a firmware campaign
 * URL). Dates and other primitives pass through unchanged.
 */
export function redactAuditPayload(obj: unknown): unknown {
  if (typeof obj === 'string') return maskUrlPassword(obj);
  if (obj == null || typeof obj !== 'object') return obj;
  if (obj instanceof Date) return obj;
  if (Array.isArray(obj)) return obj.map((item) => redactAuditPayload(item));
  const record = obj as Record<string, unknown>;
  // A setting row ({ key, value }) holds the value of an encrypted setting
  // under `value`: redacted when the key is encrypted at rest (P12), so no
  // ciphertext outlives a rotated secret. An empty value (a cleared secret)
  // holds nothing to hide and stays.
  const encryptedSettingValue =
    typeof record['key'] === 'string' &&
    isSensitiveAuditKey(record['key']) &&
    record['value'] != null &&
    record['value'] !== '';
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (isSensitiveAuditKey(k) || (k === 'value' && encryptedSettingValue)) {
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

export async function writeAudit<B, A>(
  config: AuditTableConfig,
  args: Omit<WriteAuditArgs, 'before' | 'after'> & AuditChange<B, A>,
  db: AuditDb = defaultDb,
  logger?: { warn: (obj: unknown, msg?: string) => void },
): Promise<void> {
  try {
    const values: Record<string, unknown> = {
      [toCamel(config.idColumn)]: args.entityId,
      [toCamel(`${config.idColumn}_snapshot`)]: args.entityIdSnapshot,
      action: args.action,
      actor: args.actor,
      actorUserId: args.actorUserId ?? null,
      actorDriverId: args.actorDriverId ?? null,
      actorApiKeyId: args.actorApiKeyId ?? null,
      actorLabel: args.actorLabel ?? null,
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
      notes: args.notes ?? null,
      viaAi: args.viaAi ?? viaAiStorage.getStore() ?? null,
    };
    // A station row keeps the site the station stands at now, so a later move
    // leaves this history with the old site.
    if (STATION_SITE_TABLES.has(config.table)) {
      values['auditSiteId'] =
        args.entityId == null
          ? null
          : sql`(SELECT site_id FROM charging_stations WHERE id = ${args.entityId})`;
    }
    // Drizzle insert accepts a values object keyed by camelCase JS field names.
    // We type the helper input loosely so callers don't have to import the
    // narrow per-table type; the runtime shape matches every audit table.
    await db.insert(config.table).values(values as never);
    // The Audit page and the History tabs refresh: at once on the pool, at the
    // commit of a caller's transaction (the client's begin holds the notice).
    announceAuditChange();
  } catch (err) {
    if (logger != null) {
      logger.warn(
        { err, entityId: args.entityIdSnapshot, action: args.action },
        'audit insert failed (mutation already committed)',
      );
    }
  }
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

// The audit tables whose rows are stamped with the station's site at write time.
const STATION_SITE_TABLES = new Set<PgTable>([stationAuditLog, localAuthListAuditLog]);

function toCamel(snake: string): string {
  return snake.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}
