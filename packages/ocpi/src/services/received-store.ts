// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Batched writes of the locations and tariffs a CPO partner sends us. The
// stored rows are locked and compared first, so data read a moment ago (a page
// of a pull) never undoes a newer push.

import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  db,
  ocpiExternalLocations,
  ocpiExternalTariffs,
  pgConnectionErrorKind,
} from '@evtivity/database';
import { createLogger } from '@evtivity/lib';
import { isOlderThanStored } from '../lib/received-order.js';
import { receivedLocation, receivedLocationColumns } from '../lib/received-location.js';
import type { OcpiLocation, OcpiTariff } from '../types/ocpi.js';

const logger = createLogger('ocpi-received');

function logIgnored(partnerId: string, module: string, ids: readonly string[]): void {
  if (ids.length === 0) return;
  logger.info({ partnerId, module, ids }, 'Ignored objects older than the stored ones');
}

interface Party {
  country_code: string;
  party_id: string;
  id: string;
}
const keyOf = (countryCode: string, partyId: string, id: string): string =>
  `${countryCode}|${partyId}|${id}`;
const keyOfObject = (o: Party): string => keyOf(o.country_code, o.party_id, o.id);

/** Stores locations of one partner, one per key. Returns how many: older ones are ignored. */
export async function storeReceivedLocations(
  partnerId: string,
  locations: readonly OcpiLocation[],
): Promise<number> {
  if (locations.length === 0) return 0;
  return db.transaction(async (tx) => {
    const existing = await tx
      .select({
        countryCode: ocpiExternalLocations.countryCode,
        partyId: ocpiExternalLocations.partyId,
        locationId: ocpiExternalLocations.locationId,
        locationData: ocpiExternalLocations.locationData,
      })
      .from(ocpiExternalLocations)
      .where(
        and(
          eq(ocpiExternalLocations.partnerId, partnerId),
          inArray(
            ocpiExternalLocations.locationId,
            locations.map((l) => l.id),
          ),
        ),
      )
      .orderBy(ocpiExternalLocations.id)
      .for('update');
    const stored = new Map(
      existing.map((r) => [
        keyOf(r.countryCode, r.partyId, r.locationId),
        r.locationData as OcpiLocation,
      ]),
    );
    const ignored: string[] = [];
    const rows = locations.flatMap((incoming) => {
      const location = receivedLocation(stored.get(keyOfObject(incoming)) ?? null, incoming);
      if (location == null) {
        ignored.push(incoming.id);
        return [];
      }
      return [
        {
          partnerId,
          countryCode: location.country_code,
          partyId: location.party_id,
          locationId: location.id,
          ...receivedLocationColumns(location),
        },
      ];
    });
    logIgnored(partnerId, 'locations', ignored);
    if (rows.length === 0) return 0;
    await tx
      .insert(ocpiExternalLocations)
      .values(rows)
      .onConflictDoUpdate({
        target: [
          ocpiExternalLocations.partnerId,
          ocpiExternalLocations.countryCode,
          ocpiExternalLocations.partyId,
          ocpiExternalLocations.locationId,
        ],
        set: {
          name: sql`excluded.name`,
          latitude: sql`excluded.latitude`,
          longitude: sql`excluded.longitude`,
          evseCount: sql`excluded.evse_count`,
          locationData: sql`excluded.location_data`,
          updatedAt: sql`now()`,
        },
      });
    return rows.length;
  });
}

/** Stores tariffs of one partner, one per key. Returns how many: older ones are ignored. */
export async function storeReceivedTariffs(
  partnerId: string,
  tariffs: readonly OcpiTariff[],
): Promise<number> {
  if (tariffs.length === 0) return 0;
  return db.transaction(async (tx) => {
    const existing = await tx
      .select({
        countryCode: ocpiExternalTariffs.countryCode,
        partyId: ocpiExternalTariffs.partyId,
        tariffId: ocpiExternalTariffs.tariffId,
        tariffData: ocpiExternalTariffs.tariffData,
      })
      .from(ocpiExternalTariffs)
      .where(
        and(
          eq(ocpiExternalTariffs.partnerId, partnerId),
          inArray(
            ocpiExternalTariffs.tariffId,
            tariffs.map((t) => t.id),
          ),
        ),
      )
      .orderBy(ocpiExternalTariffs.id)
      .for('update');
    const stored = new Map(
      existing.map((r) => [
        keyOf(r.countryCode, r.partyId, r.tariffId),
        r.tariffData as OcpiTariff,
      ]),
    );
    const ignored: string[] = [];
    const rows = tariffs
      .filter((incoming) => {
        const before = stored.get(keyOfObject(incoming));
        const older = before != null && isOlderThanStored(before, incoming);
        if (older) ignored.push(incoming.id);
        return !older;
      })
      .map((tariff) => ({
        partnerId,
        countryCode: tariff.country_code,
        partyId: tariff.party_id,
        tariffId: tariff.id,
        currency: tariff.currency,
        tariffData: tariff,
      }));
    logIgnored(partnerId, 'tariffs', ignored);
    if (rows.length === 0) return 0;
    await tx
      .insert(ocpiExternalTariffs)
      .values(rows)
      .onConflictDoUpdate({
        target: [
          ocpiExternalTariffs.partnerId,
          ocpiExternalTariffs.countryCode,
          ocpiExternalTariffs.partyId,
          ocpiExternalTariffs.tariffId,
        ],
        set: {
          currency: sql`excluded.currency`,
          tariffData: sql`excluded.tariff_data`,
          updatedAt: sql`now()`,
        },
      });
    return rows.length;
  });
}

/**
 * Stores a batch of pulled objects. When the database refuses it (a value
 * PostgreSQL cannot hold, such as a NUL character), the objects go in one by
 * one, so one bad object does not cost the partner's whole list. Returns how
 * many were stored and the refused ones; a lost database connection throws.
 */
export async function storeEach<T>(
  batch: readonly T[],
  store: (rows: readonly T[]) => Promise<number>,
): Promise<{ stored: number; refused: T[] }> {
  try {
    return { stored: await store(batch), refused: [] };
  } catch (err) {
    if (pgConnectionErrorKind(err) != null) throw err;
    if (batch.length === 1) return { stored: 0, refused: [...batch] };
  }
  const result: { stored: number; refused: T[] } = { stored: 0, refused: [] };
  for (const row of batch) {
    const one = await storeEach([row], store);
    result.stored += one.stored;
    result.refused.push(...one.refused);
  }
  return result;
}
