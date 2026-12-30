// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The single writer of support cases (design principle P3, plan v0.1.45
 * section 2.13): `support_cases`, `support_case_messages`,
 * `support_case_sessions`, `support_case_reads`, `support_case_attachments`
 * rows and `support_case_audit_log`. Operator routes, portal routes and the
 * worker (driver AI analysis and sweeper) call it; a guard test
 * (`support-case-writer-guard.test.ts`, TC-AI-DR-21) fails on a write anywhere
 * else.
 *
 * Driver AI states (`ai_state`) move only forward, by compare-and-set from
 * the state the caller read (P5): `queued -> analyzing -> awaiting_feedback`,
 * then one of the terminal states `resolved_by_ai`, `escalated`, `failed`,
 * `skipped`. A case leaves `ai_assist` for `open` whenever the AI step ends
 * without the driver saying the answer solved the issue, so a person always
 * gets it.
 */

import { createHash } from 'node:crypto';
import {
  DRIVER_CLOSED_MESSAGE,
  DRIVER_REOPENED_MESSAGE,
  supportSystemMessageText,
  type SupportSystemMessage,
} from '@evtivity/lib/support-system-message';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  client,
  db,
  supportCaseAttachments,
  supportCaseAuditLog,
  supportCaseMessages,
  supportCaseReads,
  supportCaseSessions,
  supportCases,
  insertAudits,
  writeAudit,
} from '@evtivity/database';
import type { AuditActor, AuditChange, AuditPool } from '@evtivity/database';
import { dispatchDriverNotification } from '@evtivity/lib';
import type { PubSubClient } from '@evtivity/lib';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import {
  DRIVER_AI_ANSWERED_EVENT,
  DRIVER_AI_OPEN_STATES,
  DRIVER_AI_REQUESTS_CHANNEL,
  SUPPORT_CASE_AI_ASSIST_STATUS,
  SUPPORT_CASE_ASSISTANT_SENDER,
} from '@evtivity/lib/driver-ai';
import type {
  DriverActionCode,
  DriverAiConsentDecision,
  DriverAiOpenState,
  DriverAiState,
  DriverAiStateReason,
  SupportCaseCategory,
} from '@evtivity/lib/driver-ai';
import { dispatchOperatorNotification, notifySupportCaseEvent } from './support-case-notify.js';
import { ALL_TEMPLATES_DIRS } from './template-dirs.js';

export type SupportCaseRow = typeof supportCases.$inferSelect;
export type SupportCaseMessageRow = typeof supportCaseMessages.$inferSelect;
export type SupportCaseAttachmentRow = typeof supportCaseAttachments.$inferSelect;
export type SupportCasePriority = SupportCaseRow['priority'];
export type SupportCaseStatus = SupportCaseRow['status'];

/** Who made a change, as the audit log records it (`getAuditActor` in the API). */
export interface SupportCaseActor {
  actor: AuditActor;
  actorUserId?: string | null;
  actorDriverId?: string | null;
  actorApiKeyId?: string | null;
  actorLabel?: string | null;
}

interface WarnLogger {
  warn: (obj: unknown, msg?: string) => void;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const AUDIT = { table: supportCaseAuditLog, idColumn: 'support_case_id' } as const;

/** The system actor of the worker's driver AI steps. */
export const DRIVER_AI_SYSTEM_ACTOR: SupportCaseActor = {
  actor: 'system',
  actorLabel: 'driver-ai',
};

function auditRow<B, A>(
  caseId: string,
  action: string,
  actor: SupportCaseActor,
  fields: AuditChange<B, A>,
) {
  return {
    entityId: caseId,
    entityIdSnapshot: caseId,
    action,
    ...actor,
    before: fields.before,
    after: fields.after,
    facts: fields.facts,
  };
}

async function audit<B, A>(
  caseId: string,
  action: string,
  actor: SupportCaseActor,
  fields: AuditChange<B, A>,
  pool: AuditPool = db,
  log?: WarnLogger,
): Promise<void> {
  await writeAudit<unknown, unknown>(AUDIT, auditRow(caseId, action, actor, fields), pool, log);
}

/**
 * An audit row in the caller's transaction, stored with the change or not at
 * all (`insertAudits`). For audits that are part of the change itself: the
 * consent (P11 layer 2), the creation and the operator PATCH. Every other
 * audit runs after the commit through `audit()`.
 */
async function auditInTransaction<B, A>(
  tx: Tx,
  caseId: string,
  action: string,
  actor: SupportCaseActor,
  fields: AuditChange<B, A>,
): Promise<void> {
  await insertAudits<unknown, unknown>(tx, AUDIT, [auditRow(caseId, action, actor, fields)]);
}

async function nextCaseNumber(executor: Tx | typeof db): Promise<string> {
  const result = await executor.execute(sql`SELECT nextval('support_case_number_seq') as val`);
  const seq = Number((result as unknown as Array<{ val: string }>)[0]?.val ?? 1);
  return `CASE-${String(seq).padStart(5, '0')}`;
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

/** The consent the driver gave with a new case (`aiConsent` of the portal create). */
export interface SupportCaseAiConsent {
  decision: DriverAiConsentDecision;
  noticeVersion: number;
  language: string;
}

export interface CreateSupportCaseInput {
  subject: string;
  description: string;
  category: SupportCaseCategory;
  priority: SupportCasePriority;
  driverId: string | null;
  stationId: string | null;
  assignedTo: string | null;
  sessionIds: string[];
  /** Who opened the case: the driver (portal) or an operator. */
  openedBy: { type: 'driver'; driverId: string } | { type: 'operator'; userId: string };
  actor: SupportCaseActor;
  /**
   * The driver's choice, checked by the route (the feature is on, the notice
   * is current). Null: the driver was not asked (feature off, old app build,
   * operator case).
   */
  aiConsent?: SupportCaseAiConsent | null;
  /**
   * With granted consent: why the AI step cannot run (the per-minute limit),
   * so the case goes to operators at once as `skipped`. Null: queued.
   */
  aiSkipReason?: DriverAiStateReason | null;
}

/**
 * Creates a case with its first message (the description) and linked
 * sessions, in one transaction with its audit rows. Then notifies: a driver
 * case reaches operators unless the AI handles it first (`ai_assist`, E4); an
 * operator case notifies its driver. A granted, queued case is not published
 * here: the route calls `requestDriverAiAnalysis` after this returns (P4: the
 * row exists before the request).
 */
export async function createSupportCase(input: CreateSupportCaseInput): Promise<SupportCaseRow> {
  const consent = input.aiConsent ?? null;
  const granted = consent?.decision === 'granted';
  const aiQueued = granted && input.aiSkipReason == null;
  const now = new Date();
  const sessionIds = [...new Set(input.sessionIds)];

  const created = await db.transaction(async (tx) => {
    const caseNumber = await nextCaseNumber(tx);
    const [row] = await tx
      .insert(supportCases)
      .values({
        caseNumber,
        subject: input.subject,
        description: input.description,
        category: input.category,
        priority: input.priority,
        driverId: input.driverId,
        stationId: input.stationId,
        assignedTo: input.assignedTo,
        createdByDriver: input.openedBy.type === 'driver',
        status: aiQueued ? SUPPORT_CASE_AI_ASSIST_STATUS : 'open',
        ...(consent != null
          ? {
              aiConsent: consent.decision,
              aiConsentAt: now,
              aiConsentLanguage: consent.language,
              aiConsentNoticeVersion: consent.noticeVersion,
            }
          : {}),
        ...(granted
          ? {
              aiState: aiQueued ? 'queued' : 'skipped',
              aiStateReason: aiQueued ? null : (input.aiSkipReason ?? null),
            }
          : {}),
      })
      .returning();
    if (row == null) throw new Error('Failed to create support case');

    if (sessionIds.length > 0) {
      await tx
        .insert(supportCaseSessions)
        .values(sessionIds.map((sessionId) => ({ caseId: row.id, sessionId })));
    }

    await tx.insert(supportCaseMessages).values({
      caseId: row.id,
      senderType: input.openedBy.type,
      senderId: input.openedBy.type === 'driver' ? input.openedBy.driverId : input.openedBy.userId,
      body: input.description,
      isInternal: false,
    });

    // The case and its audit rows commit together or not at all.
    await auditInTransaction(tx, row.id, 'created', input.actor, { after: row });
    if (consent != null) {
      await auditInTransaction(
        tx,
        row.id,
        granted ? 'ai_consent_granted' : 'ai_consent_declined',
        input.actor,
        {
          after: {
            decision: consent.decision,
            noticeVersion: consent.noticeVersion,
            language: consent.language,
            at: now.toISOString(),
          },
        },
      );
    }
    if (sessionIds.length > 0) {
      await auditInTransaction(tx, row.id, 'sessions_linked', input.actor, {
        after: { sessionIds },
      });
    }
    if (granted && !aiQueued) {
      await auditInTransaction(tx, row.id, 'escalated_from_ai', DRIVER_AI_SYSTEM_ACTOR, {
        after: { aiState: 'skipped', reason: input.aiSkipReason ?? null },
      });
    }
    return row;
  });

  if (input.openedBy.type === 'driver') {
    if (!aiQueued) {
      void dispatchOperatorNotification(
        'new_case',
        created.id,
        created.caseNumber,
        created.subject,
        created.assignedTo,
      );
    }
    void notifySupportCaseEvent('supportCase.created', created.id, input.driverId, {
      toOperators: !aiQueued,
    });
  } else {
    if (input.driverId != null) {
      void dispatchDriverNotification(
        client,
        'supportCase.Created',
        input.driverId,
        { caseNumber: created.caseNumber, subject: created.subject, category: created.category },
        ALL_TEMPLATES_DIRS,
        getPubSub(),
      );
    }
    void notifySupportCaseEvent('supportCase.created', created.id, input.driverId);
  }
  return created;
}

/**
 * Asks the worker for the analysis of a queued case. Fail-open (P9): a lost
 * request is queued again by the `driver-ai-sweep` cron, with the same job id.
 */
export async function requestDriverAiAnalysis(
  caseId: string,
  log?: WarnLogger,
  pubsub: PubSubClient = getPubSub(),
): Promise<void> {
  try {
    await pubsub.publish(DRIVER_AI_REQUESTS_CHANNEL, JSON.stringify({ caseId }));
  } catch (err) {
    log?.warn({ err, caseId }, 'Driver AI request not published; the sweeper queues it');
  }
}

// ---------------------------------------------------------------------------
// Operator changes
// ---------------------------------------------------------------------------

export interface UpdateSupportCaseInput {
  existing: SupportCaseRow;
  /** Operator-settable statuses only (never `ai_assist`). */
  status?: Exclude<SupportCaseStatus, 'ai_assist'> | undefined;
  /** The status the operator saw when choosing the new one; `existing` was read only now. */
  expectedStatus?: SupportCaseStatus | undefined;
  priority?: SupportCasePriority | undefined;
  category?: SupportCaseCategory | undefined;
  /** Undefined: unchanged; null: unassign. */
  assignedTo?: string | null | undefined;
  /** The new assignee's name for the system message (checked by the route). */
  assigneeName?: string | null | undefined;
  addSessionIds?: string[] | undefined;
  removeSessionIds?: string[] | undefined;
  /**
   * The actor reaches some sites only: the case keeps a station or a session
   * (`SupportCaseLastSessionError` else), or the actor could not open it any more.
   */
  keepsSite?: boolean | undefined;
  userId: string;
  actor: SupportCaseActor;
}

/** The case's status changed after the operator read it; nothing was written. */
export class SupportCaseStatusChangedError extends Error {
  constructor(readonly caseId: string) {
    super(`Support case ${caseId} changed status since it was read`);
    this.name = 'SupportCaseStatusChangedError';
  }
}

/** The change would unlink the last session of a case without a station; nothing was written. */
export class SupportCaseLastSessionError extends Error {
  constructor(readonly caseId: string) {
    super(`Support case ${caseId} would belong to no site`);
    this.name = 'SupportCaseLastSessionError';
  }
}

/** Refuses to unlink the last session of a case without a station. `tx` holds the row lock. */
async function assertKeepsSession(
  tx: Tx,
  caseId: string,
  added: string[],
  removed: string[],
): Promise<void> {
  const [locked] = await tx
    .select({ stationId: supportCases.stationId })
    .from(supportCases)
    .where(eq(supportCases.id, caseId))
    .for('update');
  if (locked?.stationId != null) return;
  const linked = await tx
    .select({ sessionId: supportCaseSessions.sessionId })
    .from(supportCaseSessions)
    .where(eq(supportCaseSessions.caseId, caseId));
  const left = new Set([...linked.map((row) => row.sessionId), ...added]);
  for (const id of removed) left.delete(id);
  if (left.size === 0) throw new SupportCaseLastSessionError(caseId);
}

/**
 * The operator PATCH: field changes with one system message and one audit row
 * each, session link changes, the driver notice on resolve. An operator who
 * changes the status of a case the AI still handles ends the AI step as
 * escalated (the person took it over).
 */
export async function updateSupportCase(
  input: UpdateSupportCaseInput,
): Promise<SupportCaseRow | undefined> {
  const { existing } = input;
  const id = existing.id;
  const updates: Record<string, unknown> = { updatedAt: new Date() };
  const systemMessages: SupportSystemMessage[] = [];
  const statusChanged = input.status != null && input.status !== existing.status;

  if (statusChanged && (input.expectedStatus ?? existing.status) !== existing.status) {
    throw new SupportCaseStatusChangedError(id);
  }

  if (statusChanged && input.status != null) {
    updates['status'] = input.status;
    systemMessages.push({ kind: 'statusChanged', from: existing.status, to: input.status });
    if (input.status === 'resolved') {
      updates['resolvedAt'] = new Date();
      updates['resolutionSource'] = 'operator';
    }
    // Only a closed case has a closing time, also when it goes from closed back to resolved.
    updates['closedAt'] = input.status === 'closed' ? new Date() : null;
    if (input.status !== 'resolved' && input.status !== 'closed') {
      // Open again, as after a message of the driver: no end stays on the case.
      updates['resolutionSource'] = null;
      updates['resolvedAt'] = null;
    }
    // An open AI step ends as escalated: the person took the case over. The
    // CASE keeps a terminal state another path wrote meanwhile (P5).
    updates['aiState'] =
      sql`CASE WHEN ${supportCases.aiState} IN ('queued', 'analyzing', 'awaiting_feedback') THEN 'escalated' ELSE ${supportCases.aiState} END`;
  }

  if (input.priority != null && input.priority !== existing.priority) {
    updates['priority'] = input.priority;
    systemMessages.push({
      kind: 'priorityChanged',
      from: existing.priority,
      to: input.priority,
    });
  }

  if (input.category != null && input.category !== existing.category) {
    updates['category'] = input.category;
    systemMessages.push({
      kind: 'categoryChanged',
      from: existing.category,
      to: input.category,
    });
  }

  if (input.assignedTo !== undefined && input.assignedTo !== existing.assignedTo) {
    updates['assignedTo'] = input.assignedTo;
    if (input.assignedTo != null) {
      systemMessages.push({ kind: 'assigned', name: input.assigneeName ?? '' });
    } else {
      systemMessages.push({ kind: 'assignmentRemoved' });
    }
  }

  // A status change applies only while the case still has the status the
  // operator saw: a driver close or reopen in between wins, and the operator
  // reloads the case (409) instead of overwriting it with a stale history.
  // One transaction: a refused change writes nothing, and two people who each unlink one of
  // two sessions at the same moment wait for each other, so one of them is refused.
  const added = [...new Set(input.addSessionIds)];
  const removed = [...new Set(input.removeSessionIds)];
  const { actor } = input;
  const updated = await db.transaction(async (tx) => {
    if (input.keepsSite === true && removed.length > 0) {
      await assertKeepsSession(tx, id, added, removed);
    }
    const [row] = await tx
      .update(supportCases)
      .set(updates)
      .where(
        statusChanged
          ? and(eq(supportCases.id, id), eq(supportCases.status, existing.status))
          : eq(supportCases.id, id),
      )
      .returning();
    if (row == null && statusChanged) throw new SupportCaseStatusChangedError(id);

    if (added.length > 0) {
      await tx
        .insert(supportCaseSessions)
        .values(added.map((sid) => ({ caseId: id, sessionId: sid })))
        .onConflictDoNothing();
    }
    if (removed.length > 0) {
      await tx
        .delete(supportCaseSessions)
        .where(
          and(eq(supportCaseSessions.caseId, id), inArray(supportCaseSessions.sessionId, removed)),
        );
    }

    // One round-trip for up to four field changes in one PATCH.
    if (systemMessages.length > 0) {
      await tx.insert(supportCaseMessages).values(
        systemMessages.map((msg) => ({
          caseId: id,
          senderType: 'system' as const,
          senderId: input.userId,
          body: supportSystemMessageText(msg),
          isInternal: false,
        })),
      );
    }

    // The audit rows commit with the change.
    const record = <B, A>(action: string, fields: AuditChange<B, A>): Promise<void> =>
      auditInTransaction(tx, id, action, actor, fields);
    if (statusChanged && isOpenAiState(existing.aiState) && row?.aiState === 'escalated') {
      await record('escalated_from_ai', {
        before: { status: existing.status, aiState: existing.aiState },
        after: { status: input.status, aiState: 'escalated' },
        facts: { reason: null },
      });
    }
    if (statusChanged) {
      await record('status_changed', {
        before: { status: existing.status },
        after: { status: input.status },
      });
    }
    if (updates['priority'] !== undefined) {
      await record('priority_changed', {
        before: { priority: existing.priority },
        after: { priority: input.priority },
      });
    }
    if (updates['category'] !== undefined) {
      await record('category_changed', {
        before: { category: existing.category },
        after: { category: input.category },
      });
    }
    if (updates['assignedTo'] !== undefined) {
      await record('assigned', {
        before: { assignedTo: existing.assignedTo },
        after: { assignedTo: input.assignedTo },
      });
    }
    if (added.length > 0) await record('sessions_linked', { after: { sessionIds: added } });
    if (removed.length > 0) await record('sessions_unlinked', { before: { sessionIds: removed } });
    return row;
  });

  if (input.status === 'resolved' && existing.driverId != null) {
    void dispatchDriverNotification(
      client,
      'supportCase.Resolved',
      existing.driverId,
      {
        caseNumber: existing.caseNumber,
        subject: existing.subject,
        category: existing.category,
      },
      ALL_TEMPLATES_DIRS,
      getPubSub(),
    );
  }

  void notifySupportCaseEvent('supportCase.updated', id, existing.driverId);

  return updated;
}

/** The message a sender already added to the case under this key, null for a new one. */
export async function findMessageBySendId(
  caseId: string,
  sendId: string,
): Promise<SupportCaseMessageRow | null> {
  const [message] = await db
    .select()
    .from(supportCaseMessages)
    .where(and(eq(supportCaseMessages.caseId, caseId), eq(supportCaseMessages.sendId, sendId)));
  return message ?? null;
}

/**
 * An operator reply or internal note with its stored files, in one transaction. Notifies
 * the driver of a public reply. The same `sendId` never adds a second message: the
 * first one is returned with `added` false, and nobody is told again.
 */
export async function addOperatorMessage(input: {
  supportCase: SupportCaseRow;
  userId: string;
  body: string;
  isInternal: boolean;
  sendId?: string | undefined;
  files?: Omit<typeof supportCaseAttachments.$inferInsert, 'messageId'>[];
  actor: SupportCaseActor;
  log?: WarnLogger;
}): Promise<{ message: SupportCaseMessageRow | undefined; added: boolean }> {
  const { supportCase, sendId, files = [] } = input;
  const added = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(supportCaseMessages)
      .values({
        caseId: supportCase.id,
        senderType: 'operator',
        senderId: input.userId,
        body: input.body,
        isInternal: input.isInternal,
        ...(sendId != null ? { sendId } : {}),
      })
      .onConflictDoNothing({ target: [supportCaseMessages.caseId, supportCaseMessages.sendId] })
      .returning();
    if (row != null && files.length > 0) {
      await tx
        .insert(supportCaseAttachments)
        .values(files.map((file) => ({ ...file, messageId: row.id })));
    }
    return row;
  });
  if (added == null) {
    const first = sendId != null ? await findMessageBySendId(supportCase.id, sendId) : null;
    return { message: first ?? undefined, added: false };
  }
  const message = added;

  if (!input.isInternal && supportCase.driverId != null) {
    void dispatchDriverNotification(
      client,
      'supportCase.OperatorReply',
      supportCase.driverId,
      {
        caseNumber: supportCase.caseNumber,
        subject: supportCase.subject,
        category: supportCase.category,
      },
      ALL_TEMPLATES_DIRS,
      getPubSub(),
    );
  }

  // Internal notes stay operator-only. Driver only sees public replies.
  void notifySupportCaseEvent(
    'supportCase.newMessage',
    supportCase.id,
    input.isInternal ? null : supportCase.driverId,
  );

  await audit(
    supportCase.id,
    'message_added',
    input.actor,
    { after: { messageId: message.id, isInternal: input.isInternal } },
    db,
    input.log,
  );
  for (const attachment of files) {
    await recordSupportCaseAttachmentAdded({
      caseId: supportCase.id,
      messageId: message.id,
      attachment,
      actor: input.actor,
      ...(input.log != null ? { log: input.log } : {}),
    });
  }
  return { message, added: true };
}

/** Marks the case read by the operator (unread badge). */
export async function markSupportCaseRead(userId: string, caseId: string): Promise<void> {
  await db
    .insert(supportCaseReads)
    .values({ userId, caseId, lastReadAt: new Date() })
    .onConflictDoUpdate({
      target: [supportCaseReads.userId, supportCaseReads.caseId],
      set: { lastReadAt: new Date() },
    });
}

/** The key of the message about a refund: the same refund never writes a second one. */
function refundMessageKey(refundId: string): string {
  const hex = createHash('sha256').update(`refund:${refundId}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

/**
 * Records an issued refund on the case: a system message (best effort: the
 * refund already cleared the provider) and the `refund_issued` audit row, once
 * for each refund. A repeated request calls it too, because the first one may
 * have ended before it wrote them. Only the system message of the refund says
 * that the case knows it: in doubt both are written again.
 */
export async function recordSupportCaseRefund(input: {
  supportCase: Pick<SupportCaseRow, 'id' | 'driverId'>;
  userId: string;
  message: string;
  /** The provider's id of the refund, of its last part when it has several. */
  refundId: string;
  audit: { sessionId: string; amountCents: number; currency: string };
  actor: SupportCaseActor;
  log: WarnLogger;
}): Promise<void> {
  const id = input.supportCase.id;
  try {
    const message = {
      caseId: id,
      senderType: 'system' as const,
      senderId: input.userId,
      body: input.message,
      isInternal: false,
    };
    const sendId = refundMessageKey(input.refundId);
    const added = await db
      .insert(supportCaseMessages)
      .values({ ...message, sendId })
      .onConflictDoNothing({ target: [supportCaseMessages.caseId, supportCaseMessages.sendId] })
      .returning({ id: supportCaseMessages.id });
    if (added.length === 0) {
      const known = await findMessageBySendId(id, sendId);
      if (known?.senderType === 'system') return;
      // A client chose this send id for a message of its own: it never stands in for ours.
      await db.insert(supportCaseMessages).values(message);
    }
  } catch (err) {
    input.log.warn({ err, caseId: id }, 'Failed to write refund system message');
  }
  void notifySupportCaseEvent('supportCase.updated', id, input.supportCase.driverId);
  await audit(id, 'refund_issued', input.actor, { after: input.audit }, db, input.log);
}

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

/**
 * Stores an attachment row for a confirmed upload. Returns the row and
 * whether it was new (a retried confirm of the same key returns the existing
 * row).
 */
export async function insertSupportCaseAttachment(
  values: typeof supportCaseAttachments.$inferInsert,
): Promise<SupportCaseAttachmentRow | undefined> {
  const [row] = await db.insert(supportCaseAttachments).values(values).returning();
  return row;
}

/** Audits a new attachment (`attachment_added`). */
export async function recordSupportCaseAttachmentAdded(input: {
  caseId: string;
  messageId: number;
  attachment: Pick<SupportCaseAttachmentRow, 'fileName' | 'fileSize' | 'contentType'>;
  actor: SupportCaseActor;
  log?: WarnLogger;
}): Promise<void> {
  await audit(
    input.caseId,
    'attachment_added',
    input.actor,
    {
      after: {
        messageId: input.messageId,
        fileName: input.attachment.fileName,
        fileSize: input.attachment.fileSize,
        contentType: input.attachment.contentType,
      },
    },
    db,
    input.log,
  );
}

/**
 * Deletes an attachment row (the S3 object is removed by the caller) and
 * audits it (`attachment_deleted`) when a row was deleted.
 */
export async function deleteSupportCaseAttachment(input: {
  caseId: string;
  messageId: number;
  attachmentId: number;
  actor: SupportCaseActor;
  log?: WarnLogger;
}): Promise<void> {
  const [deleted] = await db
    .delete(supportCaseAttachments)
    .where(eq(supportCaseAttachments.id, input.attachmentId))
    .returning({
      fileName: supportCaseAttachments.fileName,
      fileSize: supportCaseAttachments.fileSize,
      contentType: supportCaseAttachments.contentType,
    });
  if (deleted == null) return;
  await audit(
    input.caseId,
    'attachment_deleted',
    input.actor,
    {
      before: {
        messageId: input.messageId,
        attachmentId: input.attachmentId,
        fileName: deleted.fileName,
        fileSize: deleted.fileSize,
        contentType: deleted.contentType,
      },
    },
    db,
    input.log,
  );
}

// ---------------------------------------------------------------------------
// Driver messages
// ---------------------------------------------------------------------------

function isOpenAiState(state: string | null): state is DriverAiOpenState {
  return state != null && (DRIVER_AI_OPEN_STATES as readonly string[]).includes(state);
}

/** The system message of a driver's own close and of a reopen by a reply. */

/** Outcome of a driver's close: `not_found` covers another driver's case too. */
export type DriverCloseOutcome =
  | { outcome: 'closed'; supportCase: SupportCaseRow }
  | { outcome: 'unchanged'; supportCase: SupportCaseRow }
  | { outcome: 'not_found' };

/**
 * The driver closes the own case: `resolved` with
 * resolution source `driver`. In one transaction under the row lock: the
 * status, the system message and the audit row with the driver as actor. A
 * case the AI still handles ends its AI step as escalated, as an operator's
 * status change does (`updateSupportCase`). A case already resolved or closed
 * changes nothing (`unchanged`). After the commit the assigned operator, else
 * the fallback admin, gets `supportCase.DriverClosed` (fail-open); the driver
 * gets no `supportCase.Resolved` notice for the own close.
 */
export async function closeSupportCaseByDriver(input: {
  caseId: string;
  driverId: string;
  log?: WarnLogger;
}): Promise<DriverCloseOutcome> {
  const { caseId, driverId } = input;
  const actor: SupportCaseActor = { actor: 'driver', actorDriverId: driverId };
  const result = await db.transaction(async (tx): Promise<DriverCloseOutcome> => {
    const [existing] = await tx
      .select()
      .from(supportCases)
      .where(and(eq(supportCases.id, caseId), eq(supportCases.driverId, driverId)))
      .for('update');
    if (existing == null) return { outcome: 'not_found' };
    if (existing.status === 'resolved' || existing.status === 'closed') {
      return { outcome: 'unchanged', supportCase: existing };
    }
    const now = new Date();
    const aiStepOpen = isOpenAiState(existing.aiState);
    const [updated] = await tx
      .update(supportCases)
      .set({
        status: 'resolved',
        resolvedAt: now,
        resolutionSource: 'driver',
        ...(aiStepOpen ? { aiState: 'escalated', aiStateReason: null } : {}),
        updatedAt: now,
      })
      .where(eq(supportCases.id, caseId))
      .returning();
    if (updated == null) return { outcome: 'not_found' };
    await tx.insert(supportCaseMessages).values({
      caseId,
      senderType: 'system',
      senderId: driverId,
      body: DRIVER_CLOSED_MESSAGE,
      isInternal: false,
    });
    if (aiStepOpen) {
      await auditInTransaction(tx, caseId, 'escalated_from_ai', actor, {
        before: { status: existing.status, aiState: existing.aiState },
        after: { status: 'resolved', aiState: 'escalated' },
        facts: { reason: null },
      });
    }
    await auditInTransaction(tx, caseId, 'status_changed', actor, {
      before: { status: existing.status, resolutionSource: existing.resolutionSource },
      after: { status: 'resolved', resolutionSource: 'driver' },
      facts: { reason: 'driver_closed' },
    });
    return { outcome: 'closed', supportCase: updated };
  });

  if (result.outcome === 'closed') {
    const row = result.supportCase;
    void dispatchOperatorNotification(
      'driver_closed',
      row.id,
      row.caseNumber,
      row.subject,
      row.assignedTo,
    );
    void notifySupportCaseEvent('supportCase.updated', row.id, driverId);
  }
  return result;
}

/**
 * A driver reply. Audited with the driver as actor. A reply to a resolved or
 * closed case reopens it (`open`). A reply on a case the AI
 * still handles escalates it to operators (`driver_replied`, plan 2.2 step 6),
 * so a driver who keeps writing reaches a person; the operator notice is then
 * the new case notice, else the driver reply notice.
 */
export async function addDriverMessage(input: {
  supportCase: SupportCaseRow;
  driverId: string;
  body: string;
  log?: WarnLogger;
}): Promise<SupportCaseMessageRow | undefined> {
  const { supportCase, driverId } = input;
  const actor: SupportCaseActor = { actor: 'driver', actorDriverId: driverId };
  // A resolved or closed case reopens when the driver writes (before, only a case the automatic
  // answer resolved did). The
  // status is read again under the row lock, not taken from the route's
  // read: a case an operator resolved or closed after that read still
  // reopens, and one an operator moved elsewhere keeps its status (P5). The
  // reopen and its system message come before the reply, so the thread reads
  // in order.
  const reopened = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ status: supportCases.status, resolutionSource: supportCases.resolutionSource })
      .from(supportCases)
      .where(eq(supportCases.id, supportCase.id))
      .for('update');
    if (current == null || (current.status !== 'resolved' && current.status !== 'closed')) {
      return false;
    }
    await tx
      .update(supportCases)
      .set({
        status: 'open',
        resolvedAt: null,
        closedAt: null,
        resolutionSource: null,
        updatedAt: new Date(),
      })
      .where(and(eq(supportCases.id, supportCase.id), eq(supportCases.status, current.status)));
    await tx.insert(supportCaseMessages).values({
      caseId: supportCase.id,
      senderType: 'system',
      senderId: driverId,
      body: DRIVER_REOPENED_MESSAGE,
      isInternal: false,
    });
    await auditInTransaction(tx, supportCase.id, 'status_changed', actor, {
      before: { status: current.status, resolutionSource: current.resolutionSource },
      after: { status: 'open', resolutionSource: null },
      facts: { reason: 'driver_replied' },
    });
    return true;
  });
  if (reopened) void notifySupportCaseEvent('supportCase.updated', supportCase.id, driverId);

  const [message] = await db
    .insert(supportCaseMessages)
    .values({
      caseId: supportCase.id,
      senderType: 'driver',
      senderId: driverId,
      body: input.body,
      isInternal: false,
    })
    .returning();

  await audit(
    supportCase.id,
    'message_added',
    actor,
    { after: { messageId: message?.id, isInternal: false } },
    db,
    input.log,
  );

  let escalated = false;
  if (isOpenAiState(supportCase.aiState)) {
    escalated = await escalateFromAi({
      caseId: supportCase.id,
      from: DRIVER_AI_OPEN_STATES,
      state: 'escalated',
      reason: 'driver_replied',
      actor,
      ...(input.log != null ? { log: input.log } : {}),
    });
  }
  if (!escalated) {
    void dispatchOperatorNotification(
      'driver_reply',
      supportCase.id,
      supportCase.caseNumber,
      supportCase.subject,
      supportCase.assignedTo,
    );
  }
  // Operators get the event unless the case is still with the AI. A lost
  // escalation race (another path escalated first) still left it open.
  const stillWithAi =
    supportCase.status === SUPPORT_CASE_AI_ASSIST_STATUS &&
    !escalated &&
    (await getSupportCaseRow(supportCase.id))?.status === SUPPORT_CASE_AI_ASSIST_STATUS;
  void notifySupportCaseEvent('supportCase.newMessage', supportCase.id, driverId, {
    toOperators: !stillWithAi,
  });
  return message;
}

// ---------------------------------------------------------------------------
// Driver AI steps
// ---------------------------------------------------------------------------

/** Reads a case row (the worker re-reads it before every step). */
export async function getSupportCaseRow(caseId: string): Promise<SupportCaseRow | undefined> {
  const [row] = await db.select().from(supportCases).where(eq(supportCases.id, caseId));
  return row;
}

/**
 * Claims a queued case for analysis (`queued -> analyzing`). False when
 * another worker or step already moved it: the job then does nothing (P7).
 */
export async function claimDriverAiAnalysis(caseId: string): Promise<boolean> {
  const rows = await db
    .update(supportCases)
    .set({ aiState: 'analyzing', updatedAt: new Date() })
    .where(
      and(
        eq(supportCases.id, caseId),
        eq(supportCases.aiState, 'queued'),
        eq(supportCases.status, SUPPORT_CASE_AI_ASSIST_STATUS),
      ),
    )
    .returning({ id: supportCases.id });
  return rows.length > 0;
}

/**
 * Puts a case stuck in `analyzing` (a worker crashed mid-call) back to
 * `queued`, so the sweeper can queue it again. Compare-and-set on the time it
 * was last changed.
 */
export async function requeueStuckDriverAiAnalysis(caseId: string, before: Date): Promise<boolean> {
  const rows = await db
    .update(supportCases)
    .set({ aiState: 'queued', updatedAt: new Date() })
    .where(
      and(
        eq(supportCases.id, caseId),
        eq(supportCases.aiState, 'analyzing'),
        sql`${supportCases.updatedAt} < ${before}`,
      ),
    )
    .returning({ id: supportCases.id });
  return rows.length > 0;
}

/**
 * Stores the validated answer as an `assistant` message and asks the driver
 * the feedback question (`analyzing -> awaiting_feedback`), in one
 * transaction. False when the case left `analyzing` meanwhile (the driver
 * replied): nothing is stored. Then the SSE event and the driver push.
 */
export async function storeDriverAiAnswer(input: {
  caseId: string;
  answer: string;
  driverActions: DriverActionCode[];
  needsOperator: boolean;
  provider: string;
  model: string;
  log?: WarnLogger;
}): Promise<boolean> {
  const now = new Date();
  const result = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(supportCases)
      .set({
        aiState: 'awaiting_feedback',
        aiStateReason: null,
        aiAnsweredAt: now,
        aiDriverActions: input.driverActions,
        aiNeedsOperator: input.needsOperator,
        updatedAt: now,
      })
      .where(
        and(
          eq(supportCases.id, input.caseId),
          eq(supportCases.aiState, 'analyzing'),
          eq(supportCases.status, SUPPORT_CASE_AI_ASSIST_STATUS),
        ),
      )
      .returning();
    if (row == null) return null;
    const [message] = await tx
      .insert(supportCaseMessages)
      .values({
        caseId: row.id,
        senderType: SUPPORT_CASE_ASSISTANT_SENDER,
        senderId: null,
        body: input.answer,
        isInternal: false,
      })
      .returning({ id: supportCaseMessages.id });
    return { row, messageId: message?.id };
  });
  if (result == null) return false;
  const stored = result.row;
  await audit(
    stored.id,
    'ai_answered',
    DRIVER_AI_SYSTEM_ACTOR,
    {
      after: {
        messageId: result.messageId,
        driverActions: input.driverActions,
        needsOperator: input.needsOperator,
        provider: input.provider,
        model: input.model,
      },
    },
    db,
    input.log,
  );
  if (stored.driverId != null) {
    void dispatchDriverNotification(
      client,
      DRIVER_AI_ANSWERED_EVENT,
      stored.driverId,
      { caseNumber: stored.caseNumber, subject: stored.subject, category: stored.category },
      ALL_TEMPLATES_DIRS,
      getPubSub(),
    );
  }
  void notifySupportCaseEvent('supportCase.updated', stored.id, stored.driverId, {
    toOperators: false,
  });
  return true;
}

export interface EscalateFromAiInput {
  caseId: string;
  /** The AI states the case may be in; anything else leaves it unchanged (P5). */
  from: readonly DriverAiOpenState[];
  /** `escalated`: handed to operators; `failed`: the analysis broke; `skipped`: it never ran. */
  state: Extract<DriverAiState, 'escalated' | 'failed' | 'skipped'>;
  reason: DriverAiStateReason | null;
  /** Only the case of this driver (a driver action). */
  driverId?: string;
  actor?: SupportCaseActor;
  log?: WarnLogger;
}

/**
 * Ends the AI step without a resolution and opens the case to operators
 * (`ai_assist -> open`), by compare-and-set from `from`. Audits
 * `escalated_from_ai` (`ai_failed` for a failure), notifies operators through
 * the new case path and sends SSE to both sides. False when the case was not
 * in one of `from`: a rerun changes nothing.
 */
export async function escalateFromAi(input: EscalateFromAiInput): Promise<boolean> {
  const now = new Date();
  const actor = input.actor ?? DRIVER_AI_SYSTEM_ACTOR;
  const result = await db.transaction(async (tx) => {
    const [before] = await tx
      .select({ aiState: supportCases.aiState })
      .from(supportCases)
      .where(eq(supportCases.id, input.caseId))
      .for('update');
    const [updated] = await tx
      .update(supportCases)
      .set({
        status: 'open',
        aiState: input.state,
        aiStateReason: input.reason,
        ...(input.reason === 'driver_declined_answer' ? { aiFeedbackAt: now } : {}),
        updatedAt: now,
      })
      .where(
        and(
          eq(supportCases.id, input.caseId),
          inArray(supportCases.aiState, [...input.from]),
          eq(supportCases.status, SUPPORT_CASE_AI_ASSIST_STATUS),
          input.driverId != null ? eq(supportCases.driverId, input.driverId) : undefined,
        ),
      )
      .returning();
    if (updated == null) return null;
    return { updated, beforeState: before?.aiState ?? null };
  });
  if (result == null) return false;
  const row = result.updated;
  await audit(
    row.id,
    input.state === 'failed' ? 'ai_failed' : 'escalated_from_ai',
    actor,
    {
      before: { status: SUPPORT_CASE_AI_ASSIST_STATUS, aiState: result.beforeState },
      after: { status: 'open', aiState: input.state },
      facts: { reason: input.reason },
    },
    db,
    input.log,
  );
  void dispatchOperatorNotification(
    'new_case',
    row.id,
    row.caseNumber,
    row.subject,
    row.assignedTo,
  );
  void notifySupportCaseEvent('supportCase.updated', row.id, row.driverId);
  return true;
}

/** Outcome of the driver's answer to "Did this solve your issue?". */
export type DriverAiFeedbackOutcome = 'resolved' | 'escalated' | 'not_awaiting';

/**
 * The feedback, asked once. Yes resolves the case as resolved by AI; No opens
 * it to operators with the transcript. Compare-and-set from
 * `awaiting_feedback` on the driver's own case: a second call returns
 * `not_awaiting` (409 `SUPPORT_CASE_AI_NOT_AWAITING_FEEDBACK`, threat T7).
 */
export async function recordDriverAiFeedback(input: {
  caseId: string;
  driverId: string;
  satisfied: boolean;
  log?: WarnLogger;
}): Promise<DriverAiFeedbackOutcome> {
  const actor: SupportCaseActor = { actor: 'driver', actorDriverId: input.driverId };
  if (!input.satisfied) {
    const escalated = await escalateFromAi({
      caseId: input.caseId,
      from: ['awaiting_feedback'],
      state: 'escalated',
      reason: 'driver_declined_answer',
      driverId: input.driverId,
      actor,
      ...(input.log != null ? { log: input.log } : {}),
    });
    return escalated ? 'escalated' : 'not_awaiting';
  }
  const now = new Date();
  const [row] = await db
    .update(supportCases)
    .set({
      status: 'resolved',
      resolvedAt: now,
      resolutionSource: 'ai',
      aiState: 'resolved_by_ai',
      aiStateReason: null,
      aiFeedbackAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(supportCases.id, input.caseId),
        eq(supportCases.driverId, input.driverId),
        eq(supportCases.aiState, 'awaiting_feedback'),
        eq(supportCases.status, SUPPORT_CASE_AI_ASSIST_STATUS),
      ),
    )
    .returning();
  if (row == null) return 'not_awaiting';
  await audit(
    row.id,
    'resolved_by_ai',
    actor,
    {
      before: {
        status: SUPPORT_CASE_AI_ASSIST_STATUS,
        aiState: 'awaiting_feedback',
        resolutionSource: null,
      },
      after: { status: 'resolved', aiState: 'resolved_by_ai', resolutionSource: 'ai' },
    },
    db,
    input.log,
  );
  // Resolved by AI cases stay visible to operators (T12) without a notice.
  void notifySupportCaseEvent('supportCase.updated', row.id, row.driverId);
  return 'resolved';
}
