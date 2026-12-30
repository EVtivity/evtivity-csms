// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';

// Every audited entity type: the keys of AUDIT_TABLES in
// packages/database/src/schema/audit.ts. Labels: audit.entities.<type>.
export const AUDIT_ENTITY_TYPES = [
  'site',
  'station',
  'driver',
  'fleet',
  'user',
  'vehicle',
  'support_case',
  'ocpi_partner',
  'certificate',
  'role',
  'api_key',
  'setting',
  'smart_charging_template',
  'config_template',
  'firmware_campaign',
  'station_image',
  'local_auth_list',
  'token',
  'reservation',
  'pricing_group',
  'tariff',
  'holiday',
  'pricing_assignment',
  'maintenance_event',
  'session',
  'invoice',
  'ai_conversation',
  'ai_proposal',
  'ai_insight',
  'payment',
  'notification_template',
  'station_message_template',
  'event_alert_rule',
  'report_schedule',
  'sim',
  'payment_terminal',
  'vehicle_departure',
  'depot_system',
  'invoice_template',
  'legal_document',
  'received_payment',
] as const;

export const AUDIT_ACTORS = ['operator', 'driver', 'api_key', 'system', 'ocpp'] as const;

// Union of every value of the per-entity *_audit_action enums in
// packages/database/src/schema/audit.ts, sorted. Labels: audit.actions.<action>.
// audit-labels.test.ts fails when an enum value is missing here or has no en label.
export const AUDIT_ACTIONS = [
  'account_locked',
  'account_unlocked',
  'action_confirmed',
  'action_rejected',
  'activated',
  'ai_answered',
  'ai_consent_declined',
  'ai_consent_granted',
  'ai_failed',
  'alert_acknowledged',
  'allocation_released',
  'archived',
  'assigned',
  'attached',
  'attachment_added',
  'attachment_confirmed',
  'attachment_deleted',
  'auth_locked',
  'autocharge_blocked',
  'autocharge_disabled',
  'autocharge_enabled',
  'autocharge_unblocked',
  'availability_changed',
  'batch_cancelled',
  'batch_completed',
  'batch_paused',
  'batch_resumed',
  'lost_charger_excused',
  'expired_certificate_allowed',
  'batch_started',
  'batch_stopped',
  'billing_address_updated',
  'billing_checked',
  'billing_reassigned',
  'billing_updated',
  'ca_certificate_added',
  'ca_certificate_deleted',
  'cancelled',
  'captured',
  'carbon_region_changed',
  'category_changed',
  'cdr_credited',
  'cdr_push_retried',
  'cdr_reissued',
  'cdr_settled_outside',
  'certificate_deleted',
  'certificate_installed',
  'certificate_refused',
  'certificate_revoked',
  'cleared',
  'command_dispatched',
  'completed',
  'configuration_pushed',
  'confirmed',
  'created',
  'csr_rejected',
  'csr_signed',
  'data_exported',
  'data_plan_changed',
  'deactivated',
  'default_changed',
  'deleted',
  'departure_cancelled',
  'departure_created',
  'departure_updated',
  'departures_imported',
  'detached',
  'disconnected',
  'dismissed',
  'draft_discarded',
  'draft_saved',
  'display_message_cleared',
  'display_message_set',
  'document_archived',
  'document_created',
  'document_renamed',
  'document_reordered',
  'document_unarchived',
  'electricity_rates_changed',
  'email_verified',
  'ended',
  'escalated_from_ai',
  'event_settings_changed',
  'evse_changed',
  'executed',
  'expired',
  'failed',
  'faulted',
  'fee_charged',
  'fee_failed',
  'feedback_cleared',
  'feedback_helpful',
  'feedback_wrong',
  'fleet_assignment_changed',
  'free_vend_toggled',
  'imported',
  'invitation_accepted',
  'invitation_declined',
  'invitation_expired',
  'invitation_revoked',
  'invitation_sent',
  'invite_resent',
  'invoice_credited',
  'invoice_generated',
  'invoice_sent',
  'legal_accepted',
  'load_management_changed',
  'local_auth_pushed',
  'location_published_changed',
  'login_failed',
  'login_succeeded',
  'manual_billing',
  'marked_paid',
  'member_added',
  'member_billing_opt_out_changed',
  'member_removed',
  'message_added',
  'mfa_disabled',
  'mfa_enabled',
  'mfa_reset',
  'monitoring_changed',
  'network_reset',
  'nevi_data_changed',
  'onboarding_status_changed',
  'paired',
  'partially_refunded',
  'password_reset',
  'password_rotated',
  'paused',
  'payment_allocated',
  'payment_config_changed',
  'payment_method_added',
  'payment_method_default_changed',
  'payment_method_removed',
  'payment_recorded',
  'payment_reversed',
  'payment_started',
  'payment_voided',
  'payout_status_changed',
  'permissions_changed',
  'pnc_contract_issued',
  'pnc_contract_revoked',
  'pnc_settings_updated',
  'portal_activated',
  'portal_invited',
  'pre_authorized',
  'pricing_assignment_changed',
  'priority_changed',
  'pulled',
  'pushed',
  'reactivated',
  'rebilled',
  'recovery_code_used',
  'recovery_codes_generated',
  'recovery_codes_regenerated',
  'refund_issued',
  'refund_recorded',
  'refunded',
  'regenerated',
  'registered',
  'rejected',
  'renamed',
  'reordered',
  'requirement_changed',
  'report_deleted',
  'report_downloaded',
  'report_generated',
  'requests_applied',
  'reservations_cancelled',
  'reset',
  'reset_triggered',
  'resolved_by_ai',
  'restored',
  'resumed',
  'revision_created',
  'revoked',
  'roaming_session_started',
  'erased',
  'role_changed',
  'root_certificates_refreshed',
  'schedule_created',
  'schedule_deleted',
  'schedule_updated',
  'session_failed',
  'session_renewal_repeated',
  'session_token_reused',
  'sessions_linked',
  'sessions_stopped',
  'sessions_unlinked',
  'set_main',
  'sim_attached',
  'sim_detached',
  'simulator_toggled',
  'site_access_changed',
  'stale',
  'started',
  'station_added',
  'station_cancel_failed',
  'station_faulted',
  'station_rejected',
  'station_removed',
  'status_changed',
  'status_synced',
  'stopped_by_csms',
  'sync_triggered',
  'taken_by_other',
  'tariff_mapping_changed',
  'token_received',
  'tokens_added',
  'tokens_removed',
  'tool_called',
  'unit_changed',
  'unpaired',
  'updated',
  'uploaded',
  'used',
  'vehicle_changed',
  'vehicle_id_claimed',
  'voided',
  'version_published',
  'webauthn_credential_added',
  'webauthn_credential_removed',
  'sso_link_allowed',
  'sso_unlinked',
  'webauthn_credential_renamed',
] as const;

/** A code the locale files do not know, made readable: `invoice_sent` -> `Invoice sent`. */
export function humanizeAuditCode(code: string): string {
  const words = code.replace(/[_-]+/g, ' ').trim();
  if (words === '') return code;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function auditActionLabel(t: TFunction, action: string): string {
  return t(`audit.actions.${action}`, {
    defaultValue: humanizeAuditCode(action),
  });
}

export function auditEntityLabel(t: TFunction, entityType: string): string {
  return t(`audit.entities.${entityType}`, {
    defaultValue: humanizeAuditCode(entityType),
  });
}

/** What the labels of one entry are read from. */
interface LabeledEntry {
  entityType: string;
  entityIdSnapshot: string;
  action: string;
  after: unknown;
}

/** The action of one entry: a support case that lost its assignee says so. */
export function auditEntryActionLabel(t: TFunction, entry: LabeledEntry): string {
  const after = entry.after as { assignedTo?: unknown } | null;
  return entry.entityType === 'support_case' &&
    entry.action === 'assigned' &&
    after?.assignedTo === null
    ? t('audit.assignmentRemoved')
    : auditActionLabel(t, entry.action);
}

const REPORT = 'report:';

/** The id of the report an entry is about; reports share the History of the report schedules. */
export function auditReportId(entry: LabeledEntry): string | null {
  return entry.entityType === 'report_schedule' && entry.entityIdSnapshot.startsWith(REPORT)
    ? entry.entityIdSnapshot.slice(REPORT.length)
    : null;
}

/** The type of the record one entry is about. */
export function auditEntryEntityLabel(t: TFunction, entry: LabeledEntry): string {
  return auditReportId(entry) != null ? t('audit.report') : auditEntityLabel(t, entry.entityType);
}

export function auditActorLabel(t: TFunction, actor: string): string {
  return t(`audit.actors.${actor}`, {
    defaultValue: humanizeAuditCode(actor),
  });
}

/** The text of every action, type and entity, so a list sorted by one of them follows its texts. */
export function auditSortTexts(
  t: TFunction,
): Record<'action' | 'actorType' | 'entityType', Record<string, string>> {
  const texts = (values: readonly string[], label: typeof auditActionLabel) =>
    Object.fromEntries(values.map((value) => [value, label(t, value)]));
  return {
    action: texts(AUDIT_ACTIONS, auditActionLabel),
    actorType: texts(AUDIT_ACTORS, auditActorLabel),
    entityType: texts(AUDIT_ENTITY_TYPES, auditEntityLabel),
  };
}
