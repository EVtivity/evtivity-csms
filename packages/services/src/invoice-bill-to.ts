// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The bill-to block snapshotted onto an account invoice (GoBD): the fleet
 * billing profile on a fleet invoice, the driver's billing address on a
 * member invoice.
 */
export interface FleetBillTo {
  /** The legal name, else the fleet name; on a member invoice the driver's billing name. */
  name: string;
  street: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  country: string | null;
  taxId: string | null;
  /** Member invoice: the driver's email at issue, printed after the address lines. */
  email?: string | null;
}

/** The driver fields a member invoice reads. */
export interface DriverForInvoice {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  language: string;
  billingName: string | null;
  billingStreet: string | null;
  billingCity: string | null;
  billingState: string | null;
  billingZip: string | null;
  billingCountry: string | null;
}

export function blankToNull(value: string | null): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed !== '' ? trimmed : null;
}

/** The driver's full name, else the email, else the driver id. */
export function driverDisplayName(driver: DriverForInvoice): string {
  const full = `${driver.firstName} ${driver.lastName}`.trim();
  return full !== '' ? full : (blankToNull(driver.email) ?? driver.id);
}

/**
 * The bill-to block of a member invoice: the billing name (else the driver's
 * name), the driver's billing address, no tax ID (private persons), and the
 * driver's email, so an invoice without an address still names its recipient
 * (owner decision: a missing address warns and does not block).
 */
export function billToFromDriver(driver: DriverForInvoice): FleetBillTo {
  return {
    name: blankToNull(driver.billingName) ?? driverDisplayName(driver),
    street: blankToNull(driver.billingStreet),
    city: blankToNull(driver.billingCity),
    state: blankToNull(driver.billingState),
    zip: blankToNull(driver.billingZip),
    country: blankToNull(driver.billingCountry),
    taxId: null,
    email: blankToNull(driver.email),
  };
}

/** A postal address needs at least the street and the city. */
export function driverHasBillingAddress(driver: DriverForInvoice): boolean {
  return blankToNull(driver.billingStreet) != null && blankToNull(driver.billingCity) != null;
}
