// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  clearRemovesLoadManagementProfile,
  clearRemovesDefaultProfiles,
  loadManagementProfileId,
} from '@evtivity/services/load-management-profiles';
import { LOAD_MANAGEMENT_CUT_CONFIRM_MS } from '@evtivity/services/load-management-send';
import { chargingProfileClearCriteria } from '@evtivity/lib';
import {
  applyClear,
  applyProfile,
  type ModelProfile,
  type ModelStation,
} from './station-physics.js';
import {
  aboveMaxStackLevel,
  applyCreditClearReply,
  applyEvent,
  cutDropped,
  limitEventOf,
  recordAnswer,
  recordTimeout,
  stationTakes,
  storeAccepted,
} from './harness-answers.js';
import {
  type Command,
  type Harness,
  OCPP_CALL_TIMEOUT_MS,
  profileOf,
  type StationScript,
} from './harness.js';

// The model stations of the harness and their OCPP call queues.

/**
 * The OCPP server and the stations: each station takes its CALLs one at a time
 * in the order they were published, after its scripted delay; an unanswered
 * CALL times out, an offline station is answered at once (never queued), and a
 * CALL sent on a connection that dropped meanwhile never runs.
 */
export function createStations(
  h: Harness,
  scripts: Map<string, StationScript>,
  check: (moment: string) => void,
): (command: Command) => void {
  const busyUntil = new Map<string, number>();
  const steps = new Map<string, number>();
  const sendResult = (body: Record<string, unknown>): void => {
    const response = body['response'] as { status?: string } | undefined;
    h.trace.push(
      `  reply #${String(body['commandId']).slice(0, 4)} ${response?.status ?? String(body['error'])}`,
    );
    const raw = JSON.stringify(body);
    for (const handler of [...h.resultHandlers]) handler(raw);
  };
  const clock = (): string => String(Math.round((Date.now() % 1_000_000) / 100) / 10);
  const dropPending = (model: ModelStation, command: Command): void => {
    const list = h.pending.get(model.id) ?? [];
    h.pending.set(
      model.id,
      list.filter((c) => c !== command),
    );
  };
  return (command) => {
    const model = h.models.find((m) => m.ocppId === command.stationId);
    if (model == null) return;
    const commandId = command.commandId;
    {
      const traced = profileOf(command.payload);
      h.trace.push(
        `${clock()} ${command.stationId} ${command.action} ${traced == null ? '' : `${traced.purpose}@${String(traced.stackLevel)} e${String(traced.evseId)} ${String(traced.limit)}${traced.unit}`} ${model.online ? '' : 'offline'} #${(commandId ?? '').slice(0, 4)}`,
      );
    }
    const isSet = command.action === 'SetChargingProfile';
    if (!model.online) {
      // noQueue: the OCPP server answers an offline station's limit as not sent.
      if (commandId != null) sendResult({ commandId, error: 'Station offline', offline: true });
      if (isSet) {
        const event = limitEventOf(command, { accepted: false, notSent: true, txNotFound: false });
        if (event != null) applyEvent(h, model, event);
      }
      applyCreditClearReply(h, model, command, { resolved: false, notSent: true });
      return;
    }
    h.pending.set(model.id, [...(h.pending.get(model.id) ?? []), command]);
    const connection = model.connection;
    const script = scripts.get(model.id) ?? { answers: ['accept'], delaysMs: [0] };
    const step = steps.get(model.id) ?? 0;
    steps.set(model.id, step + 1);
    const answer = script.answers[step % script.answers.length] ?? 'accept';
    const delay = script.delaysMs[step % script.delaysMs.length] ?? 0;
    const at = Math.max(Date.now() + delay, busyUntil.get(model.id) ?? 0);
    busyUntil.set(model.id, at);
    if (commandId != null && at - Date.now() >= LOAD_MANAGEMENT_CUT_CONFIRM_MS) {
      h.lateReplies += 1;
    }
    let answered = false;
    // Review L1: the profile a dropping station held when it failed this cut.
    let failedCutOf: ModelProfile | null = null;
    const timeout = setTimeout(() => {
      if (answered) return;
      answered = true;
      dropPending(model, command);
      if (commandId != null) sendResult({ commandId, error: 'No response', timedOut: true });
      if (isSet) {
        recordTimeout(h, command);
        const event = limitEventOf(command, {
          accepted: false,
          notSent: true,
          txNotFound: false,
          timedOut: true,
        });
        if (event != null) applyEvent(h, model, event);
      }
      applyCreditClearReply(h, model, command, { resolved: false, timedOut: true });
      // Review L1: once the cut is lost, firmware that dropped it holds no limit there.
      if (failedCutOf != null && model.connection === connection) {
        const dropped = failedCutOf;
        failedCutOf = null;
        // The slot still holds it: no later send replaced it before the cut timed out.
        if (model.profiles.includes(dropped)) {
          model.profiles = model.profiles.filter((p) => p !== dropped);
          model.lostCutDrops = (model.lostCutDrops ?? 0) + 1;
          check(`${model.ocppId} dropped its limit on an unanswered cut`);
        }
      }
    }, OCPP_CALL_TIMEOUT_MS);
    setTimeout(() => {
      dropPending(model, command);
      // A station that rebooted or went away meanwhile never ran the CALL.
      if (!model.online || model.connection !== connection) return;
      const nowMs = Date.now();
      let accepted = answer !== 'reject' && answer !== 'callError' && answer !== 'silentDropped';
      let txNotFound = false;
      if (isSet) {
        const profile = profileOf(command.payload);
        if (
          profile != null &&
          profile.stackLevel === 2 &&
          profile.purpose === 'ChargingStationMaxProfile'
        ) {
          h.creditSends += 1;
        }
        if (profile == null || aboveMaxStackLevel(model, profile)) accepted = false;
        else if (
          model.refusesStationMax === true &&
          profile.purpose === 'ChargingStationMaxProfile'
        )
          accepted = false;
        else if (
          model.refusesCredit === true &&
          profile.purpose === 'ChargingStationMaxProfile' &&
          profile.stackLevel === 2
        )
          accepted = false;
        else if (!stationTakes(model, profile)) {
          accepted = false;
          txNotFound = true;
        } else if (accepted) {
          applyProfile(model, profile);
          if (
            model.limitMethod != null &&
            model.limitMethod !== 'station_max' &&
            profile.purpose === 'TxDefaultProfile'
          ) {
            h.evseDefaultsApplied += 1;
          }
          // A phase choice the car follows after a while, unless it refuses.
          const schedule = (
            (command.payload['chargingProfile'] as Record<string, unknown>)['chargingSchedule'] as
              | Array<Record<string, unknown>>
              | undefined
          )?.[0];
          const period = (
            schedule?.['chargingSchedulePeriod'] as Array<Record<string, unknown>> | undefined
          )?.[0];
          const phaseToUse = period?.['phaseToUse'];
          const car = [...model.cars.values()].find(
            (c) => c.transactionId === profile.transactionId,
          );
          if (
            car != null &&
            car.phases === 1 &&
            typeof phaseToUse === 'number' &&
            (phaseToUse === 1 || phaseToUse === 2 || phaseToUse === 3) &&
            !car.refusesSwitch
          ) {
            car.switchTo = { phase: phaseToUse, atMs: nowMs + 20_000 };
          }
          check(`${model.ocppId} applied ${command.action}`);
        }
      } else if (command.action === 'ClearChargingProfile' && accepted) {
        const c = chargingProfileClearCriteria(command.payload);
        applyClear(model, {
          id: c.chargingProfileId,
          purpose: c.chargingProfilePurpose,
          stackLevel: c.stackLevel,
          evseId: c.evseId,
        });
        check(`${model.ocppId} applied a clear`);
      }
      if (answer === 'silentDropped' && isSet && !answered && model.dropsOnLostCut === true) {
        failedCutOf = cutDropped(model, command);
      }
      if (answer === 'silentApplied' || answer === 'silentDropped' || answered) return;
      answered = true;
      clearTimeout(timeout);
      const reply =
        answer === 'callError'
          ? { commandId, error: 'CALLERROR FormationViolation' }
          : {
              commandId,
              response: {
                status: accepted ? 'Accepted' : 'Rejected',
                ...(txNotFound ? { statusInfo: { reasonCode: 'TxNotFound' } } : {}),
              },
            };
      if (commandId != null) sendResult(reply);
      if (accepted) storeAccepted(h, model, command);
      if (isSet) recordAnswer(h, command, accepted, txNotFound && answer !== 'callError');
      if (isSet) {
        const event = limitEventOf(command, { accepted, notSent: false, txNotFound });
        if (event != null) applyEvent(h, model, event);
        // A duplicated reply reaches the waiting send and the projection a second time.
        if (answer === 'duplicate') {
          h.duplicateReplies += 1;
          if (commandId != null) sendResult(reply);
          if (event != null) applyEvent(h, model, event);
        }
      } else if (
        command.action === 'ClearChargingProfile' &&
        !applyCreditClearReply(h, model, command, {
          resolved: accepted && answer !== 'callError',
        }) &&
        accepted
      ) {
        const c = chargingProfileClearCriteria(command.payload);
        if (clearRemovesLoadManagementProfile(c, loadManagementProfileId(null))) {
          applyEvent(h, model, { type: 'cleared' });
        }
        const defaults = clearRemovesDefaultProfiles(c, loadManagementProfileId(null));
        if (defaults === 'all' || defaults.length > 0) {
          applyEvent(h, model, { type: 'defaultsCleared', evseNumbers: defaults });
        }
      }
      if (answer === 'duplicate' && command.action === 'ClearChargingProfile') {
        h.duplicateReplies += 1;
        if (commandId != null) sendResult(reply);
        applyCreditClearReply(h, model, command, { resolved: accepted });
      }
    }, at - Date.now());
  };
}
