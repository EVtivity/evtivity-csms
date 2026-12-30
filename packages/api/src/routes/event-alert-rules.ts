// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq, count } from 'drizzle-orm';
import { db, eventAlertRules, eventAlertRuleAuditLog, writeAudit } from '@evtivity/database';
import { zodSchema } from '../lib/zod-schema.js';
import {
  successResponse,
  paginatedResponse,
  itemResponse,
  errorWith,
} from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { requireAllSiteAccess } from '../lib/site-access.js';
import { readsFullRecipients, recipientRefusal } from '../lib/recipient-view.js';
import { shownRecipientOf } from '@evtivity/lib/recipient-address';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import { authorize } from '../middleware/rbac.js';
import { getAuditActor } from '../lib/audit-actor.js';

const RULE_AUDIT = { table: eventAlertRuleAuditLog, idColumn: 'event_alert_rule_id' } as const;

// Company-wide configuration: a site-restricted user gets this 404 before any
// read or write (requireAllSiteAccess, features/site-access-control.md).
const ALL_SITES_RULE_NOT_FOUND = { error: 'Rule not found', code: 'RULE_NOT_FOUND' } as const;

type AlertRule = typeof eventAlertRules.$inferSelect;

/** A rule for a reader and for the history: of the address of a web call only the host. */
function shownRule(rule: AlertRule): AlertRule {
  return {
    ...rule,
    notifyRecipient: shownRecipientOf(rule.notifyChannel, rule.notifyRecipient),
  };
}

const ruleItem = z
  .object({
    id: z.number().int().min(1).describe('Identifier'),
    component: z.string().max(100).describe('OCPP component name the rule monitors'),
    variable: z.string().max(100).describe('OCPP variable name the rule monitors'),
    minSeverity: z
      .number()
      .int()
      .min(0)
      .max(9)
      .describe('Minimum severity that triggers the rule (0=Danger, 9=Informational)'),
    isEnabled: z.boolean().describe('Whether the rule is active'),
    notifyChannel: z
      .enum(['email', 'webhook', 'sms', 'log'])
      .describe('Channel used to deliver the alert'),
    notifyRecipient: z
      .string()
      .max(500)
      .describe(
        'Recipient address for the chosen channel (empty when none is set). The list holds the full webhook URL only for a user with stations:write and access to all sites, everybody else gets its host',
      ),
  })
  .loose();

// A `$name` placeholder (the old `$admin` default) was never resolved to an
// address, so it is refused instead of being stored as a recipient.
const recipientSchema = z
  .string()
  .max(500)
  // A pattern, not a refine: route schemas are validated as JSON Schema.
  .regex(/^(?!\$)/, 'notifyRecipient must be an address, not a placeholder')
  .describe('Recipient address for the chosen channel; placeholders such as $admin are refused');

const createRuleBody = z.object({
  component: z.string().min(1).max(100).describe('OCPP component name'),
  variable: z.string().min(1).max(100).describe('OCPP variable name'),
  minSeverity: z.number().int().min(0).max(9).default(0).describe('Minimum severity (0=Danger)'),
  isEnabled: z.boolean().default(true),
  notifyChannel: z.enum(['email', 'webhook', 'sms', 'log']).default('email'),
  notifyRecipient: recipientSchema.default(''),
});

const updateRuleBody = z.object({
  minSeverity: z.number().int().min(0).max(9).optional(),
  isEnabled: z.boolean().optional(),
  notifyChannel: z.enum(['email', 'webhook', 'sms', 'log']).optional(),
  notifyRecipient: recipientSchema.optional(),
});

const ruleIdParams = z.object({
  id: z.coerce.number().int().min(1).describe('Alert rule ID'),
});

export function eventAlertRuleRoutes(app: FastifyInstance): void {
  app.get('/event-alert-rules', {
    onRequest: [authorize('stations:read')],
    schema: {
      tags: ['Event Alert Rules'],
      summary: 'List event alert rules',
      operationId: 'listEventAlertRules',
      security: [{ bearerAuth: [] }],
      querystring: zodSchema(paginationQuery),
      response: { 200: paginatedResponse(ruleItem) },
    },
    handler: async (request) => {
      const { page, limit } = request.query as z.infer<typeof paginationQuery>;
      const offset = (page - 1) * limit;

      const [rows, [totalRow]] = await Promise.all([
        db.select().from(eventAlertRules).limit(limit).offset(offset),
        db.select({ count: count() }).from(eventAlertRules),
      ]);

      const data = (await readsFullRecipients(request, 'stations:write'))
        ? rows
        : rows.map(shownRule);
      return { data, total: totalRow?.count ?? 0 } satisfies PaginatedResponse<unknown>;
    },
  });

  app.post('/event-alert-rules', {
    onRequest: [authorize('stations:write')],
    schema: {
      tags: ['Event Alert Rules'],
      summary: 'Create event alert rule',
      operationId: 'createEventAlertRule',
      security: [{ bearerAuth: [] }],
      body: zodSchema(createRuleBody),
      response: {
        201: itemResponse(ruleItem),
        400: errorWith('Validation error', [
          ERROR_CODES.VALIDATION_ERROR,
          ERROR_CODES.WEB_ADDRESS_HAS_SIGN_IN,
        ]),
        404: errorWith('Rule not found, or the user is restricted to some sites', [
          ERROR_CODES.RULE_NOT_FOUND,
        ]),
        409: errorWith('A rule for this component and variable exists', [
          ERROR_CODES.DUPLICATE_ALERT_RULE,
        ]),
      },
    },
    handler: async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_RULE_NOT_FOUND))) return;
      const body = request.body as z.infer<typeof createRuleBody>;
      const refusal = recipientRefusal(body.notifyChannel, body.notifyRecipient, 'notifyRecipient');
      if (refusal != null) return reply.status(400).send(refusal);
      // One rule per component and variable (uq_event_alert_rules_component_variable).
      const [rule] = await db
        .insert(eventAlertRules)
        .values(body)
        .onConflictDoNothing({ target: [eventAlertRules.component, eventAlertRules.variable] })
        .returning();
      if (rule == null) {
        return reply.status(409).send({
          error: 'An alert rule for this component and variable already exists',
          code: 'DUPLICATE_ALERT_RULE',
        });
      }
      await writeAudit(
        RULE_AUDIT,
        {
          entityId: String(rule.id),
          entityIdSnapshot: String(rule.id),
          action: 'created',
          ...getAuditActor(request),
          after: shownRule(rule),
        },
        db,
        request.log,
      );
      return reply.status(201).send(rule);
    },
  });

  app.patch('/event-alert-rules/:id', {
    onRequest: [authorize('stations:write')],
    schema: {
      tags: ['Event Alert Rules'],
      summary: 'Update event alert rule',
      operationId: 'updateEventAlertRule',
      security: [{ bearerAuth: [] }],
      params: zodSchema(ruleIdParams),
      body: zodSchema(updateRuleBody),
      response: {
        200: itemResponse(ruleItem),
        400: errorWith('Validation error', [
          ERROR_CODES.VALIDATION_ERROR,
          ERROR_CODES.WEB_ADDRESS_HAS_SIGN_IN,
        ]),
        404: errorWith('Rule not found', [ERROR_CODES.RULE_NOT_FOUND]),
      },
    },
    handler: async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_RULE_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof ruleIdParams>;
      const body = request.body as z.infer<typeof updateRuleBody>;
      const [before] = await db.select().from(eventAlertRules).where(eq(eventAlertRules.id, id));
      if (before == null) {
        return reply.status(404).send({ error: 'Rule not found', code: 'RULE_NOT_FOUND' });
      }
      // The recipient has to fit the channel as both are after the change.
      if (body.notifyRecipient != null || body.notifyChannel != null) {
        const refusal = recipientRefusal(
          body.notifyChannel ?? before.notifyChannel,
          body.notifyRecipient ?? before.notifyRecipient,
          'notifyRecipient',
        );
        if (refusal != null) return reply.status(400).send(refusal);
      }
      const [updated] = await db
        .update(eventAlertRules)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(eventAlertRules.id, id))
        .returning();

      if (updated == null) {
        return reply.status(404).send({ error: 'Rule not found', code: 'RULE_NOT_FOUND' });
      }
      const changedKeys = (Object.keys(body) as (keyof typeof body)[]).filter(
        (key) => before[key] !== updated[key],
      );
      if (changedKeys.length > 0) {
        const shownBefore = shownRule(before);
        const shownAfter = shownRule(updated);
        const hiddenChange =
          changedKeys.includes('notifyRecipient') &&
          shownBefore.notifyRecipient === shownAfter.notifyRecipient;
        await writeAudit(
          RULE_AUDIT,
          {
            entityId: String(id),
            entityIdSnapshot: String(id),
            action: 'updated',
            ...getAuditActor(request),
            before: Object.fromEntries(changedKeys.map((key) => [key, shownBefore[key]])),
            after: Object.fromEntries(changedKeys.map((key) => [key, shownAfter[key]])),
            notes: hiddenChange ? 'Webhook address changed' : null,
          },
          db,
          request.log,
        );
      }
      return updated;
    },
  });

  app.delete('/event-alert-rules/:id', {
    onRequest: [authorize('stations:write')],
    schema: {
      tags: ['Event Alert Rules'],
      summary: 'Delete event alert rule',
      operationId: 'deleteEventAlertRule',
      security: [{ bearerAuth: [] }],
      params: zodSchema(ruleIdParams),
      response: {
        200: successResponse,
        404: errorWith('Rule not found', [ERROR_CODES.RULE_NOT_FOUND]),
      },
    },
    handler: async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_RULE_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof ruleIdParams>;

      const [deleted] = await db
        .delete(eventAlertRules)
        .where(eq(eventAlertRules.id, id))
        .returning();

      if (deleted == null) {
        return reply.status(404).send({ error: 'Rule not found', code: 'RULE_NOT_FOUND' });
      }
      await writeAudit(
        RULE_AUDIT,
        {
          entityId: null,
          entityIdSnapshot: String(id),
          action: 'deleted',
          ...getAuditActor(request),
          before: shownRule(deleted),
        },
        db,
        request.log,
      );
      return { success: true as const };
    },
  });
}
