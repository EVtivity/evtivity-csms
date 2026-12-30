// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Whether a charger can take a client certificate, and what it allows. The questions change nothing
// on it.

import { isOcpp21 } from '@evtivity/lib/ocpp-version';
import type { CommandAnswer } from './certificate-install-step.js';
import type { CommandResult } from './ocpp-command.js';
import {
  StationCommandFailedError,
  getStationVariables,
  stationProtocolOf,
} from './station-security-switch.js';
import type { SendCommand, StationVariable, SwitchStation } from './station-security-switch.js';

/** What came of a command: whether the station can have acted on it, and what it said. */
export function commandOutcome(result: CommandResult): CommandAnswer['outcome'] {
  const { error } = result;
  if (error == null) return 'accepted';
  if (result.offline === true || result.queued === true) return 'offline';
  if (result.timedOut === true || result.replyLost === true) return 'no_answer';
  if (result.code != null) return 'not_supported';
  if (/^CALLERROR Not(?:Implemented|Supported)\b/.test(error)) return 'not_supported';
  if (error.startsWith('CALLERROR ')) return 'refused';
  // A CALL that never left the OCPP server, or a publish that failed.
  if (result.notSent === true || error === 'Internal error sending command') return 'not_sent';
  return 'no_answer';
}

const CSMS_ROOT = 'CSMSRootCertificate';

/** Asks for the installed CSMS roots. Null entries: the station does not list its certificates. */
export async function listInstalledRoots(
  station: Pick<SwitchStation, 'stationId'>,
  send: SendCommand,
): Promise<{ result: CommandResult; entries: unknown[] | null }> {
  const result = await send(station.stationId, 'GetInstalledCertificateIds', {
    certificateType: [CSMS_ROOT],
  });
  if (result.error != null) return { result, entries: null };
  const entries = result.response?.['certificateHashDataChain'];
  return { result, entries: Array.isArray(entries) ? entries : [] };
}

interface Reported {
  /** 2.x: OrganizationName is there. 1.6: SecurityProfile is there. */
  knowsCertificates: boolean;
  oneRootOnly: string | undefined;
  maxChainLength: string | undefined;
  /** 2.1: the web address of the active network slot. */
  serverUrl: string | undefined;
}

async function reported2x(station: SwitchStation, send: SendCommand): Promise<Reported> {
  // 2.0.1 has no NetworkConfiguration component, and profile 3 is no switch.
  const asksServer = isOcpp21(stationProtocolOf(station)) && station.securityProfile < 3;
  const variables: StationVariable[] = [
    { component: 'SecurityCtrlr', variable: 'OrganizationName' },
    { component: 'SecurityCtrlr', variable: 'AdditionalRootCertificateCheck' },
    { component: 'SecurityCtrlr', variable: 'MaxCertificateChainSize' },
    ...(asksServer
      ? [{ component: 'OCPPCommCtrlr', variable: 'NetworkConfigurationPriority' }]
      : []),
  ];
  const [organization, oneRootOnly, maxChainLength, priority] = await getStationVariables(
    station,
    variables,
    send,
  );
  const slot = priority?.split(',')[0]?.trim() ?? '';
  const [serverUrl] =
    slot === ''
      ? [undefined]
      : await getStationVariables(
          station,
          [{ component: 'NetworkConfiguration', instance: slot, variable: 'OcppCsmsUrl' }],
          send,
        );
  return { knowsCertificates: organization != null, oneRootOnly, maxChainLength, serverUrl };
}

async function reported16(station: SwitchStation, send: SendCommand): Promise<Reported> {
  const key = [
    'SecurityProfile',
    'CpoName',
    'AdditionalRootCertificateCheck',
    'CertificateSignedMaxChainSize',
  ];
  const result = await send(station.stationId, 'GetConfiguration', { key }, 'ocpp1.6');
  if (result.error != null) throw new StationCommandFailedError('GetConfiguration', result);
  const entries = (result.response?.['configurationKey'] ?? []) as {
    key: string;
    value?: string;
  }[];
  const valueOf = (name: string): string | undefined => entries.find((e) => e.key === name)?.value;
  return {
    knowsCertificates: entries.some((e) => e.key === 'SecurityProfile'),
    oneRootOnly: valueOf('AdditionalRootCertificateCheck'),
    maxChainLength: valueOf('CertificateSignedMaxChainSize'),
    serverUrl: undefined,
  };
}

const hostOf = (url: string | null | undefined): string | null =>
  url == null ? null : (URL.parse(url)?.hostname.toLowerCase() ?? null);

/**
 * Asks a connected station whether it can take a client certificate. `servedHosts` are the hosts
 * the CSMS serves: a 2.1 station whose active network slot names none of them, and not the one it
 * connected to either, reaches the CSMS through another server.
 */
export async function checkCertificateSupport(
  station: SwitchStation,
  servedHosts: readonly string[],
  send: SendCommand,
): Promise<CommandAnswer> {
  const is16 = stationProtocolOf(station) === 'ocpp1.6';
  const answer = (outcome: CommandAnswer['outcome'], detail: string | null): CommandAnswer => ({
    command: 'check_support',
    outcome,
    detail,
  });
  let reported: Reported;
  try {
    reported = await (is16 ? reported16(station, send) : reported2x(station, send));
  } catch (err) {
    if (!(err instanceof StationCommandFailedError)) throw err;
    return answer(commandOutcome(err.result), err.message);
  }
  const { result, entries } = await listInstalledRoots(station, send);
  const listed = commandOutcome(result);
  if (listed !== 'accepted' && listed !== 'refused' && listed !== 'not_supported') {
    return answer(listed, result.error ?? null);
  }
  // 1.6 needs the key it switches with. A 2.x station needs one sign of the certificate functions.
  if (!reported.knowsCertificates && (is16 || entries == null)) {
    return answer('not_supported', result.error ?? null);
  }
  const host = hostOf(reported.serverUrl);
  const reached = [hostOf(station.ocppEndpointUrl), ...servedHosts];
  const maxChainLength = Number(reported.maxChainLength);
  return {
    ...answer('accepted', null),
    support: {
      oneRootOnly: reported.oneRootOnly?.toLowerCase() === 'true',
      maxChainLength:
        Number.isInteger(maxChainLength) && maxChainLength > 0 ? maxChainLength : null,
      listsRoots: entries != null,
    },
    ...(host != null && !reached.includes(host) ? { otherServer: true } : {}),
  };
}
