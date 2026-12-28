// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { BREAKER_RATING_MAX_AMPS } from '@evtivity/lib/electrical-limits';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq, and, sql, inArray } from 'drizzle-orm';
import {
  db,
  panels,
  circuits,
  chargingStations,
  connectors,
  evses,
  isOperatorStation,
  operatorStationSql,
  createCircuit,
  updateCircuit,
  deleteCircuit,
  assignStationCircuit,
  readUnitLoadBudgets,
  readSiteCountry,
} from '@evtivity/database';
import type { CircuitChanges } from '@evtivity/database';
import {
  continuousLoadFields,
  continuousLoadItem,
  continuousLoadPercentField,
  continuousLoadPercentItem,
} from '../lib/continuous-load-schema.js';
import { zodSchema } from '../lib/zod-schema.js';
import { itemResponse, arrayResponse, errorWith, badRequestWith } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { authorize } from '../middleware/rbac.js';
import { replanSiteAfterWrite } from '../lib/site-plan-stale.js';
import { siteInScope } from '../lib/site-scope.js';
import { loadTreeContext, writeStationLoadAudit } from '../lib/load-management-audit.js';
import { stationConnectedKw } from '@evtivity/services/load-management-site-status';
import { withTreeValidation } from '../lib/load-tree-validation.js';
import { PHASE_ROTATIONS } from '@evtivity/load-rules/phase-rotation';
import {
  PANEL_VOLTAGES,
  circuitConductorPhases,
  effectiveCircuitVoltageV,
  isCircuitVoltageAllowed,
} from '@evtivity/lib';

// --- Schemas ---

const panelParams = z.object({
  siteId: z.string().describe('Site ID'),
  panelId: z.string().describe('Panel ID'),
});

const circuitParams = z.object({
  siteId: z.string().describe('Site ID'),
  panelId: z.string().describe('Panel ID'),
  circuitId: z.string().describe('Circuit ID'),
});

const stationCircuitParams = z.object({
  siteId: z.string().describe('Site ID'),
  stationId: z.string().describe('Station ID'),
});

const phaseConnectionValues = ['L1', 'L2', 'L3', 'L1L2', 'L1L3', 'L2L3', 'L1L2L3'] as const;

const phaseConnectionsSchema = z
  .enum(phaseConnectionValues)
  .optional()
  .describe('Phase connections (omit to inherit all panel phases)');

const circuitVoltageSchema = z
  .number()
  .int()
  .refine((v) => (PANEL_VOLTAGES as readonly number[]).includes(v), {
    error: `Voltage must be one of: ${PANEL_VOLTAGES.join(', ')}`,
  });

const phaseRotationDescription =
  'How the stations of this three-phase circuit are wired to the panel phases (RST: station L1 on panel L1, L2 on L2, L3 on L3; TRS: station L1 on L3, L2 on L1, L3 on L2; and so on), over what the stations report. Only on a circuit with three conductor phases';

const createCircuitBody = z.object({
  name: z.string().min(1).max(255),
  breakerRatingAmps: z
    .number()
    .int()
    .min(1)
    .max(BREAKER_RATING_MAX_AMPS)
    .describe('Breaker rating in amps'),
  phaseConnections: phaseConnectionsSchema,
  voltageV: circuitVoltageSchema
    .optional()
    .describe(
      'Circuit voltage in volts when it runs below its single-phase panel (120 for a 120 V branch of a 240 V split-phase panel). Omit to use the panel voltage. Refused on a three-phase panel and above the panel voltage',
    ),
  phaseRotation: z
    .enum(PHASE_ROTATIONS)
    .optional()
    .describe(`${phaseRotationDescription}. Omit to use the rotation the stations report`),
  continuousLoadPercent: continuousLoadPercentField,
  sortOrder: z.number().int().min(0).max(10000).optional(),
});

const updateCircuitBody = z.object({
  name: z.string().min(1).max(255).optional(),
  breakerRatingAmps: z.number().int().min(1).max(BREAKER_RATING_MAX_AMPS).optional(),
  phaseConnections: z
    .enum(phaseConnectionValues)
    .nullable()
    .optional()
    .describe('Phase connections; null puts the circuit back on every panel phase'),
  voltageV: circuitVoltageSchema
    .nullable()
    .optional()
    .describe(
      'Circuit voltage in volts when it runs below its single-phase panel; null uses the panel voltage. Refused on a three-phase panel and above the panel voltage',
    ),
  phaseRotation: z
    .enum(PHASE_ROTATIONS)
    .nullable()
    .optional()
    .describe(`${phaseRotationDescription}. Null uses the rotation the stations report`),
  continuousLoadPercent: continuousLoadPercentField,
  sortOrder: z.number().int().min(0).max(10000).optional(),
});

const assignCircuitBody = z.object({
  circuitId: z.string().nullable().describe('Circuit ID to assign, or null to unassign'),
});

const circuitItem = z
  .object({
    id: z.string().describe('Identifier'),
    panelId: z.string().describe('Parent panel identifier'),
    name: z.string().max(255).describe('Display name'),
    breakerRatingAmps: z
      .number()
      .int()
      .min(1)
      .max(BREAKER_RATING_MAX_AMPS)
      .describe('Breaker rating in amps'),
    maxContinuousKw: z
      .number()
      .min(0)
      .describe('Maximum continuous load in kW: the breaker at its Continuous Load (%)'),
    continuousLoadPercent: continuousLoadPercentItem,
    continuousLoad: continuousLoadItem,
    phaseConnections: z
      .enum(phaseConnectionValues)
      .nullable()
      .describe('Phases connected to this circuit; null inherits panel phases'),
    voltageV: z
      .number()
      .int()
      .nullable()
      .describe('Circuit voltage in volts; null uses the panel voltage'),
    phaseRotation: z
      .enum(PHASE_ROTATIONS)
      .nullable()
      .describe(
        'Wiring of the stations to the panel phases set by the operator; null uses the rotation the stations report',
      ),
    sortOrder: z.number().int().min(0).describe('Display ordering within the panel'),
    stationCount: z.number().int().min(0).describe('Number of stations assigned to this circuit'),
    createdAt: z.coerce.date().describe('Timestamp when created'),
    updatedAt: z.coerce.date().describe('Timestamp when last modified'),
  })
  .loose();

const stationCircuitItem = z
  .object({
    id: z.string().describe('Station identifier'),
    stationId: z.string().describe('OCPP station ID'),
    circuitId: z
      .string()
      .nullable()
      .describe('Assigned circuit identifier, or null when unassigned'),
  })
  .loose();

const oversubscriptionErrorFields = {
  details: z
    .object({
      connectedKw: z
        .number()
        .describe('Maximum power of the stations on the panel with this station, in kW, to 0.1 kW'),
      allowedKw: z
        .number()
        .describe(
          'Panel effective capacity (max continuous kW times the oversubscription ratio), in kW, to 0.1 kW',
        ),
    })
    .loose()
    .optional()
    .describe('With OVERSUBSCRIPTION_EXCEEDED: the connected and allowed kW'),
};

// --- Helpers ---

const PHASE_ROTATION_ERROR = {
  error: 'A phase rotation is allowed only on a circuit with three conductor phases',
  code: 'VALIDATION_ERROR',
  field: 'phaseRotation',
} as const;

const CIRCUIT_VOLTAGE_ERROR = {
  error:
    'A circuit voltage is allowed only on a single-phase panel and must not exceed the panel voltage',
  code: 'VALIDATION_ERROR',
} as const;

// --- Routes ---

export function circuitRoutes(app: FastifyInstance): void {
  // POST /sites/:siteId/panels/:panelId/circuits
  app.post(
    '/sites/:siteId/panels/:panelId/circuits',
    {
      onRequest: [authorize('loadManagement:write')],
      onResponse: [replanSiteAfterWrite('circuit_changed')],
      schema: {
        tags: ['Load Management'],
        summary: 'Create a circuit on a panel',
        operationId: 'createCircuit',
        security: [{ bearerAuth: [] }],
        params: zodSchema(panelParams),
        body: zodSchema(createCircuitBody),
        response: {
          201: itemResponse(circuitItem),
          400: errorWith('Validation error', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Panel not found', [ERROR_CODES.PANEL_NOT_FOUND]),
          500: errorWith('Create failed', [ERROR_CODES.CREATE_FAILED]),
        },
      },
    },
    async (request, reply) => {
      const { siteId, panelId } = request.params as z.infer<typeof panelParams>;
      const body = request.body as z.infer<typeof createCircuitBody>;

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, siteId)) {
        await reply.status(404).send({ error: 'Panel not found', code: 'PANEL_NOT_FOUND' });
        return;
      }

      // Verify panel belongs to site
      const [panel] = await db
        .select()
        .from(panels)
        .where(and(eq(panels.id, panelId), eq(panels.siteId, siteId)));

      if (panel == null) {
        await reply.status(404).send({ error: 'Panel not found', code: 'PANEL_NOT_FOUND' });
        return;
      }

      if (
        body.voltageV != null &&
        !isCircuitVoltageAllowed(body.voltageV, panel.voltageV, panel.phases)
      ) {
        await reply.status(400).send(CIRCUIT_VOLTAGE_ERROR);
        return;
      }

      if (
        body.phaseRotation != null &&
        circuitConductorPhases(body.phaseConnections, panel.phases) < 3
      ) {
        await reply.status(400).send(PHASE_ROTATION_ERROR);
        return;
      }

      const result = await withTreeValidation(reply, () =>
        createCircuit(
          siteId,
          {
            panelId,
            name: body.name,
            breakerRatingAmps: body.breakerRatingAmps,
            continuousLoadPercent: body.continuousLoadPercent ?? null,
            phaseConnections: body.phaseConnections ?? null,
            voltageV: body.voltageV ?? null,
            phaseRotation: body.phaseRotation ?? null,
            sortOrder: body.sortOrder ?? 0,
          },
          loadTreeContext(request),
        ),
      );
      if (result.refused) return;
      const created = result.value;
      if (created == null) {
        await reply.status(500).send({ error: 'Failed to create circuit', code: 'CREATE_FAILED' });
        return;
      }

      return reply.status(201).send({
        ...created,
        maxContinuousKw: Number(created.maxContinuousKw),
        ...continuousLoadFields(created.continuousLoadPercent, await readSiteCountry(siteId)),
        stationCount: 0,
      });
    },
  );

  // GET /sites/:siteId/panels/:panelId/circuits
  app.get(
    '/sites/:siteId/panels/:panelId/circuits',
    {
      onRequest: [authorize('loadManagement:read')],
      schema: {
        tags: ['Load Management'],
        summary: 'List circuits for a panel',
        operationId: 'listCircuits',
        security: [{ bearerAuth: [] }],
        params: zodSchema(panelParams),
        response: {
          200: arrayResponse(circuitItem),
          404: errorWith('Site or panel not found', [
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.PANEL_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { siteId, panelId } = request.params as z.infer<typeof panelParams>;

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, siteId)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }

      const [panel] = await db
        .select({ id: panels.id })
        .from(panels)
        .where(and(eq(panels.id, panelId), eq(panels.siteId, siteId)));
      if (panel == null) {
        await reply.status(404).send({ error: 'Panel not found', code: 'PANEL_NOT_FOUND' });
        return;
      }

      const rows = await db
        .select({
          id: circuits.id,
          panelId: circuits.panelId,
          name: circuits.name,
          breakerRatingAmps: circuits.breakerRatingAmps,
          maxContinuousKw: circuits.maxContinuousKw,
          continuousLoadPercent: circuits.continuousLoadPercent,
          phaseConnections: circuits.phaseConnections,
          voltageV: circuits.voltageV,
          phaseRotation: circuits.phaseRotation,
          sortOrder: circuits.sortOrder,
          createdAt: circuits.createdAt,
          updatedAt: circuits.updatedAt,
          // Only stations of this site count: a station keeps no circuit of
          // another site (cleared on a site change), and the count never
          // reads another site's rows.
          stationCount: sql<number>`(SELECT count(*)::int FROM charging_stations WHERE charging_stations.circuit_id = ${circuits.id} AND charging_stations.site_id = ${siteId} AND ${sql.raw(operatorStationSql('charging_stations'))})`,
        })
        .from(circuits)
        .innerJoin(panels, eq(circuits.panelId, panels.id))
        .where(and(eq(circuits.panelId, panelId), eq(panels.siteId, siteId)))
        .orderBy(circuits.sortOrder);

      const country = await readSiteCountry(siteId);
      return rows.map((row) => ({
        ...row,
        maxContinuousKw: Number(row.maxContinuousKw),
        ...continuousLoadFields(row.continuousLoadPercent, country),
      }));
    },
  );

  // PATCH /sites/:siteId/panels/:panelId/circuits/:circuitId
  app.patch(
    '/sites/:siteId/panels/:panelId/circuits/:circuitId',
    {
      onRequest: [authorize('loadManagement:write')],
      onResponse: [replanSiteAfterWrite('circuit_changed')],
      schema: {
        tags: ['Load Management'],
        summary: 'Update a circuit',
        operationId: 'updateCircuit',
        security: [{ bearerAuth: [] }],
        params: zodSchema(circuitParams),
        body: zodSchema(updateCircuitBody),
        response: {
          200: itemResponse(circuitItem),
          400: errorWith('Validation error', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Circuit not found', [ERROR_CODES.CIRCUIT_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { siteId, panelId, circuitId } = request.params as z.infer<typeof circuitParams>;
      const body = request.body as z.infer<typeof updateCircuitBody>;

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, siteId)) {
        await reply.status(404).send({ error: 'Circuit not found', code: 'CIRCUIT_NOT_FOUND' });
        return;
      }

      // Verify panel belongs to site
      const [panel] = await db
        .select()
        .from(panels)
        .where(and(eq(panels.id, panelId), eq(panels.siteId, siteId)));

      if (panel == null) {
        await reply.status(404).send({ error: 'Circuit not found', code: 'CIRCUIT_NOT_FOUND' });
        return;
      }

      const [existing] = await db
        .select()
        .from(circuits)
        .where(and(eq(circuits.id, circuitId), eq(circuits.panelId, panelId)));

      if (existing == null) {
        await reply.status(404).send({ error: 'Circuit not found', code: 'CIRCUIT_NOT_FOUND' });
        return;
      }

      if (
        body.voltageV != null &&
        !isCircuitVoltageAllowed(body.voltageV, panel.voltageV, panel.phases)
      ) {
        await reply.status(400).send(CIRCUIT_VOLTAGE_ERROR);
        return;
      }

      const phasesAfter = circuitConductorPhases(
        body.phaseConnections !== undefined ? body.phaseConnections : existing.phaseConnections,
        panel.phases,
      );
      if (body.phaseRotation != null && phasesAfter < 3) {
        await reply.status(400).send(PHASE_ROTATION_ERROR);
        return;
      }

      const updateData: CircuitChanges = { updatedAt: new Date() };
      if (body.phaseRotation !== undefined) updateData.phaseRotation = body.phaseRotation;
      if (body.name != null) updateData.name = body.name;
      if (body.breakerRatingAmps != null) updateData.breakerRatingAmps = body.breakerRatingAmps;
      if (body.phaseConnections !== undefined) updateData.phaseConnections = body.phaseConnections;
      if (body.voltageV !== undefined) updateData.voltageV = body.voltageV;
      if (body.sortOrder != null) updateData.sortOrder = body.sortOrder;
      if (body.continuousLoadPercent !== undefined) {
        updateData.continuousLoadPercent = body.continuousLoadPercent;
      }
      // The writer computes the capacity from the breaker, the voltage, the
      // phases and the Continuous Load (%).

      const result = await withTreeValidation(reply, () =>
        updateCircuit({ siteId, circuitId, set: updateData }, loadTreeContext(request)),
      );
      if (result.refused) return;
      const updated = result.value;
      if (updated == null) {
        await reply.status(404).send({ error: 'Circuit not found', code: 'CIRCUIT_NOT_FOUND' });
        return;
      }

      const stationCount = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(chargingStations)
        .where(
          and(
            eq(chargingStations.circuitId, circuitId),
            eq(chargingStations.siteId, siteId),
            isOperatorStation(),
          ),
        );

      return {
        ...updated,
        maxContinuousKw: Number(updated.maxContinuousKw),
        ...continuousLoadFields(updated.continuousLoadPercent, await readSiteCountry(siteId)),
        stationCount: stationCount[0]?.count ?? 0,
      };
    },
  );

  // DELETE /sites/:siteId/panels/:panelId/circuits/:circuitId
  app.delete(
    '/sites/:siteId/panels/:panelId/circuits/:circuitId',
    {
      onRequest: [authorize('loadManagement:write')],
      onResponse: [replanSiteAfterWrite('circuit_changed')],
      schema: {
        tags: ['Load Management'],
        summary: 'Delete a circuit',
        operationId: 'deleteCircuit',
        security: [{ bearerAuth: [] }],
        params: zodSchema(circuitParams),
        response: {
          200: itemResponse(z.object({ success: z.literal(true) }).loose()),
          404: errorWith('Circuit not found', [ERROR_CODES.CIRCUIT_NOT_FOUND]),
          409: errorWith('A station on the circuit is a member under a delegated panel', [
            ERROR_CODES.LOCAL_CONTROLLER_CIRCUIT_INVALID,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { siteId, panelId, circuitId } = request.params as z.infer<typeof circuitParams>;

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, siteId)) {
        await reply.status(404).send({ error: 'Circuit not found', code: 'CIRCUIT_NOT_FOUND' });
        return;
      }

      // The circuit's panel must belong to the URL site: a site-restricted
      // user cannot delete another site's circuit through one of their sites.
      const [existing] = await db
        .select({
          id: circuits.id,
          panelId: circuits.panelId,
          name: circuits.name,
          breakerRatingAmps: circuits.breakerRatingAmps,
          maxContinuousKw: circuits.maxContinuousKw,
          phaseConnections: circuits.phaseConnections,
          voltageV: circuits.voltageV,
        })
        .from(circuits)
        .innerJoin(panels, eq(circuits.panelId, panels.id))
        .where(
          and(eq(circuits.id, circuitId), eq(circuits.panelId, panelId), eq(panels.siteId, siteId)),
        );

      if (existing == null) {
        await reply.status(404).send({ error: 'Circuit not found', code: 'CIRCUIT_NOT_FOUND' });
        return;
      }

      // Unassigns the site's stations from the circuit, then deletes it
      // (cascades unmanaged loads).
      await deleteCircuit({ siteId, circuit: existing }, loadTreeContext(request));

      return { success: true as const };
    },
  );

  // PATCH /sites/:siteId/stations/:stationId/circuit
  app.patch(
    '/sites/:siteId/stations/:stationId/circuit',
    {
      onRequest: [authorize('loadManagement:write')],
      onResponse: [replanSiteAfterWrite('station_circuit_changed')],
      schema: {
        tags: ['Load Management'],
        summary: 'Assign or unassign a station to a circuit',
        operationId: 'assignStationCircuit',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationCircuitParams),
        body: zodSchema(assignCircuitBody),
        response: {
          200: itemResponse(stationCircuitItem),
          400: badRequestWith(
            'Bad request',
            [ERROR_CODES.INVALID_CIRCUIT, ERROR_CODES.OVERSUBSCRIPTION_EXCEEDED],
            oversubscriptionErrorFields,
          ),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith('The assignment breaks a Local Controller delegation', [
            ERROR_CODES.LOCAL_CONTROLLER_CIRCUIT_INVALID,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { siteId, stationId } = request.params as z.infer<typeof stationCircuitParams>;
      const body = request.body as z.infer<typeof assignCircuitBody>;

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, siteId)) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      // Verify station belongs to this site
      const [station] = await db
        .select({
          id: chargingStations.id,
          stationId: chargingStations.stationId,
          siteId: chargingStations.siteId,
          circuitId: chargingStations.circuitId,
        })
        .from(chargingStations)
        .where(eq(chargingStations.id, stationId));

      if (station == null || station.siteId !== siteId) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      // If assigning, verify circuit belongs to a panel in the same site
      if (body.circuitId != null) {
        const [circuit] = await db
          .select({
            id: circuits.id,
            panelId: circuits.panelId,
            panelMaxKw: panels.maxContinuousKw,
            panelOversubRatio: panels.oversubscriptionRatio,
            panelSiteId: panels.siteId,
            panelVoltageV: panels.voltageV,
            panelPhases: panels.phases,
          })
          .from(circuits)
          .innerJoin(panels, eq(circuits.panelId, panels.id))
          .where(and(eq(circuits.id, body.circuitId), eq(panels.siteId, siteId)));

        if (circuit == null) {
          await reply.status(400).send({
            error: 'Circuit not found in this site',
            code: 'INVALID_CIRCUIT',
          });
          return;
        }

        // Check oversubscription: compute total connected kW on the panel
        const panelMaxKw = Number(circuit.panelMaxKw);
        const oversubRatio = Number(circuit.panelOversubRatio);
        const effectiveCapacityKw = panelMaxKw * oversubRatio;

        // Get all circuits on this panel
        const panelCircuits = await db
          .select({
            id: circuits.id,
            voltageV: circuits.voltageV,
            phaseConnections: circuits.phaseConnections,
          })
          .from(circuits)
          .where(eq(circuits.panelId, circuit.panelId));
        const panelCircuitIds = panelCircuits.map((c) => c.id);

        // Get all stations on those circuits (including the one being assigned)
        const stationsOnPanel = await db
          .select({ id: chargingStations.id, circuitId: chargingStations.circuitId })
          .from(chargingStations)
          .where(
            panelCircuitIds.length > 0
              ? and(
                  inArray(chargingStations.circuitId, panelCircuitIds),
                  eq(chargingStations.siteId, siteId),
                  // Conformance test stations draw nothing load management counts.
                  isOperatorStation(),
                )
              : sql`false`,
          );
        const stationDbIds = stationsOnPanel.map((s) => s.id);
        // Include the station being assigned if not already on the panel
        if (!stationDbIds.includes(stationId)) {
          stationDbIds.push(stationId);
        }

        if (stationDbIds.length > 0) {
          // Each station counts by the allocation's rule (the highest connector
          // of each EVSE), each Station Unit held to its budget.
          const [connectorRows, unitBudgets] = await Promise.all([
            db
              .select({
                stationId: evses.stationId,
                evseDbId: evses.id,
                unitId: evses.unitId,
                maxPowerKw: connectors.maxPowerKw,
              })
              .from(connectors)
              .innerJoin(evses, eq(connectors.evseId, evses.id))
              .where(inArray(evses.stationId, stationDbIds)),
            readUnitLoadBudgets(stationDbIds),
          ]);

          const panelVoltageV = circuit.panelVoltageV;
          const panelPhases = circuit.panelPhases;
          const circuitById = new Map(panelCircuits.map((c) => [c.id, c]));
          const stationCircuitId = new Map(stationsOnPanel.map((s) => [s.id, s.circuitId]));
          stationCircuitId.set(stationId, body.circuitId);

          let totalConnectedKw = 0;
          for (const dbId of stationDbIds) {
            const rows = connectorRows.filter((r) => r.stationId === dbId);
            if (rows.length === 0) continue;
            const stationCircuit = circuitById.get(stationCircuitId.get(dbId) ?? '');
            totalConnectedKw += stationConnectedKw(
              rows,
              unitBudgets.filter((b) => b.stationId === dbId),
              stationCircuit == null
                ? undefined
                : effectiveCircuitVoltageV(stationCircuit.voltageV, panelVoltageV, panelPhases),
              circuitConductorPhases(stationCircuit?.phaseConnections, panelPhases),
            );
          }

          if (totalConnectedKw > effectiveCapacityKw) {
            const connectedKw = Number(totalConnectedKw.toFixed(1));
            const allowedKw = Number(effectiveCapacityKw.toFixed(1));
            await reply.status(400).send({
              error: `Total connected capacity (${connectedKw.toFixed(1)} kW) exceeds panel effective capacity (${allowedKw.toFixed(1)} kW)`,
              code: 'OVERSUBSCRIPTION_EXCEEDED',
              details: { connectedKw, allowedKw },
            });
            return;
          }

          if (totalConnectedKw > panelMaxKw) {
            void reply.header('X-Oversubscription-Warning', 'true');
          }
        }
      }

      // The tree writer refuses an assignment that breaks a Local Controller
      // delegation (409 LOCAL_CONTROLLER_CIRCUIT_INVALID).
      const assignedStation = await assignStationCircuit({
        siteId,
        stationDbId: stationId,
        circuitId: body.circuitId,
      });
      if (assignedStation == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      if (assignedStation.before !== assignedStation.after) {
        await writeStationLoadAudit(request, assignedStation.id, {
          before: { circuitId: assignedStation.before },
          after: { circuitId: assignedStation.after },
          notes: assignedStation.after == null ? 'unassigned from circuit' : 'assigned to circuit',
        });
      }

      return {
        id: assignedStation.id,
        stationId: assignedStation.stationId,
        circuitId: assignedStation.after,
      };
    },
  );
}
