// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { publishOcppCommand } from '@evtivity/lib';
import type { Logger, PubSubClient } from '@evtivity/lib';
import {
  dropCancelledFirmwareOfStation,
  publishFirmwareCampaignChanges,
  sendsCancelledCampaignFirmware,
} from '@evtivity/database';

export interface OfflineQueueDrainResult {
  /** Queued commands expired as superseded: older screen messages and cost updates, and the
   *  CancelReservation of a reservation the station holds again. */
  superseded: number;
  /** Firmware updates dropped because their campaign was cancelled. */
  cancelledFirmware: number;
  /** Commands published to the station. */
  sent: number;
}

/**
 * Sends a station the commands queued while it was offline, oldest first.
 *
 * Each command is claimed before it is published: one guarded UPDATE moves
 * the pending rows to `sent` and returns them (`FOR UPDATE SKIP LOCKED`), so
 * two drains at once (a reconnect on another OCPP process, a repeated Ready)
 * split the rows and never publish a command twice, and a crash after the
 * claim cannot publish it again on the next reconnect (at most once: a station
 * command such as a reset or a remote start must not run twice). A claimed
 * command whose publish fails goes back to `pending` for the next drain,
 * unless it expired meanwhile, when it is left to the expiry cleanup. So does
 * one the station refused with SecurityError because it had not booted yet
 * (`returnRefusedCommand`).
 *
 * A row that leaves `pending` (sent, superseded) keeps its payload with every
 * URL password masked (`evtivity_mask_url_passwords_jsonb`, the rule of
 * `maskUrlPassword`), in the same UPDATE; the claim returns the payload as it
 * was before (the `due` row), so the station gets the real URL, and a row
 * returned to `pending` gets that payload back.
 */
export async function drainOfflineCommandQueue(
  sql: postgres.Sql,
  pubsub: PubSubClient,
  stationOcppId: string,
  logger: Logger,
): Promise<OfflineQueueDrainResult> {
  // Only the newest queued screen message per display message id and cost
  // update per transaction still matters; older ones would show stale content.
  const superseded = await sql`
    WITH keyed AS (
      SELECT id, action, created_at,
        CASE action
          WHEN 'SetDisplayMessage' THEN payload -> 'message' ->> 'id'
          WHEN 'ClearDisplayMessage' THEN payload ->> 'id'
          WHEN 'CostUpdated' THEN payload ->> 'transactionId'
        END AS target
      FROM offline_command_queue
      WHERE station_id = ${stationOcppId} AND status = 'pending'
        AND action IN ('SetDisplayMessage', 'ClearDisplayMessage', 'CostUpdated')
    ),
    ranked AS (
      SELECT id, row_number() OVER (
        PARTITION BY action, target ORDER BY created_at DESC, id DESC
      ) AS rn
      FROM keyed
      WHERE target IS NOT NULL
    )
    UPDATE offline_command_queue q
    SET status = 'expired', failed_reason = 'Superseded by a newer queued command',
      payload = public.evtivity_mask_url_passwords_jsonb(q.payload)
    FROM ranked
    WHERE q.id = ranked.id AND ranked.rn > 1 AND q.status = 'pending'
  `;

  // A reservation that is active at this station again (moved away and back, or an edit that
  // was settled) has the same id: the queued cancel of its earlier hold would remove it.
  const heldAgain = await sql`
    UPDATE offline_command_queue q
    SET status = 'expired', failed_reason = 'The station holds this reservation again'
    WHERE q.station_id = ${stationOcppId} AND q.status = 'pending'
      AND q.action = 'CancelReservation'
      AND EXISTS (
        SELECT 1 FROM reservations r
        JOIN charging_stations cs ON cs.id = r.station_id
        WHERE cs.station_id = q.station_id AND r.status = 'active'
          AND r.reservation_id::text = q.payload ->> 'reservationId'
      )
  `;

  // The update of a campaign cancelled before this row was queued, or returned to the queue.
  let cancelledFirmware = 0;
  try {
    const ended = await dropCancelledFirmwareOfStation(sql, stationOcppId, logger);
    cancelledFirmware = ended.length;
    await publishFirmwareCampaignChanges(pubsub, ended, logger);
  } catch (err) {
    // fail-open for the other commands: the claim below never takes such a row, and the queue
    // cleanup of the worker drops it.
    logger.warn(
      { err, stationOcppId },
      'Offline queue drain: updates of cancelled campaigns not dropped',
    );
  }

  const claimed = await sql`
    WITH due AS (
      SELECT o.id, o.payload FROM offline_command_queue o
      WHERE o.station_id = ${stationOcppId} AND o.status = 'pending' AND o.expires_at > now()
        AND NOT ${sendsCancelledCampaignFirmware(sql)}
      ORDER BY o.created_at ASC, o.id ASC
      FOR UPDATE OF o SKIP LOCKED
    )
    UPDATE offline_command_queue q
    SET status = 'sent', sent_at = now(),
      payload = public.evtivity_mask_url_passwords_jsonb(q.payload)
    FROM due
    WHERE q.id = due.id AND q.status = 'pending'
    RETURNING q.id, q.command_id, q.action, due.payload, q.version, q.created_at
  `;
  const commands = [...claimed].sort((a, b) => {
    const at = new Date(a.created_at as string).getTime();
    const bt = new Date(b.created_at as string).getTime();
    return at !== bt ? at - bt : (a.id as number) - (b.id as number);
  });

  let sent = 0;
  for (const cmd of commands) {
    try {
      await publishOcppCommand(pubsub, {
        commandId: cmd.command_id as string,
        stationId: stationOcppId,
        action: cmd.action as string,
        payload: cmd.payload as Record<string, unknown>,
        version: cmd.version as string | null,
        fromQueue: true,
      });
      sent++;
    } catch (publishErr) {
      logger.warn(
        { err: publishErr, stationOcppId, commandId: cmd.command_id },
        'Offline queue drain: publish failed for command; back to pending for the next drain',
      );
      try {
        await sql`
          UPDATE offline_command_queue
          SET status = 'pending', sent_at = NULL,
            payload = ${sql.json(cmd.payload as postgres.JSONValue)}
          WHERE id = ${cmd.id as number} AND status = 'sent' AND expires_at > now()
        `;
      } catch (revertErr) {
        // fail-open: the row stays sent and the command is lost, which the
        // queued command log shows; the station keeps working.
        logger.warn(
          { err: revertErr, stationOcppId, commandId: cmd.command_id },
          'Offline queue drain: could not return an unpublished command to pending',
        );
      }
    }
  }
  return { superseded: superseded.count + heldAgain.count, cancelledFirmware, sent };
}

/**
 * Returns a sent command to `pending` that the station refused with SecurityError before its
 * boot was accepted: it did not run, and the drain after the accepted boot sends it. `payload`
 * is the one with the real URLs. An expired one is left to the expiry cleanup.
 */
export async function returnRefusedCommand(
  sql: postgres.Sql,
  commandId: string,
  payload: Record<string, unknown>,
): Promise<boolean> {
  const rows = await sql`
    UPDATE offline_command_queue
    SET status = 'pending', sent_at = NULL, payload = ${sql.json(payload)}
    WHERE command_id = ${commandId} AND status = 'sent' AND expires_at > now()
    RETURNING id
  `;
  return rows.length > 0;
}
