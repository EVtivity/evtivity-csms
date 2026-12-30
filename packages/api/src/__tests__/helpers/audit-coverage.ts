// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Audit coverage map: every write route (POST, PUT, PATCH, DELETE) of the
// operator API and the driver portal, keyed `METHOD /path` as the route scanner
// reads it (no /v1 prefix, a template segment as '*'). Checked by
// audit-coverage.test.ts:
//
// - audited: the AUDIT_TABLES key(s) the route writes. The registration must
//   call an audit helper (writeAudit, write*Audit, record*Audit, audit*, a
//   *AuditLog table), or `service` names the file under packages/ that does,
//   imported by the route file (or the route file itself for a same-file
//   helper).
// - allow: the route changes no operator-meaningful state; the reason says
//   why (a read, a preview, a presigned URL, an auth session, a personal
//   marker). access_logs still records the request.

import type { AuditEntityType } from '@evtivity/database';

export type AuditCoverage =
  | { audited: AuditEntityType | readonly AuditEntityType[]; service?: string }
  | { allow: string };

export const AUDIT_COVERAGE: Readonly<Record<string, AuditCoverage>> = {
  'DELETE /ai/insights/:id/feedback': {
    audited: 'ai_insight',
    service: 'services/src/ai-insight.service.ts',
  },
  'DELETE /api-keys/:id': { audited: 'api_key' },
  'DELETE /assistant/attachments/:id': {
    audited: 'ai_conversation',
    service: 'api/src/services/ai/attachments/chat-attachments.service.ts',
  },
  'DELETE /assistant/conversations/:id': {
    audited: 'ai_conversation',
    service: 'api/src/services/ai/conversation.service.ts',
  },
  'DELETE /config-templates/:id': { audited: 'config_template' },
  'DELETE /css/stations/:stationId': { audited: 'station' },
  'DELETE /departure-schedules/:id': {
    audited: 'vehicle_departure',
    service: 'services/src/departure.service.ts',
  },
  'DELETE /drivers/:id': { audited: 'driver' },
  'DELETE /drivers/:id/payment-methods/:pmId': {
    audited: 'driver',
    service: 'payments/src/methods.ts',
  },
  'DELETE /drivers/:id/pricing-groups/:pricingGroupId': {
    audited: ['pricing_assignment', 'driver'],
  },
  'DELETE /drivers/:id/vehicles/:vehicleId': {
    audited: 'vehicle',
    service: 'api/src/services/vehicle.service.ts',
  },
  'DELETE /event-alert-rules/:id': { audited: 'event_alert_rule' },
  'DELETE /firmware-campaigns/:id': { audited: 'firmware_campaign' },
  'DELETE /fleet-reservations/:id': {
    audited: 'reservation',
    service: 'services/src/reservation.service.ts',
  },
  'DELETE /fleets/:id': { audited: 'fleet' },
  'DELETE /fleets/:id/drivers/:driverId': { audited: 'fleet' },
  'DELETE /fleets/:id/invitations/:invitationId': {
    audited: 'fleet',
    service: 'api/src/services/fleet-invitation.service.ts',
  },
  'DELETE /fleets/:id/pricing-groups/:pricingGroupId': { audited: ['pricing_assignment', 'fleet'] },
  'DELETE /fleets/:id/stations/:stationId': { audited: 'fleet' },
  'DELETE /mcp': { allow: 'MCP session close' },
  'DELETE /local-controllers/:id': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'DELETE /local-controllers/:id/setup-code': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'PATCH /local-controllers/:id': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'POST /local-controller-setup': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'POST /local-controllers': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'POST /local-controllers/:id/certificate-requests/:csrId/sign': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'POST /local-controllers/:id/certificate/replace': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'POST /local-controllers/:id/setup-code': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'PUT /local-controllers/:id/functions': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'PUT /local-controllers/:id/station-certificate-organization': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'POST /local-controllers/:id/firmware-update': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'POST /local-controllers/:id/held-messages/retry': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'POST /local-controllers/:id/members/install-ca': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'POST /local-controllers/:id/members': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'POST /local-controllers/flagged-stations/:stationId/clear': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'POST /local-controllers/:id/members/:stationId/remove': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'PUT /local-controllers/:id/delegation': {
    audited: 'station',
    service: 'api/src/services/local-controller.service.ts',
  },
  'POST /local-controllers/:id/member-list/send': {
    allow: 'sends the stored member list again; changes no stored state but the delivery record',
  },
  'DELETE /nevi/excluded-downtime/:id': { audited: 'station' },
  'DELETE /notification-templates': { audited: 'notification_template' },
  'DELETE /ocpi/partners/:id': { audited: 'ocpi_partner' },
  'DELETE /ocpi/tariff-mappings/:id': { audited: ['tariff', 'pricing_group', 'ocpi_partner'] },
  'DELETE /ocpp-event-settings': { audited: 'notification_template' },
  'DELETE /payment-terminals/:id': {
    audited: 'payment_terminal',
    service: 'services/src/payment-terminal.service.ts',
  },
  'DELETE /payment-terminals/:id/sim': {
    audited: ['payment_terminal', 'sim'],
    service: 'services/src/payment-terminal.service.ts',
  },
  'DELETE /pnc/ca-certificates/:id': { audited: 'certificate' },
  'DELETE /pricing-groups/:id': {
    audited: [
      'tariff',
      'pricing_group',
      'pricing_assignment',
      'station',
      'site',
      'driver',
      'fleet',
    ],
  },
  'DELETE /pricing-groups/:id/tariffs/:tariffId': { audited: 'tariff' },
  'DELETE /pricing-holidays/:id': { audited: 'holiday' },
  'DELETE /report-schedules/:id': { audited: 'report_schedule' },
  'DELETE /reports/:id': { audited: 'report_schedule' },
  'DELETE /reservations/:id': {
    audited: 'reservation',
    service: 'services/src/reservation.service.ts',
  },
  'DELETE /settings/:key': { audited: 'setting' },
  'DELETE /sims/:id': {
    audited: 'sim',
    service: 'services/src/sim-inventory.service.ts',
  },
  'DELETE /sites/:id': { audited: 'site' },
  'DELETE /sites/:id/electricity-rates/:periodId': { audited: 'site' },
  'DELETE /sites/:id/payment-config': { audited: 'site' },
  'DELETE /sites/:id/pricing-groups/:pricingGroupId': { audited: ['pricing_assignment', 'site'] },
  'DELETE /sites/:siteId/energy-assets/:assetId': {
    audited: 'site',
    service: 'database/src/lib/site-energy-assets.ts',
  },
  'DELETE /sites/:siteId/panels/:panelId': {
    audited: 'site',
    service: 'database/src/lib/load-management-tree.ts',
  },
  'DELETE /sites/:siteId/panels/:panelId/circuits/:circuitId': {
    audited: 'site',
    service: 'database/src/lib/load-management-tree.ts',
  },
  'DELETE /sites/:siteId/transformers/:transformerId': {
    audited: 'site',
    service: 'database/src/lib/load-management-tree.ts',
  },
  'DELETE /sites/:id/stations/:stationId/units/:unitId/load-budget': {
    audited: 'site',
    service: 'database/src/lib/load-management-tree.ts',
  },
  'DELETE /sites/:siteId/unmanaged-loads/:id': { audited: 'site' },
  'DELETE /smart-charging/templates/:id': { audited: 'smart_charging_template' },
  'DELETE /station-message-templates/:state': { audited: 'station_message_template' },
  'POST /received-payments': {
    audited: ['received_payment', 'invoice'],
    service: 'services/src/invoice-payment.service.ts',
  },
  'POST /received-payments/:id/allocations': {
    audited: ['received_payment', 'invoice'],
    service: 'services/src/invoice-payment.service.ts',
  },
  'POST /received-payments/:id/allocations/:allocationId/release': {
    audited: ['received_payment', 'invoice'],
    service: 'services/src/invoice-payment.service.ts',
  },
  'POST /received-payments/:id/refund': {
    audited: 'received_payment',
    service: 'services/src/invoice-payment.service.ts',
  },
  'POST /received-payments/:id/reverse': {
    audited: ['received_payment', 'invoice'],
    service: 'services/src/invoice-payment.service.ts',
  },
  'POST /stations/:id/limit-checks': {
    audited: 'station',
    service: 'services/src/station-limit-check.service.ts',
  },
  'POST /stations/:id/limit-checks/:checkId/cancel': {
    audited: 'station',
    service: 'services/src/station-limit-check.service.ts',
  },
  'POST /stations/:id/limit-checks/:checkId/run': {
    audited: 'station',
    service: 'services/src/station-limit-check.service.ts',
  },
  'DELETE /stations/:id': {
    audited: 'station',
    service: 'api/src/services/station-onboarding.service.ts',
  },
  'DELETE /stations/:id/permanent': {
    audited: 'station',
    service: 'api/src/services/station-onboarding.service.ts',
  },
  'DELETE /stations/:id/evses/:evseId': { audited: 'station' },
  'DELETE /stations/:id/evses/:evseId/connectors/:connectorId': { audited: 'station' },
  'DELETE /stations/:id/units/:unitId': {
    audited: 'station',
    service: 'api/src/services/station-unit.service.ts',
  },
  'DELETE /stations/:id/images/:imageId': { audited: 'station_image' },
  'DELETE /stations/:id/monitoring-rules/:ruleId': { audited: 'station' },
  'DELETE /stations/:id/pricing-groups/:pricingGroupId': {
    audited: ['pricing_assignment', 'station'],
  },
  'DELETE /stations/:id/sim/attachment': {
    audited: ['sim', 'station'],
    service: 'services/src/sim-inventory.service.ts',
  },
  'DELETE /stations/:id/web-payments': {
    audited: 'station',
    service: 'api/src/services/web-payment.service.ts',
  },
  'DELETE /stations/:stationId/display-messages/:id': { audited: 'station' },
  'DELETE /support-cases/:id/messages/:messageId/attachments/:attachmentId': {
    audited: 'support_case',
    service: 'services/src/support-case.service.ts',
  },
  'DELETE /tokens/:id': { audited: 'token', service: 'api/src/services/token.service.ts' },
  'DELETE /fleets/:id/cards/:tokenId': {
    audited: 'token',
    service: 'api/src/services/token.service.ts',
  },
  'DELETE /users/:id': { audited: 'user' },
  'DELETE /users/:id/api-keys/:keyId': { audited: 'api_key' },
  'DELETE /users/me/chatbot-ai-config': { audited: 'user' },
  'DELETE /users/me/mfa': { audited: 'user' },
  'DELETE /users/me/webauthn/:id': {
    audited: 'user',
    service: 'api/src/services/mfa-factor.service.ts',
  },
  'DELETE /users/me/dashboard-layout': { allow: 'personal dashboard layout, no shared state' },
  'DELETE /users/me/support-ai-config': { audited: 'user' },
  'PATCH /api-keys/:id': { audited: 'api_key' },
  'PATCH /assistant/conversations/:id': {
    audited: 'ai_conversation',
    service: 'api/src/services/ai/conversation.service.ts',
  },
  'PATCH /config-templates/:id': { audited: 'config_template' },
  'PATCH /css/stations/:stationId': { audited: 'station' },
  'PATCH /departure-schedules/:id': {
    audited: 'vehicle_departure',
    service: 'services/src/departure.service.ts',
  },
  'PATCH /departures/:id': {
    audited: 'vehicle_departure',
    service: 'services/src/departure.service.ts',
  },
  'PATCH /drivers/:id': { audited: 'driver' },
  'PATCH /drivers/:id/billing-address': {
    audited: 'driver',
    service: 'api/src/services/driver-billing.service.ts',
  },
  'PATCH /drivers/:id/payment-methods/:pmId/default': {
    audited: 'driver',
    service: 'payments/src/methods.ts',
  },
  'PATCH /drivers/:id/vehicles/:vehicleId': {
    audited: 'vehicle',
    service: 'api/src/services/vehicle.service.ts',
  },
  'PATCH /event-alert-rules/:id': { audited: 'event_alert_rule' },
  'PATCH /firmware-campaigns/:id': { audited: 'firmware_campaign' },
  'PATCH /fleets/:id': { audited: 'fleet' },
  'PATCH /fleets/:id/billing': { audited: 'fleet', service: 'api/src/services/fleet.service.ts' },
  'PATCH /fleets/:id/billing-profile': {
    audited: 'fleet',
    service: 'api/src/services/fleet.service.ts',
  },
  'PATCH /fleets/:id/credit-limit': {
    audited: 'fleet',
    service: 'api/src/services/fleet.service.ts',
  },
  'PATCH /fleets/:id/drivers/:driverId': {
    audited: 'fleet',
    service: 'api/src/services/fleet.service.ts',
  },
  'PATCH /fleets/:id/usage-limits': {
    audited: 'fleet',
    service: 'api/src/services/fleet.service.ts',
  },
  'PATCH /invoices/:id/paid': { audited: 'invoice' },
  'PATCH /invoices/:id/void': { audited: 'invoice' },
  'PATCH /nevi/excluded-downtime/:id': { audited: 'station' },
  'PATCH /ocpi/partners/:id': { audited: 'ocpi_partner' },
  'PATCH /ocpi/tariff-mappings/:id': { audited: ['tariff', 'pricing_group', 'ocpi_partner'] },
  'PATCH /payment-terminals/:id': {
    audited: 'payment_terminal',
    service: 'services/src/payment-terminal.service.ts',
  },
  'PATCH /pricing-groups/:id': { audited: 'pricing_group' },
  'PATCH /pricing-groups/:id/tariffs/:tariffId': { audited: 'tariff' },
  'PATCH /report-schedules/:id': { audited: 'report_schedule' },
  'PATCH /reservations/:id': {
    audited: 'reservation',
    service: 'services/src/reservation.service.ts',
  },
  'PATCH /settings/:key': { audited: 'setting' },
  'PATCH /sims/:id': {
    audited: 'sim',
    service: 'services/src/sim-inventory.service.ts',
  },
  'PATCH /sites/:id': { audited: 'site' },
  'PATCH /sites/:id/electricity-rates/:periodId': { audited: 'site' },
  'PATCH /sites/:id/stations/:stationId/load-balancing-mode': { audited: 'station' },
  'PUT /sites/:id/stations/:stationId/load-limit-settings': { audited: 'station' },
  'PATCH /sites/:id/stations/:stationId/load-limit-method': { audited: 'station' },
  'PATCH /sites/:id/stations/:stationId/load-min-power': { audited: 'station' },
  'PATCH /sites/:id/stations/:stationId/load-priority': { audited: 'station' },
  'PATCH /sites/:siteId/maintenance/events/:id': {
    audited: 'maintenance_event',
    service: 'services/src/maintenance.service.ts',
  },
  'PATCH /sites/:siteId/energy-assets/:assetId': {
    audited: 'site',
    service: 'database/src/lib/site-energy-assets.ts',
  },
  'PATCH /sites/:siteId/panels/:panelId': {
    audited: 'site',
    service: 'database/src/lib/load-management-tree.ts',
  },
  'PATCH /sites/:siteId/panels/:panelId/circuits/:circuitId': {
    audited: 'site',
    service: 'database/src/lib/load-management-tree.ts',
  },
  'PATCH /sites/:siteId/transformers/:transformerId': {
    audited: 'site',
    service: 'database/src/lib/load-management-tree.ts',
  },
  'PATCH /sites/:siteId/stations/:stationId/circuit': { audited: 'station' },
  'PATCH /sites/:siteId/unmanaged-loads/:id': { audited: 'site' },
  'PATCH /smart-charging/templates/:id': { audited: 'smart_charging_template' },
  'PATCH /stations/:id': { audited: 'station' },
  'PATCH /stations/:id/evses/:evseId': { audited: 'station' },
  'PATCH /stations/:id/units/:unitId': {
    audited: 'station',
    service: 'api/src/services/station-unit.service.ts',
  },
  'PATCH /stations/:id/images/:imageId': { audited: 'station_image' },
  'PATCH /stations/:id/images/reorder': { audited: 'station_image' },
  'PATCH /support-cases/:id': {
    audited: 'support_case',
    service: 'services/src/support-case.service.ts',
  },
  'PATCH /tokens/:id': { audited: 'token', service: 'api/src/services/token.service.ts' },
  'PATCH /fleets/:id/cards/:tokenId': {
    audited: 'token',
    service: 'api/src/services/token.service.ts',
  },
  'PATCH /users/:id': { audited: 'user' },
  'POST /payment-terminal-transactions/:id/void': {
    audited: 'payment_terminal',
    service: 'services/src/payment-terminal.service.ts',
  },
  'POST /payment-terminals': {
    audited: 'payment_terminal',
    service: 'services/src/payment-terminal.service.ts',
  },
  'POST /payment-terminals/:id/pair': {
    audited: 'payment_terminal',
    service: 'services/src/payment-terminal.service.ts',
  },
  'POST /payment-terminals/:id/payments': {
    audited: 'payment_terminal',
    service: 'services/src/payment-terminal.service.ts',
  },
  'POST /payment-terminals/:id/sim': {
    audited: ['payment_terminal', 'sim'],
    service: 'services/src/payment-terminal.service.ts',
  },
  'POST /payment-terminals/:id/status': {
    audited: 'payment_terminal',
    service: 'services/src/payment-terminal.service.ts',
  },
  'POST /payment-terminals/:id/unpair': {
    audited: 'payment_terminal',
    service: 'services/src/payment-terminal.service.ts',
  },
  'POST /settings/payment-terminals/:provider/test': { allow: 'connection test, no stored state' },
  'POST /webhooks/payment-terminals/idtech': {
    allow: 'provider-signed webhook, no operator (see section 3)',
  },
  'PUT /sessions/:id/vehicle': {
    audited: ['session', 'vehicle'],
    service: 'api/src/services/vehicle.service.ts',
  },
  'PUT /settings/payment-terminals': { audited: 'setting' },
  'POST /invoice-templates': {
    audited: 'invoice_template',
    service: 'services/src/invoice-template.service.ts',
  },
  'PUT /invoice-templates/:id': {
    audited: 'invoice_template',
    service: 'services/src/invoice-template.service.ts',
  },
  'PUT /invoice-templates/:id/default': {
    audited: 'invoice_template',
    service: 'services/src/invoice-template.service.ts',
  },
  'POST /invoice-templates/:id/archive': {
    audited: 'invoice_template',
    service: 'services/src/invoice-template.service.ts',
  },
  'POST /invoice-templates/:id/restore': {
    audited: 'invoice_template',
    service: 'services/src/invoice-template.service.ts',
  },
  'POST /invoice-templates/preview-pdf': {
    allow: 'renders a preview PDF; stores nothing and changes no state',
  },
  'POST /invoice-templates/numbering-check': {
    allow: 'reads the number series for the editor; allocates nothing and changes no state',
  },
  'POST /invoice-templates/letterheads/upload-url': {
    allow:
      'a presigned upload into quarantine; the template save that attaches the letterhead is audited',
  },
  'POST /invoice-templates/letterheads/confirm': {
    allow:
      'stores the sanitized letterhead as an unreferenced asset; the template save that attaches it is audited',
  },
  'PUT /legal-documents/:key/draft': {
    audited: 'legal_document',
    service: 'database/src/lib/legal-documents.ts',
  },
  'DELETE /legal-documents/:key/draft': {
    audited: 'legal_document',
    service: 'database/src/lib/legal-documents.ts',
  },
  'POST /legal-documents/:key/versions': {
    audited: 'legal_document',
    service: 'database/src/lib/legal-documents.ts',
  },
  'PATCH /legal-documents/:key': {
    audited: 'legal_document',
    service: 'database/src/lib/legal-documents.ts',
  },
  'POST /legal-documents': {
    audited: 'legal_document',
    service: 'database/src/lib/legal-documents.ts',
  },
  'PUT /legal-documents/order': {
    audited: 'legal_document',
    service: 'database/src/lib/legal-documents.ts',
  },
  'POST /legal-documents/:key/archive': {
    audited: 'legal_document',
    service: 'database/src/lib/legal-documents.ts',
  },
  'POST /legal-documents/:key/unarchive': {
    audited: 'legal_document',
    service: 'database/src/lib/legal-documents.ts',
  },
  'POST /depot-systems': {
    audited: 'depot_system',
    service: 'api/src/services/depot-system.service.ts',
  },
  'PATCH /depot-systems/:id': {
    audited: 'depot_system',
    service: 'api/src/services/depot-system.service.ts',
  },
  'POST /depot-systems/:id/password': {
    audited: 'depot_system',
    service: 'api/src/services/depot-system.service.ts',
  },
  'DELETE /depot-systems/:id': {
    audited: 'depot_system',
    service: 'api/src/services/depot-system.service.ts',
  },
  'PUT /users/me/avatar': { audited: 'user', service: 'api/src/services/user-avatar.service.ts' },
  'DELETE /users/me/avatar': {
    audited: 'user',
    service: 'api/src/services/user-avatar.service.ts',
  },
  'POST /users/me/avatar/image': {
    audited: 'user',
    service: 'api/src/services/user-avatar.service.ts',
  },
  'POST /users/me/avatar/upload-url': { allow: 'issues an upload URL, nothing stored' },
  'PUT /users/:id/avatar': { audited: 'user', service: 'api/src/services/user-avatar.service.ts' },
  'DELETE /users/:id/avatar': {
    audited: 'user',
    service: 'api/src/services/user-avatar.service.ts',
  },
  'POST /users/:id/avatar/image': {
    audited: 'user',
    service: 'api/src/services/user-avatar.service.ts',
  },
  'POST /users/:id/avatar/upload-url': { allow: 'issues an upload URL, nothing stored' },
  'PUT /drivers/:id/avatar': {
    audited: 'driver',
    service: 'api/src/services/driver-avatar.service.ts',
  },
  'DELETE /drivers/:id/avatar': {
    audited: 'driver',
    service: 'api/src/services/driver-avatar.service.ts',
  },
  'POST /drivers/:id/avatar/image': {
    audited: 'driver',
    service: 'api/src/services/driver-avatar.service.ts',
  },
  'POST /drivers/:id/avatar/upload-url': { allow: 'issues an upload URL, nothing stored' },
  'PATCH /users/me': { audited: 'user' },
  'PATCH /users/me/webauthn/:id': {
    audited: 'user',
    service: 'api/src/services/mfa-factor.service.ts',
  },
  'POST /access-logs': { allow: 'is the access log itself' },
  'POST /access-logs/me': { allow: 'is the access log itself' },
  'POST /ad-hoc-payments': {
    audited: 'station',
    service: 'services/src/ad-hoc-payment.service.ts',
  },
  'POST /ai/insights/:id/action/confirm': {
    audited: 'ai_proposal',
    service: 'services/src/ai-proposal.service.ts',
  },
  'POST /ai/insights/:id/action/reject': {
    audited: 'ai_proposal',
    service: 'services/src/ai-proposal.service.ts',
  },
  'POST /ai/insights/:id/dismiss': {
    audited: 'ai_proposal',
    service: 'services/src/ai-proposal.service.ts',
  },
  'POST /ai/insights/:id/feedback': {
    audited: 'ai_insight',
    service: 'services/src/ai-insight.service.ts',
  },
  'POST /ai/insights/:id/regenerate': {
    audited: 'ai_insight',
    service: 'services/src/ai-insight.service.ts',
  },
  'POST /api-keys': { audited: 'api_key' },
  'POST /assistant/attachments/:id/confirm': {
    allow: 'staged chat file; audited as ai_conversation attachment_added when sent',
  },
  'POST /assistant/attachments/upload-url': { allow: 'presigned upload URL only' },
  'POST /assistant/conversations': {
    audited: 'ai_conversation',
    service: 'api/src/services/ai/conversation.service.ts',
  },
  'POST /assistant/conversations/:id/actions/:actionId/*': { audited: 'ai_conversation' },
  'POST /assistant/conversations/:id/messages': { audited: 'ai_conversation' },
  'POST /auth/force-change-password': { audited: 'user' },
  'POST /auth/forgot-password': { allow: 'issues a reset token only; the reset is the change' },
  'POST /auth/login': { audited: 'user' },
  'POST /auth/logout': { allow: 'auth session' },
  'POST /auth/mfa/resend': { allow: 'auth session' },
  'POST /auth/mfa/verify': { audited: 'user' },
  'POST /auth/passkey/options': { allow: 'auth challenge, no account named yet' },
  'POST /auth/passkey/verify': { audited: 'user' },
  'POST /auth/webauthn/options': { allow: 'auth challenge; verifyWebauthnMfa is audited' },
  'POST /auth/webauthn/verify': { audited: 'user' },
  'POST /auth/refresh': {
    audited: 'user',
    service: 'api/src/services/session-renewal.service.ts',
  },
  'POST /auth/reset-password': { audited: 'user' },
  'POST /auth/sso/callback': { audited: 'user' },
  'POST /cache/flush': { allow: 'cache flush, no business state (access_logs has it)' },
  'POST /config-templates': { audited: 'config_template' },
  'POST /config-templates/:id/duplicate': { audited: 'config_template' },
  'POST /config-templates/:id/push': { audited: 'config_template' },
  'POST /css/actions/*': {
    allow: 'simulator physical action (plug, start, fault); effects are OCPP telemetry',
  },
  'POST /css/stations': { audited: 'station' },
  'POST /css/stations/:stationId/disable': { audited: 'station' },
  // enableCssStationRow in the same file writes the audit row, shared with Come Online.
  'POST /css/stations/:stationId/enable': { audited: 'station', service: 'api/src/routes/css.ts' },
  'POST /departures/:id/cancel': {
    audited: 'vehicle_departure',
    service: 'services/src/departure.service.ts',
  },
  'POST /drivers': { audited: 'driver' },
  'POST /drivers/:id/erase': {
    audited: 'driver',
    service: 'api/src/services/driver-erasure.service.ts',
  },
  'POST /drivers/:id/payment-methods': { audited: 'driver', service: 'payments/src/methods.ts' },
  'POST /drivers/:id/payment-methods/setup-intent': {
    allow: 'provider setup intent, nothing stored',
  },
  'POST /drivers/:id/payment-methods/setup/details': {
    allow: 'provider redirect step, nothing stored until submit',
  },
  'POST /drivers/:id/payment-methods/setup/submit': {
    audited: 'driver',
    service: 'payments/src/methods.ts',
  },
  'POST /drivers/:id/pnc-contracts': {
    audited: 'driver',
    service: 'api/src/services/pnc-contract.service.ts',
  },
  'POST /drivers/:id/pnc-contracts/:contractId/revoke': {
    audited: 'driver',
    service: 'api/src/services/pnc-contract.service.ts',
  },
  'POST /drivers/:id/mfa/reset': { audited: 'driver' },
  'POST /drivers/:id/portal-invite': {
    audited: 'driver',
    service: 'api/src/services/driver-portal-access.service.ts',
  },
  'POST /drivers/:id/pricing-groups': { audited: ['pricing_assignment', 'driver'] },
  'POST /drivers/:id/tokens': { audited: 'token', service: 'api/src/services/token.service.ts' },
  'POST /drivers/:id/vehicles': {
    audited: 'vehicle',
    service: 'api/src/services/vehicle.service.ts',
  },
  'POST /drivers/:id/vehicles/:vehicleId/block': {
    audited: 'vehicle',
    service: 'api/src/services/vehicle.service.ts',
  },
  'POST /drivers/:id/vehicles/:vehicleId/unblock': {
    audited: 'vehicle',
    service: 'api/src/services/vehicle.service.ts',
  },
  'POST /email-wrapper/preview': { allow: 'read-only preview' },
  'POST /event-alert-rules': { audited: 'event_alert_rule' },
  'POST /firmware-campaigns': { audited: 'firmware_campaign' },
  'POST /firmware-campaigns/:id/cancel': { audited: 'firmware_campaign' },
  'POST /firmware-campaigns/:id/start': { audited: 'firmware_campaign' },
  'POST /fleets': { audited: 'fleet' },
  'POST /fleets/:fleetId/reservations': {
    audited: 'reservation',
    service: 'services/src/reservation.service.ts',
  },
  'POST /fleets/:id/departure-schedules': {
    audited: 'vehicle_departure',
    service: 'services/src/departure.service.ts',
  },
  'POST /fleets/:id/departures': {
    audited: 'vehicle_departure',
    service: 'services/src/departure.service.ts',
  },
  'POST /fleets/:id/departures/import': {
    audited: 'vehicle_departure',
    service: 'services/src/departure.service.ts',
  },
  'POST /fleets/:id/drivers': { audited: 'fleet' },
  'POST /fleets/:id/invitations': {
    audited: 'fleet',
    service: 'api/src/services/fleet-invitation.service.ts',
  },
  'POST /fleets/:id/invoices': { audited: 'invoice' },
  'POST /fleets/:id/billing-recipient': {
    audited: 'session',
    service: 'api/src/services/session-billing-recipient.service.ts',
  },
  'POST /fleets/:id/member-invoices': { audited: 'invoice' },
  'POST /fleets/:id/member-invoices/batch': {
    audited: 'invoice',
    service: 'services/src/fleet-invoice-run.ts',
  },
  'POST /fleets/:id/pricing-groups': { audited: ['pricing_assignment', 'fleet'] },
  'POST /fleets/:id/stations': { audited: 'fleet' },
  'POST /invoices/:id/credit-note': { audited: 'invoice' },
  'POST /invoices/:id/send': { audited: 'invoice', service: 'services/src/invoice-audit.ts' },
  'POST /invoices/aggregated': { audited: 'invoice' },
  'POST /invoices/session/:sessionId': { audited: 'invoice' },
  'POST /maintenance/preview-message': { allow: 'read-only preview' },
  'POST /mcp': {
    allow: 'MCP transport: each call in ai_mcp_calls, the injected route audits with via_ai',
  },
  'POST /nevi/excluded-downtime': { audited: 'station' },
  'POST /notification-templates/preview': { allow: 'read-only preview' },
  'POST /notifications/test': { allow: 'test send, no stored state (notification log has it)' },
  'POST /ocpi/cdrs/credit': { audited: 'session' },
  'POST /ocpi/cdrs/:id/reissue': {
    audited: 'session',
    service: 'database/src/lib/ocpi-credit-cdr.ts',
  },
  'POST /ocpi/cdrs/:id/push': {
    audited: 'session',
    service: 'api/src/services/ocpi-cdr-actions.service.ts',
  },
  'POST /ocpi/cdrs/:id/settle': {
    audited: 'session',
    service: 'api/src/services/ocpi-cdr-actions.service.ts',
  },
  'POST /ocpi/cdrs/held-credits': {
    audited: 'session',
    service: 'api/src/services/ocpi-cdr-actions.service.ts',
  },
  'POST /ocpi/partners': { audited: 'ocpi_partner' },
  'POST /ocpi/partners/:id/register': { audited: 'ocpi_partner' },
  'POST /ocpi/partners/:id/registration-token': { audited: 'ocpi_partner' },
  'POST /ocpi/partners/:id/sync/:module': { audited: 'ocpi_partner' },
  'POST /ocpi/tariff-mappings': { audited: ['tariff', 'pricing_group', 'ocpi_partner'] },
  'POST /ocpp/commands/*/*': { audited: 'station', service: 'api/src/routes/ocpp-commands.ts' },
  'POST /ocpp/commands/v21/GetVariables': {
    audited: 'station',
    service: 'api/src/routes/ocpp-commands.ts',
  },
  'POST /octt/runs': { allow: 'conformance test run, recorded in octt_runs' },
  'POST /payments/:id/retry-capture': {
    audited: 'payment',
    service: 'payments/src/payment-records.ts',
  },
  'POST /payments/:id/settle-request': {
    audited: 'payment',
    service: 'payments/src/payment-records.ts',
  },
  'POST /payments/reconciliation/run': {
    allow: 'triggers the reconciliation job (its payment changes: section 3)',
  },
  'POST /pnc/ca-certificates': { audited: 'certificate' },
  'POST /pnc/csr-requests/:id/reject': { audited: 'certificate' },
  'POST /pnc/csr-requests/:id/sign': { audited: 'certificate' },
  'POST /pnc/refresh-root-certificates': { audited: 'certificate' },
  'POST /pnc/settings/local-ca': { audited: 'setting' },
  'POST /settings/local-controller-ca/generate': {
    audited: 'setting',
    service: 'api/src/routes/local-controller-ca.ts',
  },
  'PUT /settings/local-controller-ca/csms-root': { audited: 'setting' },
  'PUT /settings/local-controller-ca': {
    audited: 'setting',
    service: 'api/src/routes/local-controller-ca.ts',
  },
  'POST /stations/:id/certificate-install': { audited: 'station' },
  'POST /stations/:id/certificate-install/cancel': { audited: 'station' },
  'POST /stations/:id/certificate-install/check': {
    allow: 'asks the station what it supports and stores its answer, no operator choice',
  },
  'POST /stations/:id/certificate/revoke': { audited: 'certificate' },
  'POST /stations/:id/certificate/allow-expired': { audited: 'certificate' },
  'POST /certificate-batches/preview': {
    allow: 'counts what a batch would start, changes nothing',
  },
  'POST /certificate-batches': { audited: 'certificate' },
  'POST /certificates/continue-without-lost': { audited: 'certificate' },
  'POST /certificate-batches/:id/pause': {
    audited: 'certificate',
    service: 'api/src/routes/certificate-batches.ts',
  },
  'POST /certificate-batches/:id/resume': {
    audited: 'certificate',
    service: 'api/src/routes/certificate-batches.ts',
  },
  'POST /certificate-batches/:id/cancel': {
    audited: 'certificate',
    service: 'api/src/routes/certificate-batches.ts',
  },
  'POST /settings/charger-certificate-authority': {
    audited: 'setting',
    service: 'api/src/routes/charger-certificate-authority.ts',
  },
  'PUT /settings/charger-certificate-authority': {
    audited: 'setting',
    service: 'api/src/routes/charger-certificate-authority.ts',
  },
  'POST /settings/charger-certificate-authority/check': { allow: 'a check, stores nothing' },
  'POST /settings/charger-certificate-authority/:id/stop-trusting': {
    audited: 'setting',
    service: 'services/src/charger-authority.ts',
  },
  'POST /settings/charger-server-roots': {
    audited: 'setting',
    service: 'api/src/routes/charger-server-roots.ts',
  },
  'POST /settings/charger-server-roots/:id/server-certificate': {
    audited: 'setting',
    service: 'api/src/routes/charger-server-roots.ts',
  },
  'POST /settings/charger-server-roots/:id/chargers/:stationId/check': {
    audited: 'setting',
    service: 'api/src/routes/charger-server-roots.ts',
  },
  'POST /settings/charger-server-roots/:id/remove': {
    audited: 'setting',
    service: 'api/src/routes/charger-server-roots.ts',
  },
  'POST /pnc/settings/local-ca/cpo-sub-ca': { audited: 'setting' },
  'POST /pnc/settings/test-provider': { allow: 'connection test, no stored state' },
  'POST /portal/access-logs': { allow: 'is the access log itself' },
  'POST /portal/driver/account/delete': {
    audited: 'driver',
    service: 'api/src/services/driver-erasure.service.ts',
  },
  'POST /portal/driver/account/export': {
    audited: 'driver',
    service: 'api/src/services/driver-data-export.service.ts',
  },
  'POST /portal/legal/accept': {
    audited: 'driver',
    service: 'database/src/lib/legal-acceptances.ts',
  },
  'POST /portal/auth/fleet-invitation': {
    allow: 'reads an invitation by its emailed token, changes nothing',
  },
  'POST /portal/auth/register-invitation': {
    audited: ['fleet', 'driver'],
    service: 'api/src/services/fleet-invitation.service.ts',
  },
  'POST /portal/fleet-invitations/:id/accept': {
    audited: ['fleet', 'driver'],
    service: 'api/src/services/fleet-invitation.service.ts',
  },
  'POST /portal/fleet-invitations/:id/decline': {
    audited: 'fleet',
    service: 'api/src/services/fleet-invitation.service.ts',
  },
  'POST /pricing-groups': { audited: 'pricing_group' },
  'POST /pricing-groups/:id/tariffs': { audited: 'tariff' },
  'POST /pricing-holidays': { audited: 'holiday' },
  'POST /pricing-holidays/bulk': { audited: 'holiday' },
  'POST /report-schedules': { audited: 'report_schedule' },
  'POST /report-schedules/:id/run-now': { audited: 'report_schedule' },
  'POST /reports/generate': { audited: 'report_schedule' },
  'POST /reservations': { audited: 'reservation', service: 'services/src/reservation.service.ts' },
  'POST /reservations/:id/fee-payments/:paymentId/refund': {
    audited: 'payment',
    service: 'payments/src/payment-records.ts',
  },
  'POST /reservations/:id/reassign': {
    audited: 'reservation',
    service: 'services/src/reservation.service.ts',
  },
  'POST /sessions/:id/capture': { audited: 'payment', service: 'payments/src/payment-records.ts' },
  'POST /sessions/:id/pre-authorize': {
    audited: 'payment',
    service: 'payments/src/payment-records.ts',
  },
  'PATCH /sessions/:id/billing-recipient': {
    audited: 'session',
    service: 'api/src/services/session-billing-recipient.service.ts',
  },
  'POST /sessions/:id/check-billing': { audited: 'session' },
  'POST /sessions/:id/end': { audited: 'session' },
  'POST /sessions/:id/rebill': {
    audited: 'session',
    service: 'api/src/services/session-rebill.service.ts',
  },
  'POST /sessions/:id/refund': { audited: 'payment', service: 'payments/src/payment-records.ts' },
  'POST /sessions/:id/vehicle-claim': {
    audited: ['vehicle', 'session'],
    service: 'api/src/services/vehicle.service.ts',
  },
  'POST /settings/adyen/test': { allow: 'connection test, no stored state' },
  'POST /settings/sim-providers/:provider/test': { allow: 'connection test, no stored state' },
  'POST /settings/adyen/webhook': {
    audited: 'setting',
    service: 'api/src/lib/payment-settings-writes.ts',
  },
  'POST /settings/s3/test': { allow: 'connection test, no stored state' },
  'POST /settings/stripe/payment-method-domain': {
    audited: 'setting',
    service: 'api/src/routes/payments.ts',
  },
  'POST /settings/stripe/test': { allow: 'connection test, no stored state' },
  'POST /settings/stripe/webhook': {
    audited: 'setting',
    service: 'api/src/lib/payment-settings-writes.ts',
  },
  'POST /sims': {
    audited: 'sim',
    service: 'services/src/sim-inventory.service.ts',
  },
  'POST /sims/:id/attachments': {
    audited: ['sim', 'station'],
    service: 'services/src/sim-inventory.service.ts',
  },
  'POST /sims/:id/attachments/:attachmentId/confirm': {
    audited: ['sim', 'station'],
    service: 'services/src/sim-inventory.service.ts',
  },
  'POST /sims/:id/attachments/:attachmentId/detach': {
    audited: ['sim', 'station'],
    service: 'services/src/sim-inventory.service.ts',
  },
  'POST /sims/:id/deactivate': {
    audited: ['sim', 'station'],
    service: 'services/src/sim-inventory.service.ts',
  },
  'POST /sims/:id/network-reset': {
    audited: ['sim', 'station'],
    service: 'services/src/station-sim.service.ts',
  },
  'POST /sims/:id/reactivate': {
    audited: 'sim',
    service: 'services/src/sim-inventory.service.ts',
  },
  'POST /sims/:id/refresh': {
    allow:
      'records the provider lookup result and the fetched SIM data and fetch state, no operator state',
  },
  'POST /sims/import': {
    audited: ['sim', 'station'],
    service: 'services/src/sim-inventory.service.ts',
  },
  'POST /sites': { audited: 'site' },
  'POST /sites/:id/charging-plan/recalculate': { audited: 'site' },
  'POST /sites/:id/electricity-cost/recalculate': { audited: 'site' },
  'POST /sites/:id/electricity-cost/replace': { audited: 'site' },
  'POST /sites/:id/electricity-rates': { audited: 'site' },
  'POST /sites/:id/web-payments/batch': {
    allow:
      'the request only queues the stations: each one writes its station audit row with this operator at its turn, in enableWebPayments and disableWebPayments (web-payment.service.ts), as integration 61-web-payments proves',
  },
  'POST /sites/:id/ai-insights/suppress': {
    audited: ['site', 'ai_insight'],
    service: 'api/src/services/site-ai-insights.service.ts',
  },
  'POST /sites/:id/ai-insights/resume': {
    audited: 'site',
    service: 'api/src/services/site-ai-insights.service.ts',
  },
  'POST /sites/:id/free-vend': {
    audited: ['site', 'config_template'],
    service: 'api/src/services/free-vend.service.ts',
  },
  'POST /sites/:id/payout-account': { audited: 'site' },
  'POST /sites/:id/payout-account/invite': {
    audited: 'site',
    service: 'api/src/services/payout-onboarding.service.ts',
  },
  'POST /sites/:id/payout-account/refresh': {
    audited: 'site',
    service: 'payments/src/payout-account-records.ts',
  },
  'POST /sites/:id/pricing-groups': { audited: ['pricing_assignment', 'site'] },
  'POST /sites/:siteId/maintenance/events': {
    audited: 'maintenance_event',
    service: 'services/src/maintenance.service.ts',
  },
  'POST /sites/:siteId/maintenance/events/:id/add-stations': {
    audited: 'maintenance_event',
    service: 'services/src/maintenance.service.ts',
  },
  'POST /sites/:siteId/maintenance/events/:id/cancel': {
    audited: 'maintenance_event',
    service: 'services/src/maintenance.service.ts',
  },
  'POST /sites/:siteId/maintenance/events/:id/remove-stations': {
    audited: 'maintenance_event',
    service: 'services/src/maintenance.service.ts',
  },
  'POST /sites/:siteId/energy-assets': {
    audited: 'site',
    service: 'database/src/lib/site-energy-assets.ts',
  },
  'POST /sites/:siteId/panels': {
    audited: 'site',
    service: 'database/src/lib/load-management-tree.ts',
  },
  'POST /sites/:siteId/panels/:panelId/circuits': {
    audited: 'site',
    service: 'database/src/lib/load-management-tree.ts',
  },
  'POST /sites/:siteId/transformers': {
    audited: 'site',
    service: 'database/src/lib/load-management-tree.ts',
  },
  'POST /sites/:siteId/unmanaged-loads': { audited: 'site' },
  'POST /sites/import': {
    audited: ['site', 'station'],
    service: 'api/src/services/site-import.service.ts',
  },
  'POST /smart-charging/templates': { audited: 'smart_charging_template' },
  'POST /smart-charging/templates/:id/clear': { audited: 'smart_charging_template' },
  'POST /smart-charging/templates/:id/duplicate': { audited: 'smart_charging_template' },
  'POST /smart-charging/templates/:id/push': { audited: 'smart_charging_template' },
  'POST /station-message-templates/preview': { allow: 'read-only preview' },
  'POST /stations': { audited: 'station' },
  'POST /stations/:id/block': {
    audited: 'station',
    service: 'api/src/services/station-onboarding.service.ts',
  },
  'POST /stations/:id/approve': {
    audited: 'station',
    service: 'api/src/services/station-onboarding.service.ts',
  },
  'POST /stations/:id/certificates/delete': { audited: 'station' },
  'POST /stations/:id/certificates/install': { audited: 'station' },
  'POST /stations/:id/certificates/query': { audited: 'station' },
  'POST /stations/:id/charging-profiles/clear': { audited: 'station' },
  'POST /stations/:id/charging-profiles/composite': { allow: 'OCPP read (GetCompositeSchedule)' },
  'POST /stations/:id/charging-profiles/push': { audited: 'station' },
  'POST /stations/:id/charging-profiles/refresh': { allow: 'OCPP read (GetChargingProfiles)' },
  'POST /stations/:id/configurations/push': { audited: 'station' },
  'POST /stations/:id/configurations/refresh': {
    allow: 'OCPP read (GetBaseReport); result is station telemetry',
  },
  'POST /stations/:id/confirm-real-station': {
    audited: 'station',
    service: 'api/src/services/station-simulator.service.ts',
  },
  'POST /stations/:id/credentials': {
    audited: 'station',
    service: 'api/src/services/station-security.service.ts',
  },
  'POST /stations/:id/event-alerts/:alertId/acknowledge': { audited: 'station' },
  'POST /stations/:id/evses': { audited: 'station' },
  'POST /stations/:id/evses/:evseId/connectors': { audited: 'station' },
  'POST /stations/:id/evses/:evseId/connectors/:connectorId/restore': {
    audited: 'station',
    service: 'api/src/services/station-evse-retire.service.ts',
  },
  'POST /stations/:id/evses/:evseId/connectors/:connectorId/retire': {
    audited: 'station',
    service: 'api/src/services/station-evse-retire.service.ts',
  },
  'POST /stations/:id/evses/:evseId/refresh-status': { allow: 'OCPP read (TriggerMessage)' },
  'POST /stations/:id/evses/:evseId/restore': {
    audited: 'station',
    service: 'api/src/services/station-evse-retire.service.ts',
  },
  'POST /stations/:id/evses/:evseId/retire': {
    audited: 'station',
    service: 'api/src/services/station-evse-retire.service.ts',
  },
  'POST /stations/:id/units': {
    audited: 'station',
    service: 'api/src/services/station-unit.service.ts',
  },
  'POST /stations/:id/evses/:evseId/stop-active-session': { audited: ['station', 'session'] },
  'POST /stations/:id/ai-insights/suppress': {
    audited: ['station', 'ai_insight'],
    service: 'api/src/services/station-ai-insights.service.ts',
  },
  'POST /stations/:id/ai-insights/resume': {
    audited: 'station',
    service: 'api/src/services/station-ai-insights.service.ts',
  },
  'POST /stations/:id/images': { audited: 'station_image' },
  'POST /stations/:id/images/:imageId/set-main': { audited: 'station_image' },
  'POST /stations/:id/images/upload-url': { allow: 'presigned upload URL only' },
  'POST /stations/:id/monitoring-rules': { audited: 'station' },
  'POST /stations/:id/pricing-groups': { audited: ['pricing_assignment', 'station'] },
  'POST /stations/:id/reject': {
    audited: 'station',
    service: 'api/src/services/station-onboarding.service.ts',
  },
  'POST /stations/:id/sim/attachment/confirm': {
    audited: ['sim', 'station'],
    service: 'services/src/sim-inventory.service.ts',
  },
  'POST /stations/:id/sim/network-reset': {
    audited: ['sim', 'station'],
    service: 'services/src/station-sim.service.ts',
  },
  'POST /stations/:id/sim/refresh': {
    audited: ['sim', 'station'],
    service: 'services/src/station-sim.service.ts',
  },
  'DELETE /stations/:id/unconfirmed-passwords': {
    audited: 'station',
    service: 'api/src/services/station-security.service.ts',
  },
  'POST /stations/:id/rotate-credentials': {
    audited: 'station',
    service: 'api/src/services/station-security.service.ts',
  },
  'POST /stations/:id/unblock': {
    audited: 'station',
    service: 'api/src/services/station-onboarding.service.ts',
  },
  'POST /stations/:stationId/display-messages': { audited: 'station' },
  'POST /stations/:stationId/display-messages/refresh': { allow: 'OCPP read (GetDisplayMessages)' },
  'POST /stations/:stationId/local-auth-list/add': { audited: 'local_auth_list' },
  'POST /stations/:stationId/local-auth-list/push': { audited: 'local_auth_list' },
  'POST /stations/:stationId/local-auth-list/remove': { audited: 'local_auth_list' },
  'POST /support-cases': {
    audited: 'support_case',
    service: 'services/src/support-case.service.ts',
  },
  'POST /support-cases/:id/ai-assist': {
    audited: 'ai_conversation',
    service: 'api/src/services/ai/conversation.service.ts',
  },
  'POST /support-cases/:id/messages': {
    audited: 'support_case',
    service: 'services/src/support-case.service.ts',
  },
  'POST /support-cases/:id/messages/:messageId/attachments': {
    audited: 'support_case',
    service: 'services/src/support-case.service.ts',
  },
  'POST /support-cases/:id/messages/:messageId/attachments/upload-url': {
    allow: 'presigned upload URL only',
  },
  'POST /support-cases/:id/attachments/upload-url': { allow: 'presigned upload URL only' },
  'POST /support-cases/:id/read': { allow: 'per-user read marker' },
  'POST /support-cases/:id/refund': {
    audited: 'support_case',
    service: 'services/src/support-case.service.ts',
  },
  'POST /tokens': { audited: 'token', service: 'api/src/services/token.service.ts' },
  'POST /fleets/:id/cards': { audited: 'token', service: 'api/src/services/token.service.ts' },
  'POST /fleets/:id/cards/import': {
    audited: 'token',
    service: 'api/src/services/token.service.ts',
  },
  'POST /tokens/:id/prepaid-money': {
    audited: 'token',
    service: 'api/src/services/token.service.ts',
  },
  'POST /tokens/bulk-active': { audited: 'token', service: 'api/src/services/token.service.ts' },
  'POST /tokens/import': { audited: 'token', service: 'api/src/services/token.service.ts' },
  'POST /users': { audited: 'user' },
  'POST /users/:id/mfa/reset': { audited: 'user' },
  'POST /users/:id/unlock': { audited: 'user' },
  'POST /users/:id/resend-invite': { audited: 'user' },
  'POST /users/:id/reset-password': { audited: 'user' },
  'POST /users/me/change-password': { audited: 'user' },
  'POST /users/me/mfa/confirm': { audited: 'user' },
  'POST /users/me/mfa/recovery-codes': {
    audited: 'user',
    service: 'api/src/services/mfa-factor.service.ts',
  },
  'POST /users/me/mfa/recovery-codes/webauthn-options': {
    allow: 'challenge only; the regenerate it proves is audited',
  },
  'POST /users/me/mfa/factor-proof': {
    allow: 'challenge or code only; the factor it proves for is audited when added',
  },
  'POST /users/me/phone-verification': {
    allow: 'code only; the phone change it confirms is audited by PATCH /users/me',
  },
  'POST /users/me/mfa/setup': { allow: 'unconfirmed secret; confirmMfa is audited' },
  'POST /users/me/sso-link': { audited: 'user' },
  'DELETE /users/:id/sso-link': { audited: 'user' },
  'POST /users/me/webauthn/registration': { audited: 'user' },
  'POST /users/me/webauthn/registration-options': {
    allow: 'challenge only; registerWebauthnCredential is audited',
  },
  'POST /webhooks/payments/*': { allow: 'provider-signed webhook, no operator (see section 3)' },
  'PUT /driver-event-settings': { audited: 'notification_template' },
  'PUT /driver-event-settings/mandatory': { audited: 'notification_template' },
  'PUT /nevi/station-data/:stationId': { audited: 'station' },
  'PUT /notification-templates': { audited: 'notification_template' },
  'PUT /ocpi/locations/:siteId': { audited: ['site', 'ocpi_partner'] },
  'PUT /ocpp-event-settings': { audited: 'notification_template' },
  'PUT /pnc/settings': { audited: 'setting' },
  'PUT /security/mfa': { audited: 'setting' },
  'PUT /security/password-policy': { audited: 'setting' },
  'PUT /security/recaptcha': { audited: 'setting' },
  'PUT /security/sessions': { audited: 'setting' },
  'PUT /settings/:key': { audited: 'setting' },
  'PUT /settings/adyen': { audited: 'setting', service: 'api/src/lib/payment-settings-writes.ts' },
  'PUT /settings/data-retention': { audited: 'setting' },
  'PUT /settings/ai/insights-scope': {
    audited: ['setting', 'site', 'station'],
    service: 'api/src/services/ai-insight-scope.service.ts',
  },
  'PUT /settings/sim-providers': { audited: 'setting' },
  'PUT /settings/payments': {
    audited: 'setting',
    service: 'api/src/lib/payment-settings-writes.ts',
  },
  'PUT /settings/s3': { audited: 'setting' },
  'PUT /settings/einvoice-endpoint': { audited: 'setting' },
  'PUT /settings/smtp': { audited: 'setting' },
  // writeWebhookSigningSecret in the same file writes the audit row.
  'POST /settings/notifications/webhook-signing-secret': {
    audited: 'setting',
    service: 'api/src/routes/settings.ts',
  },
  // writeWebhookSigningSecret in the same file writes the audit row.
  'DELETE /settings/notifications/webhook-signing-secret': {
    audited: 'setting',
    service: 'api/src/routes/settings.ts',
  },
  'PUT /settings/stripe': { audited: 'setting', service: 'api/src/lib/payment-settings-writes.ts' },
  'PUT /sites/:id/carbon-region': { audited: 'site' },
  'PUT /sites/:id/layout-design': { audited: 'site' },
  'POST /sites/:id/layout-design/floor-plans': { audited: 'site' },
  'POST /sites/:id/layout-design/floor-plans/upload-url': { allow: 'presigned upload URL only' },
  'PUT /sites/:id/load-management': { audited: 'site' },
  'POST /sites/:id/simulation': { audited: 'site' },
  'POST /sites/:id/simulation/stop': { audited: 'site' },
  'PUT /sites/:id/payment-config': { audited: 'site' },
  'PUT /sites/:id/stations/:stationId/units/:unitId/load-budget': {
    audited: 'site',
    service: 'database/src/lib/load-management-tree.ts',
  },
  'PUT /sites/:siteId/energy-assets/:assetId/reading': {
    allow:
      'the latest battery or solar reading an EMS sends every few seconds replaces the earlier one (no history, no audit row); access_logs records each request with its body and the API key, and the asset audit notes a telemetry change',
  },
  'PUT /sso/settings': { audited: 'setting' },
  'PUT /station-message-templates/:state': { audited: 'station_message_template' },
  'PUT /stations/:id/web-payments': {
    audited: 'station',
    service: 'api/src/services/web-payment.service.ts',
  },
  'PUT /stations/:id/evses/:evseId/unit': {
    audited: 'station',
    service: 'api/src/services/station-unit.service.ts',
  },
  'PUT /users/:id/permissions': { audited: 'user' },
  'PUT /users/me/chatbot-ai-config': { audited: 'user' },
  'PUT /users/me/dashboard-layout': { allow: 'personal dashboard layout, no shared state' },
  'PUT /users/me/notification-preferences': { audited: 'user' },
  'PUT /users/me/support-ai-config': { audited: 'user' },
  'DELETE /portal/driver/mfa': { audited: 'driver' },
  'DELETE /portal/driver/webauthn/:id': {
    audited: 'driver',
    service: 'api/src/services/mfa-factor.service.ts',
  },
  'DELETE /portal/favorites/:id': { allow: 'personal favorite' },
  'DELETE /portal/notifications/push-token': { allow: 'device push token' },
  'DELETE /portal/payment-methods/:pmId': { audited: 'driver', service: 'payments/src/methods.ts' },
  'DELETE /portal/reservations/:id': {
    audited: 'reservation',
    service: 'services/src/reservation.service.ts',
  },
  'DELETE /portal/station-watches/:id': { allow: 'personal watch' },
  'DELETE /portal/tokens/:id': { audited: 'token', service: 'api/src/services/token.service.ts' },
  'DELETE /portal/vehicles/:id': {
    audited: 'vehicle',
    service: 'api/src/services/vehicle.service.ts',
  },
  'PATCH /portal/driver/billing-address': {
    audited: 'driver',
    service: 'api/src/services/driver-billing.service.ts',
  },
  'PATCH /portal/driver/password': { audited: 'driver' },
  'PATCH /portal/driver/webauthn/:id': {
    audited: 'driver',
    service: 'api/src/services/mfa-factor.service.ts',
  },
  'PATCH /portal/driver/profile': { audited: 'driver' },
  'PUT /portal/driver/avatar': {
    audited: 'driver',
    service: 'api/src/services/driver-avatar.service.ts',
  },
  'POST /portal/driver/avatar/image': {
    audited: 'driver',
    service: 'api/src/services/driver-avatar.service.ts',
  },
  'DELETE /portal/driver/avatar': {
    audited: 'driver',
    service: 'api/src/services/driver-avatar.service.ts',
  },
  'POST /portal/driver/avatar/upload-url': { allow: 'issues an upload URL, nothing stored' },
  'PATCH /portal/payment-methods/:pmId/default': {
    audited: 'driver',
    service: 'payments/src/methods.ts',
  },
  'PATCH /portal/sessions/:id/vehicle': {
    audited: 'session',
    service: 'api/src/services/vehicle.service.ts',
  },
  'PATCH /portal/tokens/:id': { audited: 'token', service: 'api/src/services/token.service.ts' },
  'PATCH /portal/vehicles/:id': {
    audited: 'vehicle',
    service: 'api/src/services/vehicle.service.ts',
  },
  'POST /portal/auth/activate': {
    audited: 'driver',
    service: 'api/src/services/driver-portal-access.service.ts',
  },
  'POST /portal/auth/attest/challenge': { allow: 'device attestation challenge' },
  'POST /portal/auth/attest/register': { allow: 'device attestation key' },
  'POST /portal/auth/forgot-password': { allow: 'issues a reset token only' },
  'POST /portal/auth/login': { audited: 'driver' },
  'POST /portal/auth/logout': { allow: 'auth session' },
  'POST /portal/auth/mfa/resend': { allow: 'auth session' },
  'POST /portal/auth/mfa/verify': { audited: 'driver' },
  'POST /portal/auth/passkey/options': { allow: 'auth challenge, no account named yet' },
  'POST /portal/auth/passkey/verify': { audited: 'driver' },
  'POST /portal/auth/refresh': {
    audited: 'driver',
    service: 'api/src/services/session-renewal.service.ts',
  },
  'POST /portal/auth/register': { audited: 'driver' },
  'POST /portal/auth/resend-verification': { allow: 'issues a verification token only' },
  'POST /portal/auth/reset-password': { audited: 'driver' },
  'POST /portal/auth/verify-email': { audited: 'driver' },
  'POST /portal/auth/webauthn/options': {
    allow: 'auth challenge; portalVerifyWebauthnMfa is audited',
  },
  'POST /portal/auth/webauthn/verify': { audited: 'driver' },
  'POST /portal/chargers/:stationId/evse/:evseId/check-status': { allow: 'OCPP read' },
  'POST /portal/chargers/:stationId/evse/:evseId/start': { audited: 'station' },
  'POST /portal/chargers/roaming/start': {
    allow: 'not implemented: answers 501 and starts nothing',
  },
  'POST /portal/chargers/sessions/:sessionId/stop': { audited: 'station' },
  'POST /portal/driver/mfa/confirm': { audited: 'driver' },
  'POST /portal/driver/mfa/recovery-codes': {
    audited: 'driver',
    service: 'api/src/services/mfa-factor.service.ts',
  },
  'POST /portal/driver/mfa/factor-proof': {
    allow: 'challenge or code only; the factor it proves for is audited when added',
  },
  'POST /portal/driver/phone-verification': {
    allow: 'code only; the phone change it confirms is audited by PATCH /portal/driver/profile',
  },
  'POST /portal/driver/mfa/recovery-codes/webauthn-options': {
    allow: 'challenge only; the regenerate it proves is audited',
  },
  'POST /portal/driver/mfa/setup': { allow: 'unconfirmed secret' },
  'POST /portal/driver/webauthn/registration': { audited: 'driver' },
  'POST /portal/driver/webauthn/registration-options': {
    allow: 'challenge only; portalRegisterWebauthnCredential is audited',
  },
  'POST /portal/favorites': { allow: 'personal favorite' },
  'POST /portal/guest/check-status/:stationId/:evseId': { allow: 'OCPP read' },
  'POST /portal/guest/payment-details/:sessionToken': {
    audited: 'station',
    service: 'api/src/routes/portal/guest.ts',
  },
  'POST /portal/guest/qr/validate': { allow: 'read-only validation' },
  'POST /portal/guest/start-result/:stationId/:evseId': {
    allow: 'reads what became of a start; closes a key that never arrived',
  },
  'POST /portal/guest/start/:stationId/:evseId': {
    audited: 'station',
    service: 'api/src/routes/portal/guest.ts',
  },
  'POST /portal/auth/correct-email': { audited: 'driver' },
  'POST /portal/guest/receipt-email/:sessionToken': {
    allow: 'the guest corrects the own receipt address',
  },
  'POST /portal/guest/stop/:sessionToken': { audited: 'station' },
  'POST /portal/notifications/mark-read': { allow: 'personal read marker' },
  'POST /portal/notifications/push-token': { allow: 'device push token' },
  'POST /portal/payment-methods': { audited: 'driver', service: 'payments/src/methods.ts' },
  'POST /portal/payment-methods/ephemeral-key': { allow: 'provider key, nothing stored' },
  'POST /portal/payment-methods/setup-intent': { allow: 'provider setup intent, nothing stored' },
  'POST /portal/payment-methods/setup/details': { allow: 'provider redirect step' },
  'POST /portal/payment-methods/setup/submit': {
    audited: 'driver',
    service: 'payments/src/methods.ts',
  },
  'POST /portal/payout-onboarding/link': {
    allow: 'provider onboarding link; invite use is the site owner, invite creation is audited',
  },
  'POST /portal/payout-onboarding/status': {
    audited: 'site',
    service: 'payments/src/payout-account-records.ts',
  },
  'POST /portal/reservations': {
    audited: 'reservation',
    service: 'services/src/reservation.service.ts',
  },
  'POST /portal/sessions/:id/vehicle-claim': {
    audited: ['vehicle', 'session'],
    service: 'api/src/services/vehicle.service.ts',
  },
  'POST /portal/station-watches': { allow: 'personal watch' },
  'POST /portal/support-cases': {
    audited: 'support_case',
    service: 'services/src/support-case.service.ts',
  },
  'POST /portal/support-cases/:id/close': {
    audited: 'support_case',
    service: 'services/src/support-case.service.ts',
  },
  'POST /portal/support-cases/:id/ai-feedback': {
    audited: 'support_case',
    service: 'services/src/support-case.service.ts',
  },
  'POST /portal/support-cases/:id/messages': {
    audited: 'support_case',
    service: 'services/src/support-case.service.ts',
  },
  'POST /portal/support-cases/:id/messages/:messageId/attachments': {
    audited: 'support_case',
    service: 'services/src/support-case.service.ts',
  },
  'POST /portal/support-cases/:id/messages/:messageId/attachments/upload-url': {
    allow: 'presigned upload URL only',
  },
  'POST /portal/tokens': { audited: 'token', service: 'api/src/services/token.service.ts' },
  'POST /portal/vehicles': { audited: 'vehicle', service: 'api/src/services/vehicle.service.ts' },
  'PUT /portal/driver/notification-preferences': { audited: 'driver' },
};
