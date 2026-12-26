// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Where a driver's name, email address and phone number are stored beside the driver row:
 * the notification log, the fleet invitations and the guest sessions. The erasure clears them in its transaction
 * (driver-erasure.service.ts).
 *
 * Only what is linked to this driver is touched, never found by a search in the text: two
 * drivers share a first name, a family shares an email address. The link is the driver's id
 * (`metadata.driverId` of a notice to the driver, `metadata.aboutDriverId` of a notice to
 * somebody else that names the driver, `fleet_invitations.driver_id`), or an address or
 * number the driver had proven and nobody else has now. A row of an older release without a
 * link stays until the retention removes it. The audit history keeps its snapshots (owner
 * decision 2026-10-14), as invoices and credit notes keep theirs.
 */

import { and, eq, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import {
  db,
  driverAuditLog,
  drivers,
  fleetInvitations,
  guestSessions,
  notifications,
  users,
} from '@evtivity/database';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface DriverTraces {
  /** Email addresses (lower case) and the phone number proven by the driver, and nobody else's now. */
  recipients: string[];
  /** What a notice to somebody else may hold of the driver. */
  fullNames: string[];
  emails: string[];
}

const text = (value: unknown): string[] =>
  typeof value === 'string' && value.trim() !== '' ? [value.trim()] : [];
const unique = (values: string[]): string[] => [...new Set(values)];

/** Read before the driver row is cleared; earlier values come from the audit history. */
export async function readDriverTraces(tx: Tx, driverId: string): Promise<DriverTraces> {
  const [driver] = await tx
    .select({
      email: drivers.email,
      emailVerified: drivers.emailVerified,
      phone: drivers.phone,
      mfaEnabled: drivers.mfaEnabled,
      mfaMethod: drivers.mfaMethod,
      firstName: drivers.firstName,
      lastName: drivers.lastName,
    })
    .from(drivers)
    .where(eq(drivers.id, driverId));
  if (driver == null) return { recipients: [], fullNames: [], emails: [] };
  const history = await tx
    .selectDistinct({
      email: sql<string | null>`${driverAuditLog.before}->>'email'`,
      emailVerified: sql<string | null>`${driverAuditLog.before}->>'emailVerified'`,
      firstName: sql<string | null>`${driverAuditLog.before}->>'firstName'`,
      lastName: sql<string | null>`${driverAuditLog.before}->>'lastName'`,
    })
    .from(driverAuditLog)
    .where(eq(driverAuditLog.driverId, driverId));

  const emails = unique(
    [
      ...(driver.emailVerified ? text(driver.email) : []),
      ...history.filter((h) => h.emailVerified === 'true').flatMap((h) => text(h.email)),
    ].map((email) => email.toLowerCase()),
  );
  // Only sign-in codes by SMS prove a number.
  const phones = driver.mfaEnabled && driver.mfaMethod === 'sms' ? text(driver.phone) : [];

  const firstNames = unique([driver.firstName, ...history.map((h) => h.firstName)].flatMap(text));
  const lastNames = unique([driver.lastName, ...history.map((h) => h.lastName)].flatMap(text));
  return {
    recipients: await ofNobodyElse(tx, driverId, emails, phones),
    fullNames: firstNames.flatMap((first) => lastNames.map((last) => `${first} ${last}`)),
    emails: unique([driver.email, ...history.map((h) => h.email)].flatMap(text)),
  };
}

async function ofNobodyElse(
  tx: Tx,
  driverId: string,
  emails: string[],
  phones: string[],
): Promise<string[]> {
  const taken = new Set<string>();
  if (emails.length > 0) {
    const otherDrivers = await tx
      .select({ email: sql<string>`lower(${drivers.email})` })
      .from(drivers)
      .where(and(ne(drivers.id, driverId), inArray(sql`lower(${drivers.email})`, emails)));
    const operators = await tx
      .select({ email: sql<string>`lower(${users.email})` })
      .from(users)
      .where(inArray(sql`lower(${users.email})`, emails));
    for (const row of [...otherDrivers, ...operators]) taken.add(row.email);
  }
  if (phones.length > 0) {
    const otherDrivers = await tx
      .select({ phone: drivers.phone })
      .from(drivers)
      .where(and(ne(drivers.id, driverId), inArray(drivers.phone, phones)));
    const operators = await tx
      .select({ phone: users.phone })
      .from(users)
      .where(inArray(users.phone, phones));
    for (const row of [...otherDrivers, ...operators]) taken.add(row.phone ?? '');
  }
  return [...emails, ...phones].filter((value) => !taken.has(value));
}

/** The value as an email body holds it (the templates escape HTML). */
function htmlEscaped(value: string): string {
  const entities: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#x27;',
    '`': '&#x60;',
    '=': '&#x3D;',
  };
  return value.replace(/[&<>"'`=]/g, (c) => entities[c] ?? c);
}

function regexEscaped(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Clears recipient, subject and body of the notices to the driver (the rows stay, so the log
 * still counts them), replaces the driver's name and address in the notices to others that
 * are linked to the driver, and removes the address from the driver's fleet invitations (an
 * open one ends, its link would register an address nobody has any more).
 */
export async function clearDriverTraces(
  tx: Tx,
  driverId: string,
  traces: DriverTraces,
  now: Date,
): Promise<void> {
  const { recipients, fullNames, emails } = traces;
  await tx
    .update(notifications)
    .set({ recipient: '', subject: null, body: '' })
    .where(
      or(
        sql`${notifications.metadata}->>'driverId' = ${driverId}`,
        eq(notifications.recipient, driverId),
        ...(recipients.length > 0
          ? [inArray(sql`lower(${notifications.recipient})`, recipients)]
          : []),
      ),
    );

  // Longest first: a short name inside a longer one leaves no rest behind.
  const forms = (values: string[]): string[] =>
    unique(values.flatMap((value) => [value, htmlEscaped(value)])).sort(
      (a, b) => b.length - a.length,
    );
  // An address means the same in capitals, a name is written as stored.
  const without = (column: SQL): SQL =>
    forms(fullNames).reduce(
      (value, name) => sql`replace(${value}, ${name}, 'n/a')`,
      forms(emails).reduce(
        (value, email) => sql`regexp_replace(${value}, ${regexEscaped(email)}, 'n/a', 'gi')`,
        column,
      ),
    );
  if (fullNames.length > 0 || emails.length > 0) {
    await tx
      .update(notifications)
      .set({
        subject: without(sql`${notifications.subject}`),
        body: without(sql`${notifications.body}`),
      })
      .where(sql`${notifications.metadata}->>'aboutDriverId' = ${driverId}`);
  }

  const invited =
    recipients.length > 0
      ? or(
          eq(fleetInvitations.driverId, driverId),
          inArray(sql`lower(${fleetInvitations.email})`, recipients),
        )
      : eq(fleetInvitations.driverId, driverId);
  await tx
    .update(fleetInvitations)
    .set({ status: 'revoked', respondedAt: now })
    .where(and(invited, eq(fleetInvitations.status, 'pending')));
  await tx.update(fleetInvitations).set({ email: '' }).where(invited);

  // Guest sessions of the same person, by the same rule. One that still runs keeps the
  // address its receipt goes to.
  if (recipients.length > 0) {
    await tx
      .update(guestSessions)
      .set({ guestEmail: '' })
      .where(
        and(
          inArray(sql`lower(${guestSessions.guestEmail})`, recipients),
          inArray(guestSessions.status, ['completed', 'failed', 'expired']),
        ),
      );
  }
}
