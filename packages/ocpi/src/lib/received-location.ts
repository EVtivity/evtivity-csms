// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A Location a CPO partner sends us (`ocpi_external_locations`), pushed or pulled.

import { fitsOcpiString, isOcpiGeoLocation } from './ocpi-fields.js';
import { isOlderThanStored } from './received-order.js';
import type { OcpiEVSE, OcpiLocation } from '../types/ocpi.js';

/** An EVSE object with the fields we read: uid and connectors. */
export function isEvseShape(value: unknown): value is OcpiEVSE {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return false;
  const evse = value as Record<string, unknown>;
  return fitsOcpiString(evse['uid'], 36) && Array.isArray(evse['connectors']);
}

/**
 * A Location's checked fields (PUT, the merged result of a PATCH, or a pulled
 * one): GeoLocation per OCPI 8.4.16 (the portal geo search casts the stored
 * values), name at most 255 characters, evses an array of EVSE objects. A pull
 * passes a looser EVSE check: it stores a location whose EVSEs lack fields.
 */
export function locationProblem(
  location: Record<string, unknown>,
  evseCheck: (evse: unknown) => boolean = isEvseShape,
): string | null {
  if (!isOcpiGeoLocation(location['coordinates'])) return 'Invalid location coordinates';
  const name = location['name'];
  if (name != null && !fitsOcpiString(name, 255)) return 'Invalid location name';
  const evses = location['evses'];
  if (evses != null && (!Array.isArray(evses) || !evses.every((e) => evseCheck(e)))) {
    return 'Invalid location evses';
  }
  return null;
}

/**
 * A whole Location over the stored one: null when it is older. Its EVSEs are
 * compared one by one: a partner that sends an EVSE on its own and then the
 * Location it had before does not undo the EVSE.
 */
export function receivedLocation(
  stored: OcpiLocation | null,
  incoming: OcpiLocation,
): OcpiLocation | null {
  if (stored == null) return incoming;
  if (isOlderThanStored(stored, incoming)) return null;
  if (!Array.isArray(incoming.evses)) return incoming;
  const storedByUid = new Map((stored.evses ?? []).map((e) => [e.uid, e]));
  return {
    ...incoming,
    evses: incoming.evses.map((evse) => {
      const before = storedByUid.get(evse.uid);
      return before != null && isOlderThanStored(before, evse) ? before : evse;
    }),
  };
}

/** The stored columns. REMOVED EVSEs are gone (OCPI 8.1), so drivers never see them counted. */
export function receivedLocationColumns(location: OcpiLocation): {
  name: string | null;
  latitude: string;
  longitude: string;
  evseCount: string;
  locationData: OcpiLocation;
} {
  const present = (location.evses ?? []).filter((e) => e.status !== 'REMOVED');
  return {
    name: location.name ?? null,
    latitude: location.coordinates.latitude,
    longitude: location.coordinates.longitude,
    evseCount: String(present.length),
    locationData: location,
  };
}
