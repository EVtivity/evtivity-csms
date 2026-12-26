// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  pgTable,
  text,
  varchar,
  integer,
  boolean,
  timestamp,
  uniqueIndex,
  unique,
  check,
} from 'drizzle-orm/pg-core';
import { jsonb } from './jsonb.js';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { createId } from '../lib/id.js';
import { invoiceAssets } from './invoices.js';

/** The two system templates the release migration inserts. */
export const STANDARD_INVOICE_TEMPLATE_ID = 'ivt_000000000001';
export const STANDARD_INVOICE_TEMPLATE_REVISION_ID = 'ivr_000000000001';
export const MODERN_INVOICE_TEMPLATE_ID = 'ivt_000000000002';
export const MODERN_INVOICE_TEMPLATE_REVISION_ID = 'ivr_000000000002';

/** An invoice layout. Its content lives in append-only revisions. */
export const invoiceTemplates = pgTable(
  'invoice_templates',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('invoiceTemplate')),
    name: varchar('name', { length: 100 }).notNull(),
    isSystem: boolean('is_system').notNull().default(false),
    isDefault: boolean('is_default').notNull().default(false),
    currentRevisionId: text('current_revision_id').references(
      (): AnyPgColumn => invoiceTemplateRevisions.id,
      { onDelete: 'restrict' },
    ),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_invoice_templates_default')
      .on(t.isDefault)
      .where(sql`is_default`),
    uniqueIndex('uq_invoice_templates_name')
      .on(sql`lower(${t.name})`)
      .where(sql`archived_at IS NULL`),
    check(
      'invoice_templates_default_live_check',
      sql`NOT ${t.isDefault} OR ${t.archivedAt} IS NULL`,
    ),
  ],
);

/** One row per save. Never updated or deleted. */
export const invoiceTemplateRevisions = pgTable(
  'invoice_template_revisions',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('invoiceTemplateRevision')),
    templateId: text('template_id')
      .notNull()
      .references((): AnyPgColumn => invoiceTemplates.id, { onDelete: 'restrict' }),
    revision: integer('revision').notNull(),
    document: jsonb('document').notNull(),
    letterheadSha256: varchar('letterhead_sha256', { length: 64 }).references(
      () => invoiceAssets.sha256,
      { onDelete: 'restrict' },
    ),
    createdByUserId: text('created_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('uq_invoice_template_revisions').on(t.templateId, t.revision)],
);
