// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Local Controllers of the demo (owner request 2026-12-15): three demo sites
// get a registered controller with a few member stations, and the first site
// a delegated panel. The database package cannot import the API's controller
// service, so this module keeps its rules: a controller is a station row of
// kind local_controller with its local_controllers row at the site; members
// are stations of that site on security profile 2 or 3 and of no other
// controller; the delegated panel holds every member and only members, on a
// site that does not use Departure Aware. Every write has its station audit
// row, like the service writes. A demo controller registers on security
// profile 2 with the demo commissioning password, like the demo stations'
// published `password`: a profile 3 controller needs a client certificate the
// CSMS has no way to register before its first connection, so a real
// controller process could not connect to the demo.
//
// The members are the demo's profile 2 and 3 stations. The CSMS accepts a
// member that connects directly (a station falls back to its old connection,
// F47), so the simulator stations keep connecting and charging as before;
// the demo controllers have no running process and stay offline.
//
// A rerun adds nothing once three demo controllers exist (found by their audit
// notes), and never moves a station an operator moved.

import type postgres from 'postgres';
import argon2 from 'argon2';
import { STATION_PASSWORD_HASH_OPTIONS } from '@evtivity/lib';
import { isDcConnector } from '@evtivity/lib/connector-power';
import { computeMaxContinuousKw } from '@evtivity/load-rules/load-allocation';
import {
  localControllerFunctionsValue,
  parseLocalControllerFunctions,
} from '@evtivity/lib/local-controller-functions';
import { writeAudit, type AuditActor } from './lib/audit.js';
import { createId } from './lib/id.js';
import { eq } from 'drizzle-orm';
import {
  assignStationCircuit,
  createCircuit,
  createPanel,
  setPanelLocalController,
  updateCircuit,
  updatePanel,
} from './lib/load-management-tree.js';
import { siteAuditLog, stationAuditLog } from './schema/audit.js';
import { circuits, panels } from './schema/load-management.js';

/** How many demo controllers the demo has. */
export const DEMO_LOCAL_CONTROLLER_COUNT = 3;

/** Most members a demo controller gets. */
export const DEMO_LOCAL_CONTROLLER_MEMBERS = 4;

/** The audit notes that mark a demo controller. */
export const DEMO_LOCAL_CONTROLLER_NOTES = 'Demo data: local controller registered';

/**
 * The breaker of a demo controller zone (owner request 2026-12-15): about 27.7 kW at
 * 230 V three-phase, so two 22 kW members charging at once share it and the
 * controller's budget limits them.
 */
export const DEMO_LOCAL_CONTROLLER_ZONE_AMPS = 40;

/** The audit notes of the site load management a demo controller zone turned on. */
export const DEMO_LOCAL_CONTROLLER_LM_NOTES =
  'Demo data: load management on for the local controller zone';

/** The strategies a delegating site may use (as the controller service allows). */
const ZONE_STRATEGIES = new Set(['equal_share', 'priority_based']);

/** The reported version of a demo controller, inside the compatible range. */
export const DEMO_LOCAL_CONTROLLER_VERSION = '0.1.0';

/**
 * The commissioning password of the demo controllers' own connection (security
 * profile 2). Demo data, public like the demo stations' `password`; 16 to 40
 * station password characters as the controller registration requires.
 */
export const DEMO_LOCAL_CONTROLLER_PASSWORD = 'demo-local-controller-2026';

export interface DemoLocalControllerCounts {
  controllers: number;
  members: number;
  delegatedPanels: number;
  /** Demo controllers an earlier seed left on profile 3 without a credential, moved to profile 2. */
  passwordsSet: number;
  /** Delegating demo controllers that got LocalLoadBalancing in their configured functions. */
  zoneFunctionsSet: number;
  /** Demo controller sites that got a zone (or its demo capacity) and load management on. */
  zonesSet: number;
}

interface Ctx {
  actorUserId: string | null;
}

function actorOf(ctx: Ctx): { actor: AuditActor; actorUserId: string | null } {
  return { actor: ctx.actorUserId != null ? 'operator' : 'system', actorUserId: ctx.actorUserId };
}

/** `Hospital Complex` to `hospital-complex`. */
export function siteSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'site'
  );
}

async function auditStation(
  ctx: Ctx,
  stationDbId: string,
  snapshot: string,
  action: 'created' | 'updated',
  change: { before?: unknown; after?: unknown; notes: string },
): Promise<void> {
  await writeAudit(
    { table: stationAuditLog, idColumn: 'station_id' },
    {
      entityId: stationDbId,
      entityIdSnapshot: snapshot,
      action,
      ...actorOf(ctx),
      before: change.before ?? null,
      after: change.after ?? null,
      notes: change.notes,
    },
  );
}

interface Candidate {
  id: string;
  station_id: string;
  circuit_id: string | null;
  panel_id: string | null;
  /** The voltage and phases of the station's panel, for the zone it would join. */
  panel_voltage_v: number | null;
  panel_phases: number | null;
  /** The in-service connectors: type and rating. */
  connectors: { connectorType: string | null; maxPowerKw: string | number | null }[];
}

/**
 * The continuous capacity of a demo zone under a panel, kW: the demo breaker at
 * the panel's voltage and phases, at 80 percent (the lower Continuous Load).
 */
export function demoZoneCapacityKw(voltageV: number, phases: number): number {
  return computeMaxContinuousKw(DEMO_LOCAL_CONTROLLER_ZONE_AMPS, voltageV, phases, 80);
}

/**
 * True when a station belongs in a demo zone (owner decision 2026-12-16): AC
 * only, and no connector rated above the zone's capacity, so a car charging
 * alone gets its full rating. A zone capacity that is not known checks AC only.
 */
export function fitsDemoZone(
  connectors: readonly { connectorType: string | null; maxPowerKw: string | number | null }[],
  zoneKw: number | null,
): boolean {
  if (connectors.some((c) => isDcConnector(c))) return false;
  if (zoneKw == null) return true;
  return connectors.every((c) => c.maxPowerKw == null || Number(c.maxPowerKw) <= zoneKw);
}

function candidateFits(c: Candidate, zoneKw?: number | null): boolean {
  const kw =
    zoneKw !== undefined
      ? zoneKw
      : c.panel_voltage_v != null && c.panel_phases != null
        ? demoZoneCapacityKw(c.panel_voltage_v, c.panel_phases)
        : null;
  return fitsDemoZone(c.connectors, kw);
}

const CANDIDATE_COLUMNS = (sql: postgres.Sql) => sql`
  cs.id, cs.station_id, cs.circuit_id, c.panel_id,
  p.voltage_v AS panel_voltage_v, p.phases AS panel_phases,
  COALESCE((SELECT json_agg(json_build_object('connectorType', k.connector_type,
      'maxPowerKw', k.max_power_kw))
    FROM evses e JOIN connectors k ON k.evse_id = e.id
    WHERE e.station_id = cs.id AND e.retired_at IS NULL AND k.retired_at IS NULL), '[]'::json)
    AS connectors
`;

/**
 * A demo station whose simulator is off stays offline: it never joins a
 * controller, so the zone feeder (a load managed circuit) holds no station
 * that no limit can reach (seedDemoOfflineStationsOffCircuits).
 */
const SIMULATOR_NOT_OFF = (sql: postgres.Sql) => sql`
  NOT EXISTS (SELECT 1 FROM css_stations css
    WHERE css.station_id = cs.station_id AND NOT css.enabled)
`;

/**
 * Profile 2 and 3 stations of the site that can join a controller and fit a
 * demo zone (AC only, rated within the zone), by identity. A station whose
 * simulator is off is left out.
 */
async function eligibleStations(sql: postgres.Sql, siteId: string): Promise<Candidate[]> {
  const rows = await sql<Candidate[]>`
    SELECT ${CANDIDATE_COLUMNS(sql)}
    FROM charging_stations cs
    LEFT JOIN circuits c ON c.id = cs.circuit_id
    LEFT JOIN panels p ON p.id = c.panel_id
    WHERE cs.site_id = ${siteId} AND cs.kind = 'station' AND NOT cs.is_conformance
      AND cs.security_profile IN (2, 3) AND cs.local_controller_id IS NULL
      AND ${SIMULATOR_NOT_OFF(sql)}
    ORDER BY cs.station_id
  `;
  return rows.filter((c) => candidateFits(c));
}

/**
 * The members of the delegated site: the stations on the direct circuits of
 * the panel that holds the most eligible stations, so they move together onto
 * one new sub-panel of it.
 */
function delegationGroup(
  candidates: Candidate[],
): { panelId: string; members: Candidate[] } | null {
  const byPanel = new Map<string, Candidate[]>();
  for (const c of candidates) {
    if (c.panel_id == null) continue;
    byPanel.set(c.panel_id, [...(byPanel.get(c.panel_id) ?? []), c]);
  }
  let best: { panelId: string; members: Candidate[] } | null = null;
  for (const [panelId, members] of [...byPanel.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (best == null || members.length > best.members.length) best = { panelId, members };
  }
  return best == null
    ? null
    : { panelId: best.panelId, members: best.members.slice(0, DEMO_LOCAL_CONTROLLER_MEMBERS) };
}

async function registerController(
  sql: postgres.Sql,
  ctx: Ctx,
  site: { id: string; name: string },
): Promise<{ id: string; stationId: string }> {
  const slug = siteSlug(site.name);
  const stationId = `LC-${slug.toUpperCase()}-01`.slice(0, 36);
  const dnsName = `lc01.${slug}.example.com`;
  const id = createId('station');
  const passwordHash = await argon2.hash(DEMO_LOCAL_CONTROLLER_PASSWORD, {
    ...STATION_PASSWORD_HASH_OPTIONS,
  });
  await sql.begin(async (tx) => {
    await tx`
      INSERT INTO charging_stations (id, station_id, site_id, kind, security_profile,
        basic_auth_password_hash, onboarding_status, ocpp_protocol, portal_listed,
        reservations_enabled, model, firmware_version)
      VALUES (${id}, ${stationId}, ${site.id}, 'local_controller', 2, ${passwordHash},
        'accepted', 'ocpp2.1', false, false, 'EVtivity Local Controller',
        ${DEMO_LOCAL_CONTROLLER_VERSION})
    `;
    await tx`INSERT INTO local_controllers (station_id, dns_name) VALUES (${id}, ${dnsName})`;
  });
  await auditStation(ctx, id, stationId, 'created', {
    after: { kind: 'local_controller', stationId, siteId: site.id, dnsName, securityProfile: 2 },
    notes: DEMO_LOCAL_CONTROLLER_NOTES,
  });
  return { id, stationId };
}

async function joinMember(
  sql: postgres.Sql,
  ctx: Ctx,
  controller: { id: string; stationId: string },
  member: Candidate,
): Promise<boolean> {
  const rows = await sql`
    UPDATE charging_stations SET local_controller_id = ${controller.id}, updated_at = now()
    WHERE id = ${member.id} AND local_controller_id IS NULL AND kind = 'station'
    RETURNING id
  `;
  if (rows.length === 0) return false;
  await auditStation(ctx, member.id, member.station_id, 'updated', {
    before: { localControllerId: null },
    after: { localControllerId: controller.id },
    notes: `Demo data: joined local controller ${controller.stationId}`,
  });
  await auditStation(ctx, controller.id, controller.stationId, 'updated', {
    notes: `Demo data: member ${member.station_id} added`,
  });
  return true;
}

/**
 * Moves the group onto a new sub-panel of their panel and delegates it to the
 * controller. The sub-panel and its circuit take the parent's rating, voltage
 * and phases, so load management bounds the stations as before.
 */
async function delegateGroup(
  sql: postgres.Sql,
  ctx: Ctx,
  siteId: string,
  controller: { id: string; stationId: string },
  group: { panelId: string; members: Candidate[] },
  zoneAmps?: number,
): Promise<boolean> {
  const [parent] = await sql<{ breaker_rating_amps: number; voltage_v: number; phases: number }[]>`
    SELECT breaker_rating_amps, voltage_v, phases FROM panels WHERE id = ${group.panelId}
  `;
  if (parent == null) return false;
  const rating = zoneAmps ?? parent.breaker_rating_amps;
  const treeCtx = { ...actorOf(ctx), notes: 'Demo data: local controller zone' };
  const panel = await createPanel(
    {
      siteId,
      parentPanelId: group.panelId,
      name: `${controller.stationId} Zone`,
      breakerRatingAmps: rating,
      voltageV: parent.voltage_v,
      phases: parent.phases,
      safetyMarginKw: '0',
      oversubscriptionRatio: '1',
      sortOrder: 99,
    },
    treeCtx,
  );
  if (panel == null) return false;
  const circuit = await createCircuit(
    siteId,
    {
      panelId: panel.id,
      name: `${controller.stationId} Feeder`,
      breakerRatingAmps: rating,
      phaseConnections: null,
      sortOrder: 0,
    },
    treeCtx,
  );
  if (circuit == null) return false;
  for (const member of group.members) {
    const moved = await assignStationCircuit({
      siteId,
      stationDbId: member.id,
      circuitId: circuit.id,
    });
    if (moved != null && moved.before !== moved.after) {
      await auditStation(ctx, member.id, member.station_id, 'updated', {
        before: { circuitId: moved.before },
        after: { circuitId: moved.after },
        notes: 'Demo data: moved to the local controller zone',
      });
    }
  }
  await setPanelLocalController(sql, controller.id, panel.id);
  await auditStation(ctx, controller.id, controller.stationId, 'updated', {
    before: { delegatedPanelId: null },
    after: { delegatedPanelId: panel.id },
    notes: 'Demo data: panel delegated',
  });
  return true;
}

/**
 * Moves the demo controllers an earlier seed registered on profile 3 without
 * any credential (no password and no active ChargingStationCertificate) to
 * profile 2 with the demo commissioning password, audited. A controller an
 * operator gave a certificate or a password keeps it.
 */
async function setDemoPasswords(sql: postgres.Sql, ctx: Ctx): Promise<number> {
  const rows = await sql<{ id: string; station_id: string }[]>`
    SELECT cs.id, cs.station_id FROM charging_stations cs
    WHERE cs.kind = 'local_controller' AND cs.security_profile = 3
      AND cs.basic_auth_password_hash IS NULL
      AND EXISTS (SELECT 1 FROM station_audit_log a
        WHERE a.station_id = cs.id AND a.notes = ${DEMO_LOCAL_CONTROLLER_NOTES})
      AND NOT EXISTS (SELECT 1 FROM station_certificates sc
        WHERE sc.station_id = cs.id AND sc.status = 'active'
          AND sc.certificate_type = 'ChargingStationCertificate')
    ORDER BY cs.station_id
  `;
  if (rows.length === 0) return 0;
  const passwordHash = await argon2.hash(DEMO_LOCAL_CONTROLLER_PASSWORD, {
    ...STATION_PASSWORD_HASH_OPTIONS,
  });
  let changed = 0;
  for (const row of rows) {
    const updated = await sql`
      UPDATE charging_stations SET security_profile = 2,
        basic_auth_password_hash = ${passwordHash}, updated_at = now()
      WHERE id = ${row.id} AND security_profile = 3 AND basic_auth_password_hash IS NULL
      RETURNING id
    `;
    if (updated.length === 0) continue;
    changed++;
    await auditStation(ctx, row.id, row.station_id, 'updated', {
      before: { securityProfile: 3 },
      after: { securityProfile: 2 },
      notes: 'Demo data: local controller commissioning password set',
    });
  }
  return changed;
}

/**
 * Adds LocalLoadBalancing to the configured functions of every demo
 * controller with a delegated panel, Proxy dropped beside it, as the
 * service's delegation change does (`afterDelegationChange`): without it the
 * controller does not run the zone. Also for an install an earlier seed
 * delegated without it. Sent to the controller at its next boot.
 */
async function ensureDemoZoneFunctions(sql: postgres.Sql, ctx: Ctx): Promise<number> {
  const rows = await sql<{ id: string; station_id: string; configured_functions: string | null }[]>`
    SELECT cs.id, cs.station_id, lc.configured_functions
    FROM charging_stations cs
    JOIN local_controllers lc ON lc.station_id = cs.id
    WHERE cs.kind = 'local_controller'
      AND EXISTS (SELECT 1 FROM panels p WHERE p.local_controller_id = cs.id)
      AND EXISTS (SELECT 1 FROM station_audit_log a
        WHERE a.station_id = cs.id AND a.notes = ${DEMO_LOCAL_CONTROLLER_NOTES})
    ORDER BY cs.station_id
  `;
  let changed = 0;
  for (const row of rows) {
    const current = parseLocalControllerFunctions(row.configured_functions).filter(
      (fn) => fn !== 'Proxy' && fn !== 'LocalLoadBalancing',
    );
    const next = localControllerFunctionsValue([...current, 'LocalLoadBalancing']);
    if (next == null || next === row.configured_functions) continue;
    await sql`
      UPDATE local_controllers SET configured_functions = ${next}, updated_at = now()
      WHERE station_id = ${row.id}
    `;
    changed++;
    await auditStation(ctx, row.id, row.station_id, 'updated', {
      before: { configuredFunctions: row.configured_functions },
      after: { configuredFunctions: next },
      notes: 'Demo data: local load balancing function configured',
    });
  }
  return changed;
}

/** The members of a controller, with their circuit and its panel. */
async function membersOf(sql: postgres.Sql, controllerId: string): Promise<Candidate[]> {
  return sql<Candidate[]>`
    SELECT ${CANDIDATE_COLUMNS(sql)}
    FROM charging_stations cs
    LEFT JOIN circuits c ON c.id = cs.circuit_id
    LEFT JOIN panels p ON p.id = c.panel_id
    WHERE cs.local_controller_id = ${controllerId} AND cs.kind = 'station'
    ORDER BY cs.station_id
  `;
}

/** Where the demo simulators connect when they are no member (the base seed's TLS target). */
const DEMO_DIRECT_TARGET_URL = process.env['SEED_CSS_TLS_TARGET_URL'] ?? 'wss://ocpp:8443';

/**
 * Ends a demo member's membership because it does not fit its zone (a DC charger
 * an earlier seed put in a small zone): the membership first, then the station
 * back to the circuit it left for the zone (else a circuit of the zone's parent
 * panel), like Connect Directly; its simulator connects to the CSMS again.
 */
async function releaseMember(
  sql: postgres.Sql,
  ctx: Ctx,
  controller: { id: string; stationId: string },
  member: Candidate,
  siteId: string,
  zone: { panelId: string; parentPanelId: string | null } | null,
): Promise<boolean> {
  const rows = await sql`
    UPDATE charging_stations SET local_controller_id = NULL, updated_at = now()
    WHERE id = ${member.id} AND local_controller_id = ${controller.id}
    RETURNING id
  `;
  if (rows.length === 0) return false;
  await auditStation(ctx, member.id, member.station_id, 'updated', {
    before: { localControllerId: controller.id },
    after: { localControllerId: null },
    notes: `Demo data: left local controller ${controller.stationId}, it does not fit the zone`,
  });
  await auditStation(ctx, controller.id, controller.stationId, 'updated', {
    notes: `Demo data: member ${member.station_id} removed`,
  });
  // The simulator follows Connect Directly: back to the CSMS from the controller's URL.
  await sql`
    UPDATE css_stations SET target_url = ${DEMO_DIRECT_TARGET_URL}, updated_at = now()
    WHERE station_id = ${member.station_id}
      AND target_url LIKE 'wss://lc%' AND target_url <> ${DEMO_DIRECT_TARGET_URL}
  `;
  if (zone == null || member.panel_id !== zone.panelId) return true;
  // The circuit it left for the zone: none when it had none, a circuit of the site
  // outside the zone when it still exists, else a circuit of the zone's parent panel.
  const [moved] = await sql<{ circuit_id: string | null; valid: boolean }[]>`
    SELECT a.before->>'circuitId' AS circuit_id,
      EXISTS (SELECT 1 FROM circuits c JOIN panels p ON p.id = c.panel_id
        WHERE c.id = a.before->>'circuitId' AND p.site_id = ${siteId}
          AND p.id <> ${zone.panelId}) AS valid
    FROM station_audit_log a
    WHERE a.station_id = ${member.id} AND a.notes = 'Demo data: moved to the local controller zone'
    ORDER BY a.created_at DESC LIMIT 1
  `;
  const [fallback] =
    (moved == null || (moved.circuit_id != null && !moved.valid)) && zone.parentPanelId != null
      ? await sql<{ circuit_id: string }[]>`
          SELECT id AS circuit_id FROM circuits WHERE panel_id = ${zone.parentPanelId}
          ORDER BY sort_order, created_at, id LIMIT 1
        `
      : [];
  const target =
    moved != null && moved.circuit_id == null
      ? null
      : moved?.valid === true
        ? moved.circuit_id
        : (fallback?.circuit_id ?? null);
  const result = await assignStationCircuit({ siteId, stationDbId: member.id, circuitId: target });
  if (result != null && result.before !== result.after) {
    await auditStation(ctx, member.id, member.station_id, 'updated', {
      before: { circuitId: result.before },
      after: { circuitId: result.after },
      notes: 'Demo data: moved out of the local controller zone',
    });
  }
  return true;
}

/**
 * The zone of an earlier seed with members that do not fit it (DC chargers, a
 * rating above the zone): they leave, and fitting AC stations of the site join
 * in their place, onto the zone feeder (owner decision 2026-12-16).
 */
async function replaceUnfitMembers(
  sql: postgres.Sql,
  ctx: Ctx,
  controller: { id: string; stationId: string },
  siteId: string,
  zonePanelId: string,
): Promise<boolean> {
  const [zone] = await sql<
    { parent_panel_id: string | null; feeder_id: string | null; feeder_kw: string | null }[]
  >`
    SELECT p.parent_panel_id,
      (SELECT c.id FROM circuits c WHERE c.panel_id = p.id ORDER BY c.sort_order, c.id LIMIT 1)
        AS feeder_id,
      (SELECT c.max_continuous_kw FROM circuits c WHERE c.panel_id = p.id
        ORDER BY c.sort_order, c.id LIMIT 1) AS feeder_kw
    FROM panels p WHERE p.id = ${zonePanelId}
  `;
  if (zone?.feeder_id == null || zone.feeder_kw == null) return false;
  const zoneKw = Number(zone.feeder_kw);
  const members = await membersOf(sql, controller.id);
  const unfit = members.filter((m) => !candidateFits(m, zoneKw));
  if (unfit.length === 0) return false;
  for (const member of unfit) {
    await releaseMember(sql, ctx, controller, member, siteId, {
      panelId: zonePanelId,
      parentPanelId: zone.parent_panel_id,
    });
  }
  const room = DEMO_LOCAL_CONTROLLER_MEMBERS - (members.length - unfit.length);
  const released = new Set(unfit.map((m) => m.id));
  // A station joins in a member's place only when it charges under load management
  // today (on a circuit) and its simulator runs, so the zone keeps live members.
  const running = new Set(
    (
      await sql<{ id: string }[]>`
        SELECT cs.id FROM charging_stations cs
        JOIN css_stations css ON css.station_id = cs.station_id AND css.enabled
        WHERE cs.site_id = ${siteId} AND cs.circuit_id IS NOT NULL`
    ).map((r) => r.id),
  );
  const joining = (await eligibleStations(sql, siteId))
    .filter((c) => !released.has(c.id) && running.has(c.id) && candidateFits(c, zoneKw))
    .slice(0, Math.max(0, room));
  for (const station of joining) {
    if (!(await joinMember(sql, ctx, controller, station))) continue;
    const moved = await assignStationCircuit({
      siteId,
      stationDbId: station.id,
      circuitId: zone.feeder_id,
    });
    if (moved != null && moved.before !== moved.after) {
      await auditStation(ctx, station.id, station.station_id, 'updated', {
        before: { circuitId: moved.before },
        after: { circuitId: moved.after },
        notes: 'Demo data: moved to the local controller zone',
      });
    }
  }
  return true;
}

/**
 * Gives every demo controller a delegated zone and its site load management
 * (owner request 2026-12-15): a controller without a delegated panel gets a
 * zone sub-panel of DEMO_LOCAL_CONTROLLER_ZONE_AMPS under the panel holding
 * most of its members, its members moved onto the zone feeder; a zone an
 * earlier seed created at its parent's rating gets the demo rating. The site's
 * load management turns on once (marked by its audit notes, so an operator's
 * later change stays), on its strategy when the controller zone allows it,
 * else Equal Share. A Departure Aware site is left as it is.
 */
async function ensureDemoZones(sql: postgres.Sql, ctx: Ctx): Promise<number> {
  const controllers = await sql<
    {
      id: string;
      station_id: string;
      site_id: string;
      strategy: string | null;
      zone_panel_id: string | null;
    }[]
  >`
    SELECT cs.id, cs.station_id, cs.site_id, lm.strategy,
      (SELECT p.id FROM panels p WHERE p.local_controller_id = cs.id) AS zone_panel_id
    FROM charging_stations cs
    LEFT JOIN site_load_management lm ON lm.site_id = cs.site_id
    WHERE cs.kind = 'local_controller'
      AND EXISTS (SELECT 1 FROM station_audit_log a
        WHERE a.station_id = cs.id AND a.notes = ${DEMO_LOCAL_CONTROLLER_NOTES})
    ORDER BY cs.station_id
  `;
  const treeCtx = { ...actorOf(ctx), notes: 'Demo data: local controller zone capacity' };
  let changed = 0;
  for (const lc of controllers) {
    if (lc.strategy === 'departure_aware') continue;
    const controller = { id: lc.id, stationId: lc.station_id };
    let zoneChanged = false;
    if (lc.zone_panel_id == null) {
      // A member of an earlier seed that would not fit the zone leaves first.
      for (const m of await membersOf(sql, lc.id)) {
        if (!candidateFits(m)) await releaseMember(sql, ctx, controller, m, lc.site_id, null);
      }
      const members = await membersOf(sql, lc.id);
      const counts = new Map<string, number>();
      for (const m of members) {
        if (m.panel_id != null) counts.set(m.panel_id, (counts.get(m.panel_id) ?? 0) + 1);
      }
      const host = [...counts.entries()].sort(
        ([a, x], [b, y]) => y - x || a.localeCompare(b),
      )[0]?.[0];
      if (host == null) continue;
      zoneChanged = await delegateGroup(
        sql,
        ctx,
        lc.site_id,
        controller,
        { panelId: host, members },
        DEMO_LOCAL_CONTROLLER_ZONE_AMPS,
      );
    } else {
      // A zone the first demo seed made at its parent's rating never limited anything.
      const [zone] = await sql<{ parent_amps: number | null; amps: number }[]>`
        SELECT parent.breaker_rating_amps AS parent_amps, p.breaker_rating_amps AS amps
        FROM panels p LEFT JOIN panels parent ON parent.id = p.parent_panel_id
        WHERE p.id = ${lc.zone_panel_id} AND p.name = ${`${lc.station_id} Zone`}
      `;
      if (
        zone != null &&
        zone.parent_amps === zone.amps &&
        zone.amps > DEMO_LOCAL_CONTROLLER_ZONE_AMPS
      ) {
        const updated = await updatePanel(
          {
            siteId: lc.site_id,
            panelId: lc.zone_panel_id,
            set: { breakerRatingAmps: DEMO_LOCAL_CONTROLLER_ZONE_AMPS },
            onlyIf: eq(panels.breakerRatingAmps, zone.amps),
          },
          treeCtx,
        );
        const [feeder] = await sql<{ id: string }[]>`
          SELECT id FROM circuits WHERE panel_id = ${lc.zone_panel_id}
            AND name = ${`${lc.station_id} Feeder`} AND breaker_rating_amps = ${zone.amps}
        `;
        if (feeder != null) {
          await updateCircuit(
            {
              siteId: lc.site_id,
              circuitId: feeder.id,
              set: { breakerRatingAmps: DEMO_LOCAL_CONTROLLER_ZONE_AMPS },
              onlyIf: eq(circuits.breakerRatingAmps, zone.amps),
            },
            treeCtx,
          );
        }
        zoneChanged = updated != null;
      }
      if (await replaceUnfitMembers(sql, ctx, controller, lc.site_id, lc.zone_panel_id)) {
        zoneChanged = true;
      }
    }
    const lmChanged = await turnOnZoneLoadManagement(sql, ctx, lc.site_id, lc.strategy);
    if (zoneChanged || lmChanged) changed++;
  }
  return changed;
}

/** Turns the site's load management on once for its demo controller zone, audited. */
async function turnOnZoneLoadManagement(
  sql: postgres.Sql,
  ctx: Ctx,
  siteId: string,
  strategy: string | null,
): Promise<boolean> {
  const [done] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM site_audit_log
    WHERE site_id = ${siteId} AND notes = ${DEMO_LOCAL_CONTROLLER_LM_NOTES}
  `;
  if ((done?.n ?? 0) > 0) return false;
  const next = strategy != null && ZONE_STRATEGIES.has(strategy) ? strategy : 'equal_share';
  // A config change clears the sent allocations, so the next cycle sends again.
  const [row] = await sql<{ is_enabled: boolean; strategy: string }[]>`
    INSERT INTO site_load_management (site_id, strategy, is_enabled)
    VALUES (${siteId}, ${next}, true)
    ON CONFLICT (site_id) DO UPDATE SET strategy = ${next}, is_enabled = true,
      applied_allocations = NULL, applied_at = NULL, updated_at = now()
    RETURNING is_enabled, strategy
  `;
  await writeAudit(
    { table: siteAuditLog, idColumn: 'site_id' },
    {
      entityId: siteId,
      entityIdSnapshot: siteId,
      action: 'load_management_changed',
      ...actorOf(ctx),
      before: { strategy, isEnabled: null },
      after: { strategy: row?.strategy ?? next, isEnabled: row?.is_enabled ?? true },
      notes: DEMO_LOCAL_CONTROLLER_LM_NOTES,
    },
  );
  return true;
}

/**
 * Registers the demo controllers at the sites with the most profile 2 and 3
 * stations whose simulator is not off (at least two, no controller yet), joins
 * up to four of them each,
 * and delegates a panel on the first site that does not use Departure Aware.
 */
export async function seedDemoLocalControllers(
  sql: postgres.Sql,
  ctx: Ctx,
): Promise<DemoLocalControllerCounts> {
  const counts: DemoLocalControllerCounts = {
    controllers: 0,
    members: 0,
    delegatedPanels: 0,
    passwordsSet: 0,
    zoneFunctionsSet: 0,
    zonesSet: 0,
  };
  const [existing] = await sql<{ n: number; delegated: number }[]>`
    SELECT count(DISTINCT cs.id)::int AS n,
      count(DISTINCT p.id)::int AS delegated
    FROM charging_stations cs
    JOIN station_audit_log a ON a.station_id = cs.id AND a.notes = ${DEMO_LOCAL_CONTROLLER_NOTES}
    LEFT JOIN panels p ON p.local_controller_id = cs.id
    WHERE cs.kind = 'local_controller'
  `;
  let missing = DEMO_LOCAL_CONTROLLER_COUNT - (existing?.n ?? 0);
  let delegate = (existing?.delegated ?? 0) === 0 && (existing?.n ?? 0) === 0;
  if (missing <= 0) {
    counts.passwordsSet = await setDemoPasswords(sql, ctx);
    counts.zonesSet = await ensureDemoZones(sql, ctx);
    counts.zoneFunctionsSet = await ensureDemoZoneFunctions(sql, ctx);
    return counts;
  }
  const sites = await sql<{ id: string; name: string; strategy: string | null }[]>`
    SELECT s.id, s.name, lm.strategy
    FROM sites s
    LEFT JOIN site_load_management lm ON lm.site_id = s.id
    WHERE NOT EXISTS (SELECT 1 FROM charging_stations c
        WHERE c.site_id = s.id AND c.kind = 'local_controller')
      AND (SELECT count(*) FROM charging_stations cs
        WHERE cs.site_id = s.id AND cs.kind = 'station' AND NOT cs.is_conformance
          AND cs.security_profile IN (2, 3) AND cs.local_controller_id IS NULL
          AND ${SIMULATOR_NOT_OFF(sql)}) >= 2
    ORDER BY (SELECT count(*) FROM charging_stations cs
        WHERE cs.site_id = s.id AND cs.kind = 'station' AND NOT cs.is_conformance
          AND cs.security_profile IN (2, 3) AND cs.local_controller_id IS NULL
          AND ${SIMULATOR_NOT_OFF(sql)}) DESC, s.name
  `;
  for (const site of sites) {
    if (missing <= 0) break;
    const candidates = await eligibleStations(sql, site.id);
    const group =
      delegate && site.strategy !== 'departure_aware' ? delegationGroup(candidates) : null;
    const members = group?.members ?? candidates.slice(0, DEMO_LOCAL_CONTROLLER_MEMBERS);
    const controller = await registerController(sql, ctx, site);
    counts.controllers++;
    missing--;
    for (const member of members) {
      if (await joinMember(sql, ctx, controller, member)) counts.members++;
    }
    if (
      group != null &&
      (await delegateGroup(sql, ctx, site.id, controller, group, DEMO_LOCAL_CONTROLLER_ZONE_AMPS))
    ) {
      counts.delegatedPanels++;
      delegate = false;
    }
  }
  counts.passwordsSet = await setDemoPasswords(sql, ctx);
  counts.zonesSet = await ensureDemoZones(sql, ctx);
  counts.zoneFunctionsSet = await ensureDemoZoneFunctions(sql, ctx);
  return counts;
}
