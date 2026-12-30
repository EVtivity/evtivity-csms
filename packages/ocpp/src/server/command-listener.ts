// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { LC_CERTIFICATE_TYPE, OTHER_CERTIFICATE_VENDOR_ID } from '@evtivity/lib/local-controller';
import crypto from 'node:crypto';
import type {
  Logger,
  EventBus,
  PubSubClient,
  Subscription,
  ConnectionRegistry,
} from '@evtivity/lib';
import {
  OCPP_COMMANDS_CHANNEL,
  OCPP_COMMAND_RESULTS_CHANNEL,
  OCPP_VERSION_MISMATCH,
  tryParseJson,
} from '@evtivity/lib';
import { StationNotConnectedError } from './command-dispatcher.js';
import type { CommandDispatcher } from './command-dispatcher.js';
import {
  CommandNotSentError,
  CommandQueueTimeoutError,
  CommandReplyLostError,
  CommandReplacedError,
  CommandTimeoutError,
  StationCallError,
} from './message-correlator.js';
import { Ocpp201CommandError } from './ocpp201/to-ocpp201.js';
import { publishMessageLog } from './message-log.js';
import {
  holdsStationCredential,
  maskStationCredentials,
  maskUrlPassword,
} from '@evtivity/ocpp-protocol/secret-config';
import {
  MESSAGE_TYPE_CALL,
  MESSAGE_TYPE_CALLERROR,
} from '@evtivity/ocpp-protocol/protocol/message-types';
import { rememberIssuedCentralToken } from '../authorization/issued-central-tokens.js';

const CHANNEL = OCPP_COMMANDS_CHANNEL;

/** A SetVariableMonitoring request with a DataLink.SignalStrength item (the low signal monitor). */
function holdsSignalStrengthMonitor(payload: Record<string, unknown>): boolean {
  const data = payload['setMonitoringData'];
  return (
    Array.isArray(data) &&
    data.some((item: unknown) => {
      const entry = item as { component?: { name?: unknown }; variable?: { name?: unknown } };
      return entry.component?.name === 'DataLink' && entry.variable?.name === 'SignalStrength';
    })
  );
}

/** A GetMonitoringReport that reads a DataLink.SignalStrength monitor back (the low signal monitor). */
function readsSignalStrengthMonitor(payload: Record<string, unknown>): boolean {
  const list = payload['componentVariable'];
  return (
    Array.isArray(list) &&
    list.some((item: unknown) => {
      const entry = item as { component?: { name?: unknown }; variable?: { name?: unknown } };
      return entry.component?.name === 'DataLink' && entry.variable?.name === 'SignalStrength';
    })
  );
}

const RESULTS_CHANNEL = OCPP_COMMAND_RESULTS_CHANNEL;
/** A process registers a station that connects to it within this time. */
const REGISTRATION_WAIT_MS = 500;

interface CommandPayload {
  commandId?: string;
  stationId: string;
  action: string;
  payload: Record<string, unknown>;
  version?: string;
  /** Never queue for an offline station (publishOcppCommand `noQueue`). */
  noQueue?: boolean;
  /** The caller handles a refused ReserveNow (publishOcppCommand `callerSettles`). */
  callerSettles?: boolean;
  /** Publish a sent marker when the CALL goes out (publishOcppCommand `notifySent`). */
  notifySent?: boolean;
  /** A queued CALL with this key is replaced by this one (publishOcppCommand `replaceKey`). */
  replaceKey?: string;
  /** From the offline command queue (publishOcppCommand `fromQueue`). */
  fromQueue?: boolean;
}

export interface CommandListenerOptions {
  registry?: ConnectionRegistry;
  instanceId?: string;
  /** The clock of the database, which also stamps the rows an answer is compared with. */
  databaseNow?: () => Promise<Date>;
}

/** How long a command waits for the time of the database; without it, it is sent all the same. */
const DATABASE_TIME_LIMIT_MS = 2000;
/** Commands whose answer is about the certificates the station had when it was asked. */
const CERTIFICATE_LIST_ACTIONS = ['GetInstalledCertificateIds', 'DeleteCertificate'];

/** The reason a 2.x station gives with its answer (statusInfo), or null. */
function statusReason(response: Record<string, unknown>): string | null {
  const info = response['statusInfo'] as
    | { reasonCode?: unknown; additionalInfo?: unknown }
    | undefined;
  const parts = [info?.reasonCode, info?.additionalInfo].filter(
    (part): part is string => typeof part === 'string' && part !== '',
  );
  return parts.length > 0 ? parts.join(': ') : null;
}

/** The command failed on what the station sent back, not on a missing answer. */
function stationReplied(err: unknown): boolean {
  return (
    err instanceof StationCallError ||
    (err instanceof CommandReplyLostError && err.reason === 'invalid_reply')
  );
}

export class CommandListener {
  private readonly pubsub: PubSubClient;
  private readonly dispatcher: CommandDispatcher;
  private readonly logger: Logger;
  private readonly eventBus: EventBus;
  private readonly registry: ConnectionRegistry | null;
  private readonly instanceId: string | null;
  private readonly databaseNow: (() => Promise<Date>) | null;
  /** The time read a station's next commands wait for, so they keep their order. */
  private readonly timeReads = new Map<string, Promise<string | null>>();
  private subscription: Subscription | null = null;

  constructor(
    pubsub: PubSubClient,
    dispatcher: CommandDispatcher,
    logger: Logger,
    eventBus: EventBus,
    options?: CommandListenerOptions,
  ) {
    this.pubsub = pubsub;
    this.dispatcher = dispatcher;
    this.logger = logger;
    this.eventBus = eventBus;
    this.registry = options?.registry ?? null;
    this.instanceId = options?.instanceId ?? null;
    this.databaseNow = options?.databaseNow ?? null;
  }

  /**
   * The moment before the question; null when unknown: the answer then removes no certificate.
   * Every later command of the station waits for it, so none overtakes the question.
   */
  private async askedAt(stationId: string, action: string): Promise<string | null> {
    const earlier = this.timeReads.get(stationId);
    if (this.databaseNow == null || !CERTIFICATE_LIST_ACTIONS.includes(action)) {
      if (earlier != null) await earlier;
      return null;
    }
    const read = this.readDatabaseTime(this.databaseNow, earlier, stationId, action);
    this.timeReads.set(stationId, read);
    const askedAt = await read;
    if (this.timeReads.get(stationId) === read) this.timeReads.delete(stationId);
    return askedAt;
  }

  private async readDatabaseTime(
    databaseNow: () => Promise<Date>,
    earlier: Promise<unknown> | undefined,
    stationId: string,
    action: string,
  ): Promise<string | null> {
    await earlier;
    let timer: NodeJS.Timeout | undefined;
    try {
      const limit = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error('The database did not answer in time'));
        }, DATABASE_TIME_LIMIT_MS);
      });
      return (await Promise.race([databaseNow(), limit])).toISOString();
    } catch (err: unknown) {
      this.logger.warn({ err, stationId, action }, 'Database time not read before the command');
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async publishSentMarker(stationId: string, commandId: string): Promise<void> {
    try {
      await this.pubsub.publish(RESULTS_CHANNEL, JSON.stringify({ commandId, sent: true }));
    } catch (err: unknown) {
      this.logger.warn(
        { err, stationId, commandId },
        'Command sent marker not published, the caller waits for its reply up to its total bound',
      );
    }
  }

  async start(): Promise<void> {
    try {
      this.subscription = await this.pubsub.subscribe(CHANNEL, (payload: string) => {
        void this.handleNotification(payload);
      });
      this.logger.info({ channel: CHANNEL }, 'Listening for OCPP commands from event source');
    } catch (err) {
      this.logger.error(
        { channel: CHANNEL, error: err instanceof Error ? err.message : String(err) },
        'Failed to subscribe to OCPP commands channel',
      );
      throw err;
    }
  }

  private async handleNotification(raw: string): Promise<void> {
    const parsed = tryParseJson(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      // The raw text can hold a station password: log its size only.
      this.logger.error({ rawLength: raw.length }, 'Invalid command payload from event source');
      return;
    }
    const command = parsed as CommandPayload;

    if (
      typeof command.stationId !== 'string' ||
      typeof command.action !== 'string' ||
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- runtime check for untrusted JSON
      command.payload == null
    ) {
      this.logger.error(
        { command: maskStationCredentials(command) },
        'Malformed command payload: missing required fields',
      );
      return;
    }

    if (command.commandId != null && typeof command.commandId !== 'string') {
      this.logger.error(
        { command: maskStationCredentials(command) },
        'Malformed command payload: commandId must be a string',
      );
      return;
    }

    const { commandId, stationId, action, payload, version } = command;
    const noQueue = command.noQueue === true;
    const notifySent = command.notifySent === true;
    const replaceKey =
      typeof command.replaceKey === 'string' && command.replaceKey !== ''
        ? command.replaceKey
        : undefined;
    this.logger.info({ commandId, stationId, action }, 'Received command from event source');

    // In multi-instance mode, skip commands for stations owned by another instance
    if (this.registry != null && this.instanceId != null) {
      try {
        const owner = await this.registry.getInstanceId(stationId);
        if (owner != null && owner !== this.instanceId) {
          this.logger.debug(
            { stationId, owner, instanceId: this.instanceId },
            'Station owned by another instance, skipping',
          );
          return;
        }
      } catch (err) {
        this.logger.debug(
          { err, stationId, instanceId: this.instanceId },
          'Connection registry lookup failed; proceeding with dispatch (fail-open)',
        );
      }
    }

    // A Central idToken the CSMS sends (remote start, reservation) is one the
    // station may present to Authorize (issued-central-tokens.ts).
    rememberIssuedCentralToken(stationId, action, payload);

    // Log the outbound CALL when it is sent: a CALL can wait behind the
    // station's outstanding CALL, so the log follows the wire order. It is
    // logged under its message id on the wire, as the reply is (ocpp-server.ts);
    // a CALL that never went out has only the id of its command. The log holds
    // the action and payload the station got: a 2.1 command to a 1.6 station is
    // sent in its 1.6 form.
    let messageId = commandId ?? crypto.randomUUID();
    let sentAction = action;
    const sendOptions = {
      ...(replaceKey != null ? { replaceKey } : {}),
      onSend: (
        wireMessageId: string,
        wireAction: string,
        wirePayload: Record<string, unknown>,
      ): void => {
        messageId = wireMessageId;
        sentAction = wireAction;
        publishMessageLog(this.eventBus, {
          stationId,
          direction: 'outbound',
          messageType: MESSAGE_TYPE_CALL,
          messageId,
          action: sentAction,
          payload: wirePayload,
        });
        // The caller measures its reply wait from here: the CALL may have
        // waited behind the station's outstanding CALL.
        if (notifySent && commandId != null) void this.publishSentMarker(stationId, commandId);
      },
    };

    const askedAt = await this.askedAt(stationId, action);

    try {
      // When version is present, the frontend sent a version-native payload -- dispatch directly.
      // When absent, use version-aware translation for programmatic callers (reservations, etc.).
      // Sent once, never retried: the caller waits about 35 s for the result,
      // and a resend after a timeout would reach the station after the caller
      // gave up (a CommandTimeoutError goes back as timedOut).
      const response =
        version != null
          ? await this.dispatcher.sendCommand(stationId, action, payload, sendOptions)
          : await this.dispatcher.sendVersionAwareCommand(stationId, action, payload, sendOptions);
      this.logger.info(
        { stationId, action, response: maskStationCredentials(response) },
        'Command completed',
      );

      if (response.status !== 'Accepted') this.publishStopRefused(stationId, action, payload);

      // Publish domain events for certificate commands so projections can save results
      if (action === 'InstallCertificate') {
        void this.eventBus.publish({
          eventType: 'pnc.InstallCertificateResult',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: { ...payload, status: response.status },
        });
      } else if (action === 'CertificateSigned') {
        this.publishCertificateAnswer(
          stationId,
          payload,
          String(response['status']),
          statusReason(response),
        );
      } else if (CERTIFICATE_LIST_ACTIONS.includes(action)) {
        // The projection updates the station's certificate list.
        void this.eventBus.publish({
          eventType: `command.${action}`,
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: { request: payload, response, askedAt },
        });
      }

      // Command tracking: publish events so projections can persist results
      if (action === 'SetChargingProfile') {
        void this.eventBus.publish({
          eventType: 'command.SetChargingProfile',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: { request: payload, response, ...(commandId != null ? { commandId } : {}) },
        });
      } else if (action === 'GetVariables') {
        // Persisted in domain_events: a credential a station returns is masked.
        void this.eventBus.publish({
          eventType: 'command.GetVariables',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: maskStationCredentials({ request: payload, response }),
        });
      } else if (action === 'GetConfiguration') {
        void this.eventBus.publish({
          eventType: 'command.GetConfiguration',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: maskStationCredentials({ request: payload, response }),
        });
      } else if (action === 'UpdateFirmware' || action === 'SignedUpdateFirmware') {
        // 1.6 SignedUpdateFirmware has the 2.1 UpdateFirmware payload shape.
        // The file transfer URL's password is masked: the projection stores
        // the URL in the update history and the event is persisted.
        void this.eventBus.publish({
          eventType: 'command.UpdateFirmware',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: maskStationCredentials({ request: payload, response }),
        });
      } else if (action === 'PublishFirmware') {
        // A Local Controller that refused to publish a campaign firmware: its
        // waiting members fail instead of waiting.
        void this.eventBus.publish({
          eventType: 'command.PublishFirmware',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: maskStationCredentials({ request: payload, response }),
        });
      } else if (action === 'GetLog') {
        void this.eventBus.publish({
          eventType: 'command.GetLog',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: maskStationCredentials({ request: payload, response }),
        });
      } else if (action === 'GetDiagnostics') {
        void this.eventBus.publish({
          eventType: 'command.GetDiagnostics',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: maskStationCredentials({ request: payload, response }),
        });
      } else if (action === 'ReserveNow') {
        // Worker handler dispatches scheduled reservations fire-and-forget.
        // Publish the result so the projection can roll back the reservation
        // when the station replies with a non-Accepted status (e.g. Occupied
        // because the EVSE is in a charging session at activation time).
        void this.eventBus.publish({
          eventType: 'command.ReserveNow',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: {
            request: payload,
            response,
            ...(command.callerSettles === true ? { callerSettles: true } : {}),
          },
        });
      } else if (action === 'ClearChargingProfile') {
        // The projection removes the stored copies of the cleared profiles,
        // for every caller (station route, template push, AI, OCPP command
        // routes, a clear queued while the station was offline).
        void this.eventBus.publish({
          eventType: 'command.ClearChargingProfile',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: { request: payload, response, ...(commandId != null ? { commandId } : {}) },
        });
      } else if (action === 'GetChargingProfiles') {
        // The projection drops stored station profiles the station no longer
        // reports (NoProfiles, or an EVSE that sends no report this time).
        void this.eventBus.publish({
          eventType: 'command.GetChargingProfiles',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: { request: payload, response },
        });
      } else if (action === 'SetVariableMonitoring' && holdsSignalStrengthMonitor(payload)) {
        // The low signal monitors are published without a waiting caller: the
        // projection records the monitor ids the station returns.
        void this.eventBus.publish({
          eventType: 'command.SetVariableMonitoring',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: { request: payload, response },
        });
      } else if (action === 'GetMonitoringReport' && readsSignalStrengthMonitor(payload)) {
        // The read of a low signal monitor's id: the projection handles a
        // refusal; the monitors arrive with NotifyMonitoringReport.
        void this.eventBus.publish({
          eventType: 'command.GetMonitoringReport',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: { request: payload, response },
        });
      } else if (action === 'GetBaseReport') {
        // The projection records a FullInventory answer for every caller (the
        // automatic inventory report and an operator's request).
        void this.eventBus.publish({
          eventType: 'command.GetBaseReport',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: { request: payload, response },
        });
      } else if (action === 'SetDisplayMessage' || action === 'ClearDisplayMessage') {
        // A display message command queued for an offline station is sent on
        // reconnect with no API caller waiting: the projection records the reply.
        void this.eventBus.publish({
          eventType: `command.${action}`,
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: { request: payload, response },
        });
      }

      if (commandId != null) {
        await this.pubsub.publish(RESULTS_CHANNEL, JSON.stringify({ commandId, response }));
      }
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const notConnected = err instanceof StationNotConnectedError;

      // A station that reconnected and stayed silent gets its queue before its late
      // BootNotification, and answers SecurityError until that is accepted: the
      // command did not run, so it waits in the queue again.
      if (
        command.fromQueue === true &&
        commandId != null &&
        err instanceof StationCallError &&
        err.errorCode === 'SecurityError'
      ) {
        this.logger.warn(
          { stationId, commandId, action },
          'Queued command refused before the boot of the station, queued again',
        );
        void this.eventBus.publish({
          eventType: 'command.Queued',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: { commandId, stationId, action, payload, version, refused: true },
        });
        return;
      }

      // Told as offline at once instead of queued: the caller asks what became of it.
      let notSentMark: { notSent?: true } = {};
      if (notConnected && (noQueue || holdsStationCredential(payload))) {
        const holder = await this.otherHolder(stationId);
        // Another process has the station and answers itself.
        if (holder === 'other') return;
        if (holder === 'none') notSentMark = { notSent: true };
      }

      // Queue command for later delivery if station is offline
      // A station credential change is never queued: the queue row and its
      // domain event would hold the password, and a late delivery would set a
      // password the stored hash no longer matches (lockout).
      if (notConnected && holdsStationCredential(payload)) {
        this.logger.warn(
          { stationId, commandId, action },
          'Station offline, credential change not queued',
        );
        if (commandId != null) {
          await this.pubsub.publish(
            RESULTS_CHANNEL,
            JSON.stringify({
              commandId,
              error: 'Station offline, a station credential change is not queued',
              offline: true,
              ...notSentMark,
            }),
          );
        }
        return;
      }

      // A command its caller marked noQueue (an OCPI partner's command) is
      // answered as failed: run on a later reconnect it would start or unlock
      // with no one waiting for it.
      if (notConnected && noQueue) {
        this.logger.warn({ stationId, commandId, action }, 'Station offline, command not queued');
        this.publishMonitorFailure(
          stationId,
          action,
          payload,
          'Station offline, command not queued',
        );
        if (action === 'SetChargingProfile') {
          void this.eventBus.publish({
            eventType: 'command.SetChargingProfile',
            aggregateType: 'ChargingStation',
            aggregateId: stationId,
            payload: {
              request: payload,
              error: 'Station offline, command not queued',
              notSent: true,
              offline: true,
              ...(commandId != null ? { commandId } : {}),
            },
          });
        }
        if (action === 'ClearChargingProfile' && commandId != null) {
          void this.eventBus.publish({
            eventType: 'command.ClearChargingProfile',
            aggregateType: 'ChargingStation',
            aggregateId: stationId,
            payload: {
              request: payload,
              error: 'Station offline, command not queued',
              notSent: true,
              commandId,
            },
          });
        }
        if (commandId != null) {
          await this.pubsub.publish(
            RESULTS_CHANNEL,
            JSON.stringify({
              commandId,
              error: 'Station offline, command not queued',
              offline: true,
              ...notSentMark,
            }),
          );
        }
        return;
      }

      if (notConnected && commandId != null) {
        this.logger.warn({ stationId, commandId, action }, 'Station offline, queuing command');
        void this.eventBus.publish({
          eventType: 'command.Queued',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: { commandId, stationId, action, payload, version },
        });
        await this.pubsub.publish(
          RESULTS_CHANNEL,
          JSON.stringify({ commandId, error: 'Station offline, command queued', queued: true }),
        );
        return;
      }

      // A newer command for the same target took this one's queue place before
      // it was sent: not a failure, not a timeout. Load management leaves the
      // record to the newer send (it never becomes lost).
      if (err instanceof CommandReplacedError) {
        this.logger.debug({ stationId, action, replaceKey }, 'Command replaced before it was sent');
        if (action === 'SetChargingProfile') {
          void this.eventBus.publish({
            eventType: 'command.SetChargingProfile',
            aggregateType: 'ChargingStation',
            aggregateId: stationId,
            payload: {
              request: payload,
              error: errorMessage,
              replaced: true,
              ...(commandId != null ? { commandId } : {}),
            },
          });
        }
        if (commandId != null) {
          await this.pubsub.publish(
            RESULTS_CHANNEL,
            JSON.stringify({ commandId, error: errorMessage, replaced: true }),
          );
        }
        return;
      }

      // A command OCPP 2.0.1 cannot express was refused before it was sent:
      // the station never saw it, so no station CALLERROR is logged and the
      // caller gets a version mismatch, not a station error.
      const versionMismatch = err instanceof Ocpp201CommandError;
      if (versionMismatch) {
        this.logger.warn(
          { stationId, action, error: errorMessage },
          'Command refused for OCPP 2.0.1',
        );
      } else {
        this.logger.error(
          { stationId, action, error: maskUrlPassword(errorMessage) },
          'Command failed',
        );

        // A reply of the station is in the log already (ocpp-server.ts). Any
        // other failure (no answer, a closed connection) gets its row here.
        if (!stationReplied(err)) {
          publishMessageLog(this.eventBus, {
            stationId,
            direction: 'inbound',
            messageType: MESSAGE_TYPE_CALLERROR,
            messageId,
            action: sentAction,
            errorCode: 'InternalError',
            errorDescription: errorMessage,
          });
        }
      }

      // A CommandQueueTimeoutError (the CALL waited behind an unanswered one
      // and was never sent) is a plain failure, not a timeout: the station
      // never saw the command.
      const timedOut = err instanceof CommandTimeoutError;
      if (err instanceof StationCallError) {
        this.publishStopRefused(stationId, action, payload);
        // A CALLERROR is a refusal; without an answer the certificate stays sent.
        if (action === 'CertificateSigned') {
          this.publishCertificateAnswer(stationId, payload, 'Rejected', errorMessage);
        }
      }
      // A firmware update the station answered with an error, or that could not
      // be sent, never starts: the projection ends it so its campaign can
      // complete. A timeout stays open, the station may still report it: the
      // projection records the timeout and the worker ends the update after a grace.
      // A reservation the 2.0.1 check refused never reached the station: the
      // projection cancels the hold, as for a station rejection, so a
      // fire-and-forget activation does not leave it active.
      if (action === 'ReserveNow' && versionMismatch) {
        void this.eventBus.publish({
          eventType: 'command.ReserveNow',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: {
            request: payload,
            error: errorMessage,
            code: OCPP_VERSION_MISMATCH,
            ...(command.callerSettles === true ? { callerSettles: true } : {}),
          },
        });
      }
      // A low signal monitor without an answer is read back (a timeout: the
      // station may hold it) or marked error, so it never stays pending.
      this.publishMonitorFailure(stationId, action, payload, errorMessage, timedOut);
      // A PublishFirmware the controller answered with a CALLERROR never runs;
      // a timeout or a send error says nothing (it may still report, or the
      // command waits in the offline queue).
      if (action === 'PublishFirmware' && errorMessage.startsWith('CALLERROR ')) {
        void this.eventBus.publish({
          eventType: 'command.PublishFirmware',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: maskStationCredentials({ request: payload, error: errorMessage }),
        });
      }
      if (action === 'UpdateFirmware' || action === 'SignedUpdateFirmware') {
        // A CALL the station received whose reply was lost (closed session,
        // schema-invalid reply) may still run on the station: it stays open
        // like a timeout, so the station's later reports still count.
        const unanswered = timedOut || err instanceof CommandReplyLostError;
        void this.eventBus.publish({
          eventType: 'command.UpdateFirmware',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: maskStationCredentials(
            unanswered
              ? { request: payload, timedOut: true }
              : { request: payload, error: errorMessage },
          ),
        });
      }
      // A charging profile the station answered with a CALLERROR is refused like
      // a Rejected reply: load management then treats the station as a fixed
      // load. A send error (station not connected) or a timeout says nothing
      // about the profile: it is published as not sent, which only the depot
      // plan reads (it sends the profile again at the next slot).
      if (action === 'SetChargingProfile') {
        const callError = err instanceof Error && err.message.startsWith('CALLERROR ');
        // No reply in time, or the call gave up behind an unanswered one: load
        // management backs the record off as after a refusal.
        const commandTimedOut = timedOut || err instanceof CommandQueueTimeoutError;
        void this.eventBus.publish({
          eventType: 'command.SetChargingProfile',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: {
            request: payload,
            error: errorMessage,
            ...(callError ? {} : { notSent: true }),
            ...(!callError && commandTimedOut ? { timedOut: true } : {}),
            ...(commandId != null ? { commandId } : {}),
          },
        });
      }

      // A clear load management sent for an unknown credit profile keeps the
      // credit unknown and waits for a backoff when it fails.
      if (action === 'ClearChargingProfile' && commandId != null) {
        void this.eventBus.publish({
          eventType: 'command.ClearChargingProfile',
          aggregateType: 'ChargingStation',
          aggregateId: stationId,
          payload: { request: payload, error: errorMessage, commandId },
        });
      }

      if (commandId != null) {
        // timedOut tells the caller the station did not answer (504), as
        // opposed to a send error or CALLERROR (502). replyLost tells it the
        // CALL went out and its reply was lost: the station may have acted on it.
        // callError tells it the station refused the command. notSent tells it the station never
        // saw the command.
        await this.pubsub.publish(
          RESULTS_CHANNEL,
          JSON.stringify(
            timedOut
              ? { commandId, error: errorMessage, timedOut }
              : versionMismatch
                ? { commandId, error: errorMessage, code: OCPP_VERSION_MISMATCH, notSent: true }
                : err instanceof CommandReplyLostError
                  ? { commandId, error: errorMessage, replyLost: true }
                  : err instanceof StationCallError
                    ? { commandId, error: errorMessage, callError: true }
                    : err instanceof CommandNotSentError || err instanceof CommandQueueTimeoutError
                      ? { commandId, error: errorMessage, notSent: true }
                      : { commandId, error: errorMessage },
          ),
        );
      }
    }
  }

  /**
   * Whether another process holds a station this one does not. A station that has just connected
   * elsewhere may not be registered yet, so the entry is read again a moment later. Without an entry
   * then, nobody has it only when no other process listened as the command came.
   */
  private async otherHolder(stationId: string): Promise<'other' | 'none' | 'unknown'> {
    if (this.registry == null || this.instanceId == null) return 'none';
    try {
      const listeners = this.registry.countListeners?.() ?? Promise.resolve(NaN);
      const [alone] = await Promise.all([
        listeners.then((count) => count === 1),
        new Promise((resolve) => setTimeout(resolve, REGISTRATION_WAIT_MS)),
      ]);
      const now = await this.registry.getInstanceId(stationId);
      if (now != null && now !== this.instanceId) return 'other';
      return alone ? 'none' : 'unknown';
    } catch (err) {
      // fail-open: the caller is told that the command may have arrived.
      this.logger.debug({ err, stationId }, 'Connection registry lookup failed after an offline');
      return 'unknown';
    }
  }

  private publishCertificateAnswer(
    stationId: string,
    payload: Record<string, unknown>,
    status: string,
    reason: string | null,
  ): void {
    void this.eventBus.publish({
      eventType: 'pnc.CertificateSignedResult',
      aggregateType: 'ChargingStation',
      aggregateId: stationId,
      payload: {
        certificateChain: payload['certificateChain'],
        // The 1.6 message has no type: it carries the station certificate.
        // An LCCertificate has none either ([LC-WP] 3.4) and is named by its
        // customData, so it never becomes a station client certificate.
        certificateType: certificateSignedType(payload),
        status,
        ...(reason != null ? { reason } : {}),
      },
    });
  }

  /** A stop the station refused: the projection asks again when the CSMS decided it itself. */
  private publishStopRefused(
    stationId: string,
    action: string,
    payload: Record<string, unknown>,
  ): void {
    if (action !== 'RequestStopTransaction' && action !== 'RemoteStopTransaction') return;
    void this.eventBus.publish({
      eventType: 'command.StopRefused',
      aggregateType: 'ChargingStation',
      aggregateId: stationId,
      payload: { transactionId: String(payload['transactionId']) },
    });
  }

  private publishMonitorFailure(
    stationId: string,
    action: string,
    payload: Record<string, unknown>,
    error: string,
    timedOut = false,
  ): void {
    const eventType =
      action === 'SetVariableMonitoring' && holdsSignalStrengthMonitor(payload)
        ? 'command.SetVariableMonitoring'
        : action === 'GetMonitoringReport' && readsSignalStrengthMonitor(payload)
          ? 'command.GetMonitoringReport'
          : null;
    if (eventType == null) return;
    void this.eventBus.publish({
      eventType,
      aggregateType: 'ChargingStation',
      aggregateId: stationId,
      payload: { request: payload, error, ...(timedOut ? { timedOut: true } : {}) },
    });
  }

  async stop(): Promise<void> {
    if (this.subscription != null) {
      await this.subscription.unsubscribe();
      this.subscription = null;
    }
    this.logger.info('Command listener stopped');
  }
}

/**
 * The certificate type a CertificateSigned command installs: its
 * certificateType, `LCCertificate` for the Local Controller customization
 * ([LC-WP] 3.4: no certificateType, customData names it), else the station
 * certificate (the 1.6 message has no type).
 */
export function certificateSignedType(payload: Record<string, unknown>): string {
  const type = payload['certificateType'];
  if (typeof type === 'string') return type;
  const customData = payload['customData'] as
    | { vendorId?: unknown; otherCertificateType?: unknown }
    | undefined;
  if (
    customData?.vendorId === OTHER_CERTIFICATE_VENDOR_ID &&
    customData.otherCertificateType === LC_CERTIFICATE_TYPE
  ) {
    return LC_CERTIFICATE_TYPE;
  }
  return 'ChargingStationCertificate';
}
