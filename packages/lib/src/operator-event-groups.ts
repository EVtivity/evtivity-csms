// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { SECURITY_NOTICE_EVENT_TYPES } from './notification-events.js';

// The events the CSMS lists under Notifications > System Events, by group. The API takes the same.

// System/operator-facing events: notifications sent to operators/admins
export const OPERATOR_ACCOUNT_EVENTS = [
  'operator.UserCreated',
  'operator.FleetManagerInvite',
  'operator.ForgotPassword',
  'operator.PasswordChanged',
] as const;

export const OPERATOR_SUPPORT_EVENTS = [
  'supportCase.NewCaseFromDriver',
  'supportCase.DriverReply',
  'supportCase.DriverClosed',
] as const;

// Session alerts: sent to operators who manage the session's site
export const OPERATOR_SESSION_EVENTS = ['session.EndRequestFailed'] as const;

// Payment terminal alerts: sent to operators who manage the terminal's site
export const OPERATOR_PAYMENT_TERMINAL_EVENTS = ['paymentTerminal.Offline'] as const;

// Payment alerts: sent to operators who manage the payments of every site
export const OPERATOR_PAYMENT_EVENTS = ['operator.PaymentsNeedAttention'] as const;

// Load management alerts: sent to operators who manage the site's load management
export const OPERATOR_LOAD_MANAGEMENT_EVENTS = ['loadManagement.StationHeldCharging'] as const;

// Local Controller alerts: sent to operators who manage the controller's or station's site
export const OPERATOR_LOCAL_CONTROLLER_EVENTS = [
  'certificate.RenewalFailed',
  'certificate.ChargerLost',
  'certificate.BatchStopped',
  'certificate.AuthorityExpiring',
  'localController.CertificateExpiring',
  'localController.Unregistered',
  'localController.Offline',
  'localController.Online',
  'localController.SetupCodeUsed',
] as const;

// Site host events: notifications sent to a site's contact
export const SITE_HOST_EVENTS = ['site.PayoutOnboarding'] as const;

// Fleet billing alerts: sent to a fleet's billing contacts, fleet managers and the operators who manage fleets
export const FLEET_BILLING_SYSTEM_EVENTS = [
  'fleet.CreditLimitWarning',
  'fleet.CreditLimitReached',
  'fleet.UsageLimitWarning',
  'fleet.UsageLimitReached',
  'fleet.LimitTooLittleLeft',
  'fleet.InvoiceRunFailed',
  'fleet.BillingTaxIdChanged',
] as const;

// Fleet manager notices: sent to a fleet's fleet users who may read its payments
export const FLEET_MANAGER_EVENTS = [
  'fleet.ManagerCreditLimitWarning',
  'fleet.ManagerCreditLimitReached',
  'fleet.ManagerInvoiceIssued',
] as const;

// Fleet invitations: the registration link to an invited address, and the notices to the inviter
export const FLEET_INVITATION_EVENTS = [
  'fleet.InvitationNewDriver',
  'fleet.InvitationAccepted',
  'fleet.InvitationDeclined',
  'fleet.InvitationExpired',
] as const;

// Depot departure alerts: sent to the operators who manage fleets at the depot
export const FLEET_DEPARTURE_EVENTS = [
  'fleet.DepartureAtRisk',
  'fleet.DepartureMissed',
  'fleet.DepotRequestsRefused',
] as const;

// Fleet invoices: emailed with the PDF to a fleet's billing contacts
export const FLEET_INVOICE_EVENTS = [
  'invoice.FleetInvoice',
  'invoice.FleetCreditNote',
  'invoice.FleetOverdue',
] as const;

// AI: the daily digest of AI insight actions, sent to opted-in operators who can confirm them
export const OPERATOR_AI_EVENTS = [
  'ai.ProposalDigest',
  'ai.ProviderQuotaExceeded',
  'ai.BudgetWarning',
  'ai.BudgetExhausted',
] as const;

// Account security notices: sent to operators and drivers when the account's security changes
export const SECURITY_NOTICE_EVENTS = SECURITY_NOTICE_EVENT_TYPES;

export const OPERATOR_EVENT_TYPES = [
  ...OPERATOR_ACCOUNT_EVENTS,
  ...OPERATOR_SUPPORT_EVENTS,
  ...OPERATOR_SESSION_EVENTS,
  ...OPERATOR_PAYMENT_TERMINAL_EVENTS,
  ...OPERATOR_PAYMENT_EVENTS,
  ...OPERATOR_LOAD_MANAGEMENT_EVENTS,
  ...OPERATOR_LOCAL_CONTROLLER_EVENTS,
  ...SITE_HOST_EVENTS,
  ...FLEET_BILLING_SYSTEM_EVENTS,
  ...FLEET_MANAGER_EVENTS,
  ...FLEET_INVITATION_EVENTS,
  ...FLEET_DEPARTURE_EVENTS,
  ...FLEET_INVOICE_EVENTS,
  ...OPERATOR_AI_EVENTS,
  ...SECURITY_NOTICE_EVENTS,
] as const;
