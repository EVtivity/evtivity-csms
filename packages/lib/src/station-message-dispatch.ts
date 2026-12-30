// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { Sql } from 'postgres';
import type { PubSubClient } from './pubsub.js';
import { publishOcppCommand } from './ocpp-command-publish.js';
import { createLogger } from './logger.js';
import { isOcpp2x, stationMessageContentFor } from './ocpp-version.js';
import {
  renderStationMessage,
  type StationMessageContext,
  type StationMessageState,
} from './station-message.js';
import { isStationMessageLanguage } from './station-message-defaults.js';

const logger = createLogger('station-message-dispatch');

// One-shot display-message dispatch helper. Used for event-driven station
// messages that aren't tied to a MessageState slot (9000-9005) - payment
// failure, authorization required, etc. The template body is loaded from
// `station_message_templates` and edited by operators in
// Settings -> Integration -> Station Messages.
//
// On OCPP 2.x the command is SetDisplayMessage with priority AlwaysFront and
// an endDateTime so the station auto-clears the message after the TTL. On
// OCPP 1.6 (no native SetDisplayMessage) the helper falls back to a
// DataTransfer on the com.evtivity vendor channel. The template renders in
// the station's site display language, else the stationMessage.language
// setting.
// Either path can opt into a defensive in-process clear by passing
// `autoClearMs` - the helper schedules a follow-up ClearDisplayMessage /
// DataTransfer-clear after the delay, so 1.6 stations and any 2.x firmware
// that ignores endDateTime still get the message removed on time.

export interface OneShotStationMessageOptions {
  /** Display slot id. Default 9010 (outside the 9000-9005 state range). */
  slotId?: number;
  /** OCPP 2.x MessagePriorityEnum. Default AlwaysFront so it overrides the
   *  station's state-bound message immediately. */
  priority?: 'AlwaysFront' | 'InFront' | 'NormalCycle';
  /** TTL in seconds for the OCPP 2.x endDateTime field. Default 30. The
   *  station SHOULD auto-clear at this time per OCPP 2.x, but real
   *  firmwares sometimes ignore endDateTime - pair with autoClearMs for a
   *  defensive in-process ClearDisplayMessage. */
  ttlSeconds?: number;
  /** OCPP 1.6 DataTransfer messageId for the SET. Default 'OneShotMessage'. */
  dataTransferMessageId?: string;
  /** When set, schedules a follow-up ClearDisplayMessage (2.x) /
   *  DataTransfer-clear (1.6) after this many milliseconds. Use to
   *  guarantee clearing on OCPP 1.6 (no native TTL) and as defense on 2.x
   *  stations that ignore endDateTime. Typically set to ttlSeconds*1000. */
  autoClearMs?: number;
  /** OCPP 1.6 DataTransfer messageId for the CLEAR scheduled via autoClearMs.
   *  Default 'ClearOneShotMessage'. */
  dataTransferClearMessageId?: string;
}

export interface ClearStationMessageOptions {
  /** Display slot id to clear. Default 9010. */
  slotId?: number;
  /** OCPP 1.6 DataTransfer messageId for the CLEAR. Default
   *  'ClearOneShotMessage'. */
  dataTransferMessageId?: string;
}

/**
 * Publishes a ClearDisplayMessage (OCPP 2.1) or vendor DataTransfer (OCPP 1.6)
 * for a single display slot. Returns `true` when a command was published,
 * `false` when skipped or on swallowed error. Standalone helper so any
 * caller (the auto-clear path below, an operator-triggered clear button,
 * a status-change projection that wants to clear the slot, etc.) can use
 * the same dispatch shape.
 */
export async function clearStationMessage(
  pubsub: PubSubClient,
  sql: Sql,
  args: {
    stationOcppId: string;
    /** Internal UUID of the station; used to look up ocpp_protocol. */
    stationDbId: string;
  },
  options: ClearStationMessageOptions = {},
): Promise<boolean> {
  const { slotId = 9010, dataTransferMessageId = 'ClearOneShotMessage' } = options;

  let protocol: string | null = null;
  try {
    const rows =
      await sql`SELECT ocpp_protocol FROM charging_stations WHERE id = ${args.stationDbId}`;
    protocol = (rows[0]?.['ocpp_protocol'] as string | null | undefined) ?? null;
  } catch (err) {
    logger.warn(
      { err, stationId: args.stationOcppId },
      'Station protocol lookup failed, the display message is not cleared',
    );
    return false;
  }
  if (protocol == null) return false;

  try {
    if (isOcpp2x(protocol)) {
      await publishOcppCommand(pubsub, {
        stationId: args.stationOcppId,
        action: 'ClearDisplayMessage',
        payload: { id: slotId },
        version: protocol,
      });
      return true;
    }
    if (protocol === 'ocpp1.6') {
      await publishOcppCommand(pubsub, {
        stationId: args.stationOcppId,
        action: 'DataTransfer',
        payload: {
          vendorId: 'com.evtivity',
          messageId: dataTransferMessageId,
          data: JSON.stringify({ slotId }),
        },
        version: 'ocpp1.6',
      });
      return true;
    }
  } catch (err) {
    logger.warn(
      { err, stationId: args.stationOcppId },
      'Clear display message publish failed, the message stays until it expires',
    );
    return false;
  }
  return false;
}

/**
 * The `station_message_pushes` slot that marks an OCPP 2.x station that answered
 * SetDisplayMessage or ClearDisplayMessage with CALLERROR NotImplemented: no
 * station message goes to it until its next boot.
 * The station message service writes and clears it; no display message uses id 0.
 */
export const STATION_MESSAGE_NOT_IMPLEMENTED_SLOT = 0;

/** The message ids of the automatic station messages: Idle (9000) to Unavailable (9005). */
export const FIRST_STATION_MESSAGE_SLOT = 9000;
export const LAST_STATION_MESSAGE_SLOT = 9005;

/**
 * True for the message id of an automatic station message: it belongs to
 * Settings > Messages, so it is never a row of the station's own display messages.
 */
export function isStationMessageSlot(messageId: number): boolean {
  return messageId >= FIRST_STATION_MESSAGE_SLOT && messageId <= LAST_STATION_MESSAGE_SLOT;
}

/** The message id after the highest one in use, never one of an automatic station message. */
export function nextDisplayMessageId(highestInUse: number): number {
  const next = highestInUse + 1;
  return isStationMessageSlot(next) ? LAST_STATION_MESSAGE_SLOT + 1 : next;
}

/**
 * Renders a station-message template and dispatches it as a one-shot OCPP
 * command. Safe to call from any server-side flow (event projections, API
 * handlers, worker jobs). Best-effort: failures are swallowed so the caller
 * (which has its own primary effect, e.g. stopping a session) is not blocked
 * by a missing template or a station that doesn't implement display messages.
 *
 * Returns `true` when a command was published, `false` when skipped (no
 * protocol on file, no template body) or on a swallowed error.
 */
export async function dispatchOneShotStationMessage(
  pubsub: PubSubClient,
  sql: Sql,
  args: {
    stationOcppId: string;
    /** Internal UUID of the station; used to look up ocpp_protocol. */
    stationDbId: string;
    state: StationMessageState;
    context: StationMessageContext;
  },
  options: OneShotStationMessageOptions = {},
): Promise<boolean> {
  const {
    slotId = 9010,
    priority = 'AlwaysFront',
    ttlSeconds = 30,
    dataTransferMessageId = 'OneShotMessage',
    autoClearMs,
    dataTransferClearMessageId = 'ClearOneShotMessage',
  } = options;

  let protocol: string | null = null;
  let siteLanguage: unknown = null;
  try {
    const rows = await sql`
      SELECT cs.ocpp_protocol, s.station_message_language,
        EXISTS (
          SELECT 1 FROM station_message_pushes p
          WHERE p.station_id = cs.id AND p.ocpp_message_id = ${STATION_MESSAGE_NOT_IMPLEMENTED_SLOT}
        ) AS display_not_implemented
      FROM charging_stations cs
      LEFT JOIN sites s ON s.id = cs.site_id
      WHERE cs.id = ${args.stationDbId}
    `;
    protocol = (rows[0]?.['ocpp_protocol'] as string | null | undefined) ?? null;
    siteLanguage = rows[0]?.['station_message_language'];
    // A 2.x station that answered NotImplemented gets nothing until its next boot.
    if (rows[0]?.['display_not_implemented'] === true && isOcpp2x(protocol)) return false;
  } catch (err) {
    logger.warn(
      { err, stationId: args.stationOcppId, state: args.state },
      'Station lookup failed, the one-shot display message is not sent',
    );
    return false;
  }
  if (protocol == null) return false;

  let content = '';
  try {
    // The site's display language, else renderStationMessage reads the
    // stationMessage.language setting.
    content = await renderStationMessage(
      args.state,
      args.context,
      isStationMessageLanguage(siteLanguage) ? siteLanguage : undefined,
    );
  } catch (err) {
    logger.warn(
      { err, stationId: args.stationOcppId, state: args.state },
      'Station message render failed, the one-shot display message is not sent',
    );
    return false;
  }
  if (content === '') return false;

  const endDateTime = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  let published = false;

  try {
    if (isOcpp2x(protocol)) {
      await publishOcppCommand(pubsub, {
        stationId: args.stationOcppId,
        action: 'SetDisplayMessage',
        payload: {
          message: {
            id: slotId,
            priority,
            message: { format: 'UTF8', content: stationMessageContentFor(protocol, content) },
            endDateTime,
          },
        },
        version: protocol,
      });
      published = true;
    } else if (protocol === 'ocpp1.6') {
      await publishOcppCommand(pubsub, {
        stationId: args.stationOcppId,
        action: 'DataTransfer',
        payload: {
          vendorId: 'com.evtivity',
          messageId: dataTransferMessageId,
          data: JSON.stringify({ state: args.state, message: content }),
        },
        version: 'ocpp1.6',
      });
      published = true;
    }
  } catch (err) {
    logger.warn(
      { err, stationId: args.stationOcppId, state: args.state },
      'One-shot display message publish failed',
    );
    return false;
  }

  // Schedule the in-process clear when requested. setTimeout is fine here:
  // if the process restarts before it fires the clear is lost, but the next
  // state-message refresh / connector status change overwrites the slot
  // anyway, and the OCPP 2.1 endDateTime is the primary clearing mechanism.
  if (published && autoClearMs != null && autoClearMs > 0) {
    const timer = setTimeout(() => {
      void clearStationMessage(
        pubsub,
        sql,
        { stationOcppId: args.stationOcppId, stationDbId: args.stationDbId },
        { slotId, dataTransferMessageId: dataTransferClearMessageId },
      );
    }, autoClearMs);
    // Don't keep the event loop alive just for the clear timer.
    if (typeof timer.unref === 'function') timer.unref();
  }

  return published;
}
