// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { hash } from 'argon2';
import type postgres from 'postgres';
import { and, eq } from 'drizzle-orm';
import {
  AppError,
  RefusedError,
  STATION_PASSWORD_HASH_OPTIONS,
  ValidationError,
  createLogger,
  generateStationPassword,
  publishOcppCommand,
  publishStationAuthInvalidation,
  publishStationDisconnect,
  validateStationPassword,
  type Ocpp201NetworkInterface,
} from '@evtivity/lib';
import { mergeEdits } from '@evtivity/lib/merge-edits';
import {
  LC_CERTIFICATE_TYPE,
  LC_OPERATOR_CA_SETTING_KEY,
  LOCAL_CONTROLLER_DNS_NAME,
  LOCAL_CONTROLLER_VENDOR_ID,
  MAX_LOCAL_CONTROLLER_MEMBERS,
  RETRY_HELD_MESSAGES_MESSAGE_ID,
  isCompatibleLocalControllerVersion,
} from '@evtivity/lib/local-controller';
import {
  DEFAULT_LOCAL_CONTROLLER_FUNCTIONS,
  localControllerFunctionsValue,
  parseLocalControllerFunctions,
} from '@evtivity/lib/local-controller-functions';
import {
  LC_CSMS_ROOT_CA_SETTING_KEY,
  LOCAL_CONTROLLER_SETUP_CODE_TTL_MS,
  localControllerSetupCodeHash,
  newLocalControllerSetupCode,
} from '@evtivity/lib/local-controller-setup-code';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { normalizeStationCertificateOrganization } from '@evtivity/lib/local-controller-cso-name';
import {
  client,
  clearControllerRateUnits,
  db,
  chargingStations,
  localControllers,
  pkiCsrRequests,
  assertMayDeleteSimHolder,
  raiseStationSimHistoryFloor,
  firmwareUpdates,
  newFirmwareRequestId,
  settings,
  setPanelLocalController,
  stationAuditLog,
  writeAudit,
} from '@evtivity/database';
import { revokeWithin } from '@evtivity/services/certificate-install';
import { endFormerHost } from '@evtivity/services/controller-setup';
import {
  SECURITY_CHANGE_DEADLINE_MS,
  replaceStationSecurity,
} from '@evtivity/services/station-security-state';
import {
  LOCAL_CONTROLLER_SETUP_CODE_USED_EVENT,
  notifyLocalControllerOperators,
} from '@evtivity/services/local-controller-alerts';
import { ALL_TEMPLATES_DIRS } from '@evtivity/services/template-dirs';
import { sendOcppCommandAndWait } from '@evtivity/services/ocpp-command';
import { forgetStoredLimits } from '@evtivity/services/local-controller-zone';
import {
  joinSkipsMemberList,
  mayDelegateToController,
  mayUpdateForExtension,
  mayMoveMember,
  refreshLocalControllerReport,
  sendConfiguredFunctions,
  sendMemberList,
  sendStationCertificateOrganization,
  storedLocalControllerExtension,
  type FunctionsDelivery,
  type LocalControllerReport,
  type MemberListDelivery,
  type SendCommand,
} from '@evtivity/services/local-controller-sync';
import {
  LC_CERTIFICATE_CUSTOM_DATA,
  lcSignedChainProblem,
  readLcOperatorCa,
  signLcCsrWithOperatorCa,
  type LcOperatorCa,
} from '@evtivity/ocpp';
import {
  CONTROLLER_PACKAGES_VERSION,
  buildControllerUpdateFirmware,
  buildNativeReleaseLocation,
  hasControllerPackages,
  isControllerImageReference,
  isControllerUpdatePlatform,
  isControllerReleaseVersion,
} from '@evtivity/lib/local-controller-update';
import { config as apiConfig } from '../lib/config.js';
import {
  allServedHosts,
  controllerDnsNameProblem,
  controllerDnsSuffixProblem,
  memberUrlProblem,
} from '../lib/local-controller-dns.js';
import type { AuditActorInfo } from '../lib/audit-actor.js';
import {
  csmsStationTlsUrl,
  moveStationEndpoint,
  rotateStationPassword,
} from './station-security.service.js';
import { assertLocalControllerNotInUse } from '../lib/local-controller-in-use.js';
import {
  LOCAL_CONTROLLER_STRATEGIES,
  strategyUnsupported,
} from '../lib/local-controller-strategy.js';
import type { AuditChange } from '@evtivity/database';

const logger = createLogger('local-controller-service');

// The only writer of Local Controllers, their members and panel delegation
// (plan 2026-12-12-evtivity-local-controller, section 8, P3). A controller is
// a charging_stations row of kind 'local_controller' plus its
// local_controllers row; members carry charging_stations.local_controller_id;
// a delegated panel carries panels.local_controller_id.

interface Logger {
  warn: (obj: unknown, msg?: string) => void;
}

export interface LocalControllerContext {
  actor: AuditActorInfo;
  log: Logger;
  /** When the changes of the station itself must have ended (SecurityChangeContext). */
  deadline?: number;
}

const send: SendCommand = (stationOcppId, action, payload) =>
  sendOcppCommandAndWait(stationOcppId, action, payload, undefined, { noQueue: true });

function notFound(): AppError {
  return new AppError('Local controller not found', 404, 'LOCAL_CONTROLLER_NOT_FOUND');
}

function memberInvalid(message: string): AppError {
  return new AppError(message, 409, 'LOCAL_CONTROLLER_MEMBER_INVALID');
}

function memberTaken(message: string): AppError {
  return new AppError(message, 409, 'LOCAL_CONTROLLER_MEMBER_TAKEN');
}

/** The controller's address for its stations is missing or not one a station may be sent to. */
function memberAddressInvalid(message: string): AppError {
  return new AppError(message, 409, 'LOCAL_CONTROLLER_ADDRESS_INVALID');
}

function delegationInvalid(message: string): AppError {
  return new AppError(message, 409, 'LOCAL_CONTROLLER_DELEGATION_INVALID');
}

async function audit<B, A>(
  stationDbId: string,
  action: 'created' | 'updated' | 'deleted',
  ctx: LocalControllerContext,
  change: AuditChange<B, A> & { notes?: string },
): Promise<void> {
  await writeAudit<unknown, unknown>(
    { table: stationAuditLog, idColumn: 'station_id' },
    {
      entityId: stationDbId,
      entityIdSnapshot: stationDbId,
      action,
      ...ctx.actor,
      before: change.before,
      after: change.after,
      facts: change.facts,
      notes: change.notes ?? null,
    },
    db,
    ctx.log,
  );
}

export interface LocalControllerRow {
  id: string;
  stationId: string;
  siteId: string;
  dnsName: string;
  isOnline: boolean;
  firmwareVersion: string | null;
  securityProfile: number;
}

/** A registered controller, or 404. */
export async function loadLocalController(id: string): Promise<LocalControllerRow> {
  const [row] = await db
    .select({
      id: chargingStations.id,
      stationId: chargingStations.stationId,
      siteId: chargingStations.siteId,
      dnsName: localControllers.dnsName,
      isOnline: chargingStations.isOnline,
      firmwareVersion: chargingStations.firmwareVersion,
      securityProfile: chargingStations.securityProfile,
    })
    .from(chargingStations)
    .innerJoin(localControllers, eq(localControllers.stationId, chargingStations.id))
    .where(and(eq(chargingStations.id, id), eq(chargingStations.kind, 'local_controller')));
  // A controller's site is set at registration and never moves (CHECK and the station routes).
  if (row?.siteId == null) throw notFound();
  return { ...row, siteId: row.siteId };
}

async function normalizeDnsName(dnsName: string): Promise<string> {
  const value = dnsName.trim().toLowerCase();
  const problem = LOCAL_CONTROLLER_DNS_NAME.test(value)
    ? controllerDnsNameProblem(value, await allServedHosts())
    : 'dnsName must be a hostname such as lc01.site.example';
  if (problem != null) {
    throw new RefusedError(problem, 400, 'LOCAL_CONTROLLER_DNS_NAME_INVALID', {
      field: 'dnsName',
    });
  }
  return value;
}

/** Whether a Local Controller CA is stored (it then signs certificates for the DNS names set here). */
export async function operatorCaConfigured(): Promise<boolean> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, LC_OPERATOR_CA_SETTING_KEY));
  return typeof row?.value === 'string' && row.value !== '';
}

async function assertDnsNameFree(dnsName: string, exceptId: string | null): Promise<void> {
  const [taken] = await db
    .select({ stationId: localControllers.stationId })
    .from(localControllers)
    .where(eq(localControllers.dnsName, dnsName));
  if (taken != null && taken.stationId !== exceptId) {
    throw new AppError(
      'Another local controller uses this DNS name',
      409,
      'LOCAL_CONTROLLER_DNS_NAME_TAKEN',
    );
  }
}

export interface RegisterInput {
  stationId: string;
  siteId: string;
  dnsName: string;
  securityProfile: 2 | 3;
  /** Profile 2: the commissioning password of its own connection. */
  password?: string | undefined;
}

/**
 * Registers a controller before its first connection (D8). Profile 2 stores
 * the commissioning password hash; profile 3 expects its client certificate
 * (installed through the station certificate routes). Onboarding is accepted
 * at once: a controller is never onboarded by itself.
 */
export async function registerLocalController(
  input: RegisterInput,
  ctx: LocalControllerContext,
): Promise<string> {
  const dnsName = await normalizeDnsName(input.dnsName);
  let passwordHash: string | null = null;
  if (input.securityProfile === 2) {
    if (input.password == null) {
      throw new ValidationError('A security profile 2 controller needs a password', {
        field: 'password',
      });
    }
    if (validateStationPassword(input.password, 'ocpp2.1') != null) {
      throw new ValidationError(
        'Password must be 16 to 40 characters of letters, digits and * - _ = : + | @ .',
        { field: 'password' },
      );
    }
    passwordHash = await hash(input.password, { ...STATION_PASSWORD_HASH_OPTIONS });
  }
  await assertDnsNameFree(dnsName, null);
  const [existing] = await db
    .select({ id: chargingStations.id })
    .from(chargingStations)
    .where(eq(chargingStations.stationId, input.stationId));
  if (existing != null) {
    throw new AppError('A station with this OCPP identity exists', 409, 'STATION_ID_EXISTS');
  }
  const id = await db.transaction(async (tx) => {
    const [station] = await tx
      .insert(chargingStations)
      .values({
        stationId: input.stationId,
        siteId: input.siteId,
        kind: 'local_controller',
        securityProfile: input.securityProfile,
        basicAuthPasswordHash: passwordHash,
        onboardingStatus: 'accepted',
        ocppProtocol: 'ocpp2.1',
        portalListed: false,
        reservationsEnabled: false,
      })
      .returning({ id: chargingStations.id });
    if (station == null) throw new AppError('Create failed', 500, 'CREATE_FAILED');
    // Offline-capable functions from the start (F69), set at its first boot.
    await tx.insert(localControllers).values({
      stationId: station.id,
      dnsName,
      configuredFunctions: localControllerFunctionsValue(DEFAULT_LOCAL_CONTROLLER_FUNCTIONS) ?? '',
    });
    return station.id;
  });
  await audit(id, 'created', ctx, {
    after: {
      kind: 'local_controller',
      stationId: input.stationId,
      siteId: input.siteId,
      dnsName,
      securityProfile: input.securityProfile,
    },
  });
  return id;
}

/** Changes the DNS name of a controller. A signed LCCertificate keeps the old name until renewed. */
export async function updateLocalController(
  id: string,
  input: { dnsName?: string | undefined },
  ctx: LocalControllerContext,
): Promise<void> {
  const controller = await loadLocalController(id);
  if (input.dnsName == null) return;
  const dnsName = await normalizeDnsName(input.dnsName);
  if (dnsName === controller.dnsName) return;
  await assertDnsNameFree(dnsName, id);
  // A renamed controller's next certificate waits for one manual signature.
  await db
    .update(localControllers)
    .set({ dnsName, autoSignHeld: true, updatedAt: new Date() })
    .where(eq(localControllers.stationId, id));
  await audit(id, 'updated', ctx, {
    before: { dnsName: controller.dnsName },
    after: { dnsName },
    facts: { autoSignHeld: true },
  });
}

/**
 * The stored Local Controller CA, or null. `readLcOperatorCa` refuses a bundle
 * that fails the structural upload checks; the API adds the suffix rule of the
 * upload route (no public suffix, no served host), so a CA seeded from
 * seed.config.json signs and installs nothing the upload would refuse.
 */
async function readCheckedLcOperatorCa(): Promise<LcOperatorCa | null> {
  const ca = await readLcOperatorCa(apiConfig.SETTINGS_ENCRYPTION_KEY);
  if (ca?.dnsSuffix == null) return ca;
  const problem = controllerDnsSuffixProblem(ca.dnsSuffix, await allServedHosts());
  if (problem != null) {
    logger.error({ problem }, 'The stored Local Controller CA suffix is refused');
    return null;
  }
  return ca;
}

/**
 * Deletes a controller without members or a delegated panel. A confirmed SIM
 * goes only with the right to SIMs (`canChangeSims`): checked on the locked
 * attachment in the transaction of the delete, so a SIM attached or confirmed
 * meanwhile counts (security case 1033).
 */
export async function deleteLocalController(
  id: string,
  ctx: LocalControllerContext & { canChangeSims: boolean },
): Promise<void> {
  const controller = await loadLocalController(id);
  await db.transaction(async (tx) => {
    // Locked: no SIM is attached to it and no member joins until the delete is done.
    await tx
      .select({ id: chargingStations.id })
      .from(chargingStations)
      .where(eq(chargingStations.id, id))
      .for('update');
    await assertLocalControllerNotInUse(id, tx);
    // The delete cascades its SIM attachments away: raise the SIM history floor first.
    await raiseStationSimHistoryFloor([id], tx);
    await assertMayDeleteSimHolder({ stationId: id }, ctx.canChangeSims, tx);
    // Cascades to its local_controllers row, certificates and logs.
    await tx.delete(chargingStations).where(eq(chargingStations.id, id));
  });
  // Its next connection is refused; end the one it holds.
  await publishStationDisconnect(getPubSub(), controller.stationId, ctx.log);
  await audit(id, 'deleted', ctx, {
    before: { stationId: controller.stationId, dnsName: controller.dnsName },
  });
}

/** Station ids under a panel (the panel, its sub-panels, their circuits). */
type Sql = postgres.Sql | postgres.TransactionSql;

async function stationsUnderPanel(panelId: string, sql: Sql = client): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    WITH RECURSIVE subtree AS (
      SELECT id FROM panels WHERE id = ${panelId}
      UNION ALL
      SELECT p.id FROM panels p JOIN subtree s ON p.parent_panel_id = s.id
    )
    SELECT cs.id FROM charging_stations cs
    JOIN circuits c ON c.id = cs.circuit_id
    WHERE c.panel_id IN (SELECT id FROM subtree)
  `;
  return rows.map((r) => r.id);
}

async function delegatedPanelOf(
  localControllerId: string,
  sql: Sql = client,
): Promise<string | null> {
  const [row] = await sql<{ id: string }[]>`
    SELECT id FROM panels WHERE local_controller_id = ${localControllerId}
  `;
  return row?.id ?? null;
}

/**
 * The site row lock of a membership change: `setDelegatedPanel` takes the
 * same lock and checks the members, so a join or leave and a delegation
 * cannot pass each other's check. Then the controller row,
 * so the member count holds.
 */
async function lockSiteAndController(
  tx: Sql,
  siteId: string,
  localControllerId: string,
): Promise<void> {
  await tx`SELECT id FROM sites WHERE id = ${siteId} FOR UPDATE`;
  await tx`SELECT station_id FROM local_controllers WHERE station_id = ${localControllerId} FOR UPDATE`;
}

export interface MemberJoinResult {
  /** sent: the station got the controller URL and resets when idle; manual: enter it on the station. */
  endpoint: 'sent' | 'manual';
  /** The URL the station connects to the controller on, when reported. */
  lcUrl: string | null;
  memberList: MemberListDelivery;
}

async function pushMemberList(localControllerId: string, ctx: LocalControllerContext) {
  return sendMemberList(send, localControllerId, ctx.log);
}

/**
 * Joins a station to a controller (plan 8.2): the membership is stored first
 * (P4), the controller gets its member list, then an online OCPP 2.x station
 * gets a network profile with the controller URL. A failed network profile
 * undoes the membership. OCPP 1.6 and offline stations keep the membership;
 * the operator enters the controller URL on the station (F16).
 */
export async function addMember(
  localControllerId: string,
  stationDbId: string,
  ctx: LocalControllerContext,
  options: { ocppInterface?: Ocpp201NetworkInterface | undefined } = {},
): Promise<MemberJoinResult> {
  // The commands to the controller count too: one request, one deadline.
  const changeCtx = { ...ctx, deadline: Date.now() + SECURITY_CHANGE_DEADLINE_MS };
  const controller = await loadLocalController(localControllerId);
  const [station] = await db
    .select({
      id: chargingStations.id,
      stationId: chargingStations.stationId,
      siteId: chargingStations.siteId,
      kind: chargingStations.kind,
      isConformance: chargingStations.isConformance,
      securityProfile: chargingStations.securityProfile,
      localControllerId: chargingStations.localControllerId,
      isOnline: chargingStations.isOnline,
      ocppProtocol: chargingStations.ocppProtocol,
    })
    .from(chargingStations)
    .where(eq(chargingStations.id, stationDbId));
  if (station == null || station.kind !== 'station' || station.isConformance) {
    throw new AppError('Station not found', 404, 'STATION_NOT_FOUND');
  }
  if (station.localControllerId === localControllerId) {
    // Already a member: send the controller URL again, so a member still
    // connected directly moves (Connect Through Local Controller once more).
    const report = await readControllerReport(controller, ctx);
    const memberList = await pushJoinMemberList(localControllerId, report, ctx);
    const moved = await sendMemberEndpoint(
      controller,
      station,
      memberList,
      report,
      changeCtx,
      options,
    );
    if (moved.endpoint === 'sent') {
      await audit(station.id, 'updated', ctx, {
        notes: `Controller URL of local controller ${controller.stationId} sent again (member list ${memberList})`,
      });
    }
    return { ...moved, memberList };
  }
  if (station.localControllerId != null) {
    throw memberTaken('The station is a member of another local controller');
  }
  if (station.siteId !== controller.siteId) {
    throw memberInvalid('The station is not at the site of the local controller');
  }
  // No profile 0 or 1 behind a controller (D8).
  if (station.securityProfile !== 2 && station.securityProfile !== 3) {
    throw memberInvalid('Only stations on security profile 2 or 3 can join a local controller');
  }
  const joined = await client.begin(async (tx) => {
    await lockSiteAndController(tx, controller.siteId, localControllerId);
    const delegated = await delegatedPanelOf(localControllerId, tx);
    if (delegated != null && !(await stationsUnderPanel(delegated, tx)).includes(station.id)) {
      throw new AppError(
        'The station is not under the panel delegated to this local controller',
        409,
        'LOCAL_CONTROLLER_MEMBER_OUTSIDE_PANEL',
      );
    }
    const [count] = await tx<{ n: number }[]>`
      SELECT count(*)::int AS n FROM charging_stations WHERE local_controller_id = ${localControllerId}
    `;
    if ((count?.n ?? 0) >= MAX_LOCAL_CONTROLLER_MEMBERS) {
      throw new RefusedError(
        `The local controller already has ${String(MAX_LOCAL_CONTROLLER_MEMBERS)} members`,
        409,
        'LOCAL_CONTROLLER_FULL',
        { details: { max: MAX_LOCAL_CONTROLLER_MEMBERS } },
      );
    }
    const updated = await tx`
      UPDATE charging_stations SET local_controller_id = ${localControllerId}, updated_at = now()
      WHERE id = ${station.id} AND local_controller_id IS NULL AND kind = 'station'
    `;
    return updated.count === 1;
  });
  if (!joined) {
    throw memberTaken('The station joined another local controller meanwhile');
  }
  let endpoint: 'sent' | 'manual';
  let lcUrl: string | null;
  let memberList: MemberListDelivery;
  try {
    const report = await readControllerReport(controller, ctx);
    memberList = await pushJoinMemberList(localControllerId, report, ctx);
    ({ endpoint, lcUrl } = await sendMemberEndpoint(
      controller,
      station,
      memberList,
      report,
      changeCtx,
      options,
    ));
  } catch (err) {
    await client`
      UPDATE charging_stations SET local_controller_id = NULL, updated_at = now()
      WHERE id = ${station.id} AND local_controller_id = ${localControllerId}
    `;
    await pushMemberList(localControllerId, ctx);
    throw err;
  }
  await audit(station.id, 'updated', ctx, {
    before: { localControllerId: null },
    after: { localControllerId },
    notes: `Joined local controller ${controller.stationId} (${endpoint}, member list ${memberList})`,
  });
  await audit(localControllerId, 'updated', ctx, {
    notes: `Member ${station.stationId} added`,
  });
  return { endpoint, lcUrl, memberList };
}

/**
 * Reads the controller's own variables during a join (null when it is offline
 * or did not answer). The join decides on this reply only (invariant I3).
 */
async function readControllerReport(
  controller: LocalControllerRow,
  ctx: LocalControllerContext,
): Promise<LocalControllerReport | null> {
  if (!controller.isOnline) return null;
  return refreshLocalControllerReport(send, controller.id, controller.stationId, ctx.log);
}

/**
 * The member list of a join: none for a controller this join read as
 * standard (it keeps its own admission list), else sent.
 */
async function pushJoinMemberList(
  localControllerId: string,
  report: LocalControllerReport | null,
  ctx: LocalControllerContext,
): Promise<MemberListDelivery> {
  if (joinSkipsMemberList(report)) return 'not_applicable';
  return pushMemberList(localControllerId, ctx);
}

/**
 * Sends an online OCPP 2.x member the controller's station URL (a network
 * profile and Reset OnIdle). An EVtivity controller admits only listed
 * stations (F15): the station moves only after the controller holds the list
 * and reported its URL; a controller this join read as standard moves it
 * without one (`mayMoveMember`). OCPP 1.6 and offline stations: manual.
 */
async function sendMemberEndpoint(
  controller: LocalControllerRow,
  station: { id: string; isOnline: boolean; ocppProtocol: string | null },
  memberList: MemberListDelivery,
  report: LocalControllerReport | null,
  ctx: LocalControllerContext,
  options: { ocppInterface?: Ocpp201NetworkInterface | undefined },
): Promise<{ endpoint: 'sent' | 'manual'; lcUrl: string | null }> {
  const stored = await storedLcUrl(controller.id);
  const lcUrl = report?.lcUrl ?? stored.lcUrl;
  if (!station.isOnline || station.ocppProtocol === 'ocpp1.6') {
    return { endpoint: 'manual', lcUrl };
  }
  if (!mayMoveMember(memberList, report)) {
    throw controller.isOnline
      ? new AppError(
          'The local controller did not accept its member list',
          409,
          'LOCAL_CONTROLLER_LIST_REFUSED',
        )
      : new AppError('The local controller is offline', 409, 'LOCAL_CONTROLLER_OFFLINE');
  }
  if (lcUrl == null) {
    throw memberAddressInvalid('The local controller has not reported its station URL (OcppLcUrl)');
  }
  const urlProblem = memberUrlProblem(lcUrl, controller.dnsName, stored.lcTlsPort);
  if (urlProblem != null) throw memberAddressInvalid(urlProblem);
  const endpoint = (await moveStationEndpoint(station.id, lcUrl, ctx, options)).status;
  return { endpoint, lcUrl };
}

async function storedLcUrl(
  localControllerId: string,
): Promise<{ lcUrl: string | null; lcTlsPort: number | null }> {
  const [row] = await db
    .select({ lcUrl: localControllers.lcUrl, lcTlsPort: localControllers.lcTlsPort })
    .from(localControllers)
    .where(eq(localControllers.stationId, localControllerId));
  return { lcUrl: row?.lcUrl ?? null, lcTlsPort: row?.lcTlsPort ?? null };
}

/** The TransactionEvents the controller last reported it holds undelivered for a member. */
async function queuedEventsOf(localControllerId: string, stationOcppId: string): Promise<number> {
  const [row] = await client<{ n: number | null }[]>`
    SELECT (SELECT sum((q ->> 'count')::int) FROM jsonb_array_elements(
              COALESCE(held_messages -> 'queued', '[]'::jsonb)) q
            WHERE q ->> 'stationId' = ${stationOcppId})::int AS n
    FROM local_controllers WHERE station_id = ${localControllerId}
  `;
  return row?.n ?? 0;
}

export interface MemberLeaveResult {
  endpoint: 'sent' | 'manual';
  /** The CSMS URL to enter on the station when `endpoint` is manual. */
  csmsUrl: string | null;
  memberList: MemberListDelivery;
  /**
   * The station password after the leave: rotated
   * on a connected profile 1 or 2 station, restart_required when it stored the
   * new one and uses it after its next restart, change_required when the station
   * could not take a new one (offline, or it refused), not_applicable on
   * profile 3.
   */
  password: 'rotated' | 'restart_required' | 'change_required' | 'not_applicable';
}

/**
 * Rotates a leaving member's password with the station security rotation flow
 * (SetVariables SecurityCtrlr.BasicAuthPassword, translated to
 * ChangeConfiguration AuthorizationKey for OCPP 1.6): its controller relayed
 * the old one on every connection. The flow refuses an offline station; the
 * operator then changes the password by hand. Never fails the leave.
 */
async function rotateLeavingMemberPassword(
  stationDbId: string,
  securityProfile: number,
  ctx: LocalControllerContext,
): Promise<MemberLeaveResult['password']> {
  if (securityProfile !== 1 && securityProfile !== 2) return 'not_applicable';
  try {
    const { restartNeeded } = await rotateStationPassword(stationDbId, ctx);
    // The controller relayed the old one, which counts until the station has restarted.
    return restartNeeded ? 'restart_required' : 'rotated';
  } catch (err: unknown) {
    ctx.log.warn(
      { err, stationDbId },
      'The leaving member password was not rotated; change it on the station',
    );
    return 'change_required';
  }
}

/**
 * Removes a member (plan 8.2, the reverse of the join): an online OCPP 2.x
 * station gets a network profile with the CSMS URL first, then the
 * membership ends and the controller drops the station from its list, so the
 * station connects directly. A member under a delegated panel cannot leave
 * while the panel is delegated.
 */
export async function removeMember(
  localControllerId: string,
  stationDbId: string,
  ctx: LocalControllerContext,
  options: { ocppInterface?: Ocpp201NetworkInterface | undefined } = {},
): Promise<MemberLeaveResult> {
  // The address and the password are two changes of one request.
  const changeCtx = { ...ctx, deadline: Date.now() + SECURITY_CHANGE_DEADLINE_MS };
  const controller = await loadLocalController(localControllerId);
  const [station] = await db
    .select({
      id: chargingStations.id,
      stationId: chargingStations.stationId,
      isOnline: chargingStations.isOnline,
      ocppProtocol: chargingStations.ocppProtocol,
      securityProfile: chargingStations.securityProfile,
    })
    .from(chargingStations)
    .where(
      and(
        eq(chargingStations.id, stationDbId),
        eq(chargingStations.localControllerId, localControllerId),
      ),
    );
  if (station == null) throw new AppError('Station not found', 404, 'STATION_NOT_FOUND');
  const underDelegation = async (sql: Sql): Promise<boolean> => {
    const delegated = await delegatedPanelOf(localControllerId, sql);
    return delegated != null && (await stationsUnderPanel(delegated, sql)).includes(station.id);
  };
  const stillDelegated = (): AppError =>
    new AppError(
      'The station is under the panel delegated to this local controller; end the delegation first',
      409,
      'LOCAL_CONTROLLER_MEMBER_DELEGATED',
    );
  if (await underDelegation(client)) throw stillDelegated();
  // Events the controller stored for the station reach the CSMS only through
  // the controller: the station stays until they are delivered.
  const queuedCount = await queuedEventsOf(localControllerId, station.stationId);
  if (queuedCount > 0) {
    throw new AppError(
      `The local controller still holds ${String(queuedCount)} transaction events of this station; remove it after they reach the CSMS`,
      409,
      'LOCAL_CONTROLLER_MEMBER_EVENTS',
    );
  }
  const csmsUrl = csmsStationTlsUrl();
  let endpoint: 'sent' | 'manual' = 'manual';
  if (station.isOnline && station.ocppProtocol !== 'ocpp1.6' && csmsUrl != null) {
    endpoint = (await moveStationEndpoint(station.id, csmsUrl, changeCtx, options)).status;
  }
  // Rechecked under the site lock: a delegation made while the endpoint moved
  // keeps the station a member (it stays under the controller's limits).
  await client.begin(async (tx) => {
    await lockSiteAndController(tx, controller.siteId, localControllerId);
    if (await underDelegation(tx)) throw stillDelegated();
    await tx`
      UPDATE charging_stations SET local_controller_id = NULL, updated_at = now()
      WHERE id = ${station.id} AND local_controller_id = ${localControllerId}
    `;
    // A firmware campaign the station still waits for no longer waits for the
    // controller's copy: it downloads from the vendor.
    await tx`
      UPDATE firmware_campaign_stations SET publication_id = NULL, updated_at = now()
      WHERE station_id = ${station.id} AND status = 'pending' AND dispatched_at IS NULL
        AND publication_id IS NOT NULL
    `;
  });
  // Rotated before the controller drops the station from its list, while the
  // station is still reachable; the controller never caches a relayed command,
  // only the credentials of a connection it opens (AUTH-L1).
  const password = await rotateLeavingMemberPassword(
    station.id,
    station.securityProfile,
    changeCtx,
  );
  const memberList = await pushMemberList(localControllerId, ctx);
  // Membership is checked when a connection opens: a controller of another vendor
  // gets no member list and would go on acting for the station on the open one.
  await publishStationDisconnect(getPubSub(), station.stationId, ctx.log);
  await audit(station.id, 'updated', ctx, {
    before: { localControllerId },
    after: { localControllerId: null },
    notes: `Left local controller ${controller.stationId} (${endpoint}, password ${password})`,
  });
  await audit(localControllerId, 'updated', ctx, {
    notes: `Member ${station.stationId} removed`,
  });
  return { endpoint, csmsUrl, memberList, password };
}

/**
 * Delegates one panel subtree to a controller (D4), or ends the delegation
 * (null). Checked under the site row lock: the panel is at the controller's
 * site, no panel above or below it is delegated, every station under it is a
 * member of this controller and every member is under it, the site strategy
 * is Equal Share or station priority (D6), and the controller runs a
 * compatible version (plan 19.2, fail closed).
 */
export async function setDelegatedPanel(
  localControllerId: string,
  panelId: string | null,
  ctx: LocalControllerContext,
): Promise<void> {
  const controller = await loadLocalController(localControllerId);
  const before = await delegatedPanelOf(localControllerId);
  if (panelId == null) {
    await setPanelLocalController(client, localControllerId, null);
  } else {
    if (
      !isCompatibleLocalControllerVersion(controller.firmwareVersion) &&
      mayUpdateForExtension(await storedLocalControllerExtension(localControllerId))
    ) {
      throw new AppError(
        'Update the local controller to a compatible version before delegating a panel',
        409,
        'LOCAL_CONTROLLER_VERSION_UNSUPPORTED',
      );
    }
    if (!mayDelegateToController(await storedLocalControllerExtension(localControllerId))) {
      throw new AppError(
        'Power sharing needs the EVtivity Local Controller in EVtivity mode',
        409,
        'LOCAL_CONTROLLER_EXTENSION_UNSUPPORTED',
      );
    }
    await client.begin(async (tx) => {
      await tx`SELECT id FROM sites WHERE id = ${controller.siteId} FOR UPDATE`;
      const [panel] = await tx<
        { id: string; site_id: string; local_controller_id: string | null }[]
      >`
        SELECT id, site_id, local_controller_id FROM panels WHERE id = ${panelId}
      `;
      if (panel == null || panel.site_id !== controller.siteId) {
        throw new AppError('Panel not found', 404, 'PANEL_NOT_FOUND');
      }
      const [lm] = await tx<{ strategy: string }[]>`
        SELECT strategy FROM site_load_management WHERE site_id = ${controller.siteId}
      `;
      if (lm != null && !(LOCAL_CONTROLLER_STRATEGIES as readonly string[]).includes(lm.strategy)) {
        throw strategyUnsupported();
      }
      const [nested] = await tx<{ n: number }[]>`
        WITH RECURSIVE up AS (
          SELECT id, parent_panel_id FROM panels WHERE id = ${panelId}
          UNION ALL
          SELECT p.id, p.parent_panel_id FROM panels p JOIN up ON p.id = up.parent_panel_id
        ), down AS (
          SELECT id FROM panels WHERE id = ${panelId}
          UNION ALL
          SELECT p.id FROM panels p JOIN down d ON p.parent_panel_id = d.id
        )
        SELECT count(*)::int AS n FROM panels
        WHERE local_controller_id IS NOT NULL AND local_controller_id <> ${localControllerId}
          AND (id IN (SELECT id FROM up) OR id IN (SELECT id FROM down))
      `;
      if ((nested?.n ?? 0) > 0) {
        throw delegationInvalid(
          'A panel above or below this one is delegated to another controller',
        );
      }
      const under = await tx<{ id: string; local_controller_id: string | null }[]>`
        WITH RECURSIVE subtree AS (
          SELECT id FROM panels WHERE id = ${panelId}
          UNION ALL
          SELECT p.id FROM panels p JOIN subtree s ON p.parent_panel_id = s.id
        )
        SELECT cs.id, cs.local_controller_id FROM charging_stations cs
        JOIN circuits c ON c.id = cs.circuit_id
        WHERE c.panel_id IN (SELECT id FROM subtree)
      `;
      if (under.some((s) => s.local_controller_id !== localControllerId)) {
        throw delegationInvalid(
          'Every station under the panel must be a member of this local controller',
        );
      }
      const underIds = new Set(under.map((s) => s.id));
      const members = await tx<{ id: string }[]>`
        SELECT id FROM charging_stations WHERE local_controller_id = ${localControllerId}
      `;
      if (members.some((m) => !underIds.has(m.id))) {
        throw delegationInvalid('Every member of this local controller must be under the panel');
      }
      await setPanelLocalController(tx, localControllerId, panelId);
    });
  }
  if (before !== panelId) {
    await afterDelegationChange(localControllerId, panelId != null, ctx);
    await audit(localControllerId, 'updated', ctx, {
      before: { delegatedPanelId: before },
      after: { delegatedPanelId: panelId },
    });
  }
}

/**
 * After a delegation starts or ends (safety spec 10.6): the members' stored
 * CSMS limits are forgotten, so the next manager counts them at their rating
 * until its own limit is in force (C-I4), and their stored ISO 15118 TxProfiles
 * are dropped (OO-L2); the stored zone state is cleared;
 * and `LocalLoadBalancing` is added to or removed from the configured
 * functions (Proxy cannot run beside it).
 */
async function afterDelegationChange(
  localControllerId: string,
  delegated: boolean,
  ctx: LocalControllerContext,
): Promise<void> {
  const members = await client<{ id: string }[]>`
    SELECT id FROM charging_stations WHERE local_controller_id = ${localControllerId}
  `;
  await forgetStoredLimits(
    client,
    members.map((m) => m.id),
  );
  // The CSMS's stored ISO 15118 TxProfile of a running session is never sent
  // again once the manager changes.
  if (members.length > 0) {
    await client`
      UPDATE ev_charging_needs SET csms_charging_profile = NULL
      WHERE station_id = ANY(${members.map((m) => m.id)}::text[])
        AND csms_charging_profile IS NOT NULL
    `;
  }
  await client`
    UPDATE local_controllers
    SET zone_status = NULL, zone_status_at = NULL, zone_config_hash = NULL, updated_at = now()
    WHERE station_id = ${localControllerId}
  `;
  await clearControllerRateUnits(client, localControllerId);
  await changeLocalControllerFunctions(
    localControllerId,
    (stored) => {
      const current = stored.filter((fn) => fn !== 'Proxy' && fn !== 'LocalLoadBalancing');
      if (delegated) return [...current, 'LocalLoadBalancing'];
      return current.length > 0 ? current : [...DEFAULT_LOCAL_CONTROLLER_FUNCTIONS];
    },
    ctx,
    { onlyWhenChanged: true },
  );
}

/**
 * Signs a pending LCCertificate CSR of a controller (plan 8.3). With a chain
 * from the operator, the leaf must carry the CSR key and exactly the
 * registered DNS name, no CA, at most 90 days (D12). Without one, the stored
 * operator CA signs it (the manual retry of the automatic signing); with
 * neither the request is refused. Then CertificateSigned goes to the
 * controller with the LCCertificate customData; the certificate mirror stores
 * it as type LCCertificate when the controller accepts it.
 */
export async function signLcCertificate(
  localControllerId: string,
  csrId: number,
  certificateChain: string | undefined,
  ctx: LocalControllerContext,
): Promise<void> {
  const controller = await loadLocalController(localControllerId);
  const [csr] = await db
    .select()
    .from(pkiCsrRequests)
    .where(
      and(
        eq(pkiCsrRequests.id, csrId),
        eq(pkiCsrRequests.stationId, localControllerId),
        eq(pkiCsrRequests.certificateType, LC_CERTIFICATE_TYPE),
        eq(pkiCsrRequests.status, 'pending'),
      ),
    );
  if (csr == null) throw new AppError('Pending CSR not found', 404, 'CSR_NOT_FOUND');
  let chain: string;
  let signedBy: 'operator' | 'operator CA';
  if (certificateChain != null && certificateChain.trim() !== '') {
    const problem = lcSignedChainProblem(certificateChain, csr.csr, controller.dnsName);
    if (problem != null) throw new ValidationError(problem, { field: 'certificateChain' });
    chain = certificateChain;
    signedBy = 'operator';
  } else {
    const ca = await readCheckedLcOperatorCa();
    if (ca == null) {
      throw new ValidationError(
        'Paste the signed certificate chain, or set up the Local Controller CA in Settings',
        { field: 'certificateChain' },
      );
    }
    try {
      chain = await signLcCsrWithOperatorCa(
        ca,
        csr.csr,
        controller.dnsName,
        new Date(),
        await allServedHosts(),
      );
    } catch (err: unknown) {
      throw new ValidationError(
        err instanceof Error ? err.message : 'The Local Controller CA could not sign the CSR',
        { field: 'certificateChain' },
      );
    }
    signedBy = 'operator CA';
  }
  const [signed] = await db
    .update(pkiCsrRequests)
    .set({
      status: 'signed',
      signedCertificateChain: chain,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(pkiCsrRequests.id, csrId), eq(pkiCsrRequests.status, 'pending')))
    .returning({ id: pkiCsrRequests.id });
  if (signed == null) throw new AppError('Pending CSR not found', 404, 'CSR_NOT_FOUND');
  // An operator signed for the current name: automatic signing resumes.
  await db
    .update(localControllers)
    .set({ certificateAlertDays: null, autoSignHeld: false, updatedAt: new Date() })
    .where(eq(localControllers.stationId, localControllerId));
  await publishOcppCommand(getPubSub(), {
    stationId: controller.stationId,
    action: 'CertificateSigned',
    payload: {
      certificateChain: chain,
      customData: { ...LC_CERTIFICATE_CUSTOM_DATA },
      ...(csr.requestId != null ? { requestId: csr.requestId } : {}),
    },
  });
  await audit(localControllerId, 'updated', ctx, {
    notes: `LCCertificate request ${String(csrId)} signed by the ${signedBy}`,
  });
}

export type CommandDelivery = 'accepted' | 'rejected' | 'unreachable';

function deliveryOf(result: {
  response?: Record<string, unknown>;
  error?: string;
}): CommandDelivery {
  if (result.error != null || result.response == null) return 'unreachable';
  return result.response['status'] === 'Accepted' ? 'accepted' : 'rejected';
}

/**
 * Asks the controller for a new LCCertificate (the Replace Certificate
 * action): TriggerMessage SignChargingStationCertificate with the
 * LCCertificate customData, as SignCertificate and CertificateSigned carry it.
 * The new CSR then takes the normal path (checks, then the operator CA or the
 * operator). Not queued: an offline controller is reported unreachable.
 */
export async function replaceLcCertificate(
  localControllerId: string,
  ctx: LocalControllerContext,
): Promise<CommandDelivery> {
  const controller = await loadLocalController(localControllerId);
  const result = await send(controller.stationId, 'TriggerMessage', {
    requestedMessage: 'SignChargingStationCertificate',
    customData: { ...LC_CERTIFICATE_CUSTOM_DATA },
  });
  const delivery = deliveryOf(result);
  await audit(localControllerId, 'updated', ctx, {
    notes: `LCCertificate replacement requested: ${delivery}`,
  });
  return delivery;
}

export interface CaInstallResult {
  accepted: number;
  rejected: number;
  unreachable: number;
}

/**
 * Installs the operator CA certificate on every member as its
 * CSMSRootCertificate (CentralSystemRootCertificate on OCPP 1.6), so the
 * members trust the controller's server certificate ([LC-WP] 3.8.1). Online
 * members only, not queued; the reply counts each outcome.
 */
export async function installOperatorCaOnMembers(
  localControllerId: string,
  ctx: LocalControllerContext,
): Promise<CaInstallResult> {
  await loadLocalController(localControllerId);
  const ca = await readCheckedLcOperatorCa();
  if (ca == null) {
    throw new AppError(
      'Set up the Local Controller CA in Settings first',
      409,
      'LOCAL_CONTROLLER_CA_NOT_CONFIGURED',
    );
  }
  const members = await db
    .select({ stationId: chargingStations.stationId, isOnline: chargingStations.isOnline })
    .from(chargingStations)
    .where(eq(chargingStations.localControllerId, localControllerId));
  const result: CaInstallResult = { accepted: 0, rejected: 0, unreachable: 0 };
  for (const member of members) {
    if (!member.isOnline) {
      result.unreachable += 1;
      continue;
    }
    const reply = await send(member.stationId, 'InstallCertificate', {
      certificateType: 'CSMSRootCertificate',
      certificate: ca.certificate,
    });
    result[deliveryOf(reply)] += 1;
  }
  await audit(localControllerId, 'updated', ctx, {
    notes: `Local Controller CA installed on members: ${String(result.accepted)} accepted, ${String(result.rejected)} rejected, ${String(result.unreachable)} unreachable`,
  });
  return result;
}

/** Sends the member list again (the controller page action, P7). */
export async function resendMemberList(
  localControllerId: string,
  ctx: LocalControllerContext,
): Promise<MemberListDelivery> {
  await loadLocalController(localControllerId);
  return pushMemberList(localControllerId, ctx);
}

export interface FunctionsChange {
  functions: string;
  /** Null while the controller is offline: it gets them at its next boot. */
  delivery: FunctionsDelivery | null;
}

/**
 * Sets the functions the CSMS gives the controller (F69). With `base`, the
 * functions the caller loaded, only the ones added to it or removed from it
 * change, so a function a delegation or another person set meanwhile stays.
 */
export async function setLocalControllerFunctions(
  localControllerId: string,
  functions: readonly string[],
  ctx: LocalControllerContext,
  base?: readonly string[],
): Promise<FunctionsChange> {
  const change = await changeLocalControllerFunctions(
    localControllerId,
    (stored) => (base == null ? functions : mergeEdits<readonly string[]>(functions, base, stored)),
    ctx,
  );
  if (change == null) throw new Error('The functions of the local controller were not written');
  return change;
}

/**
 * Changes the functions as they are stored under the row lock: stored first, so
 * the controller gets them at its next boot when it is offline now, then sent
 * with SetVariables while it is online. Proxy is never combined with another
 * function ([LC-WP] LC03.FR.030). Null when nothing changed (`onlyWhenChanged`).
 */
async function changeLocalControllerFunctions(
  localControllerId: string,
  edit: (stored: readonly string[]) => readonly string[],
  ctx: LocalControllerContext,
  { onlyWhenChanged = false } = {},
): Promise<FunctionsChange | null> {
  const controller = await loadLocalController(localControllerId);
  const written = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ configuredFunctions: localControllers.configuredFunctions })
      .from(localControllers)
      .where(eq(localControllers.stationId, localControllerId))
      .for('update');
    const next = localControllerFunctionsValue(
      edit(parseLocalControllerFunctions(row?.configuredFunctions ?? null)),
    );
    if (next == null) {
      throw new ValidationError('Choose at least one function; Proxy cannot be combined', {
        field: 'functions',
      });
    }
    if (onlyWhenChanged && next === row?.configuredFunctions) return null;
    await tx
      .update(localControllers)
      .set({ configuredFunctions: next, updatedAt: new Date() })
      .where(eq(localControllers.stationId, localControllerId));
    return { before: row, value: next };
  });
  if (written == null) return null;
  const { before, value } = written;
  const delivery = controller.isOnline
    ? await sendConfiguredFunctions(send, localControllerId, controller.stationId, value, ctx.log)
    : null;
  await audit(localControllerId, 'updated', ctx, {
    before: { configuredFunctions: before?.configuredFunctions ?? null },
    after: { configuredFunctions: value },
    notes: `Local controller functions set to ${value}: ${delivery ?? 'sent at the next boot'}`,
  });
  return { functions: value, delivery };
}

export interface StationCertificateOrganizationChange {
  /** The stored value; null for no check. */
  csoName: string | null;
  /** Null while the controller is offline: it gets the value at its next boot. */
  delivery: FunctionsDelivery | null;
}

/** Another person changed the organization after the caller loaded it. */
export class OrganizationChangedError extends AppError {
  constructor(
    /** The stored organization now; empty for no check. */
    readonly csoName: string,
  ) {
    super(
      'Another person changed the organization meanwhile, so yours was not saved',
      409,
      'LOCAL_CONTROLLER_ORGANIZATION_CHANGED',
    );
    this.name = 'OrganizationChangedError';
  }
}

/**
 * Sets the station certificate organization the controller checks a
 * security profile 3 member's client certificate against (OCPP A00.FR.404 in
 * EVtivity mode; trimmed, empty clears the check): stored first, so an offline
 * controller gets it at its next boot, then sent with SetVariables while it is
 * online. Only an Accepted answer stores it as reported; a refusal (an older
 * build answers UnknownVariable) keeps the reported value, so the controller
 * page never claims a check the controller does not run. With `base`, the
 * organization the caller loaded, a value another person stored meanwhile is
 * never overwritten: nothing is stored or sent (`OrganizationChangedError`).
 */
export async function setStationCertificateOrganization(
  localControllerId: string,
  csoName: string,
  ctx: LocalControllerContext,
  base?: string,
): Promise<StationCertificateOrganizationChange> {
  const value = normalizeStationCertificateOrganization(csoName);
  if (value == null) {
    throw new ValidationError('Use at most 64 printable ASCII characters', { field: 'csoName' });
  }
  const controller = await loadLocalController(localControllerId);
  const stored = value === '' ? null : value;
  const before = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ configuredCsoName: localControllers.configuredCsoName })
      .from(localControllers)
      .where(eq(localControllers.stationId, localControllerId))
      .for('update');
    const current = row?.configuredCsoName ?? '';
    // The same value stored by two people overwrites nothing.
    if (base != null && current !== base.trim() && current !== value) {
      throw new OrganizationChangedError(current);
    }
    await tx
      .update(localControllers)
      .set({ configuredCsoName: stored, updatedAt: new Date() })
      .where(eq(localControllers.stationId, localControllerId));
    return row;
  });
  const delivery = controller.isOnline
    ? await sendStationCertificateOrganization(
        send,
        localControllerId,
        controller.stationId,
        value,
        ctx.log,
      )
    : null;
  await audit(localControllerId, 'updated', ctx, {
    before: { configuredCsoName: before?.configuredCsoName ?? null },
    after: { configuredCsoName: stored },
    notes: `Local controller station certificate organization ${stored == null ? 'cleared' : `set to ${stored}`}: ${delivery ?? 'sent at the next boot'}`,
  });
  return { csoName: stored, delivery };
}

/**
 * Asks the controller to send the TransactionEvents it holds after repeated
 * CSMS refusals again (controller E13). The controller answers with how many
 * it released and reports its new HeldMessages snapshot. Not queued.
 */
export async function retryHeldMessages(
  localControllerId: string,
  ctx: LocalControllerContext,
): Promise<{ delivery: CommandDelivery; released: number | null }> {
  const controller = await loadLocalController(localControllerId);
  const result = await send(controller.stationId, 'DataTransfer', {
    vendorId: LOCAL_CONTROLLER_VENDOR_ID,
    messageId: RETRY_HELD_MESSAGES_MESSAGE_ID,
    data: { schemaVersion: 1 },
  });
  const delivery = deliveryOf(result);
  const data = result.response?.['data'] as { released?: unknown } | undefined;
  const released =
    delivery === 'accepted' && typeof data?.released === 'number' ? data.released : null;
  await audit(localControllerId, 'updated', ctx, {
    notes: `Held messages retry requested: ${delivery}${released == null ? '' : `, ${String(released)} released`}`,
  });
  return { delivery, released };
}

/**
 * What a setup code is bound to: the password hash and the security profile
 * stored when it was made. The code ends in the statement that changes either,
 * whichever route or process writes it.
 */
const PASSWORD_REF = `encode(sha256(convert_to(COALESCE(cs.basic_auth_password_hash, '') || ':' || cs.security_profile, 'UTF8')), 'hex')`;
const OPEN_SETUP_CODE = `lc.setup_code_expires_at > now() AND cs.security_profile IN (2, 3)
  AND lc.setup_code_password_ref = ${PASSWORD_REF}`;

/** When the open setup code of a controller expires; null without one that still works. */
export async function openSetupCodeExpiry(localControllerId: string): Promise<string | null> {
  const [row] = await client<{ expires_at: Date }[]>`
    SELECT lc.setup_code_expires_at AS expires_at
    FROM local_controllers lc JOIN charging_stations cs ON cs.id = lc.station_id
    WHERE lc.station_id = ${localControllerId} AND lc.setup_code_hash IS NOT NULL
      AND ${client.unsafe(OPEN_SETUP_CODE)}
  `;
  return row == null ? null : new Date(row.expires_at).toISOString();
}

/** Why a controller cannot be set up with a code, or null. */
export type SetupCodeProblem = 'securityProfile' | 'stationUrl' | 'rootCa';

/** The public CA certificates a controller checks the CSMS against; empty when not set. */
async function csmsRootCa(): Promise<string> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, LC_CSMS_ROOT_CA_SETTING_KEY));
  return typeof row?.value === 'string' ? row.value.trim() : '';
}

/**
 * What setup codes need: profile 2, or 3 (a replaced host, which begins with a password again), the public OCPP
 * address and the CSMS root CA.
 */
export async function setupCodeProblem(securityProfile: number): Promise<SetupCodeProblem | null> {
  if (securityProfile !== 2 && securityProfile !== 3) return 'securityProfile';
  if (csmsStationTlsUrl() == null) return 'stationUrl';
  return (await csmsRootCa()) === '' ? 'rootCa' : null;
}

const SETUP_CODE_PROBLEMS: Record<SetupCodeProblem, string> = {
  securityProfile: 'Setup codes need a controller with security profile 2 or 3',
  stationUrl: 'Set OCPP_STATION_TLS_URL, the public OCPP address of the CSMS',
  rootCa: 'Set the CSMS Root CA under Settings > Integrations & Features > Station',
};

function setupUnavailable(problem: SetupCodeProblem): AppError {
  return new AppError(SETUP_CODE_PROBLEMS[problem], 409, 'LOCAL_CONTROLLER_SETUP_UNAVAILABLE');
}

/**
 * Makes the one setup code of a controller; an earlier one stops working. Only
 * its hash is stored, so the code is shown once.
 */
export async function createSetupCode(
  localControllerId: string,
  ctx: LocalControllerContext,
): Promise<{ code: string; expiresAt: string }> {
  const controller = await loadLocalController(localControllerId);
  const problem = await setupCodeProblem(controller.securityProfile);
  if (problem != null) throw setupUnavailable(problem);
  const code = newLocalControllerSetupCode();
  const expiresAt = new Date(Date.now() + LOCAL_CONTROLLER_SETUP_CODE_TTL_MS);
  await client`
    UPDATE local_controllers lc
    SET setup_code_hash = ${localControllerSetupCodeHash(code)},
        setup_code_expires_at = ${expiresAt.toISOString()},
        setup_code_password_ref = ${client.unsafe(PASSWORD_REF)}, updated_at = now()
    FROM charging_stations cs
    WHERE cs.id = lc.station_id AND lc.station_id = ${localControllerId}
  `;
  await audit(localControllerId, 'updated', ctx, {
    notes: `Setup code created, valid until ${expiresAt.toISOString()}`,
  });
  return { code, expiresAt: expiresAt.toISOString() };
}

/** Ends the open setup code. */
export async function revokeSetupCode(
  localControllerId: string,
  ctx: LocalControllerContext,
): Promise<void> {
  await loadLocalController(localControllerId);
  await db
    .update(localControllers)
    .set({
      setupCodeHash: null,
      setupCodeExpiresAt: null,
      setupCodePasswordRef: null,
      updatedAt: new Date(),
    })
    .where(eq(localControllers.stationId, localControllerId));
  await audit(localControllerId, 'updated', ctx, { notes: 'Setup code revoked' });
}

export interface SetupBundle {
  identity: string;
  csmsUrl: string;
  csmsRootCaPem: string;
  securityProfile: 2;
  password: string;
  dnsName: string;
  stationPort: number;
}

/**
 * Exchanges a setup code for the controller's settings: the one place that uses
 * a code up (safety spec I7). The code goes and the new password comes in one
 * transaction, so two requests with one code cannot both get an answer, and a
 * failure leaves the code usable. Unknown, used, revoked and expired codes look
 * the same. The password and the certificates it had before stop working: another
 * host may stand there now. The new one starts on profile 2, and the worker installs
 * its certificate (services controller-setup.ts).
 */
export async function redeemSetupCode(
  typed: string,
  from: string,
  log: Logger,
): Promise<SetupBundle> {
  const invalid = (): AppError =>
    new AppError('The setup code is unknown, used or expired', 404, 'SETUP_CODE_INVALID');
  const codeHash = localControllerSetupCodeHash(typed);
  if (codeHash == null) throw invalid();
  const [known] = await db
    .select({ id: localControllers.stationId })
    .from(localControllers)
    .where(eq(localControllers.setupCodeHash, codeHash));
  if (known == null) throw invalid();
  const csmsUrl = csmsStationTlsUrl();
  const csmsRootCaPem = await csmsRootCa();
  if (csmsUrl == null) throw setupUnavailable('stationUrl');
  if (csmsRootCaPem === '') throw setupUnavailable('rootCa');
  const password = generateStationPassword();
  // Argon2 takes a moment: outside the transaction.
  const passwordHash = await hash(password, { ...STATION_PASSWORD_HASH_OPTIONS });

  const used = await client.begin(async (tx) => {
    // First, in the order of an installation step (its run, then the station), so that neither waits
    // for the other. A code that is no good any more takes this back with the rest.
    const revocation = await revokeWithin(tx, known.id);
    const [row] = await tx<
      {
        id: string;
        station_id: string;
        dns_name: string;
        lc_tls_port: number | null;
        security_profile: number;
      }[]
    >`
      UPDATE local_controllers lc
      SET setup_code_hash = NULL, setup_code_expires_at = NULL, setup_code_password_ref = NULL,
          setup_redeemed_at = now(), updated_at = now()
      FROM charging_stations cs
      WHERE cs.id = lc.station_id AND cs.kind = 'local_controller'
        AND lc.setup_code_hash = ${codeHash} AND ${tx.unsafe(OPEN_SETUP_CODE)}
      RETURNING cs.id, cs.station_id, lc.dns_name, lc.lc_tls_port, cs.security_profile
    `;
    if (row == null) throw invalid();
    // A change that runs, and every password it sent, ends with the former host.
    await replaceStationSecurity(tx, row.id, { passwordHash, securityProfile: 2 });
    return { ...row, revocation };
  });
  await publishStationAuthInvalidation(getPubSub(), used.id, log);
  await endFormerHost(client, getPubSub(), used.id, used.revocation, logger);
  // Its former host signed in with a certificate: whoever used the code runs the site now.
  if (used.security_profile === 3) {
    void notifyLocalControllerOperators(
      LOCAL_CONTROLLER_SETUP_CODE_USED_EVENT,
      used.id,
      { fromAddress: from, controllerUrl: `${apiConfig.CSMS_URL}/local-controllers/${used.id}` },
      logger,
      ALL_TEMPLATES_DIRS,
    );
  }
  await audit(
    used.id,
    'updated',
    {
      actor: {
        actor: 'system',
        actorUserId: null,
        actorDriverId: null,
        actorApiKeyId: null,
        actorLabel: 'setup code',
      },
      log,
    },
    {
      notes: `Setup code used from ${from}: the controller got its settings and a new password, and its certificates ended`,
    },
  );
  return {
    identity: used.station_id,
    csmsUrl,
    csmsRootCaPem,
    securityProfile: 2,
    password,
    dnsName: used.dns_name,
    stationPort: used.lc_tls_port ?? 8443,
  };
}

export interface ControllerUpdateInput {
  /** The image by digest, for a controller that runs in a container. */
  imageReference?: string | undefined;
  /** The release version, for a controller installed from a package. */
  releaseVersion?: string | undefined;
  installWhileCharging: boolean;
}

/** The UpdateFirmware location of an update: the form follows how the controller is installed. */
async function updateLocation(
  localControllerId: string,
  input: ControllerUpdateInput,
): Promise<string> {
  const [installed] = await db
    .select({
      installKind: localControllers.installKind,
      platform: localControllers.platform,
      releaseBaseUrl: localControllers.releaseBaseUrl,
    })
    .from(localControllers)
    .where(eq(localControllers.stationId, localControllerId));
  if (installed?.installKind !== 'native') {
    const imageReference = input.imageReference?.trim() ?? '';
    if (input.releaseVersion != null || !isControllerImageReference(imageReference)) {
      throw new ValidationError(
        'imageReference must name the controller image by digest (<repository>@sha256:<64 hex>)',
      );
    }
    return imageReference;
  }
  const version = input.releaseVersion?.trim() ?? '';
  if (input.imageReference != null || !isControllerReleaseVersion(version)) {
    throw new ValidationError(
      'releaseVersion must name a controller release such as 0.1.57: this controller is installed from a package',
    );
  }
  if (!isControllerUpdatePlatform(installed.platform)) {
    throw new RefusedError(
      `The CSMS cannot update a controller on ${installed.platform ?? 'an unknown platform'}: install the newer package on its computer`,
      409,
      'LOCAL_CONTROLLER_PACKAGE_MISSING',
      { details: { platform: installed.platform ?? '-' } },
    );
  }
  if (!hasControllerPackages(version)) {
    throw new ValidationError(
      `The controller release ${version} has no packages: the first one is ${CONTROLLER_PACKAGES_VERSION}`,
    );
  }
  return buildNativeReleaseLocation({
    releaseBaseUrl: installed.releaseBaseUrl,
    version,
    platform: installed.platform,
  });
}

/**
 * Asks the controller to update itself (UpdateFirmware on its own connection,
 * plan D7): an image named by digest, or a release version for a controller
 * installed from a package. The controller waits until no
 * member charges unless `installWhileCharging` is set. The update row is
 * written before the send (P4), so the controller's status reports land on it;
 * a refused or undelivered command ends it through the firmware projection.
 * Not queued: an offline controller is reported unreachable.
 */
export async function requestLocalControllerUpdate(
  localControllerId: string,
  input: ControllerUpdateInput,
  ctx: LocalControllerContext,
): Promise<{ delivery: CommandDelivery; requestId: number }> {
  const controller = await loadLocalController(localControllerId);
  const location = await updateLocation(localControllerId, input);
  const requestId = newFirmwareRequestId();
  const retrieveDateTime = new Date();
  await db.insert(firmwareUpdates).values({
    stationId: controller.id,
    requestId,
    firmwareUrl: location,
    retrieveDateTime,
    initiatedAt: retrieveDateTime,
  });
  const result = await send(
    controller.stationId,
    'UpdateFirmware',
    buildControllerUpdateFirmware({
      requestId,
      location,
      retrieveDateTime,
      installWhileCharging: input.installWhileCharging,
    }),
  );
  const delivery = deliveryOf(result);
  await audit(localControllerId, 'updated', ctx, {
    notes: `Controller update to ${location} requested${input.installWhileCharging ? ', installing even while members charge' : ''}: ${delivery}`,
  });
  return { delivery, requestId };
}

/**
 * Clears the flag of a station that reported a LocalController component
 * without being registered as one: its boots are accepted
 * again and its reports never flag it again. False when it was not flagged.
 */
export async function clearUnregisteredControllerFlag(
  stationDbId: string,
  ctx: LocalControllerContext,
): Promise<boolean> {
  const rows = await client<{ reported_at: Date }[]>`
    UPDATE charging_stations
    SET local_controller_flag_cleared_at = now(),
        local_controller_reported_at = NULL, updated_at = now()
    FROM (SELECT local_controller_reported_at AS reported_at FROM charging_stations
          WHERE id = ${stationDbId}) AS old
    WHERE id = ${stationDbId} AND kind = 'station' AND local_controller_reported_at IS NOT NULL
    RETURNING old.reported_at
  `;
  const reportedAt = rows[0]?.reported_at;
  if (reportedAt == null) return false;
  await audit(stationDbId, 'updated', ctx, {
    before: { localControllerReportedAt: new Date(reportedAt).toISOString() },
    after: { localControllerReportedAt: null },
    notes: 'Local Controller flag cleared: the station boots as an ordinary station',
  });
  return true;
}
