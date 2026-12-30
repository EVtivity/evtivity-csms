// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Moves a connected station to a higher security profile (OCPP 2.x A05, OCPP 1.6 Security
// Whitepaper A05): the commands, one by one. The API's
// Security Profile field sends them all at once (`upgradeSecurityProfile`); the installation of a
// certificate sends them step by step (certificate-install.ts). Who may ask and what is audited is
// up to the caller.

import { and, eq, isNull } from 'drizzle-orm';
import { AppError, ValidationError } from '@evtivity/lib';
import type { Ocpp201NetworkInterface, StationOcppProtocol } from '@evtivity/lib';
import { db, stationConfigurations } from '@evtivity/database';
import { OCPP_COMMAND_RESPONSE_TIMEOUT_MS } from '@evtivity/load-rules/load-limit-records';
import { sendOcppCommandAndWait } from './ocpp-command.js';
import type { CommandResult } from './ocpp-command.js';

/** What the switch needs to know of a station. */
export interface SwitchStation {
  id: string;
  stationId: string;
  ocppProtocol: string | null;
  securityProfile: number;
  /** The address of its current connection (`charging_stations.ocpp_endpoint_url`). */
  ocppEndpointUrl: string | null;
}

export type SendCommand = (
  stationOcppId: string,
  action: string,
  payload: Record<string, unknown>,
  /** Set when action and payload are already in this version's own form. */
  version?: string,
) => Promise<CommandResult>;

/** Never kept for a later connection: the caller was told by then that the change failed. */
const sendAndWait: SendCommand = (stationOcppId, action, payload) =>
  sendOcppCommandAndWait(stationOcppId, action, payload, undefined, { noQueue: true });

// The two functions below cover every answer a station can give: what is not certain is unknown.

/** What the status of an answer means. `after_restart`: stored, in use after the next restart. */
export type StationAnswer = 'accepted' | 'after_restart' | 'refused' | 'unknown';

/** The station did not set the value (OCPP 1.6 ConfigurationStatus, 2.x SetVariableStatusEnum and SetNetworkProfileStatusEnum). */
const REFUSALS = new Set([
  'Rejected',
  'NotSupported',
  'UnknownComponent',
  'UnknownVariable',
  'NotSupportedAttributeType',
  'Failed',
]);

export function answerOf(status: string | undefined): StationAnswer {
  if (status === 'Accepted') return 'accepted';
  if (status === 'RebootRequired') return 'after_restart';
  return status != null && REFUSALS.has(status) ? 'refused' : 'unknown';
}

/**
 * What became of a command. `accepted`: the station answered (the step reads what). `never_sent`:
 * the OCPP server is sure of it. `unknown`: the station may have carried it out. (The installation of
 * a certificate asks more of an answer: `commandOutcome` in certificate-support.ts.)
 */
export type ChangeOutcome = 'accepted' | 'refused' | 'never_sent' | 'unknown';

/** The CALLERROR codes that say the command did not run. InternalError and GenericError do not. */
const DID_NOT_RUN =
  /^CALLERROR (?:NotImplemented|NotSupported|SecurityError|ProtocolError|Format(?:ion)?Violation|MessageTypeNotSupported|RpcFrameworkError|\w+ConstraintViolation)\b/;

export function changeOutcome(result: CommandResult): ChangeOutcome {
  if (result.notSent === true) return 'never_sent';
  if (result.callError === true) {
    return DID_NOT_RUN.test(result.error ?? '') ? 'refused' : 'unknown';
  }
  return result.error == null ? 'accepted' : 'unknown';
}

const RECONNECT_CHECK_MS = 1_000;
/** A command whose reply was lost goes out this many times more. */
const LOST_REPLY_RESENDS = 2;

/**
 * Sends the commands of one change until its deadline, through the reconnect in the middle of it: a
 * station drops its connection after a new password (A01, scenario steps 3 and 4) and a 1.6 station
 * after a new profile (A05.FR.06).
 */
export interface ChangeSender {
  send: SendCommand;
  /**
   * What became of the last command, over all its tries, when its step ended with this error. After
   * one try whose answer is missing, a refusal is not certain any more: the station may refuse the
   * value it has (A05.FR.01).
   */
  outcome: (err: unknown) => Exclude<ChangeOutcome, 'accepted'>;
}

export function openChangeSender(options: {
  /** Wall clock, `Date.now()`: the time inside the commands counts too. */
  deadline: number;
  /**
   * Asked before each try; it throws when the change does not hold the station any more. Its
   * password must not reach the host that took over.
   */
  assertHeld?: () => Promise<void>;
  /** Asked before a reset that was not sent goes out again. */
  resetNeeded?: () => Promise<boolean>;
}): ChangeSender {
  const { deadline, assertHeld, resetNeeded } = options;
  let mayHaveArrived = false;
  const send: SendCommand = async (stationOcppId, action, payload) => {
    mayHaveArrived = false;
    let lost = 0;
    let last: CommandResult = { commandId: '', error: 'Out of time', notSent: true };
    const accepted = (): CommandResult => ({
      commandId: last.commandId,
      response: { status: 'Accepted' },
    });
    for (let first = true; ; first = false) {
      const leftMs = deadline - Date.now();
      if (leftMs <= 0) return { ...last, timedOut: true };
      if (!first && action === 'Reset' && (await resetNeeded?.()) === false) return accepted();
      await assertHeld?.();
      last = await sendOcppCommandAndWait(stationOcppId, action, payload, undefined, {
        noQueue: true,
        waitForHolder: true,
        timeoutMs: Math.min(OCPP_COMMAND_RESPONSE_TIMEOUT_MS, leftMs),
      });
      const outcome = changeOutcome(last);
      if (outcome === 'accepted' || outcome === 'refused') return last;
      if (outcome === 'unknown') mayHaveArrived = true;
      if (last.replyLost === true) {
        // The station closes the connection to restart. A second reset would stop it again.
        if (action === 'Reset') return accepted();
        if (++lost > LOST_REPLY_RESENDS) return { ...last, timedOut: true };
      } else if (outcome === 'unknown' ? last.offline !== true : last.code != null) {
        // Silence and a failed publish end the change, and so does a version that has no such command.
        return last;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, Math.min(RECONNECT_CHECK_MS, deadline - Date.now()))),
      );
    }
  };
  return {
    send,
    outcome: (err) => {
      if (mayHaveArrived) return 'unknown';
      if (err instanceof StationRefusedError) return 'refused';
      if (!(err instanceof StationCommandFailedError)) return 'unknown';
      const outcome = changeOutcome(err.result);
      return outcome === 'accepted' ? 'unknown' : outcome;
    },
  };
}

/** The command got no answer, or a CALLERROR (`result.error`). */
export class StationCommandFailedError extends AppError {
  constructor(
    action: string,
    readonly result: CommandResult,
  ) {
    // One super call at the top: a compiler sets `result` before a super call inside a branch.
    const [message, statusCode, code] =
      result.timedOut === true
        ? ([`${action}: the station did not respond`, 504, 'STATION_TIMEOUT'] as const)
        : ([
            `${action} failed: ${result.error ?? 'no response'}`,
            502,
            'OCPP_COMMAND_FAILED',
          ] as const);
    super(message, statusCode, code);
  }
}

/** The station answered and did not accept. */
export class StationRefusedError extends AppError {
  constructor(
    action: string,
    readonly stationStatus: string | undefined,
    hint = '',
  ) {
    super(
      `The station did not accept ${action} (${stationStatus ?? 'no status'})${hint}`,
      502,
      'STATION_SECURITY_CHANGE_REJECTED',
    );
  }
}

export function stationProtocolOf(
  station: Pick<SwitchStation, 'ocppProtocol'>,
): StationOcppProtocol {
  const protocol = station.ocppProtocol;
  return protocol === 'ocpp1.6' || protocol === 'ocpp2.0.1' ? protocol : 'ocpp2.1';
}

// A SetVariables reply: 2.1 carries a per-variable attributeStatus, the 1.6
// ChangeConfiguration it is translated to carries a status.
function setVariableStatus(response: Record<string, unknown> | undefined): string | undefined {
  const results = response?.['setVariableResult'] as { attributeStatus?: string }[] | undefined;
  return results?.[0]?.attributeStatus ?? (response?.['status'] as string | undefined);
}

/** The station has the value, and uses it now or after its next restart. */
export type Taken = Exclude<StationAnswer, 'refused' | 'unknown'>;

export async function setStationVariable(
  station: SwitchStation,
  component: string,
  variable: string,
  value: string,
  options: { rejectionHint?: string; send?: SendCommand } = {},
): Promise<Taken> {
  const { rejectionHint = '', send = sendAndWait } = options;
  const result = await send(station.stationId, 'SetVariables', {
    setVariableData: [
      { component: { name: component }, variable: { name: variable }, attributeValue: value },
    ],
  });
  if (result.error != null) throw new StationCommandFailedError(`${component}.${variable}`, result);
  const status = setVariableStatus(result.response);
  const answer = answerOf(status);
  if (answer === 'refused') {
    throw new StationRefusedError(`${component}.${variable}`, status, rejectionHint);
  }
  if (answer === 'unknown') throw unclearAnswer(`${component}.${variable}`, status, result);
  return answer;
}

/** The station answered, but with nothing OCPP knows: it may have the value. */
function unclearAnswer(
  action: string,
  status: string | undefined,
  { commandId }: CommandResult,
): StationCommandFailedError {
  return new StationCommandFailedError(action, {
    commandId,
    error: `unclear answer (${status ?? 'no status'})`,
  });
}

/** The usual cause when a station refuses to switch to a TLS network profile (A05.FR.02-03). */
function missingCertificateHint(securityProfile: number): string {
  if (securityProfile < 2) return '';
  const station = securityProfile === 3 ? ' and a station certificate' : '';
  return `. For TLS the station needs the CA certificate that signed the server certificate${station}: install it, then try again`;
}

/**
 * 2.1 SetVariables(SecurityCtrlr.BasicAuthPassword); the OCPP server sends
 * ChangeConfiguration(AuthorizationKey, hex) to a 1.6 station.
 */
export async function sendStationPassword(
  station: SwitchStation,
  password: string,
  send: SendCommand = sendAndWait,
): Promise<Taken> {
  return setStationVariable(station, 'SecurityCtrlr', 'BasicAuthPassword', password, { send });
}

export async function resetStation(
  station: SwitchStation,
  type: 'Immediate' | 'OnIdle',
  send: SendCommand = sendAndWait,
): Promise<void> {
  const result = await send(station.stationId, 'Reset', { type });
  if (result.error != null) throw new StationCommandFailedError('Reset', result);
  const status = result.response?.['status'] as string | undefined;
  if (status !== 'Accepted' && status !== 'Scheduled')
    throw new StationRefusedError('Reset', status);
}

export interface StationVariable {
  component: string;
  instance?: string;
  variable: string;
  variableInstance?: string;
}

/** The values of 2.x variables; undefined for each one the station does not have. */
export async function getStationVariables(
  station: SwitchStation,
  items: StationVariable[],
  send: SendCommand = sendAndWait,
): Promise<(string | undefined)[]> {
  const most = items.length === 1 ? 1 : await variablesPerMessage(station.id);
  const values: (string | undefined)[] = [];
  for (let from = 0; from < items.length; from += most) {
    values.push(...(await askVariables(station, items.slice(from, from + most), send)));
  }
  return values;
}

/** B06.FR.05: DeviceDataCtrlr.ItemsPerMessage[GetVariables]; a station that named none gets 3. */
async function variablesPerMessage(stationDbId: string): Promise<number> {
  const [row] = await db
    .select({ value: stationConfigurations.value })
    .from(stationConfigurations)
    .where(
      and(
        eq(stationConfigurations.stationId, stationDbId),
        eq(stationConfigurations.component, 'DeviceDataCtrlr'),
        isNull(stationConfigurations.instance),
        isNull(stationConfigurations.evseId),
        isNull(stationConfigurations.connectorId),
        eq(stationConfigurations.variable, 'ItemsPerMessage'),
        eq(stationConfigurations.variableInstance, 'GetVariables'),
        eq(stationConfigurations.attributeType, 'Actual'),
      ),
    );
  const named = Number.parseInt(row?.value ?? '', 10);
  return named > 0 ? named : 3;
}

async function askVariables(
  station: SwitchStation,
  items: StationVariable[],
  send: SendCommand,
): Promise<(string | undefined)[]> {
  const result = await send(station.stationId, 'GetVariables', {
    getVariableData: items.map((i) => ({
      component: { name: i.component, ...(i.instance != null ? { instance: i.instance } : {}) },
      variable: {
        name: i.variable,
        ...(i.variableInstance != null ? { instance: i.variableInstance } : {}),
      },
    })),
  });
  if (result.error != null) throw new StationCommandFailedError('GetVariables', result);
  const results = (result.response?.['getVariableResult'] ?? []) as {
    attributeStatus?: string;
    attributeValue?: string;
    component?: { name?: string; instance?: string };
    variable?: { name?: string };
  }[];
  return items.map((item) => {
    const match = results.find(
      (r) =>
        r.component?.name === item.component &&
        r.variable?.name === item.variable &&
        (item.instance == null || r.component.instance === item.instance),
    );
    return match?.attributeStatus === 'Accepted' ? match.attributeValue : undefined;
  });
}

// The Basic Auth username is the station id (security profiles 1 and 2, checked by the
// OCPP connection auth), so a profile carrying a password names it as the
// identity. NetworkConnectionProfileType.identity holds at most 48 characters;
// a longer id is left out and the station keeps using its own id.
const MAX_PROFILE_IDENTITY_LENGTH = 48;

function basicAuthCredentials(
  stationId: string,
  password: string,
): { identity?: string; basicAuthPassword: string } {
  return stationId.length <= MAX_PROFILE_IDENTITY_LENGTH
    ? { identity: stationId, basicAuthPassword: password }
    : { basicAuthPassword: password };
}

export function prioritySlots(priority: string | undefined): string[] {
  const slots = (priority ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  if (slots.length === 0) {
    throw new AppError(
      'The station did not report NetworkConfigurationPriority',
      502,
      'STATION_SECURITY_CHANGE_REJECTED',
    );
  }
  return slots;
}

export interface NetworkProfileOptions {
  /** The public wss:// address of the CSMS (OCPP_STATION_TLS_URL). */
  tlsUrl: string | null | undefined;
  /** The network interface of the new network profile; OCPP 2.0.1 needs it, other versions ignore it. */
  ocppInterface?: Ocpp201NetworkInterface | undefined;
  /** Use `tlsUrl` although the station is on TLS already: something before the OCPP server ends it. */
  otherAddress?: boolean;
}

// Profiles 2 and 3 need TLS. Moving from plain WebSocket to TLS needs the
// public wss:// address; otherwise the station keeps its current address.
function needsTlsUrl(
  station: SwitchStation,
  profile: number,
  options: NetworkProfileOptions,
): boolean {
  return profile >= 2 && (station.securityProfile < 2 || options.otherAddress === true);
}

function requireTlsUrl(options: NetworkProfileOptions): string {
  const url = options.tlsUrl;
  if (url == null || url === '') {
    throw new AppError(
      'OCPP_STATION_TLS_URL is not configured, so the station cannot be moved to TLS',
      400,
      'STATION_TLS_URL_NOT_CONFIGURED',
    );
  }
  return url;
}

// NetworkConnectionProfileType.messageTimeout guideline (OCPP 2.0.1 and 2.1).
const DEFAULT_MESSAGE_TIMEOUT_SECONDS = 30;

export function messageTimeoutSeconds(reported: string | undefined): number {
  const value = Number(reported ?? DEFAULT_MESSAGE_TIMEOUT_SECONDS);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_MESSAGE_TIMEOUT_SECONDS;
}

export interface Ocpp201NetworkTarget {
  ocppCsmsUrl: string;
  ocppInterface: Ocpp201NetworkInterface;
}

// OCPP 2.0.1 has no NetworkConfiguration component to read the active slot
// from, so the new profile is built from what the CSMS knows: the address the
// station connects on (or the public TLS address) and the operator's interface.
export function ocpp201NetworkTarget(
  station: SwitchStation,
  profile: number,
  options: NetworkProfileOptions,
): Ocpp201NetworkTarget {
  const { ocppInterface } = options;
  if (ocppInterface == null) {
    throw new ValidationError(
      'ocppInterface is required to upgrade the security profile of a connected OCPP 2.0.1 station',
    );
  }
  if (needsTlsUrl(station, profile, options))
    return { ocppCsmsUrl: requireTlsUrl(options), ocppInterface };
  if (station.ocppEndpointUrl == null || station.ocppEndpointUrl === '') {
    throw new AppError(
      'The address this station connects on is not known yet. It is recorded when the station next connects.',
      400,
      'STATION_ENDPOINT_URL_UNKNOWN',
    );
  }
  return { ocppCsmsUrl: station.ocppEndpointUrl, ocppInterface };
}

/**
 * Sends the command after which the station may use the new profile at any moment: a 1.6 station
 * disconnects on it (A05.FR.06), a 2.x one may restart by itself. The caller stores that the
 * profile is accepted before it calls `send`.
 */
export type Offer = (send: () => Promise<void>) => Promise<void>;

export interface NetworkProfilePlan {
  /** The slots of NetworkConfigurationPriority now, in order. */
  slots: string[];
  /** The lowest free slot, for the new network profile. */
  slot: number;
  connectionData: Record<string, unknown>;
}

/** The new network profile next to the slots the station has. */
export function planNetworkProfile(
  slots: string[],
  connectionData: Record<string, unknown>,
): NetworkProfilePlan {
  let slot = 1;
  while (slots.includes(String(slot))) slot++;
  return { slots, slot, connectionData };
}

/** Slots outside the priority list that are looked at before one is written. */
const SLOTS_LOOKED_AT = 5;

/**
 * The lowest slot of an OCPP 2.1 station that neither its priority list names nor somebody else
 * filled: an entry with another address is never overwritten. One with the same address is an
 * earlier try of the CSMS.
 */
async function freeSlot21(
  station: SwitchStation,
  slots: string[],
  ocppCsmsUrl: string,
  send?: SendCommand,
): Promise<number> {
  const candidates: number[] = [];
  for (let slot = 1; candidates.length < SLOTS_LOOKED_AT; slot++) {
    if (!slots.includes(String(slot))) candidates.push(slot);
  }
  const urls = await getStationVariables(
    station,
    candidates.map((slot) => ({
      component: 'NetworkConfiguration',
      instance: String(slot),
      variable: 'OcppCsmsUrl',
    })),
    send,
  );
  const free = candidates.find((_slot, i) => (urls[i] ?? '') === '' || urls[i] === ocppCsmsUrl);
  if (free != null) return free;
  throw new AppError(
    'The station has no free network configuration slot',
    502,
    'STATION_SECURITY_CHANGE_REJECTED',
  );
}

export async function sendNetworkProfile(
  station: SwitchStation,
  plan: NetworkProfilePlan,
  send: SendCommand = sendAndWait,
): Promise<void> {
  const result = await send(station.stationId, 'SetNetworkProfile', {
    configurationSlot: plan.slot,
    connectionData: plan.connectionData,
  });
  if (result.error != null) throw new StationCommandFailedError('SetNetworkProfile', result);
  const status = result.response?.['status'] as string | undefined;
  const answer = answerOf(status);
  if (answer === 'refused') throw new StationRefusedError('SetNetworkProfile', status);
  if (answer !== 'accepted') throw unclearAnswer('SetNetworkProfile', status, result);
}

/**
 * Rejected when the station lacks a CSMS root certificate (profiles 2-3) or a station
 * certificate (profile 3), A05.FR.02-03: the message says so.
 */
export async function sendNetworkPriority(
  station: SwitchStation,
  slots: string[],
  securityProfile: number,
  send?: SendCommand,
): Promise<void> {
  await setStationVariable(
    station,
    'OCPPCommCtrlr',
    'NetworkConfigurationPriority',
    slots.join(','),
    {
      rejectionHint: missingCertificateHint(securityProfile),
      ...(send != null ? { send } : {}),
    },
  );
}

/**
 * SetNetworkProfile into the lowest free slot, put it first in NetworkConfigurationPriority with
 * the old slots after it, then Reset(OnIdle). The station falls back to the old slots when the new
 * one fails (B10.FR.03) and drops the lower profiles once it connects with the new one
 * (A05.FR.06).
 */
export async function applyNetworkProfile(
  station: SwitchStation,
  plan: NetworkProfilePlan,
  offer: Offer = (send) => send(),
  send: SendCommand = sendAndWait,
  offerPassword: Offer = (send) => send(),
): Promise<void> {
  await offerPassword(() => sendNetworkProfile(station, plan, send));
  await offer(() =>
    sendNetworkPriority(
      station,
      [String(plan.slot), ...plan.slots],
      Number(plan.connectionData['securityProfile']),
      send,
    ),
  );
  await resetStation(station, 'OnIdle', send);
}

/** OCPP 2.1 A05: the new profile copies the active slot's NetworkConfiguration. */
export async function networkProfile21(
  station: SwitchStation,
  profile: number,
  password: string | undefined,
  options: NetworkProfileOptions,
  send?: SendCommand,
): Promise<NetworkProfilePlan> {
  const [priority] = await getStationVariables(
    station,
    [{ component: 'OCPPCommCtrlr', variable: 'NetworkConfigurationPriority' }],
    send,
  );
  const slots = prioritySlots(priority);
  const activeSlot = slots[0] ?? '';
  const [currentUrl, ocppInterface, messageTimeout] = await getStationVariables(
    station,
    [
      { component: 'NetworkConfiguration', instance: activeSlot, variable: 'OcppCsmsUrl' },
      { component: 'NetworkConfiguration', instance: activeSlot, variable: 'OcppInterface' },
      { component: 'NetworkConfiguration', instance: activeSlot, variable: 'MessageTimeout' },
    ],
    send,
  );

  const ocppCsmsUrl = needsTlsUrl(station, profile, options) ? requireTlsUrl(options) : currentUrl;
  if (ocppCsmsUrl == null || ocppCsmsUrl === '') {
    throw new AppError(
      'The station did not report its CSMS URL',
      502,
      'STATION_SECURITY_CHANGE_REJECTED',
    );
  }

  const connectionData = {
    // Ignored by 2.1 stations; required by OCTT TC_A_19.
    ocppVersion: 'OCPP20',
    ocppInterface: ocppInterface ?? 'Wired0',
    ocppTransport: 'JSON',
    messageTimeout: messageTimeoutSeconds(messageTimeout),
    ocppCsmsUrl,
    securityProfile: profile,
    ...(password != null ? basicAuthCredentials(station.stationId, password) : {}),
  };
  return { slots, slot: await freeSlot21(station, slots, ocppCsmsUrl, send), connectionData };
}

/**
 * OCPP 2.0.1 A05: 2.0.1 profiles carry no identity or password, so a password goes first through
 * SetVariables; the username is the station id.
 */
export async function networkProfile201(
  station: SwitchStation,
  profile: number,
  target: Ocpp201NetworkTarget,
  send?: SendCommand,
): Promise<NetworkProfilePlan> {
  const [priority, messageTimeout] = await getStationVariables(
    station,
    [
      { component: 'OCPPCommCtrlr', variable: 'NetworkConfigurationPriority' },
      { component: 'OCPPCommCtrlr', variable: 'MessageTimeout', variableInstance: 'Default' },
    ],
    send,
  );
  return planNetworkProfile(prioritySlots(priority), {
    ocppVersion: 'OCPP20',
    ocppTransport: 'JSON',
    ocppCsmsUrl: target.ocppCsmsUrl,
    messageTimeout: messageTimeoutSeconds(messageTimeout),
    securityProfile: profile,
    ocppInterface: target.ocppInterface,
  });
}

/**
 * OCPP 1.6 Security Whitepaper: the station accepts when every prerequisite is met (A05.FR.02 to
 * 05). With RebootRequired it changes at the restart that follows in every flow.
 */
export async function sendSecurityProfile16(
  station: SwitchStation,
  profile: number,
  send?: SendCommand,
): Promise<void> {
  await setStationVariable(
    station,
    'SecurityCtrlr',
    'SecurityProfile',
    String(profile),
    send != null ? { send } : {},
  );
}

/** The password a station gets together with a higher profile; undefined when it keeps its own. */
export interface UpgradePassword {
  value: string;
  /** Sends it as a command of its own and accepts it (1.6, 2.0.1; A01.FR.03). */
  send: () => Promise<void>;
  /** Accepts it before the network profile that holds it goes out (2.1). */
  offer: Offer;
}

/**
 * Sends a higher security profile to a connected station, all steps at once. 1.6 (Security
 * Whitepaper): AuthorizationKey when needed, ChangeConfiguration(SecurityProfile), then a Hard
 * reset (OCTT 1.6 security tests). `target201` is the checked address of an OCPP 2.0.1 station.
 */
export async function upgradeSecurityProfile(
  station: SwitchStation,
  profile: number,
  password: UpgradePassword | undefined,
  options: NetworkProfileOptions,
  target201: Ocpp201NetworkTarget | null,
  offer: Offer,
  send: SendCommand,
): Promise<void> {
  if (stationProtocolOf(station) === 'ocpp1.6') {
    await password?.send();
    await offer(() => sendSecurityProfile16(station, profile, send));
    await resetStation(station, 'Immediate', send);
  } else if (target201 != null) {
    const plan = await networkProfile201(station, profile, target201, send);
    await password?.send();
    await applyNetworkProfile(station, plan, offer, send);
  } else {
    const plan = await networkProfile21(station, profile, password?.value, options, send);
    await applyNetworkProfile(station, plan, offer, send, password?.offer);
  }
}
