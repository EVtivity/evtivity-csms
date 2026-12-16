// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client } from '@evtivity/database';
import {
  LOCAL_CONTROLLER_VENDOR_ID,
  MEMBER_LIST_MESSAGE_ID,
  OTHER_CERTIFICATE_VENDOR_ID,
  memberListData,
  memberListHash,
} from '@evtivity/lib/local-controller';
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

export type MemberListDelivery = 'accepted' | 'rejected' | 'unreachable';

/**
 * Sends a Local Controller its member list (plan 8.2, F15; controller
 * decision LCD-12) as DataTransfer `com.evtivity.lc` / `MemberList`, and
 * records the list's hash once the controller accepted it. The members are
 * read from the database at send time, so a later send always carries the
 * latest list (P7: the same list sent twice changes nothing).
 */
export async function sendMemberList(
  send: SendCommand,
  localControllerDbId: string,
  logger: Logger,
): Promise<MemberListDelivery> {
  const [controller] = await client<{ station_id: string }[]>`
    SELECT cs.station_id FROM charging_stations cs
    JOIN local_controllers lc ON lc.station_id = cs.id
    WHERE cs.id = ${localControllerDbId} AND cs.kind = 'local_controller'
  `;
  if (controller == null) return 'rejected';
  const members = (
    await client<{ station_id: string }[]>`
      SELECT station_id FROM charging_stations
      WHERE local_controller_id = ${localControllerDbId} AND kind = 'station'
    `
  ).map((row) => row.station_id);
  const hash = memberListHash(members);
  let result: CommandResult;
  try {
    result = await send(controller.station_id, 'DataTransfer', {
      vendorId: LOCAL_CONTROLLER_VENDOR_ID,
      messageId: MEMBER_LIST_MESSAGE_ID,
      data: memberListData(members),
    });
  } catch (err) {
    logger.warn({ err, localControllerDbId }, 'Member list not sent to the Local Controller');
    return 'unreachable';
  }
  if (result.error != null || result.response == null) return 'unreachable';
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
] as const;

export interface LocalControllerReport {
  lcUrl: string | null;
  lcPort: number | null;
  lcTlsPort: number | null;
  functions: string | null;
  otherCertificateEnabled: boolean;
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
  const functions = value('LocalController', 'Functions');
  return {
    lcUrl: url != null && url.length <= 512 ? url : null,
    lcPort: portValue(value('LocalController', 'OcppLcPort')),
    lcTlsPort: portValue(value('LocalController', 'OcppLcTlsPort')),
    functions: functions != null && functions.length <= 128 ? functions : null,
    otherCertificateEnabled:
      value('CustomizationCtrlr', 'CustomImplementationEnabled')?.toLowerCase() === 'true',
  };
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
  await client`
    UPDATE local_controllers
    SET lc_url = ${report.lcUrl}, lc_port = ${report.lcPort}, lc_tls_port = ${report.lcTlsPort},
        functions = ${report.functions},
        other_certificate_enabled = ${report.otherCertificateEnabled},
        reported_at = now(), updated_at = now()
    WHERE station_id = ${localControllerDbId}
  `;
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
