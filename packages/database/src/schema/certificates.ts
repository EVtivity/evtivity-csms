// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  primaryKey,
  pgTable,
  pgEnum,
  serial,
  varchar,
  boolean,
  text,
  timestamp,
  integer,
  index,
  smallint,
  uniqueIndex,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { chargingStations } from './assets.js';
import { driverTokens } from './drivers.js';
import { users } from './identity.js';
import { createId } from '../lib/id.js';

export const certificateStatusEnum = pgEnum('certificate_status', ['active', 'expired', 'revoked']);

export const csrStatusEnum = pgEnum('csr_status', [
  'pending',
  'submitted',
  'signed',
  'rejected',
  'expired',
]);

export const pkiCaCertificates = pgTable(
  'pki_ca_certificates',
  {
    id: serial('id').primaryKey(),
    certificateType: varchar('certificate_type', { length: 50 }).notNull(),
    certificate: text('certificate').notNull(),
    serialNumber: varchar('serial_number', { length: 255 }),
    issuer: varchar('issuer', { length: 500 }),
    subject: varchar('subject', { length: 500 }),
    validFrom: timestamp('valid_from', { withTimezone: true }),
    validTo: timestamp('valid_to', { withTimezone: true }),
    hashAlgorithm: varchar('hash_algorithm', { length: 10 }),
    issuerNameHash: varchar('issuer_name_hash', { length: 128 }),
    issuerKeyHash: varchar('issuer_key_hash', { length: 128 }),
    status: certificateStatusEnum('status').notNull().default('active'),
    source: varchar('source', { length: 50 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_pki_ca_cert_type_status').on(table.certificateType, table.status)],
);

export const pkiCsrRequests = pgTable(
  'pki_csr_requests',
  {
    id: serial('id').primaryKey(),
    stationId: text('station_id').references(() => chargingStations.id, { onDelete: 'set null' }),
    csr: text('csr').notNull(),
    certificateType: varchar('certificate_type', { length: 50 }).notNull(),
    requestId: integer('request_id'),
    status: csrStatusEnum('status').notNull().default('pending'),
    signedCertificateChain: text('signed_certificate_chain'),
    providerReference: varchar('provider_reference', { length: 500 }),
    errorMessage: text('error_message'),
    /** Why the charger certificate authority did not sign it by itself, as a code. */
    refusal: varchar('refusal', { length: 32 }),
    /** The security profile of the connection the request came over; null before v0.1.57. */
    securityProfile: integer('security_profile'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    /** What the station said to the signed certificate: sent (no answer yet), installed, refused. */
    stationStatus: varchar('station_status', { length: 16 }),
    stationStatusReason: text('station_status_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_pki_csr_station_status').on(table.stationId, table.status)],
);

// The certificate authorities that sign the client certificates of chargers (security profile 3).
// `signing` signs and is trusted, `trusted` is only trusted, `removed` is neither and is final.
// Never the Local Controller CA and never the Plug and Charge contract CA: each has its own chain.
export const chargerCertificateAuthorityStatusEnum = pgEnum(
  'charger_certificate_authority_status',
  ['signing', 'trusted', 'removed'],
);

export const chargerCertificateAuthorities = pgTable(
  'charger_certificate_authorities',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('chargerCertificateAuthority')),
    status: chargerCertificateAuthorityStatusEnum('status').notNull(),
    source: varchar('source', { length: 16 }).$type<'generated' | 'imported'>().notNull(),
    /** The organization (O) of the certificates it signs (OCPP A00.FR.509). */
    organizationName: varchar('organization_name', { length: 64 }).notNull(),
    /** The public certificate, PEM. */
    certificate: text('certificate').notNull(),
    /** The certificates above it up to the root, PEM; null when the authority is a root. */
    chain: text('chain'),
    /**
     * PKCS#8 PEM, encrypted with SETTINGS_ENCRYPTION_KEY. Never in a reply, log line or audit row.
     * Null on an imported one that signs: the operator signs by hand, outside of the CSMS.
     */
    privateKeyEnc: text('private_key_enc'),
    /** SHA-256 of the certificate, as node:crypto writes it (AA:BB:...). */
    fingerprint: varchar('fingerprint', { length: 95 }).notNull(),
    subject: varchar('subject', { length: 500 }).notNull(),
    serialNumber: varchar('serial_number', { length: 255 }).notNull(),
    validFrom: timestamp('valid_from', { withTimezone: true }).notNull(),
    validTo: timestamp('valid_to', { withTimezone: true }).notNull(),
    /** Days before its end of the last email about it (certificate-alerts.ts). */
    alertStep: integer('alert_step'),
    /** Signs only for chargers that know only RSA (A00.FR.422), beside the one for all others. */
    rsaOnly: boolean('rsa_only').notNull().default(false),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    removedBy: text('removed_by').references(() => users.id, { onDelete: 'set null' }),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_charger_certificate_authorities_fingerprint').on(table.fingerprint),
    uniqueIndex('uq_charger_certificate_authorities_signing')
      .on(table.rsaOnly)
      .where(sql`status = 'signing'`),
    check('ck_charger_certificate_authorities_source', sql`source IN ('generated', 'imported')`),
    check(
      'ck_charger_certificate_authorities_signing_key',
      sql`status <> 'signing' OR private_key_enc IS NOT NULL OR source = 'imported'`,
    ),
  ],
);

// The roots an operator adds to bring them to the chargers before the server certificate changes, or
// for chargers behind a gateway. Which charger has one: `station_certificates` rows of the type
// CSMSRootCertificate.
export const chargerServerRoots = pgTable(
  'charger_server_roots',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('chargerServerRoot')),
    /** The next server certificate, or a gateway that ends the encryption before the OCPP server. */
    rootFor: varchar('root_for', { length: 16 }).$type<'server' | 'gateway'>().notNull(),
    certificate: text('certificate').notNull(),
    /** The next server certificate with its chain, PEM (public): checked to lead to this root. */
    serverCertificate: text('server_certificate'),
    /** SHA-256 of the certificate, as node:crypto writes it (AA:BB:...). */
    fingerprint: varchar('fingerprint', { length: 95 }).notNull(),
    subject: varchar('subject', { length: 500 }).notNull(),
    validTo: timestamp('valid_to', { withTimezone: true }).notNull(),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    removedBy: text('removed_by').references(() => users.id, { onDelete: 'set null' }),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_charger_server_roots_fingerprint')
      .on(table.fingerprint, table.rootFor)
      .where(sql`removed_at IS NULL`),
    check('ck_charger_server_roots_root_for', sql`root_for IN ('server', 'gateway')`),
  ],
);

/**
 * An operator looked at a charger that lists no roots and saw that it holds this one. It counts until
 * the CSMS changes the roots of the charger again.
 */
export const chargerRootChecks = pgTable(
  'charger_root_checks',
  {
    rootId: text('root_id')
      .notNull()
      .references(() => chargerServerRoots.id, { onDelete: 'cascade' }),
    stationId: text('station_id')
      .notNull()
      .references(() => chargingStations.id, { onDelete: 'cascade' }),
    checkedBy: text('checked_by').references(() => users.id, { onDelete: 'set null' }),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.rootId, table.stationId] })],
);

export const stationCertificates = pgTable(
  'station_certificates',
  {
    id: serial('id').primaryKey(),
    stationId: text('station_id')
      .notNull()
      .references(() => chargingStations.id, { onDelete: 'cascade' }),
    certificateType: varchar('certificate_type', { length: 50 }).notNull(),
    certificate: text('certificate').notNull(),
    serialNumber: varchar('serial_number', { length: 255 }),
    issuer: varchar('issuer', { length: 500 }),
    subject: varchar('subject', { length: 500 }),
    validFrom: timestamp('valid_from', { withTimezone: true }),
    validTo: timestamp('valid_to', { withTimezone: true }),
    hashAlgorithm: varchar('hash_algorithm', { length: 10 }),
    issuerNameHash: varchar('issuer_name_hash', { length: 128 }),
    issuerKeyHash: varchar('issuer_key_hash', { length: 128 }),
    parentCaId: integer('parent_ca_id').references(() => pkiCaCertificates.id, {
      onDelete: 'set null',
    }),
    source: varchar('source', { length: 50 }),
    status: certificateStatusEnum('status').notNull().default('active'),
    /** When the station accepted the certificate or signed in with it; null while only sent. */
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    /**
     * Revoked because the station refused it: only then may it become active
     * again. False for a certificate somebody revoked.
     */
    refusedByStation: boolean('refused_by_station').notNull().default(false),
    /** How often the CSMS sent this certificate since the station last refused it. */
    sentCount: integer('sent_count').notNull().default(0),
    /** The CSMS's own authority that signed it; null for a certificate of another authority. */
    authorityId: text('authority_id').references(() => chargerCertificateAuthorities.id),
    /** SHA-256 of the certificate (AA:BB:...); null when only the hash data of the station is known. */
    fingerprint: varchar('fingerprint', { length: 95 }),
    /** A CSMS root: the last list of the station with it (services root-state.ts). */
    listedAt: timestamp('listed_at', { withTimezone: true }),
    /** When the CSMS last saw it at a TLS handshake: only this proves that it works. */
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    /** The day its automatic renewal may start. */
    renewAfter: timestamp('renew_after', { withTimezone: true }),
    /** Days before its end of the last email about it (certificate-alerts.ts), 999: Renewal Failed. */
    renewalAlertStep: integer('renewal_alert_step'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: varchar('revoked_reason', { length: 64 }),
    /** Allow Expired Certificate: until then it opens a connection although it ended (A00.FR.429). */
    expiredAllowedUntil: timestamp('expired_allowed_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_station_certificates_station_id').on(table.stationId),
    index('idx_station_certificates_status').on(table.status),
    index('idx_station_certificates_authority')
      .on(table.authorityId)
      .where(sql`authority_id IS NOT NULL`),
    index('idx_station_certificates_root')
      .on(table.stationId, table.fingerprint)
      .where(sql`certificate_type = 'CSMSRootCertificate'`),
    uniqueIndex('uq_station_certificates_root')
      .on(table.stationId, table.fingerprint)
      .where(sql`certificate_type = 'CSMSRootCertificate' AND status = 'active'`),
    index('idx_station_certificates_fingerprint')
      .on(table.fingerprint)
      .where(sql`certificate_type = 'ChargingStationCertificate'`),
  ],
);

// ISO 15118 contracts the local contract CA provisions (pnc.provider =
// 'local'). A contract is an eMAID driver token bound to the vehicle PCID
// (the OEM provisioning certificate subject) that may install it. Written
// only by the API pnc-contract service. Revoked is terminal.
export const pncContractStatusEnum = pgEnum('pnc_contract_status', ['active', 'revoked']);

export const pncContracts = pgTable(
  'pnc_contracts',
  {
    id: serial('id').primaryKey(),
    driverTokenId: text('driver_token_id')
      .notNull()
      .references(() => driverTokens.id, { onDelete: 'cascade' }),
    pcid: varchar('pcid', { length: 64 }).notNull(),
    status: pncContractStatusEnum('status').notNull().default('active'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_pnc_contracts_driver_token').on(table.driverTokenId),
    index('idx_pnc_contracts_pcid_status').on(table.pcid, table.status),
  ],
);

// Contract certificates the local contract CA issued, one row per
// Get15118EVCertificate delivery. The rows give the revocation status of a
// local contract certificate (C07) and the ISO 15118-20 delivery order
// (remainingContracts). Written only by the OCPP local contract provider.
export const pncContractCertificates = pgTable(
  'pnc_contract_certificates',
  {
    id: serial('id').primaryKey(),
    contractId: integer('contract_id')
      .notNull()
      .references(() => pncContracts.id, { onDelete: 'cascade' }),
    stationId: text('station_id').references(() => chargingStations.id, { onDelete: 'set null' }),
    pcid: varchar('pcid', { length: 64 }).notNull(),
    schemaVersion: smallint('schema_version').notNull(),
    serialNumber: varchar('serial_number', { length: 64 }).notNull(),
    validTo: timestamp('valid_to', { withTimezone: true }).notNull(),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_pnc_contract_certificates_serial').on(table.serialNumber),
    index('idx_pnc_contract_certificates_contract').on(table.contractId),
    index('idx_pnc_contract_certificates_delivery').on(table.stationId, table.pcid, table.issuedAt),
  ],
);
