// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  pgTable,
  text,
  varchar,
  integer,
  boolean,
  timestamp,
  serial,
  index,
  unique,
  check,
  foreignKey,
} from 'drizzle-orm/pg-core';
import { jsonb } from './jsonb.js';
import { sql } from 'drizzle-orm';
import { createId } from '../lib/id.js';
import { drivers } from './drivers.js';

/**
 * One row per legal document: the two system documents (Terms of Service and
 * Privacy Policy, inserted by the release migration) and the documents
 * operators add. The key never changes (trigger); a document is archived,
 * never deleted. Holds what drivers must do with the document and the
 * operator's unpublished draft.
 */
export const legalDocuments = pgTable(
  'legal_documents',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('legalDocument')),
    key: varchar('key', { length: 48 }).notNull(),
    /** The name per portal language, at least one (CHECK `legal_documents_names_check`). */
    names: jsonb('names').notNull(),
    /** Terms of Service and Privacy Policy: never archived, key and name fixed. */
    system: boolean('system').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    requirement: varchar('requirement', { length: 16 }).notNull().default('none'),
    /** Unpublished texts per language, null when there is no draft. */
    draftText: jsonb('draft_text'),
    draftUpdatedAt: timestamp('draft_updated_at', { withTimezone: true }),
    draftUpdatedBy: text('draft_updated_by'),
    /** Raised by every change drivers can see; the cached reader compares it. */
    revision: integer('revision').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_legal_documents_key').on(t.key),
    check(
      'legal_documents_key_check',
      sql`char_length(${t.key}) BETWEEN 2 AND 48 AND ${t.key} ~ '^[a-z][a-z0-9]*([-_][a-z0-9]+)*$' AND ${t.key} NOT IN ('terms-of-service', 'privacy-policy')`,
    ),
    check(
      'legal_documents_requirement_check',
      sql`${t.requirement} IN ('none', 'acknowledge', 'accept')`,
    ),
    check(
      'legal_documents_system_active_check',
      sql`NOT (${t.system} AND ${t.archivedAt} IS NOT NULL)`,
    ),
    check(
      'legal_documents_names_check',
      sql`jsonb_typeof(${t.names}) = 'object' AND (btrim(coalesce(${t.names}->>'en', '')) <> '' OR btrim(coalesce(${t.names}->>'de', '')) <> '' OR btrim(coalesce(${t.names}->>'es', '')) <> '' OR btrim(coalesce(${t.names}->>'zh', '')) <> '' OR btrim(coalesce(${t.names}->>'zh-TW', '')) <> '')`,
    ),
  ],
);

/** One row per published version. Never updated or deleted (trigger). */
export const legalDocumentVersions = pgTable(
  'legal_document_versions',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('legalDocumentVersion')),
    documentId: text('document_id')
      .notNull()
      .references(() => legalDocuments.id, { onDelete: 'restrict' }),
    number: integer('number').notNull(),
    texts: jsonb('texts').notNull(),
    requiresRenewal: boolean('requires_renewal').notNull(),
    changeNote: text('change_note'),
    /** Null when the system published it (the release migration, the demo seed). */
    publishedByUserId: text('published_by_user_id'),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_legal_document_versions_number').on(t.documentId, t.number),
    unique('uq_legal_document_versions_id_document').on(t.id, t.documentId),
    check('legal_document_versions_number_check', sql`${t.number} >= 1`),
  ],
);

/**
 * One row per driver, version and kind of answer (accepted or acknowledged). Never
 * updated or deleted (trigger), except the erasure, which clears the IP and
 * user agent.
 */
export const driverLegalAcceptances = pgTable(
  'driver_legal_acceptances',
  {
    id: serial('id').primaryKey(),
    driverId: text('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'restrict' }),
    documentId: text('document_id').notNull(),
    versionId: text('version_id').notNull(),
    kind: varchar('kind', { length: 16 }).notNull(),
    channel: varchar('channel', { length: 16 }).notNull(),
    ipAddress: varchar('ip_address', { length: 64 }),
    userAgent: varchar('user_agent', { length: 255 }),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull().defaultNow(),
    // The driver's legal answers round when the answer was given; only the current round counts.
    answersRound: integer('answers_round').notNull().default(0),
  },
  (t) => [
    // One answer per driver, version, kind and round: an acknowledged version is agreed to
    // with a second row (OD-10), and a new round answers a version again.
    unique('uq_driver_legal_acceptances_driver_version_kind_round').on(
      t.driverId,
      t.versionId,
      t.kind,
      t.answersRound,
    ),
    foreignKey({
      name: 'driver_legal_acceptances_version_fk',
      columns: [t.versionId, t.documentId],
      foreignColumns: [legalDocumentVersions.id, legalDocumentVersions.documentId],
    }).onDelete('restrict'),
    index('idx_driver_legal_acceptances_version').on(t.versionId),
    check('driver_legal_acceptances_kind_check', sql`${t.kind} IN ('accepted', 'acknowledged')`),
    check(
      'driver_legal_acceptances_channel_check',
      sql`${t.channel} IN ('registration', 'portal', 'app')`,
    ),
  ],
);
