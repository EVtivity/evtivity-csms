// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { maskedIdToken } from '@evtivity/lib';
import { and, asc, desc, eq, gt, inArray, lte, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { toUiLanguage } from '@evtivity/lib/languages';
import { legalNameFor, type LegalDocumentNames } from '@evtivity/lib/legal-documents';
import {
  chargingSessions,
  chargingStations,
  db,
  driverLegalAcceptances,
  driverNotificationEventPreferences,
  driverNotificationPreferences,
  driverPaymentMethods,
  drivers,
  driverTokens,
  invoices,
  legalDocumentVersions,
  legalDocuments,
  reservations,
  sites,
  supportCaseMessages,
  supportCases,
  vehicles,
} from '@evtivity/database';
import { allReservationCharges, type ReservationCharge } from './reservation-charges.js';

/**
 * The most rows of each history the export holds, newest first. A driver with
 * a longer history gets the newest rows and `truncated` set for that list.
 * Message bodies are also bounded by their total size (`supportCaseMessageBytes`,
 * 8 MiB of text, about 800 messages at the 10,000 character maximum), so one
 * export stays a bounded reply held in API memory.
 */
export const DRIVER_EXPORT_LIMITS = {
  sessions: 10_000,
  invoices: 10_000,
  reservations: 10_000,
  supportCases: 1_000,
  supportCaseMessages: 20_000,
  supportCaseMessageBytes: 8 * 1024 * 1024,
} as const;
export type DriverExportLimits = { [K in keyof typeof DRIVER_EXPORT_LIMITS]: number };

const iso = (d: Date | null): string | null => (d == null ? null : d.toISOString());

const profileItem = z
  .object({
    id: z.string().describe('The driver id'),
    firstName: z.string().describe('First name'),
    lastName: z.string().describe('Last name'),
    email: z.string().nullable().describe('Email address'),
    pendingEmail: z
      .string()
      .nullable()
      .describe('Corrected email address whose link was not opened yet, or null'),
    phone: z.string().nullable().describe('Phone number'),
    language: z.string().describe('Language'),
    timezone: z.string().describe('Time zone'),
    themePreference: z.string().describe('Light or dark mode'),
    uiTheme: z.string().describe('Theme'),
    distanceUnit: z.string().describe('Distance unit'),
    priceDisplay: z.string().nullable().describe('Prices including or excluding tax, or null'),
    registrationSource: z.string().describe('How the account was created'),
    emailVerified: z.boolean().describe('Whether the email address is verified'),
    mfaEnabled: z.boolean().describe('Whether two-factor authentication is on'),
    mfaMethod: z.string().nullable().describe('The two-factor method, or null'),
    billingAddress: z
      .object({
        name: z.string().nullable().describe('Bill-to name'),
        street: z.string().nullable().describe('Street'),
        city: z.string().nullable().describe('City'),
        state: z.string().nullable().describe('State or region'),
        zip: z.string().nullable().describe('Postal code'),
        country: z.string().nullable().describe('Country'),
      })
      .describe('Billing address'),
    createdAt: z.string().describe('When the account was created'),
    updatedAt: z.string().describe('When the account last changed'),
  })
  .describe('The account');

const vehicleItem = z
  .object({
    make: z.string().nullable().describe('Make'),
    model: z.string().nullable().describe('Model'),
    year: z.string().nullable().describe('Model year'),
    vin: z.string().nullable().describe('Vehicle identification number'),
    licensePlate: z.string().nullable().describe('License plate'),
    color: z.string().nullable().describe('Color'),
    bodyType: z.string().nullable().describe('Body type'),
    evccid: z.string().nullable().describe('Autocharge vehicle id'),
    autochargeEnabled: z.boolean().describe('Whether Autocharge is on'),
    batteryCapacityKwh: z.string().nullable().describe('Battery capacity in kWh'),
    maxChargePowerKw: z.string().nullable().describe('Maximum charge power in kW'),
    createdAt: z.string().describe('When the vehicle was added'),
  })
  .describe('A vehicle');

const tokenItem = z
  .object({
    idToken: z
      .string()
      .describe(
        'RFID card value or token, masked to its last 4 characters (a copy of the file must not let anyone clone the card)',
      ),
    tokenType: z.string().describe('Token type'),
    label: z.string().nullable().describe('Label'),
    isActive: z.boolean().describe('Whether the card is active'),
    fleetCard: z.boolean().describe('Whether a fleet owns the card'),
    createdAt: z.string().describe('When the card was added'),
  })
  .describe('An RFID card or token');

const sessionItem = z
  .object({
    id: z.string().describe('Session id'),
    status: z.string().describe('Session status'),
    startedAt: z.string().nullable().describe('Start time'),
    endedAt: z.string().nullable().describe('End time'),
    energyDeliveredWh: z.string().nullable().describe('Energy delivered in Wh'),
    costCents: z.number().nullable().describe('Cost in cents (final, else running)'),
    currency: z.string().describe('Currency'),
    stationId: z.string().nullable().describe('Charging station identifier'),
    siteName: z.string().nullable().describe('Site name'),
    stoppedReason: z.string().nullable().describe('Why the session stopped'),
    deletedVehicleName: z
      .string()
      .nullable()
      .describe(
        "Year, make and model of the driver's own vehicle, kept since it was deleted; null for a vehicle of another driver",
      ),
  })
  .describe('A charging session');

const reservationItem = z
  .object({
    id: z.string().describe('Reservation id'),
    status: z.string().describe('Reservation status'),
    stationId: z.string().nullable().describe('Charging station identifier'),
    siteName: z.string().nullable().describe('Site name'),
    createdAt: z.string().describe('When the reservation was made'),
    startsAt: z.string().nullable().describe('Start time, null for a start at once'),
    expiresAt: z.string().describe('End time'),
    charges: z
      .array(
        z.object({
          type: z.string().describe('cancellation or no_show'),
          status: z.string().describe('charged, pending or failed'),
          amountCents: z.number().describe('Amount charged in cents, tax included'),
          refundedCents: z.number().describe('Of it refunded'),
          currency: z.string().describe('Currency'),
          chargedAt: z.string().describe('When the charge was made'),
        }),
      )
      .describe('Cancellation and no-show fees'),
  })
  .describe('A reservation');

const invoiceItem = z
  .object({
    id: z.string().describe('Invoice id'),
    invoiceNumber: z.string().describe('Invoice number'),
    kind: z.string().describe('invoice or credit_note'),
    status: z.string().describe('Invoice status'),
    issuedAt: z.string().nullable().describe('Issue date'),
    dueAt: z.string().nullable().describe('Due date'),
    paidAt: z.string().nullable().describe('When it was paid'),
    periodStart: z.string().nullable().describe('First day of the billed period'),
    periodEnd: z.string().nullable().describe('Last day of the billed period'),
    currency: z.string().describe('Currency'),
    taxCents: z.number().describe('Tax in cents'),
    totalCents: z.number().describe('Total in cents'),
  })
  .describe('An invoice or credit note');

const paymentMethodItem = z
  .object({
    provider: z.string().describe('Payment provider'),
    cardBrand: z.string().nullable().describe('Card brand'),
    cardLast4: z.string().nullable().describe('Last four digits of the card'),
    isDefault: z.boolean().describe('Whether it is the default method'),
    createdAt: z.string().describe('When it was saved'),
  })
  .describe('A saved payment method, without provider ids');

const notificationItem = z
  .object({
    channels: z
      .object({
        email: z.boolean().describe('Email notifications'),
        sms: z.boolean().describe('SMS notifications'),
        push: z.boolean().describe('Push notifications'),
      })
      .nullable()
      .describe('Channel switches, or null when never set'),
    events: z
      .array(
        z
          .object({
            eventType: z.string().describe('Notification event'),
            channel: z.string().describe('email, sms or push'),
            enabled: z.boolean().describe('Whether it is sent'),
          })
          .describe('A choice per event and channel'),
      )
      .describe('Choices per event and channel'),
  })
  .describe('Notification preferences');

const legalAcceptanceItem = z
  .object({
    documentKey: z
      .string()
      .describe(
        'The key of the document (terms_of_service, privacy_policy or one the operator added)',
      ),
    documentName: z
      .string()
      .describe(
        "The document name in the driver's language, else English, else the first name present, else the key",
      ),
    versionNumber: z.number().describe('Version number'),
    kind: z.string().describe('accepted or acknowledged'),
    channel: z.string().describe('Where it was given'),
    ipAddress: z.string().nullable().describe('IP address it was given from'),
    userAgent: z.string().nullable().describe('Browser or app it was given from'),
    acceptedAt: z.string().describe('When it was given'),
  })
  .describe('A legal document answer');

const supportCaseItem = z
  .object({
    caseNumber: z.string().describe('Case number'),
    subject: z.string().describe('Subject'),
    description: z.string().describe('Description'),
    status: z.string().describe('Status'),
    category: z.string().describe('Category'),
    createdAt: z.string().describe('When it was opened'),
    resolvedAt: z.string().nullable().describe('When it was resolved'),
    closedAt: z.string().nullable().describe('When it was closed'),
    messages: z
      .array(
        z
          .object({
            senderType: z.string().describe('Who wrote it'),
            body: z.string().describe('Message text'),
            createdAt: z.string().describe('When it was written'),
          })
          .describe('A message of the case (internal notes are never included)'),
      )
      .describe('Messages, oldest first'),
  })
  .describe('A support case');

export const driverDataExportItem = z
  .object({
    format: z.literal('evtivity-driver-data').describe('Always evtivity-driver-data'),
    version: z.literal(1).describe('Format version'),
    exportedAt: z.string().describe('When the export was made'),
    profile: profileItem,
    vehicles: z.array(vehicleItem).describe('Vehicles'),
    tokens: z.array(tokenItem).describe('RFID cards and tokens'),
    sessions: z.array(sessionItem).describe('Charging sessions, newest first'),
    reservations: z.array(reservationItem).describe('Reservations, newest first'),
    invoices: z.array(invoiceItem).describe('Invoices and credit notes, newest first'),
    paymentMethods: z.array(paymentMethodItem).describe('Saved payment methods'),
    notificationPreferences: notificationItem,
    legalAcceptances: z.array(legalAcceptanceItem).describe('Legal document answers, newest first'),
    supportCases: z.array(supportCaseItem).describe('Support cases, newest first'),
    limits: z
      .object({
        sessions: z.number().describe('Most sessions included'),
        invoices: z.number().describe('Most invoices included'),
        reservations: z.number().describe('Most reservations included'),
        supportCases: z.number().describe('Most support cases included'),
        supportCaseMessages: z.number().describe('Most support case messages included'),
        supportCaseMessageBytes: z
          .number()
          .describe('Most bytes of support case message text included'),
      })
      .describe('The bound of each history'),
    truncated: z
      .object({
        sessions: z.boolean().describe('More sessions exist than included'),
        invoices: z.boolean().describe('More invoices exist than included'),
        reservations: z.boolean().describe('More reservations exist than included'),
        supportCases: z.boolean().describe('More support cases exist than included'),
        supportCaseMessages: z
          .boolean()
          .describe('More messages exist than included (by count or by total size)'),
      })
      .describe('Which histories hold only their newest rows'),
  })
  .describe("The driver's own records");
export type DriverDataExport = z.infer<typeof driverDataExportItem>;

/**
 * Every record of one driver, read by that driver's id only (GDPR right to
 * data portability). Never another driver's rows, never a password, secret,
 * provider id or internal note. Each history is bounded (`limits`), newest
 * first, with `truncated` naming the lists that hold more. Null when the
 * driver does not exist.
 */
export async function buildDriverDataExport(
  driverId: string,
  limits: DriverExportLimits = DRIVER_EXPORT_LIMITS,
): Promise<DriverDataExport | null> {
  const [driver] = await db.select().from(drivers).where(eq(drivers.id, driverId));
  if (driver == null) return null;

  const [
    vehicleRows,
    tokenRows,
    sessionRows,
    invoiceRows,
    methodRows,
    channelRows,
    eventRows,
    acceptanceRows,
    caseRows,
    reservationRows,
    reservationCharges,
  ] = await Promise.all([
    db
      .select()
      .from(vehicles)
      .where(eq(vehicles.driverId, driverId))
      .orderBy(desc(vehicles.createdAt), desc(vehicles.id)),
    db
      .select()
      .from(driverTokens)
      .where(eq(driverTokens.driverId, driverId))
      .orderBy(desc(driverTokens.createdAt), desc(driverTokens.id)),
    db
      .select({
        id: chargingSessions.id,
        status: chargingSessions.status,
        startedAt: chargingSessions.startedAt,
        endedAt: chargingSessions.endedAt,
        energyDeliveredWh: chargingSessions.energyDeliveredWh,
        finalCostCents: chargingSessions.finalCostCents,
        currentCostCents: chargingSessions.currentCostCents,
        currency: chargingSessions.currency,
        stationId: chargingStations.stationId,
        siteName: sites.name,
        stoppedReason: chargingSessions.stoppedReason,
        deletedVehicleName: chargingSessions.deletedVehicleName,
        deletedVehicleDriverId: chargingSessions.deletedVehicleDriverId,
      })
      .from(chargingSessions)
      .leftJoin(chargingStations, eq(chargingStations.id, chargingSessions.stationId))
      .leftJoin(sites, eq(sites.id, chargingSessions.siteId))
      .where(eq(chargingSessions.driverId, driverId))
      .orderBy(desc(chargingSessions.createdAt), desc(chargingSessions.id))
      .limit(limits.sessions + 1),
    db
      .select()
      .from(invoices)
      .where(and(eq(invoices.driverId, driverId), ne(invoices.status, 'draft')))
      .orderBy(desc(invoices.createdAt), desc(invoices.id))
      .limit(limits.invoices + 1),
    db
      .select()
      .from(driverPaymentMethods)
      .where(eq(driverPaymentMethods.driverId, driverId))
      .orderBy(desc(driverPaymentMethods.createdAt), desc(driverPaymentMethods.id)),
    db
      .select()
      .from(driverNotificationPreferences)
      .where(eq(driverNotificationPreferences.driverId, driverId)),
    db
      .select()
      .from(driverNotificationEventPreferences)
      .where(eq(driverNotificationEventPreferences.driverId, driverId))
      .orderBy(
        asc(driverNotificationEventPreferences.eventType),
        asc(driverNotificationEventPreferences.channel),
      ),
    db
      .select({
        documentKey: legalDocuments.key,
        documentNames: legalDocuments.names,
        versionNumber: legalDocumentVersions.number,
        kind: driverLegalAcceptances.kind,
        channel: driverLegalAcceptances.channel,
        ipAddress: driverLegalAcceptances.ipAddress,
        userAgent: driverLegalAcceptances.userAgent,
        acceptedAt: driverLegalAcceptances.acceptedAt,
      })
      .from(driverLegalAcceptances)
      .innerJoin(
        legalDocumentVersions,
        eq(legalDocumentVersions.id, driverLegalAcceptances.versionId),
      )
      .innerJoin(legalDocuments, eq(legalDocuments.id, driverLegalAcceptances.documentId))
      .where(eq(driverLegalAcceptances.driverId, driverId))
      .orderBy(desc(driverLegalAcceptances.acceptedAt), desc(driverLegalAcceptances.id)),
    db
      .select()
      .from(supportCases)
      .where(eq(supportCases.driverId, driverId))
      .orderBy(desc(supportCases.createdAt), desc(supportCases.id))
      .limit(limits.supportCases + 1),
    db
      .select({
        id: reservations.id,
        status: reservations.status,
        stationId: chargingStations.stationId,
        siteName: sites.name,
        createdAt: reservations.createdAt,
        startsAt: reservations.startsAt,
        expiresAt: reservations.expiresAt,
      })
      .from(reservations)
      .leftJoin(chargingStations, eq(chargingStations.id, reservations.stationId))
      .leftJoin(sites, eq(sites.id, chargingStations.siteId))
      .where(eq(reservations.driverId, driverId))
      .orderBy(desc(reservations.createdAt), desc(reservations.id))
      .limit(limits.reservations + 1),
    allReservationCharges(driverId),
  ]);
  const chargesByReservation = new Map<string | null, ReservationCharge[]>();
  for (const charge of reservationCharges) {
    const list = chargesByReservation.get(charge.reservationId) ?? [];
    list.push(charge);
    chargesByReservation.set(charge.reservationId, list);
  }

  const cases = caseRows.slice(0, limits.supportCases);
  const caseIds = cases.map((c) => c.id);
  // Newest first, with the running size of the bodies, so the text budget is
  // applied in the database and the dropped bodies are never read into memory.
  const ranked = db
    .select({
      id: supportCaseMessages.id,
      caseId: supportCaseMessages.caseId,
      senderType: supportCaseMessages.senderType,
      body: supportCaseMessages.body,
      createdAt: supportCaseMessages.createdAt,
      runningBytes:
        sql<string>`sum(octet_length(${supportCaseMessages.body})) over (order by ${supportCaseMessages.createdAt} desc, ${supportCaseMessages.id} desc)`.as(
          'running_bytes',
        ),
    })
    .from(supportCaseMessages)
    .where(
      and(inArray(supportCaseMessages.caseId, caseIds), eq(supportCaseMessages.isInternal, false)),
    )
    .as('ranked');
  const messageRows =
    caseIds.length === 0
      ? []
      : await db
          .select({
            caseId: ranked.caseId,
            senderType: ranked.senderType,
            body: ranked.body,
            createdAt: ranked.createdAt,
          })
          .from(ranked)
          .where(lte(ranked.runningBytes, sql`${limits.supportCaseMessageBytes}`))
          .orderBy(desc(ranked.createdAt), desc(ranked.id))
          .limit(limits.supportCaseMessages + 1);
  const overBudget =
    caseIds.length === 0
      ? []
      : await db
          .select({ id: ranked.id })
          .from(ranked)
          .where(gt(ranked.runningBytes, sql`${limits.supportCaseMessageBytes}`))
          .limit(1);
  const messages = messageRows.slice(0, limits.supportCaseMessages).reverse();
  const messagesByCase = new Map<string, typeof messages>();
  for (const m of messages) {
    const list = messagesByCase.get(m.caseId) ?? [];
    list.push(m);
    messagesByCase.set(m.caseId, list);
  }
  const channels = channelRows[0];

  return {
    format: 'evtivity-driver-data',
    version: 1,
    exportedAt: new Date().toISOString(),
    profile: {
      id: driver.id,
      firstName: driver.firstName,
      lastName: driver.lastName,
      email: driver.email,
      pendingEmail: driver.pendingEmail,
      phone: driver.phone,
      language: driver.language,
      timezone: driver.timezone,
      themePreference: driver.themePreference,
      uiTheme: driver.uiTheme,
      distanceUnit: driver.distanceUnit,
      priceDisplay: driver.priceDisplay,
      registrationSource: driver.registrationSource,
      emailVerified: driver.emailVerified,
      mfaEnabled: driver.mfaEnabled,
      mfaMethod: driver.mfaMethod,
      billingAddress: {
        name: driver.billingName,
        street: driver.billingStreet,
        city: driver.billingCity,
        state: driver.billingState,
        zip: driver.billingZip,
        country: driver.billingCountry,
      },
      createdAt: driver.createdAt.toISOString(),
      updatedAt: driver.updatedAt.toISOString(),
    },
    vehicles: vehicleRows.map((v) => ({
      make: v.make,
      model: v.model,
      year: v.year,
      vin: v.vin,
      licensePlate: v.licensePlate,
      color: v.color,
      bodyType: v.bodyType,
      evccid: v.evccid,
      autochargeEnabled: v.autochargeEnabled,
      batteryCapacityKwh: v.batteryCapacityKwh,
      maxChargePowerKw: v.maxChargePowerKw,
      createdAt: v.createdAt.toISOString(),
    })),
    tokens: tokenRows.map((t) => ({
      idToken: maskedIdToken(t.idToken),
      tokenType: t.tokenType,
      label: t.label,
      isActive: t.isActive,
      fleetCard: t.fleetId != null,
      createdAt: t.createdAt.toISOString(),
    })),
    reservations: reservationRows.slice(0, limits.reservations).map((r) => ({
      id: r.id,
      status: r.status,
      stationId: r.stationId,
      siteName: r.siteName,
      createdAt: r.createdAt.toISOString(),
      startsAt: iso(r.startsAt),
      expiresAt: r.expiresAt.toISOString(),
      charges: (chargesByReservation.get(r.id) ?? []).map((c) => ({
        type: c.type,
        status: c.status,
        amountCents: c.amountCents,
        refundedCents: c.refundedCents,
        currency: c.currency,
        chargedAt: c.chargedAt.toISOString(),
      })),
    })),
    sessions: sessionRows.slice(0, limits.sessions).map((s) => ({
      id: s.id,
      status: s.status,
      startedAt: iso(s.startedAt),
      endedAt: iso(s.endedAt),
      energyDeliveredWh: s.energyDeliveredWh,
      costCents: s.finalCostCents ?? s.currentCostCents,
      currency: s.currency,
      stationId: s.stationId,
      siteName: s.siteName,
      stoppedReason: s.stoppedReason,
      // Only the driver's own vehicles, as `vehicles` above: another driver's (a shared or
      // assigned one) is that driver's data.
      deletedVehicleName: s.deletedVehicleDriverId === driverId ? s.deletedVehicleName : null,
    })),
    invoices: invoiceRows.slice(0, limits.invoices).map((i) => ({
      id: i.id,
      invoiceNumber: i.invoiceNumber,
      kind: i.kind,
      status: i.status,
      issuedAt: iso(i.issuedAt),
      dueAt: iso(i.dueAt),
      paidAt: iso(i.paidAt),
      periodStart: i.periodStart,
      periodEnd: i.periodEnd,
      currency: i.currency,
      taxCents: i.taxCents,
      totalCents: i.totalCents,
    })),
    paymentMethods: methodRows.map((m) => ({
      provider: m.provider,
      cardBrand: m.cardBrand,
      cardLast4: m.cardLast4,
      isDefault: m.isDefault,
      createdAt: m.createdAt.toISOString(),
    })),
    notificationPreferences: {
      channels:
        channels == null
          ? null
          : { email: channels.emailEnabled, sms: channels.smsEnabled, push: channels.pushEnabled },
      events: eventRows.map((e) => ({
        eventType: e.eventType,
        channel: e.channel,
        enabled: e.enabled,
      })),
    },
    legalAcceptances: acceptanceRows.map(({ documentNames, ...a }) => ({
      documentKey: a.documentKey,
      documentName: legalNameFor(
        documentNames as LegalDocumentNames,
        toUiLanguage(driver.language),
        a.documentKey,
      ),
      versionNumber: a.versionNumber,
      kind: a.kind,
      channel: a.channel,
      ipAddress: a.ipAddress,
      userAgent: a.userAgent,
      acceptedAt: a.acceptedAt.toISOString(),
    })),
    supportCases: cases.map((c) => ({
      caseNumber: c.caseNumber,
      subject: c.subject,
      description: c.description,
      status: c.status,
      category: c.category,
      createdAt: c.createdAt.toISOString(),
      resolvedAt: iso(c.resolvedAt),
      closedAt: iso(c.closedAt),
      messages: (messagesByCase.get(c.id) ?? []).map((m) => ({
        senderType: m.senderType,
        body: m.body,
        createdAt: m.createdAt.toISOString(),
      })),
    })),
    limits: { ...limits },
    truncated: {
      sessions: sessionRows.length > limits.sessions,
      invoices: invoiceRows.length > limits.invoices,
      reservations: reservationRows.length > limits.reservations,
      supportCases: caseRows.length > limits.supportCases,
      supportCaseMessages: messageRows.length > limits.supportCaseMessages || overBudget.length > 0,
    },
  };
}
