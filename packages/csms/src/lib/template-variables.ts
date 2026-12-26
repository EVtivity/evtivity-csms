// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  OCPP_NOTIFICATION_EVENT_TYPES,
  SECURITY_NOTICE_EVENT_TYPES,
  ocppNotificationEventsFor,
} from '@evtivity/lib/notification-events';

export interface TemplateVariable {
  name: string;
  description: string;
}

// OCPP events, from the shared list the OCPP server subscribes and the API lists.
// Common to OCPP 1.6, 2.0.1 and 2.1:
export const OCPP_COMMON_EVENTS = ocppNotificationEventsFor('common');

// OCPP 1.6 only:
export const OCPP_16_EVENTS = ocppNotificationEventsFor('1.6');

// OCPP 2.0.1 and 2.1:
export const OCPP_2X_EVENTS = ocppNotificationEventsFor('2.x');

// OCPP 2.1 only:
export const OCPP_21_EVENTS = ocppNotificationEventsFor('2.1');

// All OCPP event types
export const OCPP_EVENT_TYPES = OCPP_NOTIFICATION_EVENT_TYPES;

// Driver-facing events: notifications sent to drivers
export const DRIVER_SESSION_EVENTS = [
  'session.Started',
  'session.AutochargeStarted',
  'session.Updated',
  'session.Completed',
  'session.Faulted',
  'session.PaymentReceived',
  'session.IdlingStarted',
  'session.Receipt',
  'session.GuestStarted',
] as const;

export const DRIVER_MAINTENANCE_EVENTS = ['maintenance.SessionStopped'] as const;

export const DRIVER_ACCOUNT_EVENTS = [
  'driver.Welcome',
  'driver.ForgotPassword',
  'driver.PasswordChanged',
  'driver.AccountVerification',
  'driver.MfaDisabled',
  'driver.PortalInvite',
  'driver.RegistrationAttempt',
  'driver.AccountDeleted',
] as const;

/** Driver events sent by email only. Their links act on the email address (verification, password reset), so they never go to an unverified phone. */
export const EMAIL_ONLY_DRIVER_EVENTS: readonly string[] = [
  'driver.AccountVerification',
  'driver.ForgotPassword',
  'driver.RegistrationAttempt',
  'driver.AccountDeleted',
  'session.GuestStarted',
];

export const DRIVER_PAYMENT_EVENTS = [
  'payment.Complete',
  'payment.Refunded',
  'payment.FeeRefunded',
  'payment.PreAuthFailed',
  'payment.CaptureFailed',
  'payment.MissingPaymentMethod',
  'payment.AccountCreditLimit',
] as const;

export const DRIVER_RESERVATION_EVENTS = [
  'reservation.Created',
  'reservation.Cancelled',
  'reservation.CancelledForMaintenance',
  'reservation.Expiring',
  'reservation.Expired',
  'reservation.StationFaulted',
  'reservation.TakenByOther',
] as const;

export const DRIVER_SUPPORT_EVENTS = [
  'supportCase.Created',
  'supportCase.OperatorReply',
  'supportCase.Resolved',
  'supportCase.AiAnswered',
] as const;

export const DRIVER_TOKEN_EVENTS = [
  'token.Added',
  'token.Removed',
  'token.Deactivated',
  'token.Reactivated',
  'token.FleetCardAssigned',
  'token.FleetCardTakenBack',
  'token.MonthlyLimitReached',
] as const;

export const DRIVER_MFA_EVENTS = ['mfa.VerificationCode'] as const;

export const DRIVER_INVOICE_EVENTS = [
  'invoice.Sent',
  'invoice.CreditNote',
  'invoice.MemberInvoice',
  'invoice.MemberCreditNote',
  'invoice.MemberOverdue',
] as const;

export const DRIVER_WATCH_EVENTS = ['watch.StationAvailable'] as const;

export const DRIVER_PREPAID_EVENTS = ['prepaid.LowCredit', 'prepaid.CreditExhausted'] as const;

export const DRIVER_FLEET_EVENTS = [
  'fleet.AccountBillingChanged',
  'fleet.InvitationExistingDriver',
] as const;

// All driver-facing event types (for backward compat)
export const DRIVER_EVENT_TYPES = [
  ...DRIVER_SESSION_EVENTS,
  ...DRIVER_ACCOUNT_EVENTS,
  ...DRIVER_PAYMENT_EVENTS,
  ...DRIVER_RESERVATION_EVENTS,
  ...DRIVER_SUPPORT_EVENTS,
  ...DRIVER_TOKEN_EVENTS,
  ...DRIVER_MFA_EVENTS,
  ...DRIVER_MAINTENANCE_EVENTS,
  ...DRIVER_INVOICE_EVENTS,
  ...DRIVER_WATCH_EVENTS,
  ...DRIVER_PREPAID_EVENTS,
  ...DRIVER_FLEET_EVENTS,
] as const;

// Keep old names for imports that haven't been updated
export const SYSTEM_EVENT_TYPES = DRIVER_ACCOUNT_EVENTS;
export const MFA_EVENT_TYPES = DRIVER_MFA_EVENTS;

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
  'localController.CertificateExpiring',
  'localController.Unregistered',
  'localController.Offline',
  'localController.Online',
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

export const COMMON_VARIABLES: TemplateVariable[] = [
  { name: 'companyName', description: 'Company name' },
  { name: 'companyCurrency', description: 'Platform currency code (e.g. USD)' },
  { name: 'companyContactEmail', description: 'Contact email' },
  { name: 'companySupportEmail', description: 'Support email' },
  { name: 'companySupportPhone', description: 'Support phone' },
  { name: 'companyStreet', description: 'Street address' },
  { name: 'companyCity', description: 'City' },
  { name: 'companyState', description: 'State or province' },
  { name: 'companyZip', description: 'ZIP or postal code' },
  { name: 'companyCountry', description: 'Country' },
];

export const TEMPLATE_VARIABLES: Record<string, TemplateVariable[]> = {
  'station.Connected': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'station.Disconnected': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.Authorize': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.BatterySwap': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.BootNotification': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
    { name: 'firmwareVersion', description: 'Firmware version' },
    { name: 'model', description: 'Station model' },
    { name: 'serialNumber', description: 'Serial number' },
  ],
  'ocpp.ClearedChargingLimit': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.DataTransfer': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.FirmwareStatusNotification': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
    { name: 'status', description: 'Firmware update status' },
  ],
  'ocpp.DiagnosticsStatus': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
    { name: 'status', description: 'Diagnostics upload status' },
  ],
  'ocpp.Get15118EVCertificate': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.GetCertificateChainStatus': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.GetCertificateStatus': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.Heartbeat': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.LogStatusNotification': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.MeterValues': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
    { name: 'evseId', description: 'EVSE ID' },
  ],
  'ocpp.MessageLog': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.NotifyAllowedEnergyTransfer': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.NotifyChargingLimit': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.NotifyCustomerInformation': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.NotifyDERAlarm': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.NotifyDERStartStop': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.NotifyDisplayMessages': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.NotifyEVChargingNeeds': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.NotifyEVChargingSchedule': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.NotifyEvent': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.NotifyMonitoringReport': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.NotifyPeriodicEventStream': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.NotifyPriorityCharging': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.NotifyReport': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.NotifySettlement': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.PublishFirmwareStatusNotification': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
    { name: 'status', description: 'Firmware update status' },
  ],
  'ocpp.PullDynamicScheduleUpdate': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.ReportChargingProfiles': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.ReportDERControl': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.ReservationStatusUpdate': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.SecurityEventNotification': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
    { name: 'type', description: 'Security event type' },
  ],
  'ocpp.SignCertificate': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'ocpp.StatusNotification': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
    { name: 'connectorStatus', description: 'Connector status' },
    { name: 'evseId', description: 'EVSE ID' },
    { name: 'connectorId', description: 'Connector ID' },
    { name: 'isFaulted', description: 'Whether the connector is faulted' },
  ],
  'ocpp.TransactionEvent': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
    { name: 'transactionId', description: 'Transaction ID' },
    { name: 'evseId', description: 'EVSE ID' },
  ],
  'ocpp.VatNumberValidation': [
    { name: 'stationId', description: 'Station identifier' },
    { name: 'occurredAt', description: 'Timestamp' },
  ],
  'session.Started': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'siteName', description: 'Site name' },
    { name: 'stationId', description: 'Station identifier' },
    { name: 'transactionId', description: 'Transaction ID' },
    { name: 'startedAt', description: 'Start timestamp' },
  ],
  'session.AutochargeStarted': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'siteName', description: 'Site name' },
    { name: 'stationId', description: 'Station identifier' },
    { name: 'transactionId', description: 'Transaction ID' },
    { name: 'startedAt', description: 'Start timestamp' },
    { name: 'vehicleName', description: 'Vehicle that started the session (year, make, model)' },
    {
      name: 'vehiclesUrl',
      description: 'Portal page where the driver turns Autocharge off (empty without a portal URL)',
    },
  ],
  'session.Updated': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'siteName', description: 'Site name' },
    { name: 'stationId', description: 'Station identifier' },
    { name: 'transactionId', description: 'Transaction ID' },
    {
      name: 'energyFormatted',
      description: 'Energy in kWh in the recipient language (e.g. 12.50 kWh)',
    },
    { name: 'energyDeliveredWh', description: 'Energy in Wh' },
    { name: 'currentCostCents', description: 'Current cost in cents' },
    { name: 'costFormatted', description: 'Cost with currency, including tax' },
    {
      name: 'costIncludesTax',
      description: 'Whether the cost contains tax (the tax stored with the cost); use with #if',
    },
    { name: 'currency', description: 'Currency code' },
    { name: 'durationMinutes', description: 'Duration in minutes' },
  ],
  'session.Completed': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'siteName', description: 'Site name' },
    { name: 'stationId', description: 'Station identifier' },
    { name: 'transactionId', description: 'Transaction ID' },
    {
      name: 'energyFormatted',
      description: 'Energy in kWh in the recipient language (e.g. 12.50 kWh)',
    },
    { name: 'energyDeliveredWh', description: 'Energy in Wh' },
    { name: 'finalCostCents', description: 'Final cost in cents' },
    { name: 'costFormatted', description: 'Cost with currency, including tax' },
    {
      name: 'costIncludesTax',
      description: 'Whether the cost contains tax (the tax stored with the cost); use with #if',
    },
    {
      name: 'taxFormatted',
      description: 'Tax contained in the cost, with currency; empty without tax',
    },
    { name: 'taxCents', description: 'Tax contained in the cost in cents' },
    { name: 'netFormatted', description: 'Cost without tax, with currency; empty without tax' },
    {
      name: 'taxRatePercent',
      description: 'Tax rate in percent when all tax was charged at one rate; empty otherwise',
    },
    {
      name: 'taxLinesFormatted',
      description:
        'Tax per rate (7%: 0.11; 19%: 0.29) when tax was charged at several rates; empty otherwise',
    },
    { name: 'energyCostFormatted', description: 'Energy cost incl. tax; empty when not billed' },
    { name: 'timeCostFormatted', description: 'Time cost incl. tax; empty when not billed' },
    { name: 'sessionFeeFormatted', description: 'Session fee incl. tax; empty when not billed' },
    { name: 'idleCostFormatted', description: 'Idle fee charged incl. tax; empty when not billed' },
    {
      name: 'reservationFeeFormatted',
      description: 'Reservation holding fee incl. tax; empty when not billed',
    },
    {
      name: 'partiallyPaid',
      description:
        'The payment collected less than the cost (the top-up above the hold was declined); use with #if',
    },
    { name: 'chargedFormatted', description: 'Amount charged when partially paid, with currency' },
    { name: 'chargedCents', description: 'Amount charged in cents' },
    {
      name: 'unpaidFormatted',
      description: 'Amount still open when partially paid, with currency',
    },
    { name: 'unpaidCents', description: 'Amount still open in cents; 0 when fully paid' },
    { name: 'currency', description: 'Currency code' },
    { name: 'durationMinutes', description: 'Duration in minutes' },
    { name: 'startedAt', description: 'Start timestamp' },
    { name: 'endedAt', description: 'End timestamp' },
    {
      name: 'notCharged',
      description:
        'Nothing was charged: the cost is below the payment provider minimum and the hold was released; use with #if',
    },
    {
      name: 'billingMode',
      description:
        'How the session is paid: account (billed to a fleet), card, or empty (prepaid, roaming, free vend)',
    },
    {
      name: 'billedTo',
      description:
        'Fleet the session is billed to, no card charged (charge on account); empty otherwise, use with #if',
    },
    {
      name: 'billedToMember',
      description:
        'The account session is invoiced to the driver each month, not to the fleet; use with #if',
    },
  ],
  'session.Faulted': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'stationId', description: 'Station identifier' },
    { name: 'reason', description: 'Failure reason' },
  ],
  'session.PaymentReceived': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'siteName', description: 'Site name' },
    { name: 'stationId', description: 'Station identifier' },
    { name: 'transactionId', description: 'Transaction ID' },
    {
      name: 'amountFormatted',
      description: 'Amount with currency, in the driver language (e.g. $12.50)',
    },
    { name: 'amountCents', description: 'Payment amount in cents' },
    { name: 'currency', description: 'Currency code' },
  ],
  'session.IdlingStarted': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'siteName', description: 'Site name' },
    { name: 'stationId', description: 'Station identifier' },
    { name: 'transactionId', description: 'Transaction ID' },
    { name: 'idleStartedAt', description: 'When idling started' },
    { name: 'gracePeriodMinutes', description: 'Grace period in minutes' },
    { name: 'idleFeePricePerMinute', description: 'Idle fee rate per minute, excluding tax' },
    {
      name: 'idleFeeFormatted',
      description:
        'Idle fee per minute with currency, including or excluding tax as the driver chose; empty without an idle fee',
    },
    { name: 'idleFeeIncludesTax', description: 'Whether idleFeeFormatted includes tax' },
    { name: 'taxRatePercent', description: 'Tariff tax rate in percent; empty without tax' },
    { name: 'currency', description: 'Currency code' },
  ],
  'driver.Welcome': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
  ],
  'driver.ForgotPassword': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'resetUrl', description: 'Password reset URL' },
  ],
  'driver.PortalInvite': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'activateUrl', description: 'Link to set the portal password' },
    { name: 'expiresInDays', description: 'Days until the link expires' },
  ],
  'session.GuestStarted': [
    { name: 'siteName', description: 'Site name' },
    { name: 'stationId', description: 'Station ID' },
    { name: 'evseId', description: 'Port number at the station' },
    { name: 'sessionUrl', description: "Link to the guest's session page" },
  ],
  'driver.AccountDeleted': [{ name: 'firstName', description: 'Driver first name' }],
  'driver.RegistrationAttempt': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'signInUrl', description: 'Driver portal sign-in URL' },
    { name: 'resetUrl', description: 'Driver portal password reset URL' },
  ],
  'driver.PasswordChanged': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
  ],
  'driver.MfaDisabled': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
  ],
  'driver.AccountVerification': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'verifyUrl', description: 'Email verification URL' },
  ],
  'payment.Complete': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    {
      name: 'amountFormatted',
      description: 'Amount with currency, in the driver language (e.g. $12.50)',
    },
    { name: 'amountCents', description: 'Payment amount in cents' },
    { name: 'currency', description: 'Currency code' },
    { name: 'transactionId', description: 'Transaction ID' },
  ],
  'payment.Refunded': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    {
      name: 'amountFormatted',
      description: 'Refund amount with currency, in the driver language (e.g. $12.50)',
    },
    { name: 'amountCents', description: 'Refund amount in cents' },
    { name: 'currency', description: 'Currency code' },
    { name: 'transactionId', description: 'Session ID' },
  ],
  'payment.FeeRefunded': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    {
      name: 'amountFormatted',
      description: 'Refund amount with currency, in the driver language (e.g. $5.95)',
    },
    { name: 'amountCents', description: 'Refund amount in cents' },
    { name: 'currency', description: 'Currency code' },
    { name: 'feeType', description: 'Refunded fee: cancellation or no_show' },
    { name: 'isNoShowFee', description: 'True for a no-show fee, false for a cancellation fee' },
    {
      name: 'reservationId',
      description: 'Reservation ID (empty when the reservation was deleted)',
    },
    { name: 'refundedAt', description: 'Refund date and time' },
  ],
  'payment.PreAuthFailed': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'stationId', description: 'Station OCPP identifier' },
    { name: 'transactionId', description: 'Transaction ID' },
    { name: 'reason', description: 'Failure reason' },
  ],
  'payment.CaptureFailed': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'stationId', description: 'Station OCPP identifier' },
    { name: 'transactionId', description: 'Transaction ID' },
    {
      name: 'amountFormatted',
      description: 'Amount with currency, in the driver language (e.g. $12.50)',
    },
    { name: 'reason', description: 'Failure reason' },
  ],
  'payment.MissingPaymentMethod': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'stationId', description: 'Station OCPP identifier' },
    { name: 'transactionId', description: 'Transaction ID' },
  ],
  'payment.AccountCreditLimit': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'fleetName', description: 'Fleet the session is billed to' },
    { name: 'siteName', description: 'Site name (empty when the station has no site)' },
    { name: 'stationId', description: 'Station OCPP identifier' },
    { name: 'transactionId', description: 'Transaction ID' },
  ],
  'reservation.Created': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'reservationId', description: 'Reservation ID shown on the station (OCPP id)' },
    { name: 'stationId', description: 'Station OCPP identifier' },
    { name: 'expiresAt', description: 'Expiration timestamp' },
  ],
  'reservation.Cancelled': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'reservationId', description: 'Reservation ID shown on the station (OCPP id)' },
    { name: 'stationId', description: 'Station OCPP identifier' },
    { name: 'expiresAt', description: 'Expiration timestamp' },
    {
      name: 'cancellationFeeFormatted',
      description:
        'Cancellation fee charged, tax included, with currency in the driver language (e.g. $5.95); empty without a fee',
    },
    {
      name: 'cancellationFeeCents',
      description: 'Cancellation fee charged in cents, tax included',
    },
    { name: 'currency', description: 'Currency code' },
    {
      name: 'portInUse',
      description:
        'True when a car was plugged in at the reserved port when the reservation started (no fee)',
    },
    {
      name: 'stationUnavailable',
      description: 'True when the station went offline or faulted during the hold (no fee)',
    },
    {
      name: 'stationNoResponse',
      description: 'True when the station did not confirm the reservation (no fee)',
    },
    {
      name: 'notAvailable',
      description: 'True when the charger was not available for another reason (no fee)',
    },
  ],
  'reservation.CancelledForMaintenance': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'maintenanceEventId', description: 'Maintenance event ID' },
    { name: 'plannedStartAt', description: 'Planned maintenance start' },
    { name: 'plannedEndAt', description: 'Planned maintenance end' },
    { name: 'reason', description: 'Operator-supplied reason' },
  ],
  'maintenance.SessionStopped': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'maintenanceEventId', description: 'Maintenance event ID' },
    { name: 'sessionId', description: 'Charging session ID that was stopped' },
    { name: 'plannedEndAt', description: 'When maintenance is expected to end' },
    { name: 'reason', description: 'Operator-supplied reason' },
  ],
  'reservation.Expiring': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'reservationId', description: 'Reservation ID shown on the station (OCPP id)' },
    { name: 'stationId', description: 'Station OCPP identifier' },
    { name: 'expiresAt', description: 'Expiration timestamp' },
  ],
  'reservation.Expired': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'reservationId', description: 'Reservation ID shown on the station (OCPP id)' },
    { name: 'stationId', description: 'Station OCPP identifier' },
    { name: 'expiresAt', description: 'Expiration timestamp' },
    {
      name: 'noShowFeeFormatted',
      description:
        'Reservation fee charged, tax included, with currency in the driver language (e.g. $5.95); empty without a fee',
    },
    { name: 'noShowFeeCents', description: 'Reservation fee charged in cents' },
    { name: 'currency', description: 'Currency code (e.g. USD)' },
  ],
  'reservation.StationFaulted': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'reservationId', description: 'Reservation ID shown on the station (OCPP id)' },
    { name: 'stationId', description: 'Station OCPP identifier' },
    { name: 'expiresAt', description: 'Expiration timestamp' },
  ],
  'reservation.TakenByOther': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'reservationId', description: 'Reservation ID shown on the station (OCPP id)' },
    { name: 'stationId', description: 'Station OCPP identifier' },
    { name: 'expiresAt', description: 'Expiration timestamp' },
  ],
  'session.Receipt': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'siteName', description: 'Site name' },
    { name: 'transactionId', description: 'Transaction ID' },
    {
      name: 'energyFormatted',
      description: 'Energy in kWh in the recipient language (e.g. 12.50 kWh)',
    },
    { name: 'energyDeliveredWh', description: 'Energy in Wh' },
    { name: 'finalCostCents', description: 'Final cost in cents' },
    { name: 'costFormatted', description: 'Cost with currency, including tax' },
    {
      name: 'costIncludesTax',
      description: 'Whether the cost contains tax (the tax stored with the cost); use with #if',
    },
    {
      name: 'taxFormatted',
      description: 'Tax contained in the cost, with currency; empty without tax',
    },
    { name: 'taxCents', description: 'Tax contained in the cost in cents' },
    { name: 'netFormatted', description: 'Cost without tax, with currency; empty without tax' },
    {
      name: 'taxRatePercent',
      description: 'Tax rate in percent when all tax was charged at one rate; empty otherwise',
    },
    {
      name: 'taxLinesFormatted',
      description:
        'Tax per rate (7%: 0.11; 19%: 0.29) when tax was charged at several rates; empty otherwise',
    },
    { name: 'energyCostFormatted', description: 'Energy cost incl. tax; empty when not billed' },
    { name: 'timeCostFormatted', description: 'Time cost incl. tax; empty when not billed' },
    { name: 'sessionFeeFormatted', description: 'Session fee incl. tax; empty when not billed' },
    { name: 'idleCostFormatted', description: 'Idle fee charged incl. tax; empty when not billed' },
    {
      name: 'reservationFeeFormatted',
      description: 'Reservation holding fee incl. tax; empty when not billed',
    },
    {
      name: 'partiallyPaid',
      description:
        'The payment collected less than the cost (the top-up above the hold was declined); use with #if',
    },
    { name: 'chargedFormatted', description: 'Amount charged when partially paid, with currency' },
    { name: 'chargedCents', description: 'Amount charged in cents' },
    {
      name: 'unpaidFormatted',
      description: 'Amount still open when partially paid, with currency',
    },
    { name: 'unpaidCents', description: 'Amount still open in cents; 0 when fully paid' },
    { name: 'currency', description: 'Currency code' },
    { name: 'durationMinutes', description: 'Duration in minutes' },
    { name: 'startedAt', description: 'Start timestamp' },
    { name: 'endedAt', description: 'End timestamp' },
    {
      name: 'notCharged',
      description:
        'Nothing was charged: the cost is below the payment provider minimum and the hold was released; use with #if',
    },
    {
      name: 'billingMode',
      description:
        'How the session is paid: account (billed to a fleet), card, or empty (prepaid, roaming, free vend)',
    },
    {
      name: 'billedTo',
      description:
        'Fleet the session is billed to, no card charged (charge on account); empty otherwise, use with #if',
    },
    {
      name: 'billedToMember',
      description:
        'The account session is invoiced to the driver each month, not to the fleet; use with #if',
    },
  ],
  'invoice.Sent': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'invoiceNumber', description: 'Invoice number' },
    { name: 'status', description: 'Invoice status, in English (issued or paid)' },
    { name: 'isPaid', description: 'The invoice is paid; use with #if' },
    { name: 'issuedAt', description: 'Issued timestamp' },
    { name: 'dueAt', description: 'Due timestamp' },
    {
      name: 'total',
      description: 'Invoice total with currency, in the driver language (e.g. $12.50)',
    },
    { name: 'totalCents', description: 'Invoice total in cents' },
    { name: 'currency', description: 'Currency code' },
    { name: 'companyName', description: 'Company name' },
  ],
  'invoice.CreditNote': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    {
      name: 'creditNoteNumber',
      description: 'Credit note number, in the credit note pattern of its invoice template',
    },
    { name: 'invoiceNumber', description: 'Number of the invoice the credit note cancels' },
    { name: 'creditReason', description: 'Reason the operator gave for the credit note' },
    { name: 'issuedAt', description: 'Issued timestamp of the credit note' },
    {
      name: 'total',
      description: 'Amount credited with currency, in the driver language (e.g. $12.50)',
    },
    { name: 'totalCents', description: 'Amount credited in cents' },
    { name: 'currency', description: 'Currency code' },
    {
      name: 'wasPaid',
      description:
        'The cancelled invoice was already paid; the refund is made separately. Use with #if',
    },
    { name: 'companyName', description: 'Company name' },
  ],
  'invoice.MemberInvoice': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'fleetName', description: 'Fleet the sessions are charged on account of' },
    {
      name: 'invoiceNumber',
      description: 'Invoice number, in the invoice pattern of its invoice template',
    },
    {
      name: 'periodLabel',
      description: 'Billed month in the invoice language (e.g. September 2026)',
    },
    { name: 'sessionCount', description: 'Number of charging sessions on the invoice' },
    { name: 'issuedAt', description: 'Issued timestamp' },
    { name: 'dueAt', description: 'Due timestamp' },
    {
      name: 'total',
      description: 'Invoice total with currency, in the driver language (e.g. $12.50)',
    },
    { name: 'totalCents', description: 'Invoice total in cents' },
    { name: 'currency', description: 'Currency code' },
    { name: 'companyName', description: 'Company name' },
  ],
  'invoice.MemberCreditNote': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'fleetName', description: 'Fleet the sessions are charged on account of' },
    {
      name: 'creditNoteNumber',
      description: 'Credit note number, in the credit note pattern of its invoice template',
    },
    { name: 'invoiceNumber', description: 'Number of the invoice the credit note cancels' },
    {
      name: 'periodLabel',
      description: 'Billed month in the invoice language (e.g. September 2026)',
    },
    { name: 'creditReason', description: 'Reason the operator gave for the credit note' },
    { name: 'issuedAt', description: 'Issued timestamp of the credit note' },
    {
      name: 'total',
      description: 'Amount credited with currency, in the driver language (e.g. $12.50)',
    },
    { name: 'totalCents', description: 'Amount credited in cents' },
    { name: 'currency', description: 'Currency code' },
    {
      name: 'wasPaid',
      description:
        'The cancelled invoice was already paid; the refund is made separately. Use with #if',
    },
    { name: 'companyName', description: 'Company name' },
  ],
  'invoice.MemberOverdue': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'fleetName', description: 'Fleet the sessions are charged on account of' },
    {
      name: 'invoiceNumber',
      description: 'Number of the overdue invoice, in the invoice pattern of its invoice template',
    },
    {
      name: 'periodLabel',
      description: 'Billed month in the invoice language (e.g. September 2026)',
    },
    { name: 'sessionCount', description: 'Number of charging sessions on the invoice' },
    { name: 'issuedAt', description: 'Issued timestamp' },
    { name: 'dueAt', description: 'Due timestamp (passed)' },
    {
      name: 'total',
      description: 'Invoice total with currency, in the driver language (e.g. $12.50)',
    },
    { name: 'totalCents', description: 'Invoice total in cents' },
    {
      name: 'outstanding',
      description: 'Amount still owed with currency: the total less what is already paid',
    },
    { name: 'outstandingCents', description: 'Amount still owed in cents' },
    { name: 'amountPaid', description: 'Amount already paid with currency' },
    { name: 'amountPaidCents', description: 'Amount already paid in cents' },
    {
      name: 'partiallyPaid',
      description: 'Part of the invoice is paid and part is still owed. Use with #if',
    },
    { name: 'currency', description: 'Currency code' },
    { name: 'companyName', description: 'Company name' },
  ],
  'watch.StationAvailable': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    {
      name: 'stationName',
      description: 'Station name or OCPP identifier, with the unit name for a watched unit',
    },
    { name: 'unitName', description: 'Watched unit name, empty for a whole station' },
    { name: 'siteName', description: 'Site name' },
    { name: 'stationId', description: 'Station OCPP identifier' },
  ],
  'supportCase.Created': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'caseNumber', description: 'Support case number' },
    { name: 'subject', description: 'Case subject' },
    { name: 'category', description: 'Case category' },
  ],
  'supportCase.OperatorReply': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'caseNumber', description: 'Support case number' },
    { name: 'subject', description: 'Case subject' },
    { name: 'category', description: 'Case category' },
  ],
  'supportCase.Resolved': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'caseNumber', description: 'Support case number' },
    { name: 'subject', description: 'Case subject' },
    { name: 'category', description: 'Case category' },
  ],
  'supportCase.AiAnswered': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'caseNumber', description: 'Support case number' },
    { name: 'subject', description: 'Case subject' },
    { name: 'category', description: 'Case category' },
  ],
  'mfa.VerificationCode': [
    { name: 'code', description: 'Six-digit verification code' },
    { name: 'firstName', description: 'Recipient first name' },
    { name: 'email', description: 'Recipient email address' },
  ],
  'prepaid.LowCredit': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'idToken', description: 'Prepaid card identifier (e.g. RFID UID)' },
    {
      name: 'balanceFormatted',
      description: 'Balance after the debit, with currency, in the driver language (e.g. $3.50)',
    },
    { name: 'balanceCents', description: 'Balance after the debit in cents' },
    {
      name: 'thresholdFormatted',
      description: 'Low credit threshold with currency, in the driver language (e.g. $5.00)',
    },
    { name: 'currency', description: 'Currency code' },
  ],
  'fleet.AccountBillingChanged': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'fleetName', description: 'Fleet whose account billing or membership changed' },
    {
      name: 'billedTo',
      description:
        'Fleet the driver sessions are now billed to; empty when they pay by card, use with #if',
    },
    {
      name: 'accountBilling',
      description: 'Whether the driver sessions are now billed to a fleet; use with #if',
    },
    {
      name: 'invoicedTo',
      description:
        'Who now gets the monthly invoice for the driver sessions: fleet, member (the driver), or empty for card',
    },
    {
      name: 'invoicedToMember',
      description: 'The driver now gets the monthly invoice for their sessions; use with #if',
    },
  ],
  'prepaid.CreditExhausted': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'idToken', description: 'Prepaid card identifier (e.g. RFID UID)' },
    { name: 'siteName', description: 'Site name (empty when the station has no site)' },
    { name: 'stationId', description: 'Station identifier' },
    { name: 'transactionId', description: 'Transaction ID' },
    {
      name: 'creditFormatted',
      description:
        'Prepaid credit the session used up, with currency, in the driver language (e.g. $25.00)',
    },
    { name: 'currency', description: 'Currency code' },
  ],
  'token.Added': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'idToken', description: 'Token identifier (e.g. RFID UID)' },
    { name: 'tokenType', description: 'OCPP token type (e.g. ISO14443)' },
    { name: 'addedBy', description: 'Who added the token (driver, operator, system)' },
  ],
  'token.Removed': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'idToken', description: 'Token identifier (e.g. RFID UID)' },
    { name: 'tokenType', description: 'OCPP token type (e.g. ISO14443)' },
    { name: 'removedBy', description: 'Who removed the token (driver, operator, system)' },
  ],
  'token.Deactivated': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'idToken', description: 'Token identifier (e.g. RFID UID)' },
    { name: 'tokenType', description: 'OCPP token type (e.g. ISO14443)' },
    { name: 'reason', description: 'Optional reason supplied by the operator' },
  ],
  'token.Reactivated': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'idToken', description: 'Token identifier (e.g. RFID UID)' },
    { name: 'tokenType', description: 'OCPP token type (e.g. ISO14443)' },
    { name: 'reactivatedBy', description: 'Who reactivated (driver, operator, system)' },
  ],
  'token.FleetCardAssigned': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'idToken', description: 'Token identifier (e.g. RFID UID)' },
    { name: 'tokenType', description: 'OCPP token type (e.g. ISO14443)' },
    { name: 'label', description: 'RFID card label the fleet gave it (empty when none)' },
    { name: 'fleetName', description: 'Fleet that owns the RFID card' },
  ],
  'token.FleetCardTakenBack': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'idToken', description: 'Token identifier (e.g. RFID UID)' },
    { name: 'tokenType', description: 'OCPP token type (e.g. ISO14443)' },
    { name: 'label', description: 'RFID card label the fleet gave it (empty when none)' },
    { name: 'fleetName', description: 'Fleet that owns the RFID card' },
  ],
  'token.MonthlyLimitReached': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'email', description: 'Driver email address' },
    { name: 'idToken', description: 'Token identifier (e.g. RFID UID)' },
    { name: 'tokenType', description: 'OCPP token type (e.g. ISO14443)' },
    { name: 'label', description: 'RFID card label the fleet gave it (empty when none)' },
    { name: 'fleetName', description: 'Fleet that owns the RFID card' },
    { name: 'limitFormatted', description: 'Monthly spending limit of the RFID card' },
    { name: 'stationId', description: 'Station where the RFID card was refused or stopped' },
  ],
  'session.EndRequestFailed': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'email', description: 'Operator email address' },
    { name: 'sessionId', description: 'Session ID (search for it on the Sessions page)' },
    { name: 'stationId', description: 'Station identifier' },
    { name: 'siteName', description: 'Site name (empty when the station has no site)' },
    { name: 'transactionId', description: 'Transaction ID' },
    {
      name: 'endRequestReason',
      description:
        'Why the CSMS ended the session (Superseded, GhostRecovered, OperatorEnded, PowerLoss)',
    },
    { name: 'attempts', description: 'Number of failed end attempts' },
    { name: 'startedAt', description: 'Session start time' },
    { name: 'endedAt', description: 'Time the session was faulted' },
  ],
  'loadManagement.StationHeldCharging': [
    {
      name: 'breachNode',
      description: 'The node stations load management cannot bound put over its limit',
    },
    {
      name: 'breachForeignProfile',
      description:
        'Set when the station holds a charging profile set outside load management (found in a station report or a Charging Limit Check run)',
    },
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'email', description: 'Operator email address' },
    { name: 'stationId', description: 'OCPP ID of the charging station' },
    { name: 'siteName', description: 'Site name (empty when unknown)' },
  ],
  'localController.CertificateExpiring': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'email', description: 'Operator email address' },
    { name: 'stationId', description: 'OCPP ID of the local controller' },
    { name: 'siteName', description: 'Site name (empty when unknown)' },
    { name: 'dnsName', description: 'DNS name of the local controller certificate' },
    { name: 'daysLeft', description: 'Alert step reached: 30, 14 or 7 days left' },
    { name: 'expiresAt', description: 'When the certificate expires' },
  ],
  'localController.Offline': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'email', description: 'Operator email address' },
    { name: 'stationId', description: 'OCPP ID of the local controller' },
    { name: 'siteName', description: 'Site name (empty when unknown)' },
    { name: 'dnsName', description: 'Registered DNS name of the local controller' },
    { name: 'memberCount', description: 'Number of its member stations' },
    { name: 'offlineSince', description: 'When its own connection dropped' },
  ],
  'localController.Online': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'email', description: 'Operator email address' },
    { name: 'stationId', description: 'OCPP ID of the local controller' },
    { name: 'siteName', description: 'Site name (empty when unknown)' },
    { name: 'dnsName', description: 'Registered DNS name of the local controller' },
    { name: 'memberCount', description: 'Number of its member stations' },
    { name: 'offlineSince', description: 'When its own connection dropped' },
    { name: 'onlineSince', description: 'When its own connection came back' },
  ],
  'localController.Unregistered': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'email', description: 'Operator email address' },
    {
      name: 'stationId',
      description: 'OCPP ID of the station that reported itself as a local controller',
    },
    { name: 'siteName', description: 'Site name (empty when unknown)' },
  ],
  'operator.PaymentsNeedAttention': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'totalCount', description: 'Number of everything the message is about' },
    {
      name: 'unknownCount',
      description: 'Number of payments whose outcome the payment provider has not given for a day',
    },
    {
      name: 'unknownPayments',
      description:
        'Those payments: "payment ID (session or reservation ID, amount) web address of its page", separated by "; " (empty when none)',
    },
    {
      name: 'leftCount',
      description: 'Number of open holds of ended sessions that only an operator settles',
    },
    { name: 'leftPayments', description: 'Those payments, in the same form (empty when none)' },
    { name: 'failedCount', description: 'Number of payments the payment provider refused' },
    { name: 'failedPayments', description: 'Those payments, in the same form (empty when none)' },
    {
      name: 'foundCount',
      description: 'Number of payments found at the payment provider and recorded now',
    },
    { name: 'foundPayments', description: 'Those payments, in the same form (empty when none)' },
    {
      name: 'invoicedCount',
      description: 'Number of paid sessions that an open invoice bills too',
    },
    { name: 'invoicedPayments', description: 'Those payments, in the same form (empty when none)' },
    {
      name: 'returnedCount',
      description: 'Number of refunds that failed after they were done',
    },
    { name: 'returnedRefunds', description: 'Those refunds, in the same form (empty when none)' },
    {
      name: 'differenceCount',
      description: 'Number of differences the daily payment reconciliation found (0 when none)',
    },
    {
      name: 'paymentsUrl',
      description: 'Web address of the Payments page with the payments that need attention now',
    },
    { name: 'companyName', description: 'Company name' },
  ],
  'paymentTerminal.Offline': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'email', description: 'Operator email address' },
    { name: 'terminalLabel', description: 'Terminal label (else its serial number)' },
    { name: 'terminalModel', description: 'Terminal model (empty when unknown)' },
    {
      name: 'stationId',
      description: 'OCPP ID of the paired station (empty when the terminal has no station)',
    },
    { name: 'siteName', description: 'Site name (empty when unknown)' },
    { name: 'offlineSince', description: 'When the terminal went offline' },
    { name: 'minutes', description: 'Minutes offline before the alert is sent (15)' },
  ],
  'fleet.CreditLimitWarning': [
    { name: 'firstName', description: 'Operator first name (empty for a billing contact)' },
    { name: 'lastName', description: 'Operator last name (empty for a billing contact)' },
    { name: 'fleetName', description: 'Fleet name' },
    {
      name: 'exposureFormatted',
      description:
        'Open amount on account (unbilled, invoiced unpaid and running sessions) with currency',
    },
    { name: 'limitFormatted', description: 'Credit limit with currency' },
    { name: 'exposureCents', description: 'Open amount on account in cents' },
    { name: 'limitCents', description: 'Credit limit in cents' },
    { name: 'warningPercent', description: 'Warning percent of the credit limit (e.g. 80)' },
    { name: 'usedPercent', description: 'Percent of the credit limit really used (e.g. 98)' },
    { name: 'currency', description: 'Currency code' },
  ],
  'fleet.CreditLimitReached': [
    { name: 'firstName', description: 'Operator first name (empty for a billing contact)' },
    { name: 'lastName', description: 'Operator last name (empty for a billing contact)' },
    { name: 'fleetName', description: 'Fleet name' },
    {
      name: 'exposureFormatted',
      description:
        'Open amount on account (unbilled, invoiced unpaid and running sessions) with currency',
    },
    { name: 'limitFormatted', description: 'Credit limit with currency' },
    { name: 'exposureCents', description: 'Open amount on account in cents' },
    { name: 'limitCents', description: 'Credit limit in cents' },
    { name: 'warningPercent', description: 'Warning percent of the credit limit (e.g. 80)' },
    { name: 'usedPercent', description: 'Percent of the credit limit really used (e.g. 98)' },
    { name: 'currency', description: 'Currency code' },
  ],
  'fleet.UsageLimitWarning': [
    { name: 'firstName', description: 'Recipient first name' },
    { name: 'lastName', description: 'Recipient last name' },
    { name: 'fleetName', description: 'Fleet name' },
    {
      name: 'limitKind',
      description:
        'Limit kind: daily_sessions, concurrent_sessions, energy, pool_spend or member_spend',
    },
    { name: 'limitLabel', description: 'Name of the limit in the template language' },
    { name: 'scope', description: 'Whose limit it is: card, fleet or member' },
    { name: 'isCardLimit', description: 'True for a limit of one RFID card' },
    { name: 'isMemberLimit', description: 'True for the limit of one fleet member' },
    { name: 'cardLabel', description: 'Label of the RFID card (empty without a label)' },
    { name: 'memberName', description: 'Name of the fleet member (member limits only)' },
    {
      name: 'limitFormatted',
      description: 'The limit: an amount with currency, kWh or a number of sessions',
    },
    { name: 'usedFormatted', description: 'What was used of the limit, in the same unit' },
    { name: 'warningPercent', description: 'Alert percent of the fleet (e.g. 80)' },
  ],
  'fleet.UsageLimitReached': [
    { name: 'firstName', description: 'Recipient first name' },
    { name: 'lastName', description: 'Recipient last name' },
    { name: 'fleetName', description: 'Fleet name' },
    {
      name: 'limitKind',
      description:
        'Limit kind: daily_sessions, concurrent_sessions, energy, pool_spend or member_spend',
    },
    { name: 'limitLabel', description: 'Name of the limit in the template language' },
    { name: 'scope', description: 'Whose limit it is: card, fleet or member' },
    { name: 'isCardLimit', description: 'True for a limit of one RFID card' },
    { name: 'isMemberLimit', description: 'True for the limit of one fleet member' },
    { name: 'cardLabel', description: 'Label of the RFID card (empty without a label)' },
    { name: 'memberName', description: 'Name of the fleet member (member limits only)' },
    {
      name: 'limitFormatted',
      description: 'The limit: an amount with currency, kWh or a number of sessions',
    },
    { name: 'usedFormatted', description: 'What was used of the limit, in the same unit' },
    { name: 'warningPercent', description: 'Alert percent of the fleet (e.g. 80)' },
  ],
  'fleet.LimitTooLittleLeft': [
    { name: 'firstName', description: 'Recipient first name' },
    { name: 'lastName', description: 'Recipient last name' },
    { name: 'fleetName', description: 'Fleet name' },
    { name: 'limitLabel', description: 'Name of the limit in the template language' },
    { name: 'isCardLimit', description: 'True for a limit of one RFID card' },
    { name: 'isMemberLimit', description: 'True for the limit of one fleet member' },
    { name: 'cardLabel', description: 'Label of the RFID card (empty without a label)' },
    { name: 'memberName', description: 'Name of the fleet member (member limits only)' },
    { name: 'limitFormatted', description: 'The limit with currency' },
    { name: 'leftFormatted', description: 'What is left of the limit, with currency' },
  ],
  'fleet.ManagerCreditLimitWarning': [
    { name: 'firstName', description: 'Fleet user first name' },
    { name: 'lastName', description: 'Fleet user last name' },
    { name: 'fleetName', description: 'Fleet name' },
    {
      name: 'exposureFormatted',
      description:
        'Open amount on account (unbilled, invoiced unpaid and running sessions) with currency',
    },
    { name: 'limitFormatted', description: 'Credit limit with currency' },
    { name: 'exposureCents', description: 'Open amount on account in cents' },
    { name: 'limitCents', description: 'Credit limit in cents' },
    { name: 'warningPercent', description: 'Warning percent of the credit limit (e.g. 80)' },
    { name: 'usedPercent', description: 'Percent of the credit limit really used (e.g. 98)' },
    { name: 'currency', description: 'Currency code' },
  ],
  'fleet.ManagerCreditLimitReached': [
    { name: 'firstName', description: 'Fleet user first name' },
    { name: 'lastName', description: 'Fleet user last name' },
    { name: 'fleetName', description: 'Fleet name' },
    {
      name: 'exposureFormatted',
      description:
        'Open amount on account (unbilled, invoiced unpaid and running sessions) with currency',
    },
    { name: 'limitFormatted', description: 'Credit limit with currency' },
    { name: 'exposureCents', description: 'Open amount on account in cents' },
    { name: 'limitCents', description: 'Credit limit in cents' },
    { name: 'warningPercent', description: 'Warning percent of the credit limit (e.g. 80)' },
    { name: 'usedPercent', description: 'Percent of the credit limit really used (e.g. 98)' },
    { name: 'currency', description: 'Currency code' },
  ],
  'fleet.InvitationNewDriver': [
    { name: 'email', description: 'The invited email address' },
    { name: 'fleetName', description: 'Fleet name' },
    {
      name: 'fleetCompanyName',
      description: 'The company of the fleet (its billing name, else the fleet name)',
    },
    { name: 'inviterName', description: 'Who sent the invitation' },
    {
      name: 'registerUrl',
      description: 'Link to register in the driver portal and join the fleet',
    },
    { name: 'expiresInDays', description: 'Days until the invitation expires' },
  ],
  'fleet.InvitationExistingDriver': [
    { name: 'firstName', description: 'Driver first name' },
    { name: 'lastName', description: 'Driver last name' },
    { name: 'fleetName', description: 'Fleet name' },
    {
      name: 'fleetCompanyName',
      description: 'The company of the fleet (its billing name, else the fleet name)',
    },
    { name: 'inviterName', description: 'Who sent the invitation' },
    { name: 'invitationsUrl', description: 'Link to the invitations page of the driver portal' },
    { name: 'expiresInDays', description: 'Days until the invitation expires' },
  ],
  'fleet.InvitationAccepted': [
    { name: 'firstName', description: 'Inviter first name' },
    { name: 'lastName', description: 'Inviter last name' },
    { name: 'fleetName', description: 'Fleet name' },
    { name: 'inviteeEmail', description: 'The invited email address' },
    { name: 'driverName', description: 'Name of the driver who joined' },
  ],
  'fleet.InvitationDeclined': [
    { name: 'firstName', description: 'Inviter first name' },
    { name: 'lastName', description: 'Inviter last name' },
    { name: 'fleetName', description: 'Fleet name' },
    { name: 'inviteeEmail', description: 'The invited email address' },
  ],
  'fleet.InvitationExpired': [
    { name: 'firstName', description: 'Inviter first name' },
    { name: 'lastName', description: 'Inviter last name' },
    { name: 'fleetName', description: 'Fleet name' },
    { name: 'inviteeEmail', description: 'The invited email address' },
  ],
  'fleet.ManagerInvoiceIssued': [
    { name: 'firstName', description: 'Fleet user first name' },
    { name: 'lastName', description: 'Fleet user last name' },
    { name: 'fleetName', description: 'Fleet name' },
    {
      name: 'invoiceNumber',
      description: 'Invoice number, in the invoice pattern of its invoice template',
    },
    {
      name: 'periodLabel',
      description: 'Billed month in the fleet invoice language (e.g. September 2026)',
    },
    { name: 'sessionCount', description: 'Number of charging sessions on the invoice' },
    { name: 'issuedAt', description: 'Issued timestamp' },
    { name: 'dueAt', description: 'Due timestamp' },
    { name: 'total', description: 'Invoice total with currency (e.g. $412.50)' },
    { name: 'totalCents', description: 'Invoice total in cents' },
    { name: 'currency', description: 'Currency code' },
    { name: 'invoiceUrl', description: 'Link to the invoice in the CSMS' },
    { name: 'companyName', description: 'Company name' },
  ],
  'invoice.FleetInvoice': [
    { name: 'fleetName', description: 'Fleet name' },
    {
      name: 'invoiceNumber',
      description: 'Invoice number, in the invoice pattern of its invoice template',
    },
    {
      name: 'periodLabel',
      description: 'Billed month in the fleet invoice language (e.g. September 2026)',
    },
    { name: 'sessionCount', description: 'Number of charging sessions on the invoice' },
    { name: 'issuedAt', description: 'Issued timestamp' },
    { name: 'dueAt', description: 'Due timestamp' },
    { name: 'total', description: 'Invoice total with currency (e.g. $412.50)' },
    { name: 'totalCents', description: 'Invoice total in cents' },
    { name: 'currency', description: 'Currency code' },
    { name: 'companyName', description: 'Company name' },
  ],
  'invoice.FleetCreditNote': [
    { name: 'fleetName', description: 'Fleet name' },
    {
      name: 'creditNoteNumber',
      description: 'Credit note number, in the credit note pattern of its invoice template',
    },
    { name: 'invoiceNumber', description: 'Number of the fleet invoice the credit note cancels' },
    {
      name: 'periodLabel',
      description: 'Billed month in the fleet invoice language (e.g. September 2026)',
    },
    { name: 'creditReason', description: 'Reason the operator gave for the credit note' },
    { name: 'issuedAt', description: 'Issued timestamp of the credit note' },
    { name: 'total', description: 'Amount credited with currency (e.g. $412.50)' },
    { name: 'totalCents', description: 'Amount credited in cents' },
    { name: 'currency', description: 'Currency code' },
    {
      name: 'wasPaid',
      description:
        'The cancelled invoice was already paid; the refund is made separately. Use with #if',
    },
    { name: 'companyName', description: 'Company name' },
  ],
  'invoice.FleetOverdue': [
    { name: 'fleetName', description: 'Fleet name' },
    {
      name: 'invoiceNumber',
      description: 'Number of the overdue invoice, in the invoice pattern of its invoice template',
    },
    {
      name: 'periodLabel',
      description: 'Billed month in the fleet invoice language (e.g. September 2026)',
    },
    { name: 'sessionCount', description: 'Number of charging sessions on the invoice' },
    { name: 'issuedAt', description: 'Issued timestamp' },
    { name: 'dueAt', description: 'Due timestamp (passed)' },
    { name: 'total', description: 'Invoice total with currency (e.g. $412.50)' },
    { name: 'totalCents', description: 'Invoice total in cents' },
    {
      name: 'outstanding',
      description: 'Amount still owed with currency: the total less what is already paid',
    },
    { name: 'outstandingCents', description: 'Amount still owed in cents' },
    { name: 'amountPaid', description: 'Amount already paid with currency' },
    { name: 'amountPaidCents', description: 'Amount already paid in cents' },
    {
      name: 'partiallyPaid',
      description: 'Part of the invoice is paid and part is still owed. Use with #if',
    },
    { name: 'currency', description: 'Currency code' },
    { name: 'companyName', description: 'Company name' },
  ],
  'fleet.DepartureAtRisk': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'vehicleName', description: 'Vehicle make and model (else its license plate)' },
    { name: 'licensePlate', description: 'Vehicle license plate (empty when unknown)' },
    { name: 'siteName', description: 'Depot (site) name' },
    { name: 'departureAt', description: 'Departure time' },
    { name: 'cannotMeet', description: 'True when the target cannot be met at all, else at risk' },
    { name: 'shortfallKwh', description: 'Planned energy shortfall in kWh (empty when none)' },
    { name: 'reasonSiteCapacity', description: 'True when the site lacks power for every vehicle' },
    { name: 'reasonNotPluggedIn', description: 'True when the vehicle is not plugged in' },
    { name: 'reasonLateArrival', description: 'True when the vehicle plugged in too late' },
    {
      name: 'reasonChargerNotFollowing',
      description: 'True when the charger draws more than its plan allows',
    },
    { name: 'reasonProfileRejected', description: 'True when the charger refused its plan' },
    { name: 'reasonStationOffline', description: 'True when the charger is offline' },
    {
      name: 'reasonVehiclePower',
      description: 'True when the vehicle accepts less power than needed',
    },
    {
      name: 'reasonUnknownSoc',
      description: 'True when the state of charge is unknown (the plan assumes an empty battery)',
    },
    {
      name: 'readinessUrl',
      description: 'Link to the Fleet Readiness tab of the depot in the CSMS (no token)',
    },
  ],
  'fleet.DepartureMissed': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'vehicleName', description: 'Vehicle make and model (else its license plate)' },
    { name: 'licensePlate', description: 'Vehicle license plate (empty when unknown)' },
    { name: 'siteName', description: 'Depot (site) name' },
    { name: 'departureAt', description: 'Departure time' },
    { name: 'noVehicle', description: 'True when no vehicle was plugged in for the departure' },
    { name: 'deliveredKwh', description: 'Energy charged for the departure in kWh' },
    { name: 'targetKwh', description: 'Energy target in kWh (empty for a state of charge target)' },
    {
      name: 'targetSocPercent',
      description: 'State of charge target in percent (empty for an energy target)',
    },
    {
      name: 'readinessUrl',
      description: 'Link to the Fleet Readiness tab of the depot in the CSMS (no token)',
    },
  ],
  'fleet.DepotRequestsRefused': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'depotSystemName', description: 'Name of the bus depot system' },
    { name: 'refusedCount', description: 'Number of charging requests not applied' },
    { name: 'requestIds', description: 'The first ten refused request ids, comma separated' },
    {
      name: 'depotSystemUrl',
      description: 'Link to the bus depot systems settings in the CSMS (no token)',
    },
  ],
  'fleet.BillingTaxIdChanged': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'fleetName', description: 'Fleet name' },
    {
      name: 'previousTaxId',
      description: 'VAT ID or tax number before the change (empty for none)',
    },
    { name: 'newTaxId', description: 'VAT ID or tax number after the change (empty for none)' },
    { name: 'taxIdRemoved', description: 'True when the change removed the number' },
    { name: 'taxIdChanged', description: 'True when the VAT ID or tax number changed' },
    {
      name: 'previousCountry',
      description: 'Billing country before the change (empty for none or when it did not change)',
    },
    { name: 'newCountry', description: 'Billing country after the change (empty for none)' },
    { name: 'countryChanged', description: 'True when the billing country changed' },
    { name: 'reverseCharge', description: 'True when reverse charge is on for the fleet' },
    { name: 'changedBy', description: 'Name of the user who changed it' },
    { name: 'fleetUrl', description: 'Link to the fleet Billing tab in the CSMS (no token)' },
  ],
  'fleet.InvoiceRunFailed': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'period', description: 'Month the run could not invoice (YYYY-MM)' },
    { name: 'fleetCount', description: 'Number of fleets in this notice' },
    { name: 'fleetNames', description: 'Names of the fleets in this notice, comma-separated' },
    {
      name: 'memberCount',
      description: 'Number of member invoices (invoices to a driver of a fleet) in this notice',
    },
    {
      name: 'issuedNotEmailed',
      description:
        'Invoices issued but not emailed: "Fleet (invoice number): last error", or "Fleet, Driver (invoice number): last error" for a member invoice, separated by "; " (empty when none)',
    },
    { name: 'issuedNotEmailedCount', description: 'Number of invoices issued but not emailed' },
    {
      name: 'notInvoiced',
      description:
        'Not invoiced: "Fleet: last error", or "Fleet, Driver: last error" for a member invoice, separated by "; " (empty when none)',
    },
    { name: 'notInvoicedCount', description: 'Number of invoices not issued' },
    { name: 'companyName', description: 'Company name' },
  ],
  'ai.ProposalDigest': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'digestDate', description: 'Day of the digest (YYYY-MM-DD)' },
    {
      name: 'pendingCount',
      description: 'AI insight actions waiting for a decision at your sites',
    },
    { name: 'stuckSessionsCount', description: 'Pending actions from the stuck sessions job' },
    { name: 'networkSummaryCount', description: 'Pending actions from the network health job' },
    { name: 'siteCount', description: 'Number of sites with pending actions' },
    { name: 'siteNames', description: 'Sites with pending actions, comma-separated' },
    { name: 'insightsUrl', description: 'Link to the AI insights with a pending action' },
  ],
  'ai.ProviderQuotaExceeded': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'provider', description: 'AI provider id (anthropic, openai, gemini, deepseek)' },
    { name: 'providerName', description: 'AI provider name' },
    { name: 'since', description: 'When the provider first answered out of credit or quota' },
  ],
  'ai.BudgetWarning': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'scope', description: 'Budget scope: company or site' },
    { name: 'siteName', description: 'Site name of a site budget (empty for the company budget)' },
    { name: 'period', description: 'Month of the budget (YYYY-MM)' },
    { name: 'percent', description: 'Share of the budget used, in percent' },
    { name: 'usedTokens', description: 'Budget tokens used this month' },
    { name: 'limitTokens', description: 'Monthly token budget' },
  ],
  'ai.BudgetExhausted': [
    { name: 'firstName', description: 'Operator first name' },
    { name: 'lastName', description: 'Operator last name' },
    { name: 'scope', description: 'Budget scope: company or site' },
    { name: 'siteName', description: 'Site name of a site budget (empty for the company budget)' },
    { name: 'period', description: 'Month of the budget (YYYY-MM)' },
    { name: 'percent', description: 'Share of the budget used, in percent' },
    { name: 'usedTokens', description: 'Budget tokens used this month' },
    { name: 'limitTokens', description: 'Monthly token budget' },
  ],
  'site.PayoutOnboarding': [
    { name: 'siteName', description: 'Site name' },
    { name: 'contactName', description: 'Site contact name' },
    { name: 'email', description: 'Site contact email address' },
    { name: 'onboardingUrl', description: 'Link to set up the Stripe payout account' },
    { name: 'expiresInDays', description: 'Days until the link expires' },
  ],
  'operator.UserCreated': [
    { name: 'firstName', description: 'User first name' },
    { name: 'lastName', description: 'User last name' },
    { name: 'email', description: 'User email address' },
    { name: 'setPasswordUrl', description: 'URL to set the account password (expires in 24h)' },
  ],
  'operator.FleetManagerInvite': [
    { name: 'firstName', description: 'User first name' },
    { name: 'lastName', description: 'User last name' },
    { name: 'email', description: 'User email address' },
    { name: 'setPasswordUrl', description: 'URL to set the account password (expires in 24h)' },
    { name: 'fleetNames', description: 'Names of the fleets the user manages' },
    { name: 'fleetCount', description: 'Number of fleets the user manages' },
  ],
  'operator.ForgotPassword': [
    { name: 'firstName', description: 'User first name' },
    { name: 'lastName', description: 'User last name' },
    { name: 'email', description: 'User email address' },
    { name: 'resetUrl', description: 'Password reset URL' },
  ],
  'operator.PasswordChanged': [
    { name: 'firstName', description: 'User first name' },
    { name: 'lastName', description: 'User last name' },
    { name: 'email', description: 'User email address' },
  ],
  'security.FactorAdded': [
    { name: 'firstName', description: 'Account first name' },
    { name: 'lastName', description: 'Account last name' },
    { name: 'email', description: 'Account email address' },
    { name: 'isDriver', description: 'True for a driver, false for an operator' },
    {
      name: 'mfaTurnedOn',
      description: 'True when this factor turned two-factor authentication on',
    },
    { name: 'factorPasskey', description: 'True for a passkey or security key' },
    { name: 'factorTotp', description: 'True for an authenticator app' },
    { name: 'factorSms', description: 'True for codes by text message' },
    { name: 'factorEmail', description: 'True for codes by email' },
  ],
  'security.FactorRemoved': [
    { name: 'firstName', description: 'Account first name' },
    { name: 'lastName', description: 'Account last name' },
    { name: 'email', description: 'Account email address' },
    { name: 'isDriver', description: 'True for a driver, false for an operator' },
    { name: 'mfaTurnedOff', description: 'True when two-factor authentication is now off' },
    { name: 'byAdmin', description: 'True when an administrator reset two-factor authentication' },
  ],
  'security.RecoveryCodesRegenerated': [
    { name: 'firstName', description: 'Account first name' },
    { name: 'lastName', description: 'Account last name' },
    { name: 'email', description: 'Account email address' },
    { name: 'isDriver', description: 'True for a driver, false for an operator' },
  ],
  'security.RecoveryCodeUsed': [
    { name: 'firstName', description: 'Account first name' },
    { name: 'lastName', description: 'Account last name' },
    { name: 'email', description: 'Account email address' },
    { name: 'isDriver', description: 'True for a driver, false for an operator' },
    { name: 'remaining', description: 'Recovery codes left' },
  ],
  'security.PhoneChanged': [
    { name: 'firstName', description: 'Account first name' },
    { name: 'lastName', description: 'Account last name' },
    { name: 'email', description: 'Account email address' },
    { name: 'isDriver', description: 'True for a driver, false for an operator' },
    { name: 'byAdmin', description: 'True when an administrator changed the number' },
    { name: 'phoneRemoved', description: 'True when the number was removed' },
  ],
  'security.DataExported': [
    { name: 'firstName', description: 'Account first name' },
    { name: 'lastName', description: 'Account last name' },
    { name: 'email', description: 'Account email address' },
    { name: 'isDriver', description: 'True for a driver, false for an operator' },
    { name: 'occurredAt', description: 'When the account data was downloaded' },
  ],
  'security.EmailChanged': [
    { name: 'firstName', description: 'Account first name' },
    { name: 'lastName', description: 'Account last name' },
    { name: 'email', description: 'Account email address' },
    { name: 'isDriver', description: 'True for a driver, false for an operator' },
  ],
  'security.ApiKeyCreated': [
    { name: 'firstName', description: 'User first name' },
    { name: 'lastName', description: 'User last name' },
    { name: 'email', description: 'User email address' },
    { name: 'keyName', description: 'Name of the new API key' },
    { name: 'expiresAt', description: 'When the key expires (empty when it never expires)' },
  ],
  'security.SsoSettingsChanged': [
    { name: 'firstName', description: 'Account first name' },
    { name: 'lastName', description: 'Account last name' },
    { name: 'email', description: 'Account email address' },
    { name: 'isDriver', description: 'True for a driver, false for an operator' },
    { name: 'idpChanged', description: 'True when the identity provider changed' },
    { name: 'ssoEnabled', description: 'True when SSO is on after the change' },
    { name: 'autoProvision', description: 'True when SSO creates accounts after the change' },
  ],
  'security.PaymentTerminalSettingsChanged': [
    { name: 'firstName', description: 'Account first name' },
    { name: 'lastName', description: 'Account last name' },
    { name: 'email', description: 'Account email address' },
    { name: 'isDriver', description: 'True for a driver, false for an operator' },
    { name: 'provider', description: 'Payment terminal provider (ID TECH)' },
    {
      name: 'accountChanged',
      description: 'True when the environment, the merchant or a credential changed',
    },
    { name: 'enabled', description: 'True when payment terminals are on after the change' },
  ],
  'security.DepotSystemChanged': [
    { name: 'firstName', description: 'Account first name' },
    { name: 'lastName', description: 'Account last name' },
    { name: 'email', description: 'Account email address' },
    { name: 'isDriver', description: 'True for a driver, false for an operator' },
    { name: 'depotSystemName', description: 'Name of the bus depot system' },
    { name: 'presystemId', description: 'Presystem ID the depot system signs in with' },
    { name: 'created', description: 'True when the depot system was created' },
    { name: 'deleted', description: 'True when the depot system was deleted' },
    { name: 'passwordRotated', description: 'True when the depot system got a new password' },
  ],
  'security.RetentionLowered': [
    { name: 'firstName', description: 'Account first name' },
    { name: 'lastName', description: 'Account last name' },
    { name: 'email', description: 'Account email address' },
    { name: 'isDriver', description: 'True for a driver, false for an operator' },
    {
      name: 'changes',
      description: 'Each shortened setting with its days before and after (0 keeps forever)',
    },
  ],
  'security.UserCreatedPrivileged': [
    { name: 'firstName', description: 'Account first name' },
    { name: 'lastName', description: 'Account last name' },
    { name: 'email', description: 'Account email address' },
    { name: 'isDriver', description: 'True for a driver, false for an operator' },
    { name: 'newUserEmail', description: 'Email address of the new administrator account' },
  ],
  'security.PermissionsGranted': [
    { name: 'firstName', description: 'Account first name' },
    { name: 'lastName', description: 'Account last name' },
    { name: 'email', description: 'Account email address' },
    { name: 'isDriver', description: 'True for a driver, false for an operator' },
    { name: 'targetEmail', description: 'Email address of the user who got the permissions' },
    { name: 'granted', description: 'The permissions granted, comma separated' },
  ],
  'security.PasswordResetByAdmin': [
    { name: 'firstName', description: 'Account first name' },
    { name: 'lastName', description: 'Account last name' },
    { name: 'email', description: 'Account email address' },
    { name: 'isDriver', description: 'True for a driver, false for an operator' },
  ],
  'security.SsoUnlinked': [
    { name: 'firstName', description: 'Account first name' },
    { name: 'lastName', description: 'Account last name' },
    { name: 'email', description: 'Account email address' },
    { name: 'isDriver', description: 'True for a driver, false for an operator' },
  ],
};
