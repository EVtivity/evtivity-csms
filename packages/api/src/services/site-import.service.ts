// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { STATION_IDENTITY } from '@evtivity/lib/station-identity';
import type { FastifyBaseLogger } from 'fastify';
import { eq, ilike, and, asc, inArray, sql } from 'drizzle-orm';
import { siteSearchCondition } from '../lib/site-search.js';
import {
  db,
  client,
  recomputeStationAvailability,
  setStationDisabled,
  isOperatorStation,
  siteInsightsSuppressedSql,
  markStationMoved,
  setStationUsesUnits,
  stationUnitsFeatureOnInTx,
  stationUnits,
} from '@evtivity/database';
import { siteNameEq } from '../lib/site-lookup.js';
import {
  sites,
  chargingStations,
  evses,
  connectors,
  vendors,
  insertAudits,
  writeAudit,
  siteAuditLog,
  stationAuditLog,
  siteLoadManagement,
} from '@evtivity/database';
import { connectorNeedsMaxPower, createLogger, csvEscape, hasNoRating } from '@evtivity/lib';
import {
  readSiteImportRow,
  siteImportProblemText,
  type SiteImportCells,
  type SiteImportProblem,
} from '@evtivity/lib/site-import';
import { sendAvailabilityCommand } from '@evtivity/services/availability-command';
import { loadCoveredStations } from '@evtivity/services/maintenance-finish';
import { requestStationMessageRepush } from '@evtivity/services/station-message.service';
import {
  pushStationDataPlanChanges,
  snapshotStationDataPlansByOcppIds,
} from '@evtivity/services/station-data-plan.service';
import { publishStationStatusChanged } from '../lib/station-status-events.js';
import { publishOcpiStationSiteMove } from '../lib/ocpi-location-push.js';
import { announceSiteChanged, announceSitesCreated } from '../lib/site-events.js';
import { siteInScope } from '../lib/site-scope.js';
import { invalidateStationSiteCaches } from '../lib/station-site-invalidation.js';
import { circuitIdAfterSiteChange } from '../lib/station-circuit.js';
import { createStationConfigTemplate } from '../lib/station-config-template.js';
import { applyStationSiteMove } from '@evtivity/services/maintenance.service';
import { handOffStationSimOnSiteMove } from '@evtivity/services/sim-inventory.service';
import { initialSiteAiInsightsSelected } from './ai-insight-scope.service.js';
import { stationUnitsFeatureOffError } from '../lib/station-units-feature.js';
import { inFileOrder } from '../lib/import-row-order.js';
import { reportedFieldChange } from '../lib/station-reported-fields.js';

const moduleLogger = createLogger('site-import');

interface ImportActor {
  actor: 'operator' | 'driver' | 'api_key' | 'system' | 'ocpp';
  actorUserId?: string | null;
  actorDriverId?: string | null;
  actorApiKeyId?: string | null;
  actorLabel?: string | null;
}

const CSV_HEADER =
  'siteName,stationId,stationModel,stationSerialNumber,stationStatus,onboardingStatus,evseId,connectorId,connectorType,maxPowerKw,maxCurrentAmps,stationVendor,stationUsesUnits';

// onboardingStatus column (index 5) is intentionally blank in the template
// rows: it appears in export so operators can audit the current state, but
// the import path silently drops it because onboarding transitions belong to
// the dedicated approve/reject endpoints, not free-form CSV edits.
const TEMPLATE_ROWS = [
  'Downtown Garage,CS-001,PowerCharge 150,SN-12345,available,,1,1,CCS2,150,400,ACME Chargers,false',
  'Downtown Garage,CS-001,PowerCharge 150,SN-12345,available,,1,2,CHAdeMO,50,125,ACME Chargers,false',
  'Downtown Garage,CS-001,PowerCharge 150,SN-12345,available,,2,1,Type2,22,32,ACME Chargers,false',
  'Airport Lot,,,,,,,,,,,,',
];

interface ImportRow {
  siteName: string;
  stationId?: string | undefined;
  stationModel?: string | undefined;
  stationSerialNumber?: string | undefined;
  stationStatus?: 'available' | 'unavailable' | 'faulted' | undefined;
  evseId?: number | undefined;
  connectorId?: number | undefined;
  connectorType?: string | undefined;
  maxPowerKw?: number | undefined;
  maxCurrentAmps?: number | undefined;
  stationVendor?: string | undefined;
  /**
   * The cell text of Uses Station Units: `true` or `false` (any case), empty
   * means off for a new station and unchanged for an existing one.
   */
  stationUsesUnits?: string | undefined;
}

/** The Uses Station Units cell: a boolean, undefined when empty, 'invalid' otherwise. */
export function parseUsesUnitsCell(
  value: string | boolean | undefined,
): boolean | undefined | 'invalid' {
  if (value == null) return undefined;
  if (typeof value === 'boolean') return value;
  const text = value.trim().toLowerCase();
  if (text === '') return undefined;
  if (text === 'true') return true;
  if (text === 'false') return false;
  return 'invalid';
}

export interface ImportResult {
  sitesCreated: number;
  sitesUpdated: number;
  stationsCreated: number;
  stationsUpdated: number;
  evsesCreated: number;
  evsesUpdated: number;
  connectorsCreated: number;
  connectorsUpdated: number;
  /** The problems in English, one line each. */
  errors: string[];
  /** The same problems, for a page that shows them in its own language. */
  problems: SiteImportProblem[];
}

/** The site list filters the export applies, as `GET /v1/sites` does. */
export interface SiteExportFilters {
  city?: string | undefined;
  state?: string | undefined;
  loadManagement?: 'true' | 'false' | undefined;
  aiInsights?: 'in_scope' | 'suppressed' | undefined;
}

export async function exportSitesCsv(
  search?: string,
  siteIds?: string[],
  filters: SiteExportFilters = {},
): Promise<string> {
  const conditions = [];
  if (search) conditions.push(siteSearchCondition(search));
  if (filters.city) conditions.push(ilike(sites.city, filters.city));
  if (filters.state) conditions.push(ilike(sites.state, filters.state));
  if (filters.loadManagement != null) {
    const enabled = sql`coalesce((SELECT ${siteLoadManagement.isEnabled} FROM ${siteLoadManagement} WHERE ${siteLoadManagement.siteId} = ${sites.id}), false)`;
    conditions.push(
      filters.loadManagement === 'true' ? sql`${enabled} = true` : sql`${enabled} = false`,
    );
  }
  if (filters.aiInsights != null) {
    const suppressed = sql`${sql.raw(siteInsightsSuppressedSql('sites'))}`;
    conditions.push(filters.aiInsights === 'suppressed' ? suppressed : sql`NOT ${suppressed}`);
  }
  if (siteIds != null) {
    if (siteIds.length === 0) return CSV_HEADER;
    conditions.push(inArray(sites.id, siteIds));
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const data = await db
    .select({
      siteName: sites.name,
      stationId: chargingStations.stationId,
      stationModel: chargingStations.model,
      stationSerialNumber: chargingStations.serialNumber,
      // The operator's choice, not the computed availability: a firmware,
      // station-reported, or connector state must not come back as an
      // operator disable when the file is imported again.
      stationStatus: sql<string | null>`CASE
        WHEN ${chargingStations.id} IS NULL THEN NULL
        WHEN ${chargingStations.disabledReason} = 'operator' THEN 'unavailable'
        ELSE 'available'
      END`,
      onboardingStatus: chargingStations.onboardingStatus,
      evseId: evses.evseId,
      connectorId: connectors.connectorId,
      connectorType: connectors.connectorType,
      maxPowerKw: connectors.maxPowerKw,
      maxCurrentAmps: connectors.maxCurrentAmps,
      vendorName: vendors.name,
      usesUnits: chargingStations.usesUnits,
    })
    .from(sites)
    // Conformance test stations are never exported.
    .leftJoin(chargingStations, and(eq(chargingStations.siteId, sites.id), isOperatorStation()))
    .leftJoin(vendors, eq(vendors.id, chargingStations.vendorId))
    .leftJoin(evses, eq(evses.stationId, chargingStations.id))
    .leftJoin(connectors, eq(connectors.evseId, evses.id))
    .where(where)
    .orderBy(
      asc(sites.name),
      asc(chargingStations.stationId),
      asc(evses.evseId),
      asc(connectors.connectorId),
    );

  const rows = data.map((row) => {
    return [
      csvEscape(row.siteName),
      csvEscape(row.stationId ?? ''),
      csvEscape(row.stationModel ?? ''),
      csvEscape(row.stationSerialNumber ?? ''),
      csvEscape(row.stationStatus ?? ''),
      csvEscape(row.onboardingStatus ?? ''),
      row.evseId != null ? String(row.evseId) : '',
      row.connectorId != null ? String(row.connectorId) : '',
      // A type the station never reported is no type, so the file imports again.
      csvEscape(row.connectorType === 'Unknown' ? '' : (row.connectorType ?? '')),
      csvEscape(row.maxPowerKw ?? ''),
      row.maxCurrentAmps != null ? String(row.maxCurrentAmps) : '',
      csvEscape(row.vendorName ?? ''),
      row.stationId == null ? '' : String(row.usesUnits === true),
    ].join(',');
  });

  return [CSV_HEADER, ...rows].join('\n');
}

/** Why a row's Uses Station Units value cannot be applied, null when it can. */
async function usesUnitsRefusal(
  tx: ImportTx,
  previous: { id: string; usesUnits: boolean } | null,
  usesUnits: boolean | undefined,
  featureOn: boolean,
): Promise<'unitsOff' | 'unitsInUse' | null> {
  if (usesUnits === true && !featureOn && previous?.usesUnits !== true) {
    return 'unitsOff';
  }
  if (usesUnits === false && previous?.usesUnits === true) {
    const [row] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(stationUnits)
      .where(eq(stationUnits.stationId, previous.id));
    if ((row?.n ?? 0) > 0) return 'unitsInUse';
  }
  return null;
}

/** Turns the switch through the unit writer and keeps the row the audit records current. */
async function applyImportedUsesUnits(
  tx: ImportTx,
  station: { id: string; usesUnits: boolean },
  usesUnits: boolean | undefined,
): Promise<void> {
  if (usesUnits === undefined || station.usesUnits === usesUnits) return;
  const switched = await setStationUsesUnits(station.id, usesUnits, tx);
  if (!switched.ok) {
    // A unit or the setting changed after the check: the import rolls back.
    if (switched.reason === 'feature_off') throw stationUnitsFeatureOffError();
    throw new Error(`Uses Station Units not applied to ${station.id}: ${switched.reason}`);
  }
  station.usesUnits = switched.after;
}

export function exportSitesTemplateCsv(): string {
  return [CSV_HEADER, ...TEMPLATE_ROWS].join('\n');
}

/**
 * The rows that would leave their connector with neither a maximum power nor a maximum current. An
 * empty cell keeps the stored value, so a row may leave out what an existing connector has.
 */
async function rowsWithoutRating(
  entries: ReadonlyArray<{ index: number; row: ImportRow }>,
  updateExisting: boolean,
  allowedSiteIds: string[] | null | undefined,
): Promise<SiteImportProblem[]> {
  const open = entries.filter(
    ({ row }) =>
      row.connectorId != null &&
      hasNoRating({ maxPowerKw: row.maxPowerKw, maxCurrentAmps: row.maxCurrentAmps }),
  );
  if (open.length === 0) return [];
  const stationIds = [...new Set(open.flatMap(({ row }) => row.stationId ?? []))];
  const stored = await db
    .select({
      stationId: chargingStations.stationId,
      evseId: evses.evseId,
      connectorId: connectors.connectorId,
      maxPowerKw: connectors.maxPowerKw,
      maxCurrentAmps: connectors.maxCurrentAmps,
    })
    .from(connectors)
    .innerJoin(evses, eq(evses.id, connectors.evseId))
    .innerJoin(chargingStations, eq(chargingStations.id, evses.stationId))
    .where(
      and(
        inArray(chargingStations.stationId, stationIds),
        // A station of another site looks like one that does not exist.
        allowedSiteIds == null ? undefined : inArray(chargingStations.siteId, allowedSiteIds),
      ),
    );
  return open.flatMap(({ index, row }) => {
    const before = stored.find(
      (c) =>
        c.stationId === row.stationId &&
        c.evseId === row.evseId &&
        c.connectorId === row.connectorId,
    );
    // Without "update existing" the connector stays as it is, and the import says so.
    if (before != null && !updateExisting) return [];
    const after = {
      maxPowerKw: row.maxPowerKw ?? before?.maxPowerKw,
      maxCurrentAmps: row.maxCurrentAmps ?? before?.maxCurrentAmps,
    };
    if (!hasNoRating(after)) return [];
    return {
      row: index + 1,
      reason: 'ratingNeeded' as const,
      column: 'maxPowerKw' as const,
      value: `${row.stationId ?? ''}, EVSE ${String(row.evseId)}`,
      ...(row.connectorId != null && { limit: row.connectorId }),
    };
  });
}

export async function importSitesCsv(
  rows: SiteImportCells[],
  updateExisting: boolean,
  actor?: ImportActor,
  // null means full site access (admin). An array restricts the import to
  // updating sites already in the list; new-site creation is rejected per-row.
  allowedSiteIds?: string[] | null,
  logger?: FastifyBaseLogger,
): Promise<ImportResult> {
  const result: ImportResult = {
    sitesCreated: 0,
    sitesUpdated: 0,
    stationsCreated: 0,
    stationsUpdated: 0,
    evsesCreated: 0,
    evsesUpdated: 0,
    connectorsCreated: 0,
    connectorsUpdated: 0,
    errors: [],
    problems: [],
  };
  const refuse = (problem: SiteImportProblem): void => {
    result.problems.push(problem);
  };

  // Validate rows upfront
  const readRows: Array<{ index: number; row: ImportRow }> = [];
  for (const [i, cells] of rows.entries()) {
    const read = readSiteImportRow(cells);
    if ('problem' in read) {
      refuse({ row: i + 1, ...read.problem });
      continue;
    }
    const row = read.values as ImportRow;

    // A NACS, GB/T or Tesla connector needs its maximum power: it decides AC
    // or DC, and so the tariffs that price it.
    if (connectorNeedsMaxPower(row.connectorType) && row.maxPowerKw == null) {
      refuse({
        row: i + 1,
        reason: 'powerNeeded',
        column: 'maxPowerKw',
        value: row.connectorType ?? '',
      });
      continue;
    }

    if (row.evseId != null && !row.stationId) {
      refuse({ row: i + 1, reason: 'evseWithoutStation', column: 'evseId' });
      continue;
    }

    if (row.connectorId != null && row.evseId == null) {
      refuse({ row: i + 1, reason: 'connectorWithoutEvse', column: 'connectorId' });
      continue;
    }

    if (parseUsesUnitsCell(row.stationUsesUnits) === 'invalid') {
      refuse({ row: i + 1, reason: 'usesUnitsValue', column: 'stationUsesUnits' });
      continue;
    }

    readRows.push({ index: i, row });
  }
  const withoutRating = await rowsWithoutRating(readRows, updateExisting, allowedSiteIds);
  for (const problem of withoutRating) refuse(problem);
  const refusedRows = new Set(withoutRating.map((problem) => problem.row));
  const validRows = readRows.filter(({ index }) => !refusedRows.has(index + 1));

  // Group by siteName
  const siteGroups = new Map<string, Array<{ index: number; row: ImportRow }>>();
  for (const entry of validRows) {
    const key = entry.row.siteName;
    const group = siteGroups.get(key) ?? [];
    group.push(entry);
    siteGroups.set(key, group);
  }

  const stationUuidByStationId = new Map<string, string>();
  // stationStatus per written station: true disables it, false enables it.
  const operatorDisableByUuid = new Map<string, boolean>();
  // Existing stations the import moves to another site (OCPI location push).
  const siteMoves: Array<{ stationUuid: string; fromSiteId: string | null; toSiteId: string }> = [];
  // The data plan and charging kind of the existing stations the import
  // names, so a site move or a connector type change pushes the new values
  // after the commit. New stations get theirs at their first boot.
  const namedStationIds = [
    ...new Set(validRows.map((e) => e.row.stationId).filter((id): id is string => !!id)),
  ];
  const planBefore = await snapshotStationDataPlansByOcppIds(
    namedStationIds,
    logger != null ? { log: logger } : {},
  );
  // A site created while only selected sites are analyzed starts unselected.
  const newSiteAiInsightsSelected = await initialSiteAiInsightsSelected();
  await db.transaction(async (tx) => {
    // Read under the setting lock (held to the commit), so the setting cannot
    // turn off while this import turns a station's switch on.
    const unitsFeatureOn = await stationUnitsFeatureOnInTx(tx);
    const evseUuidByKey = new Map<string, string>();
    const vendorIdByName = new Map<string, string>();

    for (const [siteName, siteRows] of siteGroups) {
      // Case-insensitive existing-site lookup so the import enforces the
      // same uniqueness semantics as POST /v1/sites.
      const [existing] = await tx.select().from(sites).where(siteNameEq(siteName)).limit(1);

      // Restricted operators (allowedSiteIds is an array, not null) cannot
      // create new sites and cannot mutate sites they don't have access to.
      // Reject the whole site group up front so a single CSV upload can't be
      // used to escalate beyond the user's site assignments. A missing site
      // and another site's name get the same message, so the import does not
      // tell which site names exist.
      if (allowedSiteIds != null && (existing == null || !allowedSiteIds.includes(existing.id))) {
        for (const entry of siteRows) {
          refuse({ row: entry.index + 1, reason: 'noSiteAccess', value: siteName });
        }
        continue;
      }

      let siteId: string | null = existing?.id ?? null;
      let siteWritten = false;
      // The site is created, or marked as updated, with the first row of it that is accepted: a
      // file whose rows are all refused leaves no empty site behind.
      const writeSite = async (): Promise<string> => {
        if (siteWritten && siteId != null) return siteId;
        siteWritten = true;
        if (existing != null) {
          // Sent when the import commits: its details or its stations changed.
          announceSiteChanged(existing.id);
          if (updateExisting) {
            const [updated] = await tx
              .update(sites)
              .set({ updatedAt: new Date() })
              .where(eq(sites.id, existing.id))
              .returning();
            result.sitesUpdated++;
            if (actor != null && updated != null) {
              await insertAudits(tx, { table: siteAuditLog, idColumn: 'site_id' }, [
                {
                  entityId: existing.id,
                  entityIdSnapshot: existing.id,
                  action: 'updated',
                  ...actor,
                  before: existing,
                  after: updated,
                  notes: 'CSV import',
                },
              ]);
            }
          }
          return existing.id;
        }
        const [site] = await tx
          .insert(sites)
          .values({ name: siteName, aiInsightsEnabled: newSiteAiInsightsSelected })
          .returning();
        if (site == null) throw new Error(`the site ${siteName} was not created`);
        siteId = site.id;
        result.sitesCreated++;
        if (actor != null) {
          await insertAudits(tx, { table: siteAuditLog, idColumn: 'site_id' }, [
            {
              entityId: site.id,
              entityIdSnapshot: site.id,
              action: 'created',
              ...actor,
              after: site,
              notes: 'CSV import',
            },
          ]);
        }
        return site.id;
      };

      // A row that names only the site: it creates or updates it, or the site is there already.
      const siteOnly = siteRows.find((entry) => !entry.row.stationId);
      if (siteOnly != null) {
        if (existing != null && !updateExisting) {
          refuse({ row: siteOnly.index + 1, reason: 'siteExists', value: siteName });
        } else {
          await writeSite();
        }
      }

      // Process stations within this site
      const stationGroups = new Map<string, Array<{ index: number; row: ImportRow }>>();
      for (const entry of siteRows) {
        if (!entry.row.stationId) continue;
        const group = stationGroups.get(entry.row.stationId) ?? [];
        group.push(entry);
        stationGroups.set(entry.row.stationId, group);
      }

      for (const [stationId, stationRows] of stationGroups) {
        const firstStationRow = stationRows[0];
        if (firstStationRow == null) continue;

        // Resolve vendor
        let vendorId: string | null = null;
        const vendorName = firstStationRow.row.stationVendor;
        if (vendorName) {
          if (vendorIdByName.has(vendorName)) {
            vendorId = vendorIdByName.get(vendorName) ?? null;
          } else {
            // Case-insensitive vendor lookup mirrors siteNameEq so a CSV with
            // "ACME chargers" matches a DB row of "Acme Chargers" instead of
            // surfacing a confusing "vendor not found" per-row error.
            const [vendor] = await tx
              .select({ id: vendors.id })
              .from(vendors)
              .where(sql`LOWER(${vendors.name}) = LOWER(${vendorName})`);
            if (vendor != null) {
              vendorId = vendor.id;
              vendorIdByName.set(vendorName, vendor.id);
            } else {
              refuse({
                row: firstStationRow.index + 1,
                reason: 'vendorUnknown',
                column: 'stationVendor',
                value: vendorName,
              });
            }
          }
        }

        const stationValues: {
          stationId: string;
          model?: string;
          serialNumber?: string;
          vendorId?: string;
        } = {
          stationId,
        };

        if (firstStationRow.row.stationModel) {
          stationValues.model = firstStationRow.row.stationModel;
        }
        if (firstStationRow.row.stationSerialNumber) {
          stationValues.serialNumber = firstStationRow.row.stationSerialNumber;
        }
        if (vendorId) {
          stationValues.vendorId = vendorId;
        }
        const requestedStatus = firstStationRow.row.stationStatus;

        // A station ID is unique across sites. For a restricted operator an
        // existing station outside its sites (or an unsited one) is refused
        // in both paths, so the import can neither move it nor add EVSEs
        // and connectors to it. The message is the same whatever the reason,
        // so it does not say where the station is.
        // Locked, so a boot that reports the model or serial number meanwhile
        // waits and the reported field check below decides on the row it sees.
        const [previous] = await tx
          .select()
          .from(chargingStations)
          .where(eq(chargingStations.stationId, stationId))
          .for('update');
        if (previous != null && !siteInScope(allowedSiteIds ?? null, previous.siteId)) {
          for (const entry of stationRows) {
            refuse({ row: entry.index + 1, reason: 'stationNotImportable', value: stationId });
          }
          continue;
        }

        // A new station needs a name it can connect under; one that exists keeps its name.
        if (previous == null && !STATION_IDENTITY.test(stationId)) {
          for (const entry of stationRows) {
            refuse({
              row: entry.index + 1,
              reason: 'stationIdSigns',
              column: 'stationId',
              value: stationId,
            });
          }
          continue;
        }

        // A local controller and its members keep their site: remove the
        // station from its controller first (plan 8.2).
        if (
          previous != null &&
          updateExisting &&
          previous.siteId !== siteId &&
          (previous.kind === 'local_controller' || previous.localControllerId != null)
        ) {
          for (const entry of stationRows) {
            refuse({ row: entry.index + 1, reason: 'stationInController', value: stationId });
          }
          continue;
        }

        // The model and serial number a station reported at its boot are its
        // own: a row that changes one writes nothing of its station.
        const lockedField =
          previous != null && updateExisting
            ? reportedFieldChange(previous, {
                model: stationValues.model,
                serialNumber: stationValues.serialNumber,
              })
            : null;
        if (lockedField != null) {
          for (const entry of stationRows) {
            refuse({
              row: entry.index + 1,
              reason: 'reportedByStation',
              column: lockedField === 'model' ? 'stationModel' : 'stationSerialNumber',
            });
          }
          continue;
        }

        // Uses Station Units: true needs the Enable Station Units setting; false
        // is refused while the station has units. A refused row writes nothing
        // of its station, so the station keeps its switch.
        const parsedUsesUnits = parseUsesUnitsCell(firstStationRow.row.stationUsesUnits);
        const usesUnits = parsedUsesUnits === 'invalid' ? undefined : parsedUsesUnits;
        if (updateExisting || previous == null) {
          const refusal = await usesUnitsRefusal(tx, previous ?? null, usesUnits, unitsFeatureOn);
          if (refusal != null) {
            for (const entry of stationRows) {
              refuse({ row: entry.index + 1, reason: refusal, column: 'stationUsesUnits' });
            }
            continue;
          }
        }

        if (updateExisting) {
          const siteId = await writeSite();
          const [station] = await tx
            .insert(chargingStations)
            .values({ ...stationValues, siteId })
            .onConflictDoUpdate({
              target: chargingStations.stationId,
              // A station that moves to another site leaves its circuit.
              set: {
                ...stationValues,
                siteId,
                circuitId: circuitIdAfterSiteChange(siteId),
                updatedAt: new Date(),
              },
            })
            .returning();
          if (station != null) {
            stationUuidByStationId.set(stationId, station.id);
            await applyImportedUsesUnits(tx, station, usesUnits);
            await auditImportedStation(tx, actor, previous ?? null, station);
            // A new station gets its bound config template, like POST /v1/stations
            // (idempotent for one that already has it).
            if (previous == null) await createStationConfigTemplate(tx, station);
            if (previous != null && previous.siteId !== siteId) {
              await markStationMoved(tx, station.id);
            }
            // The SIM history so far stays with the old site.
            if (previous != null && previous.siteId !== siteId) {
              await handOffStationSimOnSiteMove(
                station.id,
                previous.siteId,
                {
                  actor: {
                    audit: actor ?? { actor: 'system', actorLabel: 'site-import' },
                    userId: actor?.actorUserId ?? null,
                  },
                  ...(logger != null ? { log: logger } : {}),
                },
                tx,
              );
            }
            if (previous != null && previous.siteId !== siteId) {
              siteMoves.push({
                stationUuid: station.id,
                fromSiteId: previous.siteId,
                toSiteId: siteId,
              });
            }
            if (requestedStatus != null) {
              operatorDisableByUuid.set(station.id, requestedStatus === 'unavailable');
            }
            if (station.createdAt.getTime() === station.updatedAt.getTime()) {
              result.stationsCreated++;
            } else {
              result.stationsUpdated++;
            }
          }
        } else {
          if (previous != null) {
            stationUuidByStationId.set(stationId, previous.id);
            refuse({
              row: firstStationRow.index + 1,
              reason: 'stationExists',
              value: stationId,
            });
          } else {
            const [station] = await tx
              .insert(chargingStations)
              .values({ ...stationValues, siteId: await writeSite() })
              .returning();
            if (station != null) {
              stationUuidByStationId.set(stationId, station.id);
              await applyImportedUsesUnits(tx, station, usesUnits);
              await auditImportedStation(tx, actor, null, station);
              await createStationConfigTemplate(tx, station);
              if (requestedStatus != null) {
                operatorDisableByUuid.set(station.id, requestedStatus === 'unavailable');
              }
              result.stationsCreated++;
            }
          }
        }

        // Process EVSEs within this station
        const evseGroups = new Map<number, Array<{ index: number; row: ImportRow }>>();
        for (const entry of stationRows) {
          if (entry.row.evseId == null) continue;
          const group = evseGroups.get(entry.row.evseId) ?? [];
          group.push(entry);
          evseGroups.set(entry.row.evseId, group);
        }

        for (const [evseId, evseRows] of evseGroups) {
          const stationUuid = stationUuidByStationId.get(stationId);
          if (stationUuid == null) continue;

          if (updateExisting) {
            const [existing] = await tx
              .select({ id: evses.id })
              .from(evses)
              .where(and(eq(evses.stationId, stationUuid), eq(evses.evseId, evseId)));
            if (existing != null) {
              await tx
                .update(evses)
                .set({ updatedAt: new Date() })
                .where(eq(evses.id, existing.id));
              evseUuidByKey.set(`${stationId}:${String(evseId)}`, existing.id);
              result.evsesUpdated++;
            } else {
              const [evse] = await tx
                .insert(evses)
                .values({ stationId: stationUuid, evseId })
                .returning({ id: evses.id });
              if (evse != null) {
                evseUuidByKey.set(`${stationId}:${String(evseId)}`, evse.id);
                result.evsesCreated++;
              }
            }
          } else {
            const [existing] = await tx
              .select({ id: evses.id })
              .from(evses)
              .where(and(eq(evses.stationId, stationUuid), eq(evses.evseId, evseId)));
            if (existing != null) {
              evseUuidByKey.set(`${stationId}:${String(evseId)}`, existing.id);
              refuse({
                row: evseRows[0] == null ? null : evseRows[0].index + 1,
                reason: 'evseExists',
                value: stationId,
                limit: evseId,
              });
            } else {
              const [evse] = await tx
                .insert(evses)
                .values({ stationId: stationUuid, evseId })
                .returning({ id: evses.id });
              if (evse != null) {
                evseUuidByKey.set(`${stationId}:${String(evseId)}`, evse.id);
                result.evsesCreated++;
              }
            }
          }

          // Process connectors within this EVSE
          for (const entry of evseRows) {
            if (entry.row.connectorId == null) continue;

            const evseUuid = evseUuidByKey.get(`${stationId}:${String(evseId)}`);
            if (evseUuid == null) continue;

            const connectorValues: {
              evseId: string;
              connectorId: number;
              connectorType?: string;
              maxPowerKw?: string;
              maxCurrentAmps?: number;
            } = {
              evseId: evseUuid,
              connectorId: entry.row.connectorId,
            };

            if (entry.row.connectorType) {
              connectorValues.connectorType = entry.row.connectorType;
            }
            if (entry.row.maxPowerKw != null) {
              connectorValues.maxPowerKw = String(entry.row.maxPowerKw);
            }
            if (entry.row.maxCurrentAmps != null) {
              connectorValues.maxCurrentAmps = entry.row.maxCurrentAmps;
            }

            if (updateExisting) {
              const [existing] = await tx
                .select({ id: connectors.id })
                .from(connectors)
                .where(
                  and(
                    eq(connectors.evseId, evseUuid),
                    eq(connectors.connectorId, entry.row.connectorId),
                  ),
                );
              if (existing != null) {
                const updateSet: {
                  updatedAt: Date;
                  connectorType?: string;
                  maxPowerKw?: string;
                  maxCurrentAmps?: number;
                } = { updatedAt: new Date() };
                if (entry.row.connectorType) {
                  updateSet.connectorType = entry.row.connectorType;
                }
                if (entry.row.maxPowerKw != null) {
                  updateSet.maxPowerKw = String(entry.row.maxPowerKw);
                }
                if (entry.row.maxCurrentAmps != null) {
                  updateSet.maxCurrentAmps = entry.row.maxCurrentAmps;
                }
                await tx.update(connectors).set(updateSet).where(eq(connectors.id, existing.id));
                result.connectorsUpdated++;
              } else {
                await tx.insert(connectors).values(connectorValues);
                result.connectorsCreated++;
              }
            } else {
              const [existing] = await tx
                .select({ id: connectors.id })
                .from(connectors)
                .where(
                  and(
                    eq(connectors.evseId, evseUuid),
                    eq(connectors.connectorId, entry.row.connectorId),
                  ),
                );
              if (existing != null) {
                refuse({
                  row: entry.index + 1,
                  reason: 'connectorExists',
                  value: `${stationId}, EVSE ${String(evseId)}`,
                  limit: entry.row.connectorId,
                });
              } else {
                await tx.insert(connectors).values(connectorValues);
                result.connectorsCreated++;
              }
            }
          }
        }
      }
    }
  });

  // First of all: the next start of a moved station follows its new site.
  if (siteMoves.length > 0) await invalidateStationSiteCaches(logger ?? moduleLogger);
  if (result.sitesCreated > 0) announceSitesCreated();
  await pushStationDataPlanChanges(planBefore, logger != null ? { log: logger } : {});
  await applyImportedAvailability(
    [...stationUuidByStationId.values()],
    operatorDisableByUuid,
    actor,
    logger,
  );
  for (const move of siteMoves) {
    await publishOcpiStationSiteMove(move.stationUuid, move.fromSiteId, move.toSiteId, logger);
    // The site sets the station's display language and can change its tariff.
    if (logger != null) {
      await requestStationMessageRepush(logger, { stationId: move.stationUuid });
    }
    // The old site's active maintenance window releases the station and the
    // new site's applies (fail-open: the move is stored).
    try {
      await applyStationSiteMove(move.stationUuid, move.fromSiteId, move.toSiteId, {
        type: actor?.actor === 'operator' ? 'operator' : 'system',
        userId: actor?.actorUserId ?? null,
        label: 'CSV import',
      });
    } catch (err) {
      logger?.warn(
        { err, stationId: move.stationUuid },
        'Maintenance hand-off of a moved station failed',
      );
    }
  }

  const problems = inFileOrder(result.problems);
  return { ...result, problems, errors: problems.map(siteImportProblemText) };
}

type StationRow = typeof chargingStations.$inferSelect;
type ImportTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// A station the import created or changed gets its station audit row, as the
// station routes write one (insertAudits redacts the password hash).
async function auditImportedStation(
  tx: ImportTx,
  actor: ImportActor | undefined,
  before: StationRow | null,
  after: StationRow,
): Promise<void> {
  if (actor == null) return;
  await insertAudits(tx, { table: stationAuditLog, idColumn: 'station_id' }, [
    {
      entityId: after.id,
      entityIdSnapshot: after.id,
      action: before == null ? 'created' : 'updated',
      ...actor,
      before,
      after,
      notes: 'CSV import',
    },
  ]);
}

// After the import commits: apply each station's stationStatus through the
// station status entry point, tell online stations, and publish the change.
// `unavailable` is an operator disable and `available` (or `faulted`, which is
// computed) removes it. A security disable is never changed here, and a
// station whose disable already matches is left alone, so an exported file
// imports without side effects. Other stations get a recompute for their new
// connectors.
async function applyImportedAvailability(
  stationUuids: string[],
  operatorDisableByUuid: Map<string, boolean>,
  actor: ImportActor | undefined,
  logger: FastifyBaseLogger | undefined,
): Promise<void> {
  if (stationUuids.length === 0) return;
  const current = await db
    .select({
      id: chargingStations.id,
      stationId: chargingStations.stationId,
      siteId: chargingStations.siteId,
      isOnline: chargingStations.isOnline,
      disabledReason: chargingStations.disabledReason,
    })
    .from(chargingStations)
    .where(inArray(chargingStations.id, stationUuids));

  for (const station of current) {
    const wantDisabled = operatorDisableByUuid.get(station.id);
    const disableChanges =
      wantDisabled != null &&
      station.disabledReason !== 'security' &&
      wantDisabled !== (station.disabledReason === 'operator');

    if (!disableChanges) {
      const { availabilityChanged } = await recomputeStationAvailability(client, station.id);
      if (availabilityChanged) await publishStationStatusChanged(station, logger);
      continue;
    }

    const nextReason = wantDisabled ? 'operator' : null;
    await setStationDisabled(client, station.id, nextReason);
    // A running window that covers the station gives it back at its end.
    const heldByWindow = !wantDisabled && (await loadCoveredStations([station.id])).has(station.id);
    if (station.isOnline && !heldByWindow) {
      void sendAvailabilityCommand(
        station.stationId,
        wantDisabled ? 'Inoperative' : 'Operative',
        logger,
      );
    }
    if (actor != null) {
      await writeAudit(
        { table: stationAuditLog, idColumn: 'station_id' },
        {
          entityId: station.id,
          entityIdSnapshot: station.id,
          action: 'availability_changed',
          ...actor,
          before: { disabledReason: station.disabledReason },
          after: { disabledReason: nextReason },
          notes: 'CSV import',
        },
        db,
        logger,
      );
    }
    await publishStationStatusChanged(station, logger);
  }
}
