// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The simulator test driver (owner decision 2026-12-03): one driver with 25 RFID
// cards for site simulation runs. It is marked simulator only, so every station
// that is not a simulator station refuses its cards, and it has no password, so
// it cannot sign in to the portal. Each card is prepaid with a large balance, and
// the driver has a saved card of the simulated payment provider (owner decision
// 2026-12-03), so its sessions are paid on any install.

import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { db as Db } from './config.js';
import {
  drivers,
  driverPaymentCustomers,
  driverPaymentMethods,
  driverTokens,
} from './schema/index.js';

export const SIMULATOR_TEST_DRIVER_EMAIL = 'simulator-test@evtivity.local';
export const SIMULATOR_TEST_CARD_COUNT = 25;
/** The prepaid balance of each test card: 1,000,000.00 in the company currency. */
export const SIMULATOR_TEST_PREPAID_CENTS = 100_000_000;
/** The saved card of the simulated provider: the approve scenario, Visa ending 4242. */
export const SIMULATOR_TEST_CUSTOMER_ID = 'cus_sim_simtest00001';
export const SIMULATOR_TEST_METHOD_ID = 'pm_sim_approve_4242_simtest00001';

/** The card values: SIMTEST-0001 to SIMTEST-0025 (short enough for an OCPP 1.6 idTag). */
export function simulatorTestCardValues(): string[] {
  return Array.from(
    { length: SIMULATOR_TEST_CARD_COUNT },
    (_, i) => `SIMTEST-${String(i + 1).padStart(4, '0')}`,
  );
}

export interface SimulatorTestDriverResult {
  driverId: string;
  driverCreated: boolean;
  cardsCreated: number;
  /** Test cards whose prepaid balance was set or refilled (below half of it). */
  cardsRefilled: number;
  savedCardCreated: boolean;
}

/**
 * Adds the simulator test driver and its cards when missing. A rerun adds only
 * missing cards; an existing simulator-only driver without a password and with
 * this email keeps its fields, and a card value another driver holds is left
 * alone. Any other driver with the email (any letter case) is refused.
 */
export async function seedSimulatorTestDriver(db: typeof Db): Promise<SimulatorTestDriverResult> {
  // Any letter case, as the unique email index compares (security review AU-L1).
  const [existing] = await db
    .select({
      id: drivers.id,
      simulatorOnly: drivers.simulatorOnly,
      passwordHash: drivers.passwordHash,
    })
    .from(drivers)
    .where(sql`lower(${drivers.email}) = ${SIMULATOR_TEST_DRIVER_EMAIL}`)
    .limit(1);
  // Never adopt an account someone else holds: its cards would charge at real stations.
  if (existing != null && (!existing.simulatorOnly || existing.passwordHash != null)) {
    throw new Error(
      `A driver with the simulator test driver email ${SIMULATOR_TEST_DRIVER_EMAIL} exists that is not simulator only or has a password; remove or rename it, then seed again`,
    );
  }
  let driverId = existing?.id;
  const driverCreated = driverId == null;
  if (driverId == null) {
    const [created] = await db
      .insert(drivers)
      .values({
        firstName: 'Simulator',
        lastName: 'Test Driver',
        email: SIMULATOR_TEST_DRIVER_EMAIL,
        registrationSource: 'admin',
        emailVerified: true,
        isActive: true,
        simulatorOnly: true,
      })
      .returning({ id: drivers.id });
    if (created == null) throw new Error('Failed to create the simulator test driver');
    driverId = created.id;
  }
  const values = simulatorTestCardValues();
  const taken = new Set(
    (
      await db
        .select({ idToken: driverTokens.idToken })
        .from(driverTokens)
        .where(and(inArray(driverTokens.idToken, values), eq(driverTokens.tokenType, 'ISO14443')))
    ).map((r) => r.idToken),
  );
  const missing = values.filter((v) => !taken.has(v));
  if (missing.length > 0) {
    await db
      .insert(driverTokens)
      .values(
        missing.map((idToken) => ({
          driverId,
          idToken,
          tokenType: 'ISO14443',
          isActive: true,
          label: 'Simulator test card',
          prepaidBalanceCents: SIMULATOR_TEST_PREPAID_CENTS,
        })),
      )
      .onConflictDoNothing();
  }
  // A card without a balance or below half of it gets the full balance again.
  const refilled = await db
    .update(driverTokens)
    .set({ prepaidBalanceCents: SIMULATOR_TEST_PREPAID_CENTS, updatedAt: new Date() })
    .where(
      and(
        eq(driverTokens.driverId, driverId),
        inArray(driverTokens.idToken, values),
        or(
          isNull(driverTokens.prepaidBalanceCents),
          lt(driverTokens.prepaidBalanceCents, SIMULATOR_TEST_PREPAID_CENTS / 2),
        ),
      ),
    )
    .returning({ id: driverTokens.id });
  await db
    .insert(driverPaymentCustomers)
    .values({ driverId, provider: 'simulated', providerCustomerId: SIMULATOR_TEST_CUSTOMER_ID })
    .onConflictDoNothing();
  const savedCard = await db
    .insert(driverPaymentMethods)
    .values({
      driverId,
      provider: 'simulated',
      providerCustomerId: SIMULATOR_TEST_CUSTOMER_ID,
      providerPaymentMethodId: SIMULATOR_TEST_METHOD_ID,
      cardBrand: 'visa',
      cardLast4: '4242',
      isDefault: true,
    })
    .onConflictDoNothing()
    .returning({ id: driverPaymentMethods.id });
  return {
    driverId,
    driverCreated,
    cardsCreated: missing.length,
    cardsRefilled: refilled.length,
    savedCardCreated: savedCard.length > 0,
  };
}
