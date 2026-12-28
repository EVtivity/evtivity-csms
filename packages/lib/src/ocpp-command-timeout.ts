// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** How long the CSMS waits for a station to answer a command it sent. */
export const OCPP_COMMAND_TIMEOUT_MS = 30_000;

/**
 * How long whoever asked for the command waits for its result: longer than the station is waited
 * for, so an answer in the last moment still arrives.
 */
export { OCPP_COMMAND_RESPONSE_TIMEOUT_MS } from '@evtivity/load-rules/load-limit-records';

/**
 * How long after an UpdateFirmware went unanswered, or after its retrieve time when that is
 * later, the CSMS waits for a firmware status report before it ends the update as not started:
 * twenty command timeouts (10 minutes), so a slow station that did accept still reports first.
 */
export const FIRMWARE_UPDATE_TIMEOUT_GRACE_MS = 20 * OCPP_COMMAND_TIMEOUT_MS;
