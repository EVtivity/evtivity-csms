// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client, toDateOrNull } from '@evtivity/database';
import {
  LOCAL_CONTROLLER_VENDOR_ID,
  ZONE_CONFIG_MESSAGE_ID,
  parseZoneStatus,
  zoneConfigHash,
  zoneStatusBounded,
  type ZoneConfig,
  type ZoneConfigNode,
  type ZoneConfigStation,
} from '@evtivity/lib/local-controller';
import type { LoadAllocationStrategy } from '@evtivity/load-rules/load-allocation';
import { DEFAULT_TARIFF_LOAD_PRIORITY } from '@evtivity/load-rules/load-allocation';
import { nodeCapacityKw, ownFixedKw } from '@evtivity/load-rules/load-management-rules';
import {
  LOAD_MANAGEMENT_PROFILE_ID,
  LOAD_MANAGEMENT_STACK_LEVEL,
} from '@evtivity/load-rules/load-management-profiles';
import type { AppliedAllocation } from '@evtivity/load-rules/load-limit-records';
import { limitPartKw } from '@evtivity/load-rules/load-limit-state';
import { stationLimitRecord } from '@evtivity/load-rules/load-limit-might';
import { limitRecordStatus } from '@evtivity/load-rules/load-limit-views';
import type { HierarchyNode, StationPowerInfo } from '@evtivity/load-rules/load-management-model';
import type { SendCommand } from './local-controller-sync.js';

// Local power sharing (plan 2026-12-12, Phase 5, safety spec 10.6): a panel
// delegated to a Local Controller is one load in the CSMS tree, the
// controller, whose station limit is the zone budget. The controller balances
// the members inside it with the same rules (I2). The CSMS sends the members
// nothing (I4).

/** A panel delegated to a controller, as the cycle reads it. */
export interface DelegatedZone {
  panelId: string;
  controllerDbId: string;
  controllerOcppId: string;
  /** The controller's own connection is open. */
  online: boolean;
  zoneStatus: unknown;
  zoneStatusAt: Date | null;
  /** The zone configuration hash the controller last accepted. */
  configHash: string | null;
}

/** The delegated panels of a site, with their controller. */
export async function readDelegatedZones(siteId: string): Promise<DelegatedZone[]> {
  const rows = await client<
    {
      panel_id: string;
      controller_id: string;
      controller_ocpp_id: string;
      is_online: boolean;
      zone_status: unknown;
      zone_status_at: Date | string | null;
      zone_config_hash: string | null;
    }[]
  >`
    SELECT p.id AS panel_id, cs.id AS controller_id, cs.station_id AS controller_ocpp_id,
      cs.is_online, lc.zone_status, lc.zone_status_at, lc.zone_config_hash
    FROM panels p
    JOIN charging_stations cs ON cs.id = p.local_controller_id AND cs.kind = 'local_controller'
    JOIN local_controllers lc ON lc.station_id = cs.id
    WHERE p.site_id = ${siteId}
  `;
  return rows.map((r) => ({
    panelId: r.panel_id,
    controllerDbId: r.controller_id,
    controllerOcppId: r.controller_ocpp_id,
    online: r.is_online,
    zoneStatus: r.zone_status,
    zoneStatusAt: toDateOrNull(r.zone_status_at),
    configHash: r.zone_config_hash,
  }));
}

/** The station fields the zone configuration carries; the controller reads the rest live. */
const STATIC_STATION_FIELDS = [
  'id',
  'stationId',
  'circuitId',
  'maxPowerKw',
  'loadPriority',
  'minPowerKw',
  'configuredMinPowerKw',
  'hasDcEvse',
  'rateUnit',
  'supportedRateUnits',
  'provenRateUnits',
  'profileId',
  'profileIdReported',
  'ocpp2x',
  'ocppProtocol',
  'maxStackLevel',
  'circuitVoltageV',
  'circuitPhases',
  'circuitCapacityKw',
  'unitEvses',
  'hasAcEvse',
  'unitBudgets',
  'usesUnits',
  'stationEvses',
  'supplyPhases',
  'supplyPanelPhase',
  'singlePhaseOnThreePhase',
] as const satisfies readonly (keyof StationPowerInfo)[];

function zoneStation(station: StationPowerInfo): ZoneConfigStation {
  const out: Record<string, unknown> = {};
  for (const key of STATIC_STATION_FIELDS) {
    const value = station[key];
    if (value !== undefined) out[key] = value;
  }
  // F78: inside a zone every member is held by its station limit (the method the
  // controller sends), whatever its settings say for direct load management.
  out['limitMethod'] = 'station_max';
  out['balancingMode'] = 'station';
  return out as unknown as ZoneConfigStation;
}

function zoneNode(node: HierarchyNode): ZoneConfigNode {
  return {
    type: node.type,
    ...(node.transformerKind != null ? { transformerKind: node.transformerKind } : {}),
    id: node.id,
    name: node.name,
    maxContinuousKw: node.maxContinuousKw,
    ...(node.continuousLoad != null ? { continuousLoad: node.continuousLoad } : {}),
    safetyMarginKw: node.safetyMarginKw,
    unmanagedLoadKw: node.unmanagedLoadKw,
    // Battery and solar: no credit inside a zone, a battery's load at its no-reading value.
    supplyLoadKw: node.fallbackSupplyLoadKw ?? node.supplyLoadKw ?? 0,
    supplySinglePhaseLoadKw:
      node.fallbackSupplySinglePhaseLoadKw ?? node.supplySinglePhaseLoadKw ?? 0,
    localGenerationKw: node.localGenerationKw ?? 0,
    phases: node.phases,
    breakerRatingAmps: node.breakerRatingAmps,
    voltageV: node.voltageV,
    oversubscriptionRatio: node.oversubscriptionRatio,
    phaseConnections: node.phaseConnections,
    perPhaseCapacityKw: node.perPhaseCapacityKw,
    ...(node.ownVoltageV !== undefined ? { ownVoltageV: node.ownVoltageV } : {}),
    stations: node.stations.map(zoneStation),
    children: node.children.map(zoneNode),
  };
}

/**
 * The zone configuration of a delegated panel (plan 7.6): its subtree without
 * the per-cycle values, and the site strategy. Tariff load priority runs as
 * Priority with every session at the default tariff priority (F57): the
 * controller has no tariff data.
 */
export function zoneConfigOf(panel: HierarchyNode, strategy: LoadAllocationStrategy): ZoneConfig {
  const zone = {
    strategy: strategy === 'priority_based' ? 'priority_based' : 'equal_share',
    root: zoneNode(panel),
  } as const;
  return { schemaVersion: 1, hash: zoneConfigHash(zone), ...zone };
}

function findPanel(nodes: readonly HierarchyNode[], id: string): HierarchyNode | null {
  for (const node of nodes) {
    if (node.type !== 'circuit' && node.id === id) return node;
    const found = findPanel(node.children, id);
    if (found != null) return found;
  }
  return null;
}

function subtreeStations(node: HierarchyNode, into: StationPowerInfo[] = []): StationPowerInfo[] {
  into.push(...node.stations);
  for (const child of node.children) subtreeStations(child, into);
  return into;
}

function subtreeFixedKw(node: HierarchyNode): number {
  return node.children.reduce((sum, child) => sum + subtreeFixedKw(child), ownFixedKw(node));
}

/**
 * The controller as one station of the CSMS tree (safety spec 10.6): its
 * capacity is the panel's, its sessions the members' at the default tariff
 * priority, and it is unbound (counted at the panel capacity) unless its last
 * zone status says the zone is bounded and is fresh.
 */
function controllerStation(
  zone: DelegatedZone,
  panel: HierarchyNode,
  capacityKw: number,
  nowMs: number,
  currentHash: string | null,
): StationPowerInfo {
  const members = subtreeStations(panel);
  const sessions = members.flatMap((m) =>
    (m.sessions ?? []).map((s) => ({ ...s, tariffLoadPriority: DEFAULT_TARIFF_LOAD_PRIORITY })),
  );
  const drawKw = members.reduce((sum, m) => sum + m.currentDrawKw, 0);
  // The controller refuses a budget before it runs a zone configuration, so the
  // budget goes out only once it accepted the current one. Until then it counts
  // as offline at the panel capacity: reserved, sent nothing (fail closed).
  const configAccepted = currentHash == null || zone.configHash === currentHash;
  // A status of another zone configuration than the current one never counts
  // as bounded (CSMS review M1): a member the old configuration lacks is not limited.
  const bounded =
    configAccepted &&
    zoneStatusBounded(zone.zoneStatus, zone.zoneStatusAt, zone.online, nowMs) &&
    (currentHash == null || parseZoneStatus(zone.zoneStatus)?.configHash === currentHash);
  return {
    id: zone.controllerDbId,
    stationId: zone.controllerOcppId,
    circuitId: `${panel.id}:local-controller`,
    currentDrawKw: drawKw,
    phasePowerKw: null,
    maxPowerKw: capacityKw,
    loadPriority: members.reduce((max, m) => Math.max(max, m.loadPriority), 0),
    isOnline: zone.online && configAccepted,
    hasActiveSession: sessions.length > 0,
    departureTime: null,
    minPowerKw: 0,
    // Always amps: the controller takes both units, so a refused budget (a
    // controller not yet ready) is sent again in A, never moved to W, which the
    // CSMS would count in full on every phase.
    rateUnit: 'A',
    supportedRateUnits: ['A'],
    profileId: LOAD_MANAGEMENT_PROFILE_ID,
    // No credit profile: the controller takes its budget only from the load
    // management profile (CSMS review H1, controller M1), so the budget stays
    // the base allocation.
    maxStackLevel: LOAD_MANAGEMENT_STACK_LEVEL,
    ocpp2x: true,
    ocppProtocol: 'ocpp2.1',
    limitMethod: 'station_max',
    balancingMode: 'station',
    sessions,
    drawMeasured: members.some((m) => m.drawMeasured === true),
    circuitVoltageV: panel.voltageV,
    circuitPhases: panel.phases,
    circuitCapacityKw: capacityKw,
    hasAcEvse: members.length === 0 || members.some((m) => m.hasAcEvse !== false),
    ...(bounded ? {} : { foreignProfile: true as const }),
  };
}

/**
 * The tree with every delegated panel as one load: a panel node with the
 * panel's capacity, its subtree's fixed loads as its own, and one circuit
 * holding the controller station. A delegated panel not in the tree changes
 * nothing.
 */
export function withDelegatedZones(
  roots: readonly HierarchyNode[],
  zones: readonly DelegatedZone[],
  nowMs: number,
  /** The hash of the zone configuration the CSMS builds now for a panel; null skips the check. */
  currentHash: (panel: HierarchyNode) => string | null = () => null,
): { roots: HierarchyNode[]; members: Set<string>; panels: Map<string, HierarchyNode> } {
  const members = new Set<string>();
  const panels = new Map<string, HierarchyNode>();
  const byPanel = new Map(zones.map((z) => [z.panelId, z]));
  for (const zone of zones) {
    const panel = findPanel(roots, zone.panelId);
    if (panel == null) continue;
    panels.set(zone.panelId, panel);
    for (const station of subtreeStations(panel)) members.add(station.id);
  }
  const replace = (node: HierarchyNode): HierarchyNode => {
    const zone = node.type !== 'circuit' ? byPanel.get(node.id) : undefined;
    if (zone == null) return { ...node, children: node.children.map(replace) };
    const capacityKw = Math.max(0, nodeCapacityKw({ ...node, supplyCreditKw: 0 }));
    const circuit: HierarchyNode = {
      type: 'circuit',
      id: `${node.id}:local-controller`,
      name: node.name,
      maxContinuousKw: capacityKw,
      safetyMarginKw: 0,
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      stations: [controllerStation(zone, node, capacityKw, nowMs, currentHash(node))],
      children: [],
      phases: node.phases,
      breakerRatingAmps: node.breakerRatingAmps,
      voltageV: node.voltageV,
      oversubscriptionRatio: 1,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: node.perPhaseCapacityKw,
    };
    return {
      type: node.type,
      ...(node.transformerKind != null ? { transformerKind: node.transformerKind } : {}),
      id: node.id,
      name: node.name,
      maxContinuousKw: node.maxContinuousKw,
      ...(node.continuousLoad != null ? { continuousLoad: node.continuousLoad } : {}),
      safetyMarginKw: node.safetyMarginKw,
      // Every fixed load of the zone (unmanaged loads, battery loads at their
      // no-reading value, local generation) draws on top of the budget.
      unmanagedLoadKw: subtreeFixedKw({
        ...node,
        supplyLoadKw: node.fallbackSupplyLoadKw ?? node.supplyLoadKw ?? 0,
      }),
      currentDrawKw: node.currentDrawKw,
      stations: [],
      children: [circuit],
      phases: node.phases,
      breakerRatingAmps: node.breakerRatingAmps,
      voltageV: node.voltageV,
      oversubscriptionRatio: node.oversubscriptionRatio,
      phaseConnections: node.phaseConnections,
      phaseLoad: node.phaseLoad,
      perPhaseCapacityKw: node.perPhaseCapacityKw,
    };
  };
  return { roots: zones.length === 0 ? [...roots] : roots.map(replace), members, panels };
}

interface Logger {
  warn: (obj: unknown, msg?: string) => void;
}

export type ZoneConfigDelivery = 'accepted' | 'rejected' | 'unreachable' | 'unchanged' | 'offline';

/**
 * Sends a controller its zone configuration when the hash it last accepted
 * differs (P7), and records the hash once it accepted (plan 7.6). An offline
 * controller is sent nothing: the send is not queued, so it could only fail,
 * and the allocation already counts the controller offline and unbound. Its
 * accepted boot clears the stored hash, so the first cycle that reads it
 * online sends the current configuration.
 */
export async function sendZoneConfig(
  send: SendCommand,
  zone: Pick<DelegatedZone, 'controllerDbId' | 'controllerOcppId' | 'configHash' | 'online'>,
  config: ZoneConfig,
  logger: Logger,
  force = false,
): Promise<ZoneConfigDelivery> {
  if (!zone.online) return 'offline';
  if (!force && zone.configHash === config.hash) return 'unchanged';
  if (sending.has(zone.controllerDbId)) return 'unchanged';
  sending.add(zone.controllerDbId);
  try {
    return await deliverZoneConfig(send, zone, config, logger);
  } finally {
    sending.delete(zone.controllerDbId);
  }
}

/** Controllers a zone configuration is on its way to (one send at a time per controller). */
const sending = new Set<string>();

async function deliverZoneConfig(
  send: SendCommand,
  zone: Pick<DelegatedZone, 'controllerDbId' | 'controllerOcppId'>,
  config: ZoneConfig,
  logger: Logger,
): Promise<ZoneConfigDelivery> {
  let result;
  try {
    result = await send(zone.controllerOcppId, 'DataTransfer', {
      vendorId: LOCAL_CONTROLLER_VENDOR_ID,
      messageId: ZONE_CONFIG_MESSAGE_ID,
      data: config,
    });
  } catch (err) {
    logger.warn({ err, localControllerDbId: zone.controllerDbId }, 'Zone configuration not sent');
    return 'unreachable';
  }
  if (result.error != null || result.response == null) return 'unreachable';
  if (result.response['status'] !== 'Accepted') {
    logger.warn(
      { localControllerDbId: zone.controllerDbId, status: result.response['status'] },
      'The Local Controller refused its zone configuration',
    );
    return 'rejected';
  }
  await client`
    UPDATE local_controllers SET zone_config_hash = ${config.hash}, updated_at = now()
    WHERE station_id = ${zone.controllerDbId}
  `;
  return 'accepted';
}

/**
 * Removes the CSMS's stored load management profiles of stations that move
 * between the CSMS and a controller (C-I4, plan section 9): the next manager
 * counts them at their rating until its own limit is in force.
 */
export async function forgetStoredLimits(
  sql: typeof client,
  stationDbIds: readonly string[],
): Promise<void> {
  if (stationDbIds.length === 0) return;
  await sql`
    DELETE FROM charging_profiles
    WHERE station_id = ANY(${[...stationDbIds]}::text[]) AND source = 'csms_set'
  `;
}

/** Budget values within this of each other are the same budget (A to kW rounding). */
function sameBudgetToleranceKw(kw: number): number {
  return Math.max(0.1, kw * 0.01);
}

/**
 * True when a zone's budget was lowered and its controller has not yet named
 * the new budget in a status (CSMS review M1, spec 10.3 "CSMS lowers the
 * budget"): its record is accepted at a budget below the one its last status
 * enforces, so its members may still draw up to the old budget. The cycle then
 * holds every raise of the site (cuts first, R8) until a status names the new
 * budget: the site counts the higher of the old and new budget. A status that
 * does not parse leaves the zone unbounded (counted at its panel capacity).
 */
export function zoneBudgetUnconfirmed(
  zone: Pick<DelegatedZone, 'controllerDbId' | 'zoneStatus'>,
  previous: readonly AppliedAllocation[] | null,
): boolean {
  const status = parseZoneStatus(zone.zoneStatus);
  if (status == null) return false;
  const entry = (previous ?? []).find((a) => a.stationDbId === zone.controllerDbId);
  if (entry == null) return false;
  const record = stationLimitRecord(entry);
  if (limitRecordStatus(record) !== 'accepted') return false;
  const acceptedKw = limitPartKw(record);
  if (acceptedKw == null) return false;
  return status.budgetKw > acceptedKw + sameBudgetToleranceKw(acceptedKw);
}
