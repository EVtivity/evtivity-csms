// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { eq, and } from 'drizzle-orm';
import { db, ocpiExternalTariffs } from '@evtivity/database';
import { ocpiSuccess, ocpiError, OcpiStatusCode } from '../../lib/ocpi-response.js';
import { ocpiAuthenticate } from '../../middleware/ocpi-auth.js';
import { ocpiParamLimits } from '../../middleware/ocpi-params.js';
import { namespaceMismatch } from '../../lib/namespace-check.js';
import {
  bodyIdentityMismatch,
  fitsOcpiString,
  patchChangesIdentity,
} from '../../lib/ocpi-fields.js';
import { isOlderThanStored } from '../../lib/received-order.js';
import { storeReceivedTariffs } from '../../services/received-store.js';
import type { OcpiVersion, OcpiTariff } from '../../types/ocpi.js';

function isValidTariff(body: unknown): body is OcpiTariff {
  if (body == null || typeof body !== 'object') return false;
  const obj = body as Record<string, unknown>;
  return (
    typeof obj['id'] === 'string' &&
    typeof obj['country_code'] === 'string' &&
    typeof obj['party_id'] === 'string' &&
    fitsOcpiString(obj['currency'], 3) &&
    Array.isArray(obj['elements'])
  );
}

/** What is wrong with a tariff PATCH, or null. */
function tariffPatchProblem(
  patch: Record<string, unknown>,
  key: { id: string; country_code: string; party_id: string },
): string | null {
  const identity = patchChangesIdentity(patch, key, ['id', 'country_code', 'party_id']);
  if (identity != null) return `Cannot change ${identity}`;
  if (patch['currency'] != null && !fitsOcpiString(patch['currency'], 3)) return 'Invalid currency';
  if (patch['elements'] != null && !Array.isArray(patch['elements'])) return 'Invalid elements';
  return null;
}

function registerEmspTariffRoutes(app: FastifyInstance, version: OcpiVersion): void {
  const prefix = `/ocpi/${version}/emsp/tariffs`;

  // GET /ocpi/{version}/emsp/tariffs/:country_code/:party_id/:tariff_id
  app.get(
    `${prefix}/:country_code/:party_id/:tariff_id`,
    { onRequest: [ocpiAuthenticate], preHandler: [ocpiParamLimits] },
    async (request, reply) => {
      const { country_code, party_id, tariff_id } = request.params as {
        country_code: string;
        party_id: string;
        tariff_id: string;
      };

      const partner = request.ocpiPartner;
      if (partner?.partnerId == null) {
        await reply.status(401).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Not authenticated'));
        return;
      }

      const [tariff] = await db
        .select()
        .from(ocpiExternalTariffs)
        .where(
          and(
            eq(ocpiExternalTariffs.partnerId, partner.partnerId),
            eq(ocpiExternalTariffs.countryCode, country_code),
            eq(ocpiExternalTariffs.partyId, party_id),
            eq(ocpiExternalTariffs.tariffId, tariff_id),
          ),
        )
        .limit(1);

      if (tariff == null) {
        await reply.status(404).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Tariff not found'));
        return;
      }

      return ocpiSuccess(tariff.tariffData as OcpiTariff);
    },
  );

  // PUT /ocpi/{version}/emsp/tariffs/:country_code/:party_id/:tariff_id - upsert tariff
  app.put(
    `${prefix}/:country_code/:party_id/:tariff_id`,
    { onRequest: [ocpiAuthenticate], preHandler: [ocpiParamLimits] },
    async (request, reply) => {
      const { country_code, party_id, tariff_id } = request.params as {
        country_code: string;
        party_id: string;
        tariff_id: string;
      };

      const partner = request.ocpiPartner;
      if (partner?.partnerId == null) {
        await reply.status(401).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Not authenticated'));
        return;
      }

      if (namespaceMismatch(partner, country_code, party_id)) {
        await reply
          .status(403)
          .send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Cannot PUT tariff for another partner'));
        return;
      }

      const body = request.body;
      if (!isValidTariff(body)) {
        await reply
          .status(400)
          .send(ocpiError(OcpiStatusCode.CLIENT_INVALID_PARAMS, 'Invalid tariff object'));
        return;
      }

      const mismatch = bodyIdentityMismatch(body as unknown as Record<string, unknown>, {
        id: tariff_id,
        country_code,
        party_id,
      });
      if (mismatch != null) {
        await reply
          .status(400)
          .send(
            ocpiError(
              OcpiStatusCode.CLIENT_INVALID_PARAMS,
              `Tariff ${mismatch} does not match the URL`,
            ),
          );
        return;
      }

      await storeReceivedTariffs(partner.partnerId, [body]);

      return ocpiSuccess(null);
    },
  );

  // PATCH /ocpi/{version}/emsp/tariffs/:country_code/:party_id/:tariff_id - partial update
  app.patch(
    `${prefix}/:country_code/:party_id/:tariff_id`,
    { onRequest: [ocpiAuthenticate], preHandler: [ocpiParamLimits] },
    async (request, reply) => {
      const { country_code, party_id, tariff_id } = request.params as {
        country_code: string;
        party_id: string;
        tariff_id: string;
      };

      const partner = request.ocpiPartner;
      if (partner?.partnerId == null) {
        await reply.status(401).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Not authenticated'));
        return;
      }

      if (namespaceMismatch(partner, country_code, party_id)) {
        await reply
          .status(403)
          .send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Cannot PATCH tariff for another partner'));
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
      const problem = tariffPatchProblem(patch, { id: tariff_id, country_code, party_id });
      const { partnerId } = partner;

      // The row is locked: a patch merges into the tariff as it is stored now.
      const found = await db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(ocpiExternalTariffs)
          .where(
            and(
              eq(ocpiExternalTariffs.partnerId, partnerId),
              eq(ocpiExternalTariffs.countryCode, country_code),
              eq(ocpiExternalTariffs.partyId, party_id),
              eq(ocpiExternalTariffs.tariffId, tariff_id),
            ),
          )
          .limit(1)
          .for('update');
        if (existing == null) return false;
        const current = existing.tariffData as Record<string, unknown>;
        if (problem != null) return true;
        if (isOlderThanStored(current, patch)) {
          request.log.info({ partnerId, tariffId: tariff_id }, 'Ignored an older tariff patch');
          return true;
        }
        await tx
          .update(ocpiExternalTariffs)
          .set({
            tariffData: { ...current, ...patch },
            ...(typeof patch['currency'] === 'string' ? { currency: patch['currency'] } : {}),
            updatedAt: new Date(),
          })
          .where(eq(ocpiExternalTariffs.id, existing.id));
        return true;
      });
      if (!found) {
        await reply.status(404).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Tariff not found'));
        return;
      }
      if (problem != null) {
        await reply.status(400).send(ocpiError(OcpiStatusCode.CLIENT_INVALID_PARAMS, problem));
        return;
      }

      return ocpiSuccess(null);
    },
  );

  // DELETE /ocpi/{version}/emsp/tariffs/:country_code/:party_id/:tariff_id
  app.delete(
    `${prefix}/:country_code/:party_id/:tariff_id`,
    { onRequest: [ocpiAuthenticate], preHandler: [ocpiParamLimits] },
    async (request, reply) => {
      const { country_code, party_id, tariff_id } = request.params as {
        country_code: string;
        party_id: string;
        tariff_id: string;
      };

      const partner = request.ocpiPartner;
      if (partner?.partnerId == null) {
        await reply.status(401).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Not authenticated'));
        return;
      }

      if (namespaceMismatch(partner, country_code, party_id)) {
        await reply
          .status(403)
          .send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Cannot DELETE tariff for another partner'));
        return;
      }

      const [existing] = await db
        .select({ id: ocpiExternalTariffs.id })
        .from(ocpiExternalTariffs)
        .where(
          and(
            eq(ocpiExternalTariffs.partnerId, partner.partnerId),
            eq(ocpiExternalTariffs.countryCode, country_code),
            eq(ocpiExternalTariffs.partyId, party_id),
            eq(ocpiExternalTariffs.tariffId, tariff_id),
          ),
        )
        .limit(1);

      if (existing == null) {
        await reply.status(404).send(ocpiError(OcpiStatusCode.CLIENT_ERROR, 'Tariff not found'));
        return;
      }

      await db.delete(ocpiExternalTariffs).where(eq(ocpiExternalTariffs.id, existing.id));

      return ocpiSuccess(null);
    },
  );
}

export function emspTariffRoutes(app: FastifyInstance): void {
  registerEmspTariffRoutes(app, '2.2.1');
  registerEmspTariffRoutes(app, '2.3.0');
}
