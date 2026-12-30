// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client, stationAuditLog, writeAudit } from '@evtivity/database';
import {
  LOCAL_CONTROLLER_VENDOR_ID,
  MEMBER_LIST_MESSAGE_ID,
  OTHER_CERTIFICATE_VENDOR_ID,
  isCompatibleLocalControllerVersion,
  memberListData,
  memberListHash,
} from '@evtivity/lib/local-controller';
import { ASSUMED_LOCAL_CONTROLLER_FUNCTIONS } from '@evtivity/lib/local-controller-functions';
import {
  STATION_CERTIFICATE_ORGANIZATION_COMPONENT,
  STATION_CERTIFICATE_ORGANIZATION_VARIABLE,
  normalizeStationCertificateOrganization,
  stationCertificateOrganizationOf,
} from '@evtivity/lib/local-controller-cso-name';
import {
  isControllerReleaseVersion,
  type ControllerInstallKind,
} from '@evtivity/lib/local-controller-update';
import { ZONE_SCHEMA_VERSION } from '@evtivity/load-rules/load-management-zone';
import type { CommandResult } from './ocpp-command.js';

/**
 * Sends one OCPP 2.1 command to a station and waits for its reply. The API and
 * the OCPP server pass `sendOcppCommandAndWait` with their own pubsub.
 */
export type SendCommand = (
  stationOcppId: string,
  action: string,
  payload: Record<string, unknown>,
) => Promise<CommandResult>;

interface Logger {
  warn: (obj: unknown, msg?: string) => void;
}

/**
 * not_applicable: the controller does not run the EVtivity extension
 * (`localControllerExtension` answered standard), so no member list goes out.
 */
export type MemberListDelivery = 'accepted' | 'rejected' | 'unreachable' | 'not_applicable';

/**
 * Sends a Local Controller its member list (plan 8.2, F15; controller
 * decision LCD-12) as DataTransfer `com.evtivity.lc` / `MemberList`, and
 * records the list's hash once the controller accepted it. The members are
 * read from the database at send time, so a later send always carries the
 * latest list (P7: the same list sent twice changes nothing). A controller
 * that refused the list, or was not connected, still has the one it accepted
 * last. When only its answer is missing it may have either, so the CSMS forgets
 * which: the list counts as current again after the next accepted send.
 */
export async function sendMemberList(
  send: SendCommand,
  localControllerDbId: string,
  logger: Logger,
): Promise<MemberListDelivery> {
  const [controller] = await client<{ station_id: string; extension: string | null }[]>`
    SELECT cs.station_id, lc.extension FROM charging_stations cs
    JOIN local_controllers lc ON lc.station_id = cs.id
    WHERE cs.id = ${localControllerDbId} AND cs.kind = 'local_controller'
  `;
  if (controller == null) return 'rejected';
  // A standard controller keeps its own admission list;
  // an unknown state still gets the list.
  if (storedExtension(controller.extension) === 'standard') return 'not_applicable';
  const members = (
    await client<{ station_id: string }[]>`
      SELECT station_id FROM charging_stations
      WHERE local_controller_id = ${localControllerDbId} AND kind = 'station'
    `
  ).map((row) => row.station_id);
  const hash = memberListHash(members);
  const forgetAcceptedList = () => client`
    UPDATE local_controllers SET member_list_hash = NULL, updated_at = now()
    WHERE station_id = ${localControllerDbId} AND member_list_hash <> ${hash}
  `;
  let result: CommandResult;
  try {
    result = await send(controller.station_id, 'DataTransfer', {
      vendorId: LOCAL_CONTROLLER_VENDOR_ID,
      messageId: MEMBER_LIST_MESSAGE_ID,
      data: memberListData(members),
    });
  } catch (err) {
    logger.warn({ err, localControllerDbId }, 'Member list not sent to the Local Controller');
    await forgetAcceptedList();
    return 'unreachable';
  }
  if (result.error != null || result.response == null) {
    if (result.offline !== true && result.callError !== true) await forgetAcceptedList();
    return 'unreachable';
  }
  if (result.response['status'] !== 'Accepted') {
    logger.warn(
      { localControllerDbId, status: result.response['status'] },
      'The Local Controller refused its member list',
    );
    return 'rejected';
  }
  // Only the list that was sent is recorded: a membership change while it
  // was on its way leaves a different hash, and the next send fixes it.
  await client`
    UPDATE local_controllers
    SET member_list_hash = ${hash}, member_list_accepted_at = now(), updated_at = now()
    WHERE station_id = ${localControllerDbId}
  `;
  return 'accepted';
}

const EXTENSION_COMPONENT = 'EVtivityLocalController';
const EXTENSION_VARIABLE = 'ZoneConfigSchemaVersions';

/**
 * Whether a controller runs the EVtivity extension (DataTransfer
 * `com.evtivity.lc`: MemberList, ZoneConfig, HeldMessages). NULL is unknown.
 */
export type LocalControllerExtension = 'evtivity' | 'standard';

/**
 * The single decider of the extension state (plan
 * 2026-12-19-lc-standard-members, safety spec), from the controller's own
 * GetVariables reply. evtivity: `EVtivityLocalController.ZoneConfigSchemaVersions`
 * Accepted and listing `ZONE_SCHEMA_VERSION`. standard: the controller reports
 * the component or variable unknown (an OCA controller without the
 * extension). Anything else, no reply included, is unknown (null), which
 * never relaxes a check: the member list is still required.
 */
export function localControllerExtension(
  response: Record<string, unknown> | undefined,
): LocalControllerExtension | null {
  const results = response?.['getVariableResult'];
  if (!Array.isArray(results)) return null;
  const match = (
    results as {
      attributeStatus?: string;
      attributeValue?: string;
      component?: { name?: string };
      variable?: { name?: string };
    }[]
  ).find(
    (r) => r.component?.name === EXTENSION_COMPONENT && r.variable?.name === EXTENSION_VARIABLE,
  );
  if (match == null) return null;
  if (match.attributeStatus === 'UnknownComponent' || match.attributeStatus === 'UnknownVariable') {
    return 'standard';
  }
  if (match.attributeStatus !== 'Accepted' || typeof match.attributeValue !== 'string') return null;
  const versions = match.attributeValue.split(',').map((v) => v.trim());
  return versions.includes(String(ZONE_SCHEMA_VERSION)) ? 'evtivity' : null;
}

/** Reads a stored `local_controllers.extension` value; anything unexpected is unknown. */
function storedExtension(value: string | null | undefined): LocalControllerExtension | null {
  return value === 'evtivity' || value === 'standard' ? value : null;
}

/** The extension state the controller's last answered GetVariables reply set. */
export async function storedLocalControllerExtension(
  localControllerDbId: string,
): Promise<LocalControllerExtension | null> {
  const [row] = await client<{ extension: string | null }[]>`
    SELECT extension FROM local_controllers WHERE station_id = ${localControllerDbId}
  `;
  return storedExtension(row?.extension);
}

/**
 * Whether a join may move an online OCPP 2.x station to the controller
 * (invariant I3): the controller accepted the current member list, or the
 * GetVariables reply read during this join says standard. A stored state is
 * never enough: no fresh reply, no move without an accepted list.
 */
export function mayMoveMember(
  memberList: MemberListDelivery,
  freshReport: LocalControllerReport | null,
): boolean {
  return memberList === 'accepted' || freshReport?.extension === 'standard';
}

/** Whether a join sends no member list: the reply read during this join says standard. */
export function joinSkipsMemberList(freshReport: LocalControllerReport | null): boolean {
  return freshReport?.extension === 'standard';
}

/**
 * Whether a newer version may give the controller the extension: not when it says it has none. An
 * older EVtivity controller is unknown.
 */
export function mayUpdateForExtension(extension: LocalControllerExtension | null): boolean {
  return extension !== 'standard';
}

/**
 * A controller row with whether this CSMS supports its version, instead of its extension. The range
 * counts versions of the EVtivity controller; another vendor counts its own.
 */
export function withVersionCompatible<
  T extends { firmwareVersion: string | null; extension: string | null },
>({ extension, ...row }: T): Omit<T, 'extension'> & { versionCompatible: boolean } {
  return {
    ...row,
    versionCompatible:
      storedExtension(extension) === 'standard' ||
      isCompatibleLocalControllerVersion(row.firmwareVersion),
  };
}

/** Whether the controller may hold a delegated panel: the extension only. */
export function mayDelegateToController(extension: LocalControllerExtension | null): boolean {
  return extension === 'evtivity';
}

/** The controller variables the CSMS reads ([LC-WP] Table 1, 3.4). */
export const LOCAL_CONTROLLER_VARIABLES = [
  { component: 'LocalController', variable: 'OcppLcUrl' },
  { component: 'LocalController', variable: 'OcppLcPort' },
  { component: 'LocalController', variable: 'OcppLcTlsPort' },
  { component: 'LocalController', variable: 'Functions' },
  {
    component: 'CustomizationCtrlr',
    variable: 'CustomImplementationEnabled',
    variableInstance: OTHER_CERTIFICATE_VENDOR_ID,
  },
  // The EVtivity extension marker: a constant of the EVtivity Local Controller.
  { component: EXTENSION_COMPONENT, variable: EXTENSION_VARIABLE },
  // A00.FR.404 in EVtivity mode; an older build answers it unknown.
  {
    component: STATION_CERTIFICATE_ORGANIZATION_COMPONENT,
    variable: STATION_CERTIFICATE_ORGANIZATION_VARIABLE,
  },
  // How it is installed; a build from before the packages answers unknown.
  { component: EXTENSION_COMPONENT, variable: 'InstallKind' },
  { component: EXTENSION_COMPONENT, variable: 'Platform' },
  { component: EXTENSION_COMPONENT, variable: 'ReleaseBaseUrl' },
  { component: EXTENSION_COMPONENT, variable: 'PackageVersion' },
] as const;

export interface LocalControllerReport {
  lcUrl: string | null;
  lcPort: number | null;
  lcTlsPort: number | null;
  /** The reported Functions value; Proxy when none is reported (LC.014), null when too long. */
  functions: string | null;
  otherCertificateEnabled: boolean;
  /** `localControllerExtension` of the same reply. */
  extension: LocalControllerExtension | null;
  /**
   * The reported `EVtivityLocalController.StationCertificateOrganization`,
   * empty for no check. Null when the controller does not report it (an older
   * build answers UnknownComponent or UnknownVariable) or reports a value the
   * variable cannot hold.
   */
  csoName: string | null;
  /** 'image' or 'native'; null when the controller does not report it. */
  installKind: ControllerInstallKind | null;
  /** `<os>-<arch>`, such as linux-x64. */
  platform: string | null;
  /** Where a native controller takes its releases from; https only. */
  releaseBaseUrl: string | null;
  /** The version of the installed package; null for a container. */
  packageVersion: string | null;
}

function portValue(value: string | undefined): number | null {
  if (value == null || !/^\d{1,5}$/.test(value)) return null;
  const port = Number(value);
  return port >= 1 && port <= 65535 ? port : null;
}

/** Reads a GetVariables reply into the reported controller values. */
export function parseLocalControllerReport(
  response: Record<string, unknown> | undefined,
): LocalControllerReport {
  const results = (response?.['getVariableResult'] ?? []) as {
    attributeStatus?: string;
    attributeValue?: string;
    component?: { name?: string };
    variable?: { name?: string; instance?: string };
  }[];
  const value = (component: string, variable: string): string | undefined => {
    const match = results.find(
      (r) =>
        r.component?.name === component &&
        r.variable?.name === variable &&
        r.attributeStatus === 'Accepted',
    );
    return match?.attributeValue;
  };
  const url = value('LocalController', 'OcppLcUrl');
  // LC.014: a controller that reports no Functions value counts as Proxy.
  const reported = value('LocalController', 'Functions');
  const functions =
    reported == null || reported.trim() === '' ? ASSUMED_LOCAL_CONTROLLER_FUNCTIONS : reported;
  const kind = value(EXTENSION_COMPONENT, 'InstallKind');
  const platform = value(EXTENSION_COMPONENT, 'Platform');
  const base = value(EXTENSION_COMPONENT, 'ReleaseBaseUrl');
  const packageVersion = value(EXTENSION_COMPONENT, 'PackageVersion');
  return {
    lcUrl: url != null && url.length <= 512 ? url : null,
    lcPort: portValue(value('LocalController', 'OcppLcPort')),
    lcTlsPort: portValue(value('LocalController', 'OcppLcTlsPort')),
    functions: functions.length <= 128 ? functions : null,
    otherCertificateEnabled:
      value('CustomizationCtrlr', 'CustomImplementationEnabled')?.toLowerCase() === 'true',
    extension: localControllerExtension(response),
    csoName: reportedCsoName(
      value(STATION_CERTIFICATE_ORGANIZATION_COMPONENT, STATION_CERTIFICATE_ORGANIZATION_VARIABLE),
    ),
    installKind: kind === 'image' || kind === 'native' ? kind : null,
    platform: platform != null && /^[a-z0-9-]{1,32}$/.test(platform) ? platform : null,
    releaseBaseUrl:
      base != null && base.length <= 512 && URL.parse(base)?.protocol === 'https:' ? base : null,
    packageVersion:
      packageVersion != null && isControllerReleaseVersion(packageVersion) ? packageVersion : null,
  };
}

function reportedCsoName(value: string | undefined): string | null {
  return value == null ? null : normalizeStationCertificateOrganization(value);
}

/**
 * Reads the controller's own variables and stores them on its
 * local_controllers row. Returns null when it did not answer.
 */
export async function refreshLocalControllerReport(
  send: SendCommand,
  localControllerDbId: string,
  stationOcppId: string,
  logger: Logger,
): Promise<LocalControllerReport | null> {
  let result: CommandResult;
  try {
    result = await send(stationOcppId, 'GetVariables', {
      getVariableData: LOCAL_CONTROLLER_VARIABLES.map((item) => ({
        component: { name: item.component },
        variable: {
          name: item.variable,
          ...('variableInstance' in item ? { instance: item.variableInstance } : {}),
        },
      })),
    });
  } catch (err) {
    logger.warn({ err, localControllerDbId }, 'Local Controller variables not read');
    return null;
  }
  if (result.error != null || result.response == null) return null;
  const report = parseLocalControllerReport(result.response);
  const [row] = await client<{ old_extension: string | null }[]>`
    UPDATE local_controllers lc
    SET lc_url = ${report.lcUrl}, lc_port = ${report.lcPort}, lc_tls_port = ${report.lcTlsPort},
        functions = ${report.functions},
        other_certificate_enabled = ${report.otherCertificateEnabled},
        extension = ${report.extension}, cso_name = ${report.csoName},
        install_kind = ${report.installKind}, platform = ${report.platform},
        release_base_url = ${report.releaseBaseUrl}, package_version = ${report.packageVersion},
        reported_at = now(), updated_at = now()
    FROM (
      SELECT station_id, extension FROM local_controllers
      WHERE station_id = ${localControllerDbId} FOR UPDATE
    ) old
    WHERE lc.station_id = old.station_id
    RETURNING old.extension AS old_extension
  `;
  // A change of the extension state changes which checks a join takes: audit it.
  const before = storedExtension(row?.old_extension);
  if (row != null && before !== report.extension) {
    await writeAudit(
      { table: stationAuditLog, idColumn: 'station_id' },
      {
        entityId: localControllerDbId,
        entityIdSnapshot: localControllerDbId,
        action: 'updated',
        actor: 'ocpp',
        actorLabel: 'GetVariables',
        before: { extension: before },
        after: { extension: report.extension },
        notes: `Local controller extension state changed from ${before ?? 'unknown'} to ${report.extension ?? 'unknown'}`,
      },
      undefined,
      logger,
    );
  }
  return report;
}

export type FunctionsDelivery = 'accepted' | 'rejected' | 'unreachable';

/**
 * Sets the controller's `LocalController.Functions` to the configured value
 * (F69) with SetVariables, and stores it as the reported value once the
 * controller accepted it. A refusal leaves the reported value as it is, so
 * the controller page shows the difference.
 */
export async function sendConfiguredFunctions(
  send: SendCommand,
  localControllerDbId: string,
  stationOcppId: string,
  functions: string,
  logger: Logger,
): Promise<FunctionsDelivery> {
  let result: CommandResult;
  try {
    result = await send(stationOcppId, 'SetVariables', {
      setVariableData: [
        {
          attributeValue: functions,
          component: { name: 'LocalController' },
          variable: { name: 'Functions' },
        },
      ],
    });
  } catch (err) {
    logger.warn({ err, localControllerDbId }, 'Local Controller functions not sent');
    return 'unreachable';
  }
  if (result.error != null || result.response == null) return 'unreachable';
  const [first] = (result.response['setVariableResult'] ?? []) as { attributeStatus?: string }[];
  if (first?.attributeStatus !== 'Accepted') {
    logger.warn(
      { localControllerDbId, status: first?.attributeStatus, functions },
      'The Local Controller refused its functions',
    );
    return 'rejected';
  }
  await client`
    UPDATE local_controllers SET functions = ${functions}, reported_at = now(), updated_at = now()
    WHERE station_id = ${localControllerDbId}
  `;
  return 'accepted';
}

/**
 * The station certificate organization to send after a boot, or null for
 * none: the configured value (null or empty: no check) when the controller
 * reported the variable with another value. A controller that did not answer
 * or does not know the variable (an older build) gets nothing, so it never
 * sees a SetVariables it refuses at every boot.
 */
export function stationCertificateOrganizationToSend(
  configured: string | null,
  report: LocalControllerReport | null,
): string | null {
  if (report?.csoName == null) return null;
  const wanted = stationCertificateOrganizationOf(configured);
  return wanted === report.csoName ? null : wanted;
}

/**
 * Sets the controller's `EVtivityLocalController.StationCertificateOrganization`
 * with SetVariables (empty: no check), and stores it as the reported value
 * once the controller accepted it. A refusal or no answer leaves the reported
 * value as it is, so the controller page never shows a check the controller
 * does not run.
 */
export async function sendStationCertificateOrganization(
  send: SendCommand,
  localControllerDbId: string,
  stationOcppId: string,
  csoName: string,
  logger: Logger,
): Promise<FunctionsDelivery> {
  let result: CommandResult;
  try {
    result = await send(stationOcppId, 'SetVariables', {
      setVariableData: [
        {
          attributeValue: csoName,
          component: { name: STATION_CERTIFICATE_ORGANIZATION_COMPONENT },
          variable: { name: STATION_CERTIFICATE_ORGANIZATION_VARIABLE },
        },
      ],
    });
  } catch (err) {
    logger.warn(
      { err, localControllerDbId },
      'Local Controller station certificate organization not sent',
    );
    return 'unreachable';
  }
  if (result.error != null || result.response == null) return 'unreachable';
  const [first] = (result.response['setVariableResult'] ?? []) as { attributeStatus?: string }[];
  if (first?.attributeStatus !== 'Accepted') {
    logger.warn(
      { localControllerDbId, status: first?.attributeStatus },
      'The Local Controller refused its station certificate organization',
    );
    return 'rejected';
  }
  await client`
    UPDATE local_controllers SET cso_name = ${csoName}, reported_at = now(), updated_at = now()
    WHERE station_id = ${localControllerDbId}
  `;
  return 'accepted';
}
