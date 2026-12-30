// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { ParseKeys, TFunction } from 'i18next';
import { formatCents } from './formatting';

/** The label a setting has on its Settings page (History, messages about a field). */
const SETTING_LABELS: Readonly<Record<string, ParseKeys>> = {
  'company.name': 'settings.companyName',
  'company.currency': 'settings.companyCurrency',
  'company.priceDisplay': 'settings.companyPriceDisplay',
  'company.taxBasis': 'settings.companyTaxBasis',
  'company.weekStart': 'settings.companyWeekStart',
  'company.contactEmail': 'settings.companyContactEmail',
  'company.supportEmail': 'settings.companySupportEmail',
  'company.supportPhone': 'settings.companySupportPhone',
  'company.street': 'settings.companyStreet',
  'company.city': 'settings.companyCity',
  'company.state': 'settings.companyState',
  'company.zip': 'settings.companyZip',
  'company.country': 'settings.companyCountry',
  'company.portalUrl': 'settings.companyPortalUrl',
  'company.themeColor': 'settings.themeColor',
  'company.metaDescription': 'settings.metaDescription',
  'company.metaKeywords': 'settings.metaKeywords',
  'company.logo': 'settings.companyLogo',
  'company.favicon': 'settings.favicon',
  'company.ogImage': 'settings.ogImage',
  'company.qrCodeIcon': 'settings.qrCodeIcon',
  'system.timezone': 'settings.companyTimezone',
  'system.driverLanguage': 'settings.driverLanguage',
  'system.distanceUnit': 'settings.driverDistanceUnit',
  'invoice.paymentTermsDays': 'settings.invoicePaymentTermsDays',
  'invoice.attachPdfToDriverEmail': 'settings.invoiceAttachPdf',
  'invoice.einvoiceDefaultFormat': 'settings.invoiceEInvoiceDefaultFormat',
  'invoice.epcQrEnabled': 'settings.invoicePaymentEpcQr',
  'invoice.paymentQrFallback': 'settings.invoicePaymentQrFallback',
  'fleet.invoiceRunDay': 'settings.fleetInvoiceRunDay',
  'pdf.footer': 'settings.pdfFooter',
  'pdf.logo': 'settings.pdfLogo',
  'reservation.enabled': 'settings.reservationEnabled',
  'reservation.bufferMinutes': 'settings.reservationBufferMinutes',
  'reservation.cancellationWindowMinutes': 'settings.reservationCancellationWindowMinutes',
  'reservation.cancellationFeeCents': 'settings.reservationCancellationFeeName',
  'reservation.maxHours': 'settings.reservationMaxHours',
  'prepaid.lowCreditThresholdCents': 'settings.prepaidLowCreditThreshold',
  'fleet.creditReservationCents': 'settings.fleetCreditReservation',
  'fleet.enabled': 'settings.fleetEnabled',
  'fleetCharging.enabled': 'settings.fleetChargingEnabled',
  'support.enabled': 'settings.supportEnabled',
  'roaming.enabled': 'settings.roamingEnabled',
  'pnc.enabled': 'settings.pncEnabled',
  'guest.enabled': 'settings.guestChargingEnabled',
  'guest.startsPerIpPerHour': 'settings.guestStartsPerIpPerHour',
  'guest.declinesPerIpPerHour': 'settings.guestDeclinesPerIpPerHour',
  'idling.gracePeriodMinutes': 'settings.idleGracePeriodMinutes',
  'session.staleTimeoutHours': 'settings.staleSessionTimeoutHours',
  'session.evConnectionTimeoutSeconds': 'settings.evConnectionTimeoutSeconds',
  'pricing.splitBillingEnabled': 'settings.splitBilling',
  'ocpp.offlineCommandTtlHours': 'settings.ocppOfflineCommandTtl',
  'ocpp.registrationPolicy': 'settings.ocppApprovalRequired',
  'googleMaps.defaultLat': 'settings.googleMapsDefaultLat',
  'googleMaps.defaultLng': 'settings.googleMapsDefaultLng',
  'googleMaps.defaultZoom': 'settings.googleMapsDefaultZoom',
  'ftp.host': 'settings.ftpHost',
  'ftp.port': 'settings.ftpPort',
  'ftp.username': 'settings.ftpUsername',
  'ftp.path': 'settings.ftpPath',
  'sentry.enabled': 'settings.sentryEnabled',
  'sentry.dsn': 'settings.sentryDsn',
  'sentry.environment': 'settings.sentryEnvironment',
  'sustainability.avgMpg': 'settings.avgMpg',
  'sustainability.evEfficiency': 'settings.evEfficiency',
  'sustainability.gasolineEmissionFactor': 'settings.gasolineEmissionFactor',
  'sustainability.gridEmissionFactor': 'settings.gridEmissionFactor',
  'marketing.gtagCsms': 'settings.gtagCsms',
  'marketing.gtagPortal': 'settings.gtagPortal',
  'smartCharging.defaultMaxPowerW': 'settings.smartChargingDefaults.defaultMaxPower',
  'smartCharging.iso15118Enabled': 'settings.smartChargingDefaults.iso15118',
  'maintenance.defaultMessageTemplate': 'settings.maintenanceMessage.template',
  'smtp.host': 'settings.smtpHost',
  'smtp.port': 'settings.smtpPort',
  'smtp.username': 'settings.smtpUsername',
  'smtp.passwordEnc': 'settings.smtpPassword',
  'smtp.from': 'settings.smtpFrom',
  'twilio.accountSid': 'settings.twilioAccountSid',
  'twilio.authTokenEnc': 'settings.twilioAuthToken',
  'twilio.fromNumber': 'settings.twilioFromNumber',
  'notifications.webhookAllowedPrivateHosts': 'settings.webhookAllowedPrivateHosts',
  'stationMessage.brandLine': 'messages.brandLine',
  'stationMessage.enabled': 'messages.enabled',
  'stationMessage.pricingFormat': 'messages.pricingFormat',
  'stationMessage.language': 'messages.displayLanguage',
  'stationMessage.charging.refreshSeconds': 'messages.refreshSeconds',
  'stationMessage.eventMessageTtlSeconds': 'messages.eventMessageTtlSeconds',
  'rfid.sessionsAtOncePerCard': 'settings.sessionsAtOncePerCard',
  'portal.registrationEnabled': 'settings.portalRegistration.enabled',
  'portal.rfidSelfServiceEnabled': 'settings.rfidSelfServiceEnabled',
  'stationUnits.enabled': 'settings.station.unitsEnabled',
  'system.updateCheckEnabled': 'settings.updateCheck.enabled',
  'localController.enabled': 'settings.localController.enabled',
  'localController.installCertificates': 'settings.localController.installCertificates',
  'chargerCertificates.renewAutomatically': 'chargerCertificates.renewAutomatically',
  'chargerCertificates.authority': 'chargerCertificates.authority',
  'autocharge.enabled': 'settings.autochargeEnabled',
  'company.vatId': 'settings.invoiceSellerVatId',
  'company.vatIdLabel': 'settings.invoiceSellerVatIdLabel',
  'company.taxNumber': 'settings.invoiceSellerTaxNumber',
  'company.taxNumberLabel': 'settings.invoiceSellerTaxNumberLabel',
  'company.registrationNumber': 'settings.invoiceSellerRegistrationNumber',
  'company.invoiceEmail': 'settings.invoiceSellerEmail',
  'company.invoicePhone': 'settings.invoiceSellerPhone',
  'company.einvoiceEndpointScheme': 'settings.invoiceSellerEndpointScheme',
  'company.einvoiceEndpointId': 'settings.invoiceSellerEndpointId',
  'company.bankAccountHolder': 'settings.invoicePaymentHolder',
  'company.iban': 'settings.invoicePaymentIban',
  'company.bic': 'settings.invoicePaymentBic',
  'company.bankName': 'settings.invoicePaymentBankName',
  's3.bucket': 'settings.storage.bucket',
  's3.region': 'settings.storage.region',
  's3.endpoint': 'settings.storage.endpoint',
  's3.accessKeyIdEnc': 'settings.storage.accessKeyId',
  's3.secretAccessKeyEnc': 'settings.storage.secretAccessKey',
  's3.forcePathStyle': 'settings.storage.pathStyle',
  's3.allowedPrivateHosts': 'settings.storage.allowedPrivateHosts',
  'webPayments.holdEvse.enabled': 'settings.webPayments.holdEnabled',
  'webPayments.holdEvse.seconds': 'settings.webPayments.holdSeconds',
  'webPayments.qr.validitySeconds': 'settings.webPayments.validity',
  'webPayments.qr.length': 'settings.webPayments.length',
  'webPayments.qr.codeQuality': 'settings.webPayments.quality',
};

/** The label of a setting, its key for one without a label of its own. */
export function settingLabel(key: string, t: TFunction): string {
  const label = SETTING_LABELS[key];
  return label == null ? key : t(label);
}

/** Whether the setting has a label, so its key can show as the technical name beside it. */
export function hasSettingLabel(key: string): boolean {
  return key in SETTING_LABELS;
}

/** A stored value for the History. `money`: it is an amount in cents of this currency. */
export function formatSettingValue(value: unknown, money: string | null | undefined): string {
  if (value === null || value === undefined) return '∅';
  if (typeof value === 'string') {
    if (value === '') return '""';
    if (value === '<redacted>') return value;
    return value.length > 60 ? `${value.slice(0, 60)}…` : value;
  }
  if (money != null && typeof value === 'number') return formatCents(value, money);
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  try {
    const serialized = JSON.stringify(value);
    return serialized.length > 60 ? `${serialized.slice(0, 60)}…` : serialized;
  } catch (err) {
    console.warn('Serialize a setting value for display failed', err);
    return '[unserializable]';
  }
}
