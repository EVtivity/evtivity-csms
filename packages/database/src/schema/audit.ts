// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { index, pgEnum, pgTable, serial, text, timestamp, varchar } from 'drizzle-orm/pg-core';
import { jsonb } from './jsonb.js';

// Shared actor enum across every audit table. operator / driver / api_key /
// system / ocpp -- cron handlers and event projections write rows with
// actor='system' or actor='ocpp'.
export const auditActorEnum = pgEnum('audit_actor', [
  'operator',
  'driver',
  'api_key',
  'system',
  'ocpp',
]);

// ---------------------------------------------------------------------------
// Per-entity action enums + audit tables. Every table has the same shape:
// id, <entity>_id (nullable so audit row survives hard delete),
// <entity>_id_snapshot (text, preserves identity), action, actor + actor_*
// columns, before/after JSONB, notes, created_at. No FK to the source row.
// ---------------------------------------------------------------------------

export const siteAuditActionEnum = pgEnum('site_audit_action', [
  'created',
  'updated',
  'deleted',
  'payment_config_changed',
  'free_vend_toggled',
  'carbon_region_changed',
  'pricing_assignment_changed',
  // Complete audit coverage (v0.1.46, 0475).
  'load_management_changed',
  'location_published_changed',
  'electricity_rates_changed',
  'payout_status_changed',
  // Station data plans (v0.1.48, 0479).
  'data_plan_changed',
]);

export const siteAuditLog = pgTable(
  'site_audit_log',
  {
    id: serial('id').primaryKey(),
    siteId: text('site_id'),
    siteIdSnapshot: text('site_id_snapshot').notNull(),
    action: siteAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_site_audit_site_id').on(table.siteId),
    index('idx_site_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const stationAuditActionEnum = pgEnum('station_audit_action', [
  'created',
  'updated',
  'deleted',
  'availability_changed',
  'onboarding_status_changed',
  'pricing_assignment_changed',
  'simulator_toggled',
  'command_dispatched',
  'certificate_installed',
  'configuration_pushed',
  'local_auth_pushed',
  'reset_triggered',
  // Complete audit coverage (v0.1.46, 0475).
  'display_message_set',
  'display_message_cleared',
  'nevi_data_changed',
  'evse_changed',
  'monitoring_changed',
  'alert_acknowledged',
  // Station units (v0.1.52, 0490).
  'unit_changed',
]);

export const stationAuditLog = pgTable(
  'station_audit_log',
  {
    id: serial('id').primaryKey(),
    stationId: text('station_id'),
    stationIdSnapshot: text('station_id_snapshot').notNull(),
    action: stationAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    /** The station's site when the row was written; null for a station without one or rows written before v0.1.53. */
    auditSiteId: text('audit_site_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_station_audit_station_id').on(table.stationId),
    index('idx_station_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const driverAuditActionEnum = pgEnum('driver_audit_action', [
  'created',
  'updated',
  'deleted',
  'activated',
  'deactivated',
  'password_reset',
  'email_verified',
  'fleet_assignment_changed',
  'pricing_assignment_changed',
  'portal_invited',
  'portal_activated',
  'billing_address_updated',
  // Complete audit coverage (v0.1.46, 0475).
  'payment_method_added',
  'payment_method_removed',
  'payment_method_default_changed',
  'pnc_contract_issued',
  'pnc_contract_revoked',
  'login_succeeded',
  'login_failed',
  'mfa_enabled',
  'mfa_disabled',
  'roaming_session_started',
  'erased',
  // MFA recovery codes (v0.1.48, 0479).
  'recovery_codes_generated',
  'recovery_codes_regenerated',
  'recovery_code_used',
  // WebAuthn credentials (v0.1.48, 0479).
  'webauthn_credential_added',
  'webauthn_credential_renamed',
  'webauthn_credential_removed',
  // Driver sign-in backoff (v0.1.48, 0479).
  'account_locked',
  // Legal document acceptance (v0.1.53, 0492 block P).
  'legal_accepted',
  // The driver downloaded the own data (v0.1.53, 0492 block P).
  'data_exported',
  // A renewal repeated after a lost answer, and a replaced refresh token used after its
  // successor (v0.1.57, 0496).
  'session_renewal_repeated',
  'session_token_reused',
  'mfa_reset',
]);

export const driverAuditLog = pgTable(
  'driver_audit_log',
  {
    id: serial('id').primaryKey(),
    driverId: text('driver_id'),
    driverIdSnapshot: text('driver_id_snapshot').notNull(),
    action: driverAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_driver_audit_driver_id').on(table.driverId),
    index('idx_driver_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const fleetAuditActionEnum = pgEnum('fleet_audit_action', [
  'created',
  'updated',
  'deleted',
  'member_added',
  'member_removed',
  'station_added',
  'station_removed',
  'pricing_assignment_changed',
  'billing_updated',
  'member_billing_opt_out_changed',
  'invitation_sent',
  'invitation_revoked',
  'invitation_accepted',
  'invitation_declined',
  'invitation_expired',
]);

export const fleetAuditLog = pgTable(
  'fleet_audit_log',
  {
    id: serial('id').primaryKey(),
    fleetId: text('fleet_id'),
    fleetIdSnapshot: text('fleet_id_snapshot').notNull(),
    action: fleetAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_fleet_audit_fleet_id').on(table.fleetId),
    index('idx_fleet_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const userAuditActionEnum = pgEnum('user_audit_action', [
  'created',
  'updated',
  'deleted',
  'password_reset',
  'mfa_enabled',
  'mfa_disabled',
  'role_changed',
  'permissions_changed',
  'site_access_changed',
  'login_succeeded',
  'login_failed',
  // Complete audit coverage (v0.1.46, 0475).
  'invite_resent',
  // Operator access hardening (v0.1.46, 0475).
  'mfa_reset',
  'account_locked',
  // MFA recovery codes (v0.1.48, 0479).
  'recovery_codes_generated',
  'recovery_codes_regenerated',
  'recovery_code_used',
  // WebAuthn credentials (v0.1.48, 0479).
  'webauthn_credential_added',
  'webauthn_credential_renamed',
  'webauthn_credential_removed',
  // An admin or the user allowed SSO to link a password account (v0.1.48, 0479).
  'sso_link_allowed',
  // An admin cleared the IdP subject bound to an account (v0.1.48, 0479).
  'sso_unlinked',
  // A renewal repeated after a lost answer, and a replaced refresh token used after its
  // successor (v0.1.57, 0496).
  'session_renewal_repeated',
  'session_token_reused',
  'account_unlocked',
]);

export const userAuditLog = pgTable(
  'user_audit_log',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id'),
    userIdSnapshot: text('user_id_snapshot').notNull(),
    action: userAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_user_audit_user_id').on(table.userId),
    index('idx_user_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const vehicleAuditActionEnum = pgEnum('vehicle_audit_action', [
  'created',
  'updated',
  'deleted',
  'autocharge_enabled',
  'autocharge_disabled',
  'autocharge_blocked',
  'autocharge_unblocked',
  'vehicle_id_claimed',
]);

export const vehicleAuditLog = pgTable(
  'vehicle_audit_log',
  {
    id: serial('id').primaryKey(),
    vehicleId: text('vehicle_id'),
    vehicleIdSnapshot: text('vehicle_id_snapshot').notNull(),
    action: vehicleAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_vehicle_audit_vehicle_id').on(table.vehicleId),
    index('idx_vehicle_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const supportCaseAuditActionEnum = pgEnum('support_case_audit_action', [
  'created',
  'updated',
  'deleted',
  'status_changed',
  'priority_changed',
  'category_changed',
  'assigned',
  'message_added',
  'attachment_added',
  'refund_issued',
  'sessions_linked',
  'sessions_unlinked',
  // Driver AI support (0445).
  'ai_consent_granted',
  'ai_consent_declined',
  'ai_answered',
  'resolved_by_ai',
  'escalated_from_ai',
  'ai_failed',
  // Complete audit coverage (v0.1.46, 0475).
  'attachment_deleted',
]);

export const supportCaseAuditLog = pgTable(
  'support_case_audit_log',
  {
    id: serial('id').primaryKey(),
    supportCaseId: text('support_case_id'),
    supportCaseIdSnapshot: text('support_case_id_snapshot').notNull(),
    action: supportCaseAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_support_case_audit_case_id').on(table.supportCaseId),
    index('idx_support_case_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const ocpiPartnerAuditActionEnum = pgEnum('ocpi_partner_audit_action', [
  'created',
  'updated',
  'deleted',
  'registered',
  'disconnected',
  'sync_triggered',
  'location_published_changed',
  'tariff_mapping_changed',
  'token_received',
]);

export const ocpiPartnerAuditLog = pgTable(
  'ocpi_partner_audit_log',
  {
    id: serial('id').primaryKey(),
    ocpiPartnerId: text('ocpi_partner_id'),
    ocpiPartnerIdSnapshot: text('ocpi_partner_id_snapshot').notNull(),
    action: ocpiPartnerAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_ocpi_partner_audit_partner_id').on(table.ocpiPartnerId),
    index('idx_ocpi_partner_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const certificateAuditActionEnum = pgEnum('certificate_audit_action', [
  'csr_signed',
  'csr_rejected',
  'certificate_installed',
  'certificate_deleted',
  'ca_certificate_added',
  'ca_certificate_deleted',
  'root_certificates_refreshed',
  'pnc_settings_updated',
  // Complete audit coverage (v0.1.46, 0475).
  'expired',
  'certificate_refused',
  'certificate_revoked',
  'batch_started',
  'batch_paused',
  'batch_resumed',
  'lost_charger_excused',
  'expired_certificate_allowed',
  'batch_stopped',
  'batch_cancelled',
  'batch_completed',
]);

export const certificateAuditLog = pgTable(
  'certificate_audit_log',
  {
    id: serial('id').primaryKey(),
    certificateId: text('certificate_id'),
    certificateIdSnapshot: text('certificate_id_snapshot').notNull(),
    action: certificateAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_certificate_audit_cert_id').on(table.certificateId),
    index('idx_certificate_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const roleAuditActionEnum = pgEnum('role_audit_action', [
  'created',
  'updated',
  'deleted',
  'permissions_changed',
]);

export const roleAuditLog = pgTable(
  'role_audit_log',
  {
    id: serial('id').primaryKey(),
    roleId: text('role_id'),
    roleIdSnapshot: text('role_id_snapshot').notNull(),
    action: roleAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_role_audit_role_id').on(table.roleId),
    index('idx_role_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const apiKeyAuditActionEnum = pgEnum('api_key_audit_action', [
  'created',
  'updated',
  'deleted',
  'revoked',
  'used',
]);

export const apiKeyAuditLog = pgTable(
  'api_key_audit_log',
  {
    id: serial('id').primaryKey(),
    apiKeyId: text('api_key_id'),
    apiKeyIdSnapshot: text('api_key_id_snapshot').notNull(),
    action: apiKeyAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_api_key_audit_key_id').on(table.apiKeyId),
    index('idx_api_key_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const settingAuditActionEnum = pgEnum('setting_audit_action', ['updated', 'deleted']);

export const settingAuditLog = pgTable(
  'setting_audit_log',
  {
    id: serial('id').primaryKey(),
    settingKey: text('setting_key'),
    settingKeySnapshot: text('setting_key_snapshot').notNull(),
    action: settingAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_setting_audit_key').on(table.settingKey),
    index('idx_setting_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const smartChargingTemplateAuditActionEnum = pgEnum('smart_charging_template_audit_action', [
  'created',
  'updated',
  'deleted',
  'pushed',
  'cleared',
]);

export const smartChargingTemplateAuditLog = pgTable(
  'smart_charging_template_audit_log',
  {
    id: serial('id').primaryKey(),
    templateId: text('template_id'),
    templateIdSnapshot: text('template_id_snapshot').notNull(),
    action: smartChargingTemplateAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_smart_charging_template_audit_template_id').on(table.templateId),
    index('idx_smart_charging_template_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const configTemplateAuditActionEnum = pgEnum('config_template_audit_action', [
  'created',
  'updated',
  'deleted',
  'pushed',
]);

export const configTemplateAuditLog = pgTable(
  'config_template_audit_log',
  {
    id: serial('id').primaryKey(),
    templateId: text('template_id'),
    templateIdSnapshot: text('template_id_snapshot').notNull(),
    action: configTemplateAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_config_template_audit_template_id').on(table.templateId),
    index('idx_config_template_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const firmwareCampaignAuditActionEnum = pgEnum('firmware_campaign_audit_action', [
  'created',
  'updated',
  'deleted',
  'started',
  'paused',
  'resumed',
  'completed',
  'cancelled',
  'station_added',
  'station_removed',
]);

export const firmwareCampaignAuditLog = pgTable(
  'firmware_campaign_audit_log',
  {
    id: serial('id').primaryKey(),
    campaignId: text('campaign_id'),
    campaignIdSnapshot: text('campaign_id_snapshot').notNull(),
    action: firmwareCampaignAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_firmware_campaign_audit_campaign_id').on(table.campaignId),
    index('idx_firmware_campaign_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const stationImageAuditActionEnum = pgEnum('station_image_audit_action', [
  'uploaded',
  'updated',
  'deleted',
  'set_main',
  'reordered',
]);

export const stationImageAuditLog = pgTable(
  'station_image_audit_log',
  {
    id: serial('id').primaryKey(),
    stationImageId: text('station_image_id'),
    stationImageIdSnapshot: text('station_image_id_snapshot').notNull(),
    action: stationImageAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_station_image_audit_image_id').on(table.stationImageId),
    index('idx_station_image_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const localAuthListAuditActionEnum = pgEnum('local_auth_list_audit_action', [
  'tokens_added',
  'tokens_removed',
  'pushed',
  'pulled',
]);

export const localAuthListAuditLog = pgTable(
  'local_auth_list_audit_log',
  {
    id: serial('id').primaryKey(),
    stationId: text('station_id'),
    stationIdSnapshot: text('station_id_snapshot').notNull(),
    action: localAuthListAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    /** The station's site when the row was written; null for a station without one or rows written before v0.1.53. */
    auditSiteId: text('audit_site_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_local_auth_list_audit_station_id').on(table.stationId),
    index('idx_local_auth_list_audit_created_at').on(table.createdAt.desc()),
  ],
);

// Token audit. Migrated from the older token_audit_log via 0035.
export const tokenAuditActionEnum = pgEnum('token_audit_action', [
  'created',
  'updated',
  'activated',
  'deactivated',
  'revoked',
  'deleted',
  'imported',
]);

export const tokenAuditLog = pgTable(
  'token_audit_log',
  {
    id: serial('id').primaryKey(),
    tokenId: text('token_id'),
    tokenIdSnapshot: text('token_id_snapshot').notNull(),
    action: tokenAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_token_audit_token_id').on(table.tokenId),
    index('idx_token_audit_created_at').on(table.createdAt),
  ],
);

// Reservation audit. Migrated from the older reservation_audit_log via 0035.
export const reservationAuditActionEnum = pgEnum('reservation_audit_action', [
  'created',
  'updated',
  'cancelled',
  'expired',
  'used',
  'session_failed',
  // v0.1.45 (migration 0452). The reservation insights read these rows; the
  // reason of a trigger row lives in after.reason (writeReservationAudit).
  'station_rejected',
  'station_cancel_failed',
  'station_faulted',
  'fee_charged',
  'fee_failed',
  'taken_by_other',
  'activated',
]);

export const reservationAuditLog = pgTable(
  'reservation_audit_log',
  {
    id: serial('id').primaryKey(),
    reservationId: text('reservation_id'),
    reservationIdSnapshot: text('reservation_id_snapshot').notNull(),
    action: reservationAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_reservation_audit_reservation_id').on(table.reservationId),
    index('idx_reservation_audit_created_at').on(table.createdAt),
  ],
);

// Pricing audit. Split from the older pricing_audit_log (which used an
// entity_type discriminator) into four per-entity tables via migration 0035.
export const pricingGroupAuditActionEnum = pgEnum('pricing_group_audit_action', [
  'created',
  'updated',
  'deleted',
  // Complete audit coverage (v0.1.46, 0475).
  'tariff_mapping_changed',
]);
export const tariffAuditActionEnum = pgEnum('tariff_audit_action', [
  'created',
  'updated',
  'deleted',
  // Complete audit coverage (v0.1.46, 0475).
  'tariff_mapping_changed',
]);
export const holidayAuditActionEnum = pgEnum('holiday_audit_action', [
  'created',
  'updated',
  'deleted',
]);
export const pricingAssignmentAuditActionEnum = pgEnum('pricing_assignment_audit_action', [
  'created',
  'updated',
  'deleted',
]);

export const pricingGroupAuditLog = pgTable(
  'pricing_group_audit_log',
  {
    id: serial('id').primaryKey(),
    pricingGroupId: text('pricing_group_id'),
    pricingGroupIdSnapshot: text('pricing_group_id_snapshot').notNull(),
    action: pricingGroupAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_pricing_group_audit_id').on(table.pricingGroupId),
    index('idx_pricing_group_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const tariffAuditLog = pgTable(
  'tariff_audit_log',
  {
    id: serial('id').primaryKey(),
    tariffId: text('tariff_id'),
    tariffIdSnapshot: text('tariff_id_snapshot').notNull(),
    action: tariffAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_tariff_audit_id').on(table.tariffId),
    index('idx_tariff_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const holidayAuditLog = pgTable(
  'holiday_audit_log',
  {
    id: serial('id').primaryKey(),
    holidayId: text('holiday_id'),
    holidayIdSnapshot: text('holiday_id_snapshot').notNull(),
    action: holidayAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_holiday_audit_id').on(table.holidayId),
    index('idx_holiday_audit_created_at').on(table.createdAt.desc()),
  ],
);

export const pricingAssignmentAuditLog = pgTable(
  'pricing_assignment_audit_log',
  {
    id: serial('id').primaryKey(),
    pricingAssignmentId: text('pricing_assignment_id'),
    pricingAssignmentIdSnapshot: text('pricing_assignment_id_snapshot').notNull(),
    action: pricingAssignmentAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_pricing_assignment_audit_id').on(table.pricingAssignmentId),
    index('idx_pricing_assignment_audit_created_at').on(table.createdAt.desc()),
  ],
);

// Maintenance event audit. Tracks the lifecycle of a maintenance window plus
// counts of side effects (sessions stopped, reservations cancelled) for forensics.
export const maintenanceEventAuditActionEnum = pgEnum('maintenance_event_audit_action', [
  'created',
  'updated',
  'started',
  'ended',
  'cancelled',
  'sessions_stopped',
  'reservations_cancelled',
]);

export const maintenanceEventAuditLog = pgTable(
  'maintenance_event_audit_log',
  {
    id: serial('id').primaryKey(),
    maintenanceEventId: text('maintenance_event_id'),
    maintenanceEventIdSnapshot: text('maintenance_event_id_snapshot').notNull(),
    action: maintenanceEventAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_maintenance_event_audit_event_id').on(table.maintenanceEventId),
    index('idx_maintenance_event_audit_created_at').on(table.createdAt),
  ],
);

// Charging session audit. Operator actions on a session: the re-bill of a
// session the CSMS gave up ending ('rebilled' when it was charged, debited or
// had nothing to charge, 'manual_billing' when it falls back to manual billing).
export const sessionAuditActionEnum = pgEnum('session_audit_action', [
  'rebilled',
  'manual_billing',
  // Complete audit coverage (v0.1.46, 0475).
  'cdr_credited',
  'faulted',
  'stopped_by_csms',
  'vehicle_changed',
  // Operator CDR reissue and push retry (v0.1.46, 0475).
  'cdr_reissued',
  'cdr_push_retried',
  // An operator moved an unbilled account session between the fleet invoice
  // and the member invoice (v0.1.47, 0477).
  'billing_reassigned',
  // An operator checked a session whose station sent impossible values (v0.1.57, 0496).
  'billing_checked',
  // A roaming credit an operator settled with the partner outside OCPI (v0.1.57, 0496).
  'cdr_settled_outside',
]);

export const sessionAuditLog = pgTable(
  'session_audit_log',
  {
    id: serial('id').primaryKey(),
    sessionId: text('session_id'),
    sessionIdSnapshot: text('session_id_snapshot').notNull(),
    action: sessionAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_session_audit_session_id').on(table.sessionId),
    index('idx_session_audit_created_at').on(table.createdAt),
  ],
);

// Invoice audit. Operator actions on an issued invoice: 'marked_paid' (payment
// received outside EVtivity), 'voided' (drafts only), and 'invoice_credited'
// (a credit note credited it in full), 'invoice_generated' (a driver or fleet
// invoice was created) and 'invoice_sent' (its email or SMS was accepted for
// delivery, 0400).
export const invoiceAuditActionEnum = pgEnum('invoice_audit_action', [
  'marked_paid',
  'voided',
  'invoice_credited',
  'invoice_generated',
  'invoice_sent',
  'payment_allocated',
  'allocation_released',
]);

export const invoiceAuditLog = pgTable(
  'invoice_audit_log',
  {
    id: serial('id').primaryKey(),
    invoiceId: text('invoice_id'),
    invoiceIdSnapshot: text('invoice_id_snapshot').notNull(),
    action: invoiceAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_invoice_audit_invoice_id').on(table.invoiceId),
    index('idx_invoice_audit_created_at').on(table.createdAt),
  ],
);

// AI conversation audit (migration 0379). Written by the API conversation
// service: the conversation lifecycle, every tool call the model made, the
// user's decision on a write it proposed, and attachments (lane L3).
export const aiConversationAuditActionEnum = pgEnum('ai_conversation_audit_action', [
  'created',
  'renamed',
  'deleted',
  'tool_called',
  'action_confirmed',
  'action_rejected',
  'attachment_added',
  // Complete audit coverage (v0.1.46, 0475).
  'attachment_deleted',
]);

export const aiConversationAuditLog = pgTable(
  'ai_conversation_audit_log',
  {
    id: serial('id').primaryKey(),
    aiConversationId: text('ai_conversation_id'),
    aiConversationIdSnapshot: text('ai_conversation_id_snapshot').notNull(),
    action: aiConversationAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    /** Set when the change came from an AI assistant tool call: { conversationId, toolCallId }. */
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_ai_conversation_audit_conversation_id').on(table.aiConversationId),
    index('idx_ai_conversation_audit_created_at').on(table.createdAt),
  ],
);

// AI proposal audit (migration 0432): every decision on a proposal from a
// background AI worker or an MCP client. Written only by the proposal service
// (@evtivity/services/ai-proposal.service).
export const aiProposalAuditActionEnum = pgEnum('ai_proposal_audit_action', [
  'created',
  'confirmed',
  'executed',
  'failed',
  'rejected',
  'expired',
  'stale',
]);

export const aiProposalAuditLog = pgTable(
  'ai_proposal_audit_log',
  {
    id: serial('id').primaryKey(),
    aiProposalId: text('ai_proposal_id'),
    aiProposalIdSnapshot: text('ai_proposal_id_snapshot').notNull(),
    action: aiProposalAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_ai_proposal_audit_proposal_id').on(table.aiProposalId),
    index('idx_ai_proposal_audit_created_at').on(table.createdAt),
  ],
);

// Automatic insight audit (migration 0423): an operator regenerated or
// dismissed an insight, or marked it helpful or wrong; `feedback_cleared`
// (migration 0471) when the operator took the vote back. Written only by the
// insight service (`@evtivity/services/ai-insight.service`).
export const aiInsightAuditActionEnum = pgEnum('ai_insight_audit_action', [
  'regenerated',
  'dismissed',
  'feedback_helpful',
  'feedback_wrong',
  'feedback_cleared',
  'rejected',
]);

export const aiInsightAuditLog = pgTable(
  'ai_insight_audit_log',
  {
    id: serial('id').primaryKey(),
    aiInsightId: text('ai_insight_id'),
    aiInsightIdSnapshot: text('ai_insight_id_snapshot').notNull(),
    action: aiInsightAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_ai_insight_audit_insight_id').on(table.aiInsightId),
    index('idx_ai_insight_audit_created_at').on(table.createdAt),
  ],
);

// Payment audit (v0.1.46, 0475): every transition of a payment record
// (session, reservation fee, ad hoc and guest payments), whoever made it: an
// operator, a driver, the worker, a provider webhook. Keyed by the payment
// record id. Written by @evtivity/payments payment-records.ts.
export const paymentAuditActionEnum = pgEnum('payment_audit_action', [
  'created',
  'pre_authorized',
  'captured',
  'partially_refunded',
  'refunded',
  'failed',
  'cancelled',
]);

export const paymentAuditLog = pgTable(
  'payment_audit_log',
  {
    id: serial('id').primaryKey(),
    paymentId: text('payment_id'),
    paymentIdSnapshot: text('payment_id_snapshot').notNull(),
    action: paymentAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_payment_audit_entity_id').on(table.paymentId),
    index('idx_payment_audit_created_at').on(table.createdAt),
  ],
);

// Payment ledger audit (v0.1.54, discussion 80): every change of a received payment,
// keyed by its id, with the amounts before and after. Written by the ledger service.
export const receivedPaymentAuditActionEnum = pgEnum('received_payment_audit_action', [
  'payment_recorded',
  'payment_allocated',
  'allocation_released',
  'payment_reversed',
  'refund_recorded',
]);

export const receivedPaymentAuditLog = pgTable(
  'received_payment_audit_log',
  {
    id: serial('id').primaryKey(),
    paymentId: text('payment_id'),
    paymentIdSnapshot: text('payment_id_snapshot').notNull(),
    action: receivedPaymentAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_received_payment_audit_payment_id').on(table.paymentId),
    index('idx_received_payment_audit_created_at').on(table.createdAt),
  ],
);

// Notification configuration audit (v0.1.46, 0475): notification templates
// (every channel and language) and the OCPP and driver event settings, keyed
// by the event type, so one history covers an event.
export const notificationTemplateAuditActionEnum = pgEnum('notification_template_audit_action', [
  'updated',
  'deleted',
  'event_settings_changed',
]);

export const notificationTemplateAuditLog = pgTable(
  'notification_template_audit_log',
  {
    id: serial('id').primaryKey(),
    notificationTemplateId: text('notification_template_id'),
    notificationTemplateIdSnapshot: text('notification_template_id_snapshot').notNull(),
    action: notificationTemplateAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_notification_template_audit_entity_id').on(table.notificationTemplateId),
    index('idx_notification_template_audit_created_at').on(table.createdAt),
  ],
);

// Station message template audit (v0.1.46, 0475), keyed by the state.
export const stationMessageTemplateAuditActionEnum = pgEnum(
  'station_message_template_audit_action',
  ['updated', 'reset'],
);

export const stationMessageTemplateAuditLog = pgTable(
  'station_message_template_audit_log',
  {
    id: serial('id').primaryKey(),
    stationMessageTemplateId: text('station_message_template_id'),
    stationMessageTemplateIdSnapshot: text('station_message_template_id_snapshot').notNull(),
    action: stationMessageTemplateAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_station_message_template_audit_entity_id').on(table.stationMessageTemplateId),
    index('idx_station_message_template_audit_created_at').on(table.createdAt),
  ],
);

// Station event alert rule audit (v0.1.46, 0475).
export const eventAlertRuleAuditActionEnum = pgEnum('event_alert_rule_audit_action', [
  'created',
  'updated',
  'deleted',
]);

export const eventAlertRuleAuditLog = pgTable(
  'event_alert_rule_audit_log',
  {
    id: serial('id').primaryKey(),
    eventAlertRuleId: text('event_alert_rule_id'),
    eventAlertRuleIdSnapshot: text('event_alert_rule_id_snapshot').notNull(),
    action: eventAlertRuleAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_event_alert_rule_audit_entity_id').on(table.eventAlertRuleId),
    index('idx_event_alert_rule_audit_created_at').on(table.createdAt),
  ],
);

// Report schedule audit (v0.1.46, 0475): schedule changes, and a generated,
// downloaded or deleted report as 'report_generated', 'report_downloaded' or
// 'report_deleted' (the report id in notes).
// Invoice template audit (v0.1.53): template created, a revision saved (its id
// and number, never the document), the default changed, archived or restored.
export const invoiceTemplateAuditActionEnum = pgEnum('invoice_template_audit_action', [
  'created',
  'revision_created',
  'default_changed',
  'archived',
  'restored',
]);

export const invoiceTemplateAuditLog = pgTable(
  'invoice_template_audit_log',
  {
    id: serial('id').primaryKey(),
    invoiceTemplateId: text('invoice_template_id'),
    invoiceTemplateIdSnapshot: text('invoice_template_id_snapshot').notNull(),
    action: invoiceTemplateAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_invoice_template_audit_entity_id').on(table.invoiceTemplateId),
    index('idx_invoice_template_audit_created_at').on(table.createdAt),
  ],
);

// Legal document audit (v0.1.53): a version published (its id, number and
// renewal choice, never the text), the requirement changed, the draft saved
// (the languages it holds) or discarded, a document created, renamed,
// reordered, archived or brought back.
export const legalDocumentAuditActionEnum = pgEnum('legal_document_audit_action', [
  'version_published',
  'requirement_changed',
  'draft_saved',
  'draft_discarded',
  'document_created',
  'document_renamed',
  'document_reordered',
  'document_archived',
  'document_unarchived',
]);

export const legalDocumentAuditLog = pgTable(
  'legal_document_audit_log',
  {
    id: serial('id').primaryKey(),
    legalDocumentId: text('legal_document_id'),
    legalDocumentIdSnapshot: text('legal_document_id_snapshot').notNull(),
    action: legalDocumentAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_legal_document_audit_entity_id').on(table.legalDocumentId),
    index('idx_legal_document_audit_created_at').on(table.createdAt),
  ],
);

export const reportScheduleAuditActionEnum = pgEnum('report_schedule_audit_action', [
  'created',
  'updated',
  'deleted',
  'report_deleted',
  'report_generated',
  'report_downloaded',
]);

export const reportScheduleAuditLog = pgTable(
  'report_schedule_audit_log',
  {
    id: serial('id').primaryKey(),
    reportScheduleId: text('report_schedule_id'),
    reportScheduleIdSnapshot: text('report_schedule_id_snapshot').notNull(),
    action: reportScheduleAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_report_schedule_audit_entity_id').on(table.reportScheduleId),
    index('idx_report_schedule_audit_created_at').on(table.createdAt),
  ],
);

// SIM inventory audit (v0.1.48, 0479): SIM record changes, attachments to a
// station or payment terminal, their confirmation, network resets and the
// CSMS status (deactivated, reactivated).
export const simAuditActionEnum = pgEnum('sim_audit_action', [
  'created',
  'updated',
  'deleted',
  'attached',
  'detached',
  'attachment_confirmed',
  'network_reset',
  'deactivated',
  'reactivated',
]);

export const simAuditLog = pgTable(
  'sim_audit_log',
  {
    id: serial('id').primaryKey(),
    simId: text('sim_id'),
    simIdSnapshot: text('sim_id_snapshot').notNull(),
    action: simAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_sim_audit_entity_id').on(table.simId),
    index('idx_sim_audit_created_at').on(table.createdAt),
  ],
);

export const paymentTerminalAuditActionEnum = pgEnum('payment_terminal_audit_action', [
  'created',
  'updated',
  'paired',
  'unpaired',
  'deactivated',
  'reactivated',
  'deleted',
  'sim_attached',
  'sim_detached',
  'status_synced',
  'payment_started',
  'payment_voided',
]);

export const paymentTerminalAuditLog = pgTable(
  'payment_terminal_audit_log',
  {
    id: serial('id').primaryKey(),
    paymentTerminalId: text('payment_terminal_id'),
    paymentTerminalIdSnapshot: text('payment_terminal_id_snapshot').notNull(),
    action: paymentTerminalAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_payment_terminal_audit_entity_id').on(table.paymentTerminalId),
    index('idx_payment_terminal_audit_created_at').on(table.createdAt),
  ],
);

// Departures and weekly departure schedules of fleet vehicles (route-aware
// charging). The entity id is a schedule id (vds_) or a departure id (vdp_).
export const vehicleDepartureAuditActionEnum = pgEnum('vehicle_departure_audit_action', [
  'schedule_created',
  'schedule_updated',
  'schedule_deleted',
  'departure_created',
  'departure_updated',
  'departure_cancelled',
  'departures_imported',
]);

export const vehicleDepartureAuditLog = pgTable(
  'vehicle_departure_audit_log',
  {
    id: serial('id').primaryKey(),
    vehicleDepartureId: text('vehicle_departure_id'),
    vehicleDepartureIdSnapshot: text('vehicle_departure_id_snapshot').notNull(),
    action: vehicleDepartureAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_vehicle_departure_audit_entity_id').on(table.vehicleDepartureId),
    index('idx_vehicle_departure_audit_created_at').on(table.createdAt),
  ],
);

// Bus depot systems of the VDV 463 interface (features/vdv-463.md).
export const depotSystemAuditActionEnum = pgEnum('depot_system_audit_action', [
  'created',
  'updated',
  'deleted',
  'password_rotated',
  'requests_applied',
  'auth_locked',
]);

export const depotSystemAuditLog = pgTable(
  'depot_system_audit_log',
  {
    id: serial('id').primaryKey(),
    depotSystemId: text('depot_system_id'),
    depotSystemIdSnapshot: text('depot_system_id_snapshot').notNull(),
    action: depotSystemAuditActionEnum('action').notNull(),
    actor: auditActorEnum('actor').notNull(),
    actorUserId: text('actor_user_id'),
    actorDriverId: text('actor_driver_id'),
    actorApiKeyId: text('actor_api_key_id'),
    actorLabel: varchar('actor_label', { length: 100 }),
    before: jsonb('before'),
    after: jsonb('after'),
    notes: text('notes'),
    viaAi: jsonb('via_ai'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_depot_system_audit_entity_id').on(table.depotSystemId),
    index('idx_depot_system_audit_created_at').on(table.createdAt),
  ],
);

// Map of every audit table keyed by the entityType used in API filters.
// Used by the global GET /v1/audit endpoint (UNION over all tables) and by
// the worker retention prune job (DELETE FROM each).
export const AUDIT_TABLES = {
  site: siteAuditLog,
  station: stationAuditLog,
  driver: driverAuditLog,
  fleet: fleetAuditLog,
  user: userAuditLog,
  vehicle: vehicleAuditLog,
  support_case: supportCaseAuditLog,
  ocpi_partner: ocpiPartnerAuditLog,
  certificate: certificateAuditLog,
  role: roleAuditLog,
  api_key: apiKeyAuditLog,
  setting: settingAuditLog,
  smart_charging_template: smartChargingTemplateAuditLog,
  config_template: configTemplateAuditLog,
  firmware_campaign: firmwareCampaignAuditLog,
  station_image: stationImageAuditLog,
  local_auth_list: localAuthListAuditLog,
  token: tokenAuditLog,
  reservation: reservationAuditLog,
  pricing_group: pricingGroupAuditLog,
  tariff: tariffAuditLog,
  holiday: holidayAuditLog,
  pricing_assignment: pricingAssignmentAuditLog,
  maintenance_event: maintenanceEventAuditLog,
  session: sessionAuditLog,
  invoice: invoiceAuditLog,
  ai_conversation: aiConversationAuditLog,
  ai_proposal: aiProposalAuditLog,
  ai_insight: aiInsightAuditLog,
  payment: paymentAuditLog,
  notification_template: notificationTemplateAuditLog,
  station_message_template: stationMessageTemplateAuditLog,
  event_alert_rule: eventAlertRuleAuditLog,
  report_schedule: reportScheduleAuditLog,
  sim: simAuditLog,
  payment_terminal: paymentTerminalAuditLog,
  vehicle_departure: vehicleDepartureAuditLog,
  depot_system: depotSystemAuditLog,
  invoice_template: invoiceTemplateAuditLog,
  legal_document: legalDocumentAuditLog,
  received_payment: receivedPaymentAuditLog,
} as const;

export type AuditEntityType = keyof typeof AUDIT_TABLES;
