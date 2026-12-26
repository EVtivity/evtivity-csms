// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { eq, and } from 'drizzle-orm';
import { db, ocpiExternalLocations } from '@evtivity/database';
import { createLogger } from '@evtivity/lib';
import { ocpiSuccess, ocpiError, OcpiStatusCode } from '../../lib/ocpi-response.js';
import { ocpiAuthenticate } from '../../middleware/ocpi-auth.js';
import { ocpiParamLimits } from '../../middleware/ocpi-params.js';
import { namespaceMismatch } from '../../lib/namespace-check.js';
import { bodyIdentityMismatch, patchChangesIdentity } from '../../lib/ocpi-fields.js';
import { isOlderThanStored } from '../../lib/received-order.js';
import {
  isEvseShape,
  locationProblem,
  receivedLocation,
  receivedLocationColumns,
} from '../../lib/received-location.js';
import type { OcpiConnector, OcpiEVSE, OcpiLocation, OcpiVersion } from '../../types/ocpi.js';

function invalid(message: string) {
  return ocpiError(OcpiStatusCode.CLIENT_INVALID_PARAMS, message);
}

const logger = createLogger('ocpi-received');

interface LocationKey {
  partnerId: string;
  countryCode: string;
  partyId: string;
  locationId: string;
}

/** An answer other than 1000, sent instead of a change. */
interface Refusal {
  status: 400 | 404;
  body: ReturnType<typeof ocpiError>;
}
const refuse = (status: Refusal['status'], body: Refusal['body']): { refusal: Refusal } => ({
  refusal: { status, body },
});
const unknown = (what: string) =>
  refuse(404, ocpiError(OcpiStatusCode.CLIENT_UNKNOWN_LOCATION, `${what} not found`));

/** The changed location, a refusal, or null: the change is older than what is stored. */
type LocationChange = { location: OcpiLocation } | { refusal: Refusal } | null;

/**
 * Changes a received location under its row lock. A location is one row, and a
 * partner reports its EVSEs in parallel: without the lock each request wrote
 * the whole row it had read, and all but one of the changes were lost.
 */
async function changeLocation(
  key: LocationKey,
  change: (stored: OcpiLocation | null) => LocationChange,
): Promise<Refusal | null> {
  // Two attempts: an insert that loses the race against another first PUT
  // finds the row on the second pass.
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await db.transaction(async (tx): Promise<Refusal | null | 'retry'> => {
      const [existing] = await tx
        .select({
          id: ocpiExternalLocations.id,
          locationData: ocpiExternalLocations.locationData,
        })
        .from(ocpiExternalLocations)
        .where(
          and(
            eq(ocpiExternalLocations.partnerId, key.partnerId),
            eq(ocpiExternalLocations.countryCode, key.countryCode),
            eq(ocpiExternalLocations.partyId, key.partyId),
            eq(ocpiExternalLocations.locationId, key.locationId),
          ),
        )
        .limit(1)
        .for('update');
      const changed = change((existing?.locationData as OcpiLocation | undefined) ?? null);
      if (changed == null) {
        logger.info(
          { partnerId: key.partnerId, locationId: key.locationId },
          'Ignored a received change older than the stored location',
        );
        return null;
      }
      if ('refusal' in changed) return changed.refusal;
      const columns = receivedLocationColumns(changed.location);
      if (existing != null) {
        await tx
          .update(ocpiExternalLocations)
          .set({ ...columns, updatedAt: new Date() })
          .where(eq(ocpiExternalLocations.id, existing.id));
        return null;
      }
      const inserted = await tx
        .insert(ocpiExternalLocations)
        .values({ ...key, ...columns })
        .onConflictDoNothing()
        .returning({ id: ocpiExternalLocations.id });
      return inserted.length > 0 ? null : 'retry';
    });
    if (result !== 'retry') return result;
  }
  throw new Error('Received location upsert did not settle');
}

function registerEmspLocationRoutes(app: FastifyInstance, version: OcpiVersion): void {
  const prefix = `/ocpi/${version}/emsp/locations`;

  // GET /ocpi/{version}/emsp/locations/:country_code/:party_id/:location_id
  app.get(
    `${prefix}/:country_code/:party_id/:location_id`,
    { onRequest: [ocpiAuthenticate], preHandler: [ocpiParamLimits] },
    async (request, reply) => {
      const { country_code, party_id, location_id } = request.params as {
        country_code: string;
        party_id: string;
        location_id: string;
      };

      const partner = request.ocpiPartner;
      if (partner?.partnerId == null) {
        await reply.status(401).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Not authenticated'));
        return;
      }

      const [location] = await db
        .select()
        .from(ocpiExternalLocations)
        .where(
          and(
            eq(ocpiExternalLocations.partnerId, partner.partnerId),
            eq(ocpiExternalLocations.countryCode, country_code),
            eq(ocpiExternalLocations.partyId, party_id),
            eq(ocpiExternalLocations.locationId, location_id),
          ),
        )
        .limit(1);

      if (location == null) {
        await reply
          .status(404)
          .send(ocpiError(OcpiStatusCode.CLIENT_UNKNOWN_LOCATION, 'Location not found'));
        return;
      }

      return ocpiSuccess(location.locationData as OcpiLocation);
    },
  );

  // GET with EVSE uid
  app.get(
    `${prefix}/:country_code/:party_id/:location_id/:evse_uid`,
    { onRequest: [ocpiAuthenticate], preHandler: [ocpiParamLimits] },
    async (request, reply) => {
      const { country_code, party_id, location_id, evse_uid } = request.params as {
        country_code: string;
        party_id: string;
        location_id: string;
        evse_uid: string;
      };

      const partner = request.ocpiPartner;
      if (partner?.partnerId == null) {
        await reply.status(401).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Not authenticated'));
        return;
      }

      const [location] = await db
        .select()
        .from(ocpiExternalLocations)
        .where(
          and(
            eq(ocpiExternalLocations.partnerId, partner.partnerId),
            eq(ocpiExternalLocations.countryCode, country_code),
            eq(ocpiExternalLocations.partyId, party_id),
            eq(ocpiExternalLocations.locationId, location_id),
          ),
        )
        .limit(1);

      if (location == null) {
        await reply
          .status(404)
          .send(ocpiError(OcpiStatusCode.CLIENT_UNKNOWN_LOCATION, 'Location not found'));
        return;
      }

      const locationData = location.locationData as OcpiLocation;
      const evse = locationData.evses?.find((e) => e.uid === evse_uid);
      if (evse == null) {
        await reply
          .status(404)
          .send(ocpiError(OcpiStatusCode.CLIENT_UNKNOWN_LOCATION, 'EVSE not found'));
        return;
      }

      return ocpiSuccess(evse);
    },
  );

  // GET with connector id
  app.get(
    `${prefix}/:country_code/:party_id/:location_id/:evse_uid/:connector_id`,
    { onRequest: [ocpiAuthenticate], preHandler: [ocpiParamLimits] },
    async (request, reply) => {
      const { country_code, party_id, location_id, evse_uid, connector_id } = request.params as {
        country_code: string;
        party_id: string;
        location_id: string;
        evse_uid: string;
        connector_id: string;
      };

      const partner = request.ocpiPartner;
      if (partner?.partnerId == null) {
        await reply.status(401).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Not authenticated'));
        return;
      }

      const [location] = await db
        .select()
        .from(ocpiExternalLocations)
        .where(
          and(
            eq(ocpiExternalLocations.partnerId, partner.partnerId),
            eq(ocpiExternalLocations.countryCode, country_code),
            eq(ocpiExternalLocations.partyId, party_id),
            eq(ocpiExternalLocations.locationId, location_id),
          ),
        )
        .limit(1);

      if (location == null) {
        await reply
          .status(404)
          .send(ocpiError(OcpiStatusCode.CLIENT_UNKNOWN_LOCATION, 'Location not found'));
        return;
      }

      const locationData = location.locationData as OcpiLocation;
      const evse = locationData.evses?.find((e) => e.uid === evse_uid);
      if (evse == null) {
        await reply
          .status(404)
          .send(ocpiError(OcpiStatusCode.CLIENT_UNKNOWN_LOCATION, 'EVSE not found'));
        return;
      }

      const connector = evse.connectors.find((c) => c.id === connector_id);
      if (connector == null) {
        await reply
          .status(404)
          .send(ocpiError(OcpiStatusCode.CLIENT_UNKNOWN_LOCATION, 'Connector not found'));
        return;
      }

      return ocpiSuccess(connector);
    },
  );

  // PUT /ocpi/{version}/emsp/locations/:country_code/:party_id/:location_id - upsert location
  app.put(
    `${prefix}/:country_code/:party_id/:location_id`,
    { onRequest: [ocpiAuthenticate], preHandler: [ocpiParamLimits] },
    async (request, reply) => {
      const { country_code, party_id, location_id } = request.params as {
        country_code: string;
        party_id: string;
        location_id: string;
      };

      const partner = request.ocpiPartner;
      if (partner?.partnerId == null) {
        await reply.status(401).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Not authenticated'));
        return;
      }

      if (namespaceMismatch(partner, country_code, party_id)) {
        await reply
          .status(403)
          .send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Cannot PUT location for another partner'));
        return;
      }

      const rawBody = request.body;
      if (rawBody == null || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
        await reply.status(400).send(invalid('Invalid location object'));
        return;
      }
      const candidate = rawBody as Record<string, unknown>;
      const mismatch = bodyIdentityMismatch(candidate, {
        id: location_id,
        country_code,
        party_id,
      });
      if (mismatch != null) {
        await reply.status(400).send(invalid(`Location ${mismatch} does not match the URL`));
        return;
      }
      const problem = locationProblem(candidate);
      if (problem != null) {
        await reply.status(400).send(invalid(problem));
        return;
      }
      const body = rawBody as OcpiLocation;

      const refusal = await changeLocation(
        {
          partnerId: partner.partnerId,
          countryCode: country_code,
          partyId: party_id,
          locationId: location_id,
        },
        (stored) => {
          const location = receivedLocation(stored, body);
          return location != null ? { location } : null;
        },
      );
      if (refusal != null) {
        await reply.status(refusal.status).send(refusal.body);
        return;
      }
      return ocpiSuccess(null);
    },
  );

  // PUT EVSE-level update
  app.put(
    `${prefix}/:country_code/:party_id/:location_id/:evse_uid`,
    { onRequest: [ocpiAuthenticate], preHandler: [ocpiParamLimits] },
    async (request, reply) => {
      const { country_code, party_id, location_id, evse_uid } = request.params as {
        country_code: string;
        party_id: string;
        location_id: string;
        evse_uid: string;
      };

      const partner = request.ocpiPartner;
      if (partner?.partnerId == null) {
        await reply.status(401).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Not authenticated'));
        return;
      }

      if (namespaceMismatch(partner, country_code, party_id)) {
        await reply
          .status(403)
          .send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Cannot PUT EVSE for another partner'));
        return;
      }

      const rawEvse = request.body;
      if (!isEvseShape(rawEvse)) {
        await reply.status(400).send(invalid('Invalid EVSE object'));
        return;
      }
      if (rawEvse.uid !== evse_uid) {
        await reply.status(400).send(invalid('EVSE uid does not match the URL'));
        return;
      }
      const evseBody: OcpiEVSE = rawEvse;

      const refusal = await changeLocation(
        {
          partnerId: partner.partnerId,
          countryCode: country_code,
          partyId: party_id,
          locationId: location_id,
        },
        (stored) => {
          if (stored == null) return unknown('Location');
          const evses = [...(stored.evses ?? [])];
          const index = evses.findIndex((e) => e.uid === evse_uid);
          const current = evses[index];
          if (current == null) evses.push(evseBody);
          else if (isOlderThanStored(current, evseBody)) return null;
          else evses[index] = evseBody;
          return { location: { ...stored, evses } };
        },
      );
      if (refusal != null) {
        await reply.status(refusal.status).send(refusal.body);
        return;
      }
      return ocpiSuccess(null);
    },
  );

  // PUT connector-level update
  app.put(
    `${prefix}/:country_code/:party_id/:location_id/:evse_uid/:connector_id`,
    { onRequest: [ocpiAuthenticate], preHandler: [ocpiParamLimits] },
    async (request, reply) => {
      const { country_code, party_id, location_id, evse_uid, connector_id } = request.params as {
        country_code: string;
        party_id: string;
        location_id: string;
        evse_uid: string;
        connector_id: string;
      };

      const partner = request.ocpiPartner;
      if (partner?.partnerId == null) {
        await reply.status(401).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Not authenticated'));
        return;
      }

      if (namespaceMismatch(partner, country_code, party_id)) {
        await reply
          .status(403)
          .send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Cannot PUT connector for another partner'));
        return;
      }

      const connectorBody = request.body;
      if (
        connectorBody == null ||
        typeof connectorBody !== 'object' ||
        Array.isArray(connectorBody)
      ) {
        await reply.status(400).send(invalid('Invalid connector object'));
        return;
      }
      if ((connectorBody as Record<string, unknown>)['id'] !== connector_id) {
        await reply.status(400).send(invalid('Connector id does not match the URL'));
        return;
      }

      const refusal = await changeLocation(
        {
          partnerId: partner.partnerId,
          countryCode: country_code,
          partyId: party_id,
          locationId: location_id,
        },
        (stored) => {
          if (stored == null) return unknown('Location');
          const evse = stored.evses?.find((e) => e.uid === evse_uid);
          if (evse == null) return unknown('EVSE');
          const index = evse.connectors.findIndex((c) => c.id === connector_id);
          const current = evse.connectors[index];
          const connector = connectorBody as OcpiConnector;
          if (current == null) evse.connectors.push(connector);
          else if (isOlderThanStored(current, connector)) return null;
          else evse.connectors[index] = connector;
          return { location: stored };
        },
      );
      if (refusal != null) {
        await reply.status(refusal.status).send(refusal.body);
        return;
      }
      return ocpiSuccess(null);
    },
  );

  // PATCH location-level partial update
  app.patch(
    `${prefix}/:country_code/:party_id/:location_id`,
    { onRequest: [ocpiAuthenticate], preHandler: [ocpiParamLimits] },
    async (request, reply) => {
      const { country_code, party_id, location_id } = request.params as {
        country_code: string;
        party_id: string;
        location_id: string;
      };

      const partner = request.ocpiPartner;
      if (partner?.partnerId == null) {
        await reply.status(401).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Not authenticated'));
        return;
      }

      if (namespaceMismatch(partner, country_code, party_id)) {
        await reply
          .status(403)
          .send(
            ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Cannot PATCH location for another partner'),
          );
        return;
      }

      const rawPatch = request.body;
      if (rawPatch == null || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
        await reply
          .status(400)
          .send(
            ocpiError(OcpiStatusCode.CLIENT_INVALID_PARAMS, 'PATCH body must be a JSON object'),
          );
        return;
      }

      const patch = rawPatch as Record<string, unknown>;
      const refusal = await changeLocation(
        {
          partnerId: partner.partnerId,
          countryCode: country_code,
          partyId: party_id,
          locationId: location_id,
        },
        (stored) => {
          if (stored == null) return unknown('Location');
          const identity = patchChangesIdentity(
            patch,
            { id: location_id, country_code, party_id },
            ['id', 'country_code', 'party_id'],
          );
          if (identity != null) return refuse(400, invalid(`Cannot change ${identity}`));
          if (isOlderThanStored(stored, patch)) return null;
          const merged = { ...stored, ...patch };
          const problem = locationProblem(merged);
          if (problem != null) return refuse(400, invalid(problem));
          return { location: merged };
        },
      );
      if (refusal != null) {
        await reply.status(refusal.status).send(refusal.body);
        return;
      }
      return ocpiSuccess(null);
    },
  );

  // PATCH EVSE-level partial update
  app.patch(
    `${prefix}/:country_code/:party_id/:location_id/:evse_uid`,
    { onRequest: [ocpiAuthenticate], preHandler: [ocpiParamLimits] },
    async (request, reply) => {
      const { country_code, party_id, location_id, evse_uid } = request.params as {
        country_code: string;
        party_id: string;
        location_id: string;
        evse_uid: string;
      };

      const partner = request.ocpiPartner;
      if (partner?.partnerId == null) {
        await reply.status(401).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Not authenticated'));
        return;
      }

      if (namespaceMismatch(partner, country_code, party_id)) {
        await reply
          .status(403)
          .send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Cannot PATCH EVSE for another partner'));
        return;
      }

      const rawPatch = request.body;
      if (rawPatch == null || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
        await reply
          .status(400)
          .send(
            ocpiError(OcpiStatusCode.CLIENT_INVALID_PARAMS, 'PATCH body must be a JSON object'),
          );
        return;
      }

      const patch = rawPatch as Record<string, unknown>;
      const refusal = await changeLocation(
        {
          partnerId: partner.partnerId,
          countryCode: country_code,
          partyId: party_id,
          locationId: location_id,
        },
        (stored) => {
          if (stored == null) return unknown('Location');
          const evses = [...(stored.evses ?? [])];
          const index = evses.findIndex((e) => e.uid === evse_uid);
          const current = evses[index];
          if (current == null) return unknown('EVSE');
          if (patchChangesIdentity(patch, { uid: evse_uid }, ['uid']) != null) {
            return refuse(400, invalid('Cannot change uid'));
          }
          if (isOlderThanStored(current, patch)) return null;
          const merged = { ...current, ...patch };
          if (!isEvseShape(merged)) return refuse(400, invalid('Invalid EVSE object'));
          evses[index] = merged;
          return { location: { ...stored, evses } };
        },
      );
      if (refusal != null) {
        await reply.status(refusal.status).send(refusal.body);
        return;
      }
      return ocpiSuccess(null);
    },
  );

  // PATCH connector-level partial update
  app.patch(
    `${prefix}/:country_code/:party_id/:location_id/:evse_uid/:connector_id`,
    { onRequest: [ocpiAuthenticate], preHandler: [ocpiParamLimits] },
    async (request, reply) => {
      const { country_code, party_id, location_id, evse_uid, connector_id } = request.params as {
        country_code: string;
        party_id: string;
        location_id: string;
        evse_uid: string;
        connector_id: string;
      };

      const partner = request.ocpiPartner;
      if (partner?.partnerId == null) {
        await reply.status(401).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Not authenticated'));
        return;
      }

      if (namespaceMismatch(partner, country_code, party_id)) {
        await reply
          .status(403)
          .send(
            ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Cannot PATCH connector for another partner'),
          );
        return;
      }

      const rawPatch = request.body;
      if (rawPatch == null || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
        await reply
          .status(400)
          .send(
            ocpiError(OcpiStatusCode.CLIENT_INVALID_PARAMS, 'PATCH body must be a JSON object'),
          );
        return;
      }

      const patch = rawPatch as Record<string, unknown>;
      const refusal = await changeLocation(
        {
          partnerId: partner.partnerId,
          countryCode: country_code,
          partyId: party_id,
          locationId: location_id,
        },
        (stored) => {
          if (stored == null) return unknown('Location');
          const evse = stored.evses?.find((e) => e.uid === evse_uid);
          if (evse == null) return unknown('EVSE');
          const index = evse.connectors.findIndex((c) => c.id === connector_id);
          const current = evse.connectors[index];
          if (current == null) return unknown('Connector');
          if (patchChangesIdentity(patch, { id: connector_id }, ['id']) != null) {
            return refuse(400, invalid('Cannot change id'));
          }
          if (isOlderThanStored(current, patch)) return null;
          evse.connectors[index] = { ...current, ...patch };
          return { location: stored };
        },
      );
      if (refusal != null) {
        await reply.status(refusal.status).send(refusal.body);
        return;
      }
      return ocpiSuccess(null);
    },
  );
}

export function emspLocationRoutes(app: FastifyInstance): void {
  registerEmspLocationRoutes(app, '2.2.1');
  registerEmspLocationRoutes(app, '2.3.0');
}
