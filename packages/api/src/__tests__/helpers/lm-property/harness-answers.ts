// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  isLoadManagementCreditProfile,
  isLoadManagementProfile,
  loadManagementCreditProfileId,
  loadManagementProfileId,
  profileRateUnit,
} from '@evtivity/load-rules/load-management-profiles';
import {
  allocationsAfterStationEvent,
  bootAddsEntry,
  type StationLimitEvent,
} from '@evtivity/database/src/lib/load-management-state.js';
import { chargingProfileClearCriteria } from '@evtivity/lib';
import { type ModelProfile, type ModelStation } from './station-physics.js';
import { type Command, type Harness, profileOf } from './harness.js';

// How the station models answer: the refusal and timeout ledger of the
// harness (R6) and the events the answers write.

/**
 * The R6 key of a clear load management sends with a command id: of an
 * unknown credit profile, or of a retired default (its own id).
 */
export function creditClearKey(command: Command): string | null {
  if (command.action !== 'ClearChargingProfile' || command.commandId == null) return null;
  const id = command.payload['chargingProfileId'];
  const creditId = loadManagementCreditProfileId(loadManagementProfileId(null));
  if (id === creditId) return `${command.stationId}|creditClear`;
  return typeof id === 'number' && id > creditId
    ? `${command.stationId}|defaultClear|${String(id)}`
    : null;
}

/** A connector default at stack level 0 (the connector method's lowest level), by its id. */
function isConnectorDefault(p: { purpose: string; stackLevel: number; id: number }): boolean {
  return (
    p.purpose === 'TxDefaultProfile' && p.stackLevel === 0 && p.id > loadManagementProfileId(null)
  );
}

/**
 * The load management profile a SetChargingProfile sends (R6 key): its station,
 * purpose, stack level, id, EVSE and transaction; null for any other call.
 */
export function limitKey(command: Command): string | null {
  const clear = creditClearKey(command);
  if (clear != null) return clear;
  if (command.action !== 'SetChargingProfile' || command.commandId == null) return null;
  const p = profileOf(command.payload);
  if (p == null) return null;
  const managed =
    (p.purpose === 'ChargingStationMaxProfile' && (p.stackLevel === 1 || p.stackLevel === 2)) ||
    ((p.purpose === 'TxProfile' || p.purpose === 'TxDefaultProfile') && p.stackLevel === 1) ||
    isConnectorDefault(p);
  if (!managed) return null;
  return [
    command.stationId,
    p.purpose,
    String(p.stackLevel),
    String(p.id),
    String(p.evseId),
    p.transactionId ?? '',
  ].join('|');
}

/** The wait the safety spec gives a refused or timed out profile (R6): 30 s, doubling per one in a row, at most 5 minutes. */
export function specBackoffMs(count: number): number {
  return Math.min(300_000, 30_000 * 2 ** Math.max(0, count - 1));
}

/** R6 bookkeeping for the answer to a credit clear: a refusal or a timeout backs off, Accepted or Unknown ends it. */
function recordClearAnswer(
  h: Harness,
  command: Command,
  result: { resolved: boolean; notSent?: boolean; timedOut?: boolean },
): void {
  const key = creditClearKey(command);
  if (key == null || h.latestSend.get(key) !== command.commandId || result.notSent === true) return;
  if (h.forgottenIds.has(command.commandId ?? '')) return;
  if (result.resolved) {
    h.refusals.delete(key);
    // An accepted credit clear keeps the credit profile's refusal backoff (R6,
    // review L2); a later answer to an earlier send of the credit profile
    // answers no awaited send.
    if (key.endsWith('|creditClear')) forgetCreditSends(h, command.stationId);
    return;
  }
  if (result.timedOut === true) h.timeoutsSeen += 1;
  h.refusals.set(key, { count: (h.refusals.get(key)?.count ?? 0) + 1, atMs: Date.now() });
}

/** Forgets the sends of a station's credit profile; their refusal backoff stays. */
function forgetCreditSends(h: Harness, stationId: string): void {
  const creditId = String(loadManagementCreditProfileId(loadManagementProfileId(null)));
  for (const [key, id] of h.latestSend) {
    const parts = key.split('|');
    if (parts[0] !== stationId || parts[3] !== creditId) continue;
    h.forgottenIds.add(id);
  }
}

/** The `limitKey` of a station limit or connector default send, else null (an unanswered cut). */
export function boundingLimitKey(command: Command): string | null {
  const key = limitKey(command);
  const p = profileOf(command.payload);
  if (key == null || p == null || p.purpose === 'TxProfile') return null;
  if (p.purpose === 'ChargingStationMaxProfile' && p.stackLevel !== 1) return null;
  return key;
}

/** R6 bookkeeping for a station's answer to a load management profile. */
export function recordAnswer(
  h: Harness,
  command: Command,
  accepted: boolean,
  txNotFound: boolean,
): void {
  const key = limitKey(command);
  if (key == null || h.latestSend.get(key) !== command.commandId) return;
  // Sent before the station booted: the boot ended every backoff.
  if (h.forgottenIds.has(command.commandId ?? '')) return;
  if (accepted) {
    h.refusals.delete(key);
    // A credit profile accepted ends the backoff of the credit record, its clear's included.
    if (profileOf(command.payload)?.stackLevel === 2)
      h.refusals.delete(`${command.stationId}|creditClear`);
    return;
  }
  if (txNotFound) return;
  h.refusalsSeen += 1;
  h.refusals.set(key, { count: (h.refusals.get(key)?.count ?? 0) + 1, atMs: Date.now() });
}

/** R6 bookkeeping for a load management profile the station never answered in time: it backs off. */
export function recordTimeout(h: Harness, command: Command): void {
  const key = limitKey(command);
  if (key == null || h.latestSend.get(key) !== command.commandId) return;
  if (h.forgottenIds.has(command.commandId ?? '')) return;
  h.timeoutsSeen += 1;
  h.refusals.set(key, { count: (h.refusals.get(key)?.count ?? 0) + 1, atMs: Date.now() });
}

/** A boot ends every refusal backoff of the station (its profiles may be gone). */
function forgetRefusals(h: Harness, model: ModelStation): void {
  for (const key of [...h.refusals.keys()]) {
    if (key.startsWith(`${model.ocppId}|`)) h.refusals.delete(key);
  }
}

/** The station event writer of the database package on the in-memory row. */
export function applyEvent(h: Harness, model: ModelStation, event: StationLimitEvent): boolean {
  if (event.type === 'boot') forgetRefusals(h, model);
  if (!h.row.enabled) return false;
  const hasStoredLimit =
    bootAddsEntry(h.row.appliedAllocations, model.id, event) &&
    h.storedRows.some(
      (r) => r.stationId === model.id && r.profileData['id'] === loadManagementProfileId(null),
    );
  const { next, changed, resend } = allocationsAfterStationEvent(
    h.row.appliedAllocations,
    { stationUuid: model.id, stationId: model.ocppId },
    event,
    { hasStoredLimit },
  );
  if (!changed) return false;
  h.row.appliedAllocations = next;
  if (resend) h.row.appliedAt = null;
  return true;
}

/**
 * The projection's credit clear event for a ClearChargingProfile load
 * management sent with a command id (`creditClearReply`): only the credit
 * record waiting on that command changes. True when it changed one.
 */
export function applyCreditClearReply(
  h: Harness,
  model: ModelStation,
  command: Command,
  result: { resolved: boolean; notSent?: boolean; timedOut?: boolean },
): boolean {
  if (command.action !== 'ClearChargingProfile' || command.commandId == null) return false;
  recordClearAnswer(h, command, result);
  return applyEvent(h, model, {
    type: 'creditClearReply',
    resolved: result.resolved,
    commandId: command.commandId,
    ...(result.notSent === true ? { notSent: true } : {}),
  });
}

/** A stack level above ChargeProfileMaxStackLevel, which the station refuses (Rejected). */
export function aboveMaxStackLevel(model: ModelStation, profile: ModelProfile): boolean {
  return model.maxStackLevel != null && profile.stackLevel > model.maxStackLevel;
}

/** The station applies a SetChargingProfile: false when it refuses it (a TxProfile of no transaction). */
export function stationTakes(model: ModelStation, profile: ModelProfile): boolean {
  if (profile.purpose !== 'TxProfile') return true;
  return [...model.cars.values()].some((c) => c.transactionId === profile.transactionId);
}

/** The stored copies after an accepted SetChargingProfile or ClearChargingProfile. */
export function storeAccepted(h: Harness, model: ModelStation, command: Command): void {
  if (command.action === 'SetChargingProfile') {
    const raw = command.payload['chargingProfile'];
    if (raw == null || typeof raw !== 'object') return;
    const data: Record<string, unknown> = {
      ...(raw as Record<string, unknown>),
      evseId: command.payload['evseId'] ?? 0,
    };
    h.storedRows = h.storedRows.filter(
      (r) => !(r.stationId === model.id && r.profileData['id'] === data['id']),
    );
    h.storedRows.push({ stationId: model.id, profileData: data });
    return;
  }
  if (command.action !== 'ClearChargingProfile') return;
  const c = chargingProfileClearCriteria(command.payload);
  h.storedRows = h.storedRows.filter((r) => {
    if (r.stationId !== model.id) return true;
    const d = r.profileData;
    if (c.chargingProfileId != null) return d['id'] !== c.chargingProfileId;
    const match =
      (c.chargingProfilePurpose == null ||
        c.chargingProfilePurpose === d['chargingProfilePurpose']) &&
      (c.stackLevel == null || c.stackLevel === d['stackLevel']) &&
      (c.evseId == null || c.evseId === Number(d['evseId'] ?? 0));
    return !match;
  });
}

/** The projection's limit event for a SetChargingProfile result. */
export function limitEventOf(
  command: Command,
  result: { accepted: boolean; notSent: boolean; txNotFound: boolean; timedOut?: boolean },
): StationLimitEvent | null {
  // The OCPP server marks a call with no reply in time: the record backs off (R6).
  const timedOut = result.timedOut === true ? { timedOut: true } : {};
  const raw = command.payload['chargingProfile'];
  if (raw == null || typeof raw !== 'object' || command.commandId == null) return null;
  const profile = raw as Record<string, unknown>;
  const transactionId =
    profile['chargingProfilePurpose'] === 'TxProfile' && profile['stackLevel'] === 1
      ? String(profile['transactionId'])
      : null;
  // The per-EVSE default (TxDefaultProfile, stack level 1) that holds a new session in its box.
  const defaultEvse =
    profile['chargingProfilePurpose'] === 'TxDefaultProfile' &&
    (profile['stackLevel'] === 1 ||
      isConnectorDefault({
        purpose: 'TxDefaultProfile',
        stackLevel: Number(profile['stackLevel']),
        id: Number(profile['id']),
      }))
      ? Number(command.payload['evseId'] ?? 0)
      : null;
  if (defaultEvse != null) {
    return result.notSent
      ? {
          type: 'notSent',
          commandId: command.commandId,
          transactionId: null,
          evseDefault: defaultEvse,
          ...timedOut,
        }
      : {
          type: 'defaultReply',
          accepted: result.accepted,
          commandId: command.commandId,
          evseNumber: defaultEvse,
        };
  }
  const credit = isLoadManagementCreditProfile(profile);
  if (result.notSent) {
    if (transactionId == null && !credit && !isLoadManagementProfile(profile)) return null;
    return { type: 'notSent', commandId: command.commandId, transactionId, credit, ...timedOut };
  }
  if (transactionId != null) {
    return !result.accepted && result.txNotFound
      ? { type: 'evseGone', transactionId }
      : {
          type: 'evseReply',
          accepted: result.accepted,
          commandId: command.commandId,
          transactionId,
        };
  }
  if (credit)
    return { type: 'creditReply', accepted: result.accepted, commandId: command.commandId };
  if (!isLoadManagementProfile(profile)) return null;
  const unit = profileRateUnit(profile);
  if (unit == null) return null;
  return { type: 'reply', accepted: result.accepted, commandId: command.commandId, unit };
}

/**
 * Review L1: a station limit or connector default cut that the station never
 * answers, on firmware that drops the profile it held when the new one fails:
 * the profile it drops once the call timed out (the CSMS cannot know before),
 * so the station may draw above its old limit, a later send queued behind the
 * cut included. Null when the send is no cut of a profile it holds.
 */
export function cutDropped(model: ModelStation, command: Command): ModelProfile | null {
  // Not on a unit box station: no limit of the CSMS bounds a box it left without one.
  if (model.units.length > 0 || boundingLimitKey(command) == null) return null;
  const sent = profileOf(command.payload);
  if (sent == null) return null;
  const held = model.profiles.find(
    (p) =>
      p.purpose === sent.purpose &&
      p.stackLevel === sent.stackLevel &&
      p.evseId === sent.evseId &&
      p.transactionId === sent.transactionId,
  );
  if (held == null || held.unit !== sent.unit || sent.limit >= held.limit) return null;
  return held;
}
