// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { parseAppliedAllocations } from '@evtivity/load-rules/load-limit-records';
import { currentLoadManagementFence } from '@evtivity/database/src/lib/load-management-fence.js';
import { carPanelPhases, PHASE_VOLTAGE_V, PHASES } from './station-physics.js';
import { SITE_ID } from './site-model.js';
import { creditClearKey, limitKey, specBackoffMs } from './harness-answers.js';
import { type Command, describeStation, type Harness, profileOf } from './harness.js';

// The checks of every send: the fence (a stale worker sends nothing, so no
// raise goes out that the cycle holding the site did not record, R5), the
// refusal and timeout backoff (R6) and the session floors (R3).

/**
 * R5 at every publish: a worker whose lease was lost, or that a newer holder
 * replaced, sends nothing.
 */
export function checkPublishFence(h: Harness, command: Command): void {
  const fence = currentLoadManagementFence(SITE_ID);
  if (fence == null) return;
  if (fence.signal?.aborted === true || fence.fence !== h.row.fence) {
    h.violations.push(
      `R5 stale worker (fence ${String(fence.fence)}, row ${String(h.row.fence)}, lease ${fence.signal?.aborted === true ? 'lost' : 'held'}) published ${command.action} to ${command.stationId} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
    );
  }
}

/**
 * R6 at every publish: a profile the station refused, or did not answer in
 * time, is sent again only after its backoff, counted from the refusal or the
 * timeout (an answer to an earlier command of the same profile counts nothing,
 * as it answers no awaited send).
 */
export function checkRefusalBackoff(h: Harness, command: Command): void {
  const key = limitKey(command);
  if (key == null || command.commandId == null) return;
  const refused = h.refusals.get(key);
  if (refused != null && Date.now() < refused.atMs + specBackoffMs(refused.count) - 1) {
    h.violations.push(
      `R6 ${key}: sent again ${String(Date.now() - refused.atMs)} ms after refusal or timeout ${String(refused.count)} in a row (backoff ${String(specBackoffMs(refused.count))} ms) rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
    );
  }
  h.latestSend.set(key, command.commandId);
  const sentProfile = profileOf(command.payload);
  if (
    sentProfile != null &&
    sentProfile.stackLevel === 2 &&
    sentProfile.evseId === 0 &&
    sentProfile.purpose !== 'TxProfile'
  ) {
    const model = h.models.find((m) => m.ocppId === command.stationId);
    if (model != null) {
      const logged = h.loggedCreditIds.get(model.id) ?? [];
      logged.push({ id: sentProfile.id, atMs: Date.now() });
      h.loggedCreditIds.set(model.id, logged);
    }
  }
  if (creditClearKey(command)?.endsWith('|creditClear') === true) h.creditClears += 1;
}

/**
 * R3 at every publish: no station limit, connector default or TxProfile sent
 * to a station or EVSE with an AC car is below its sessions' floors, by the
 * harness's models: 6 A on each panel phase a car draws on in A (a station
 * limit holds every car on a phase), 6 A x 230 V x the car's phases in W
 * (a W limit bounds the total; one per EVSE bounds that car; in a
 * single-phase unit box one phase's 6 A). A car that plugged in after the
 * cycle read is not yet counted: the cycle cannot know its session. A paused
 * session owes none, and a limit of 0 is a pause (R1: 0 A or at least 6 A).
 */
export function checkSendFloors(h: Harness, command: Command): void {
  if (command.action !== 'SetChargingProfile') return;
  const p = profileOf(command.payload);
  if (p == null) return;
  const station = p.purpose === 'ChargingStationMaxProfile';
  if (!station && p.purpose !== 'TxProfile' && p.purpose !== 'TxDefaultProfile') return;
  const model = h.models.find((m) => m.ocppId === command.stationId);
  if (model == null) return;
  const cars = model.evses.flatMap((evse) => {
    const car = model.cars.get(evse.number);
    if (car == null || evse.kind !== 'ac') return [];
    if ((h.carArrivals.get(car.transactionId) ?? -1) >= h.cyclesStarted) return [];
    // A paused session (and one being ended) owes no floor: it gets 0 A (R3, R10).
    if (h.pausedTransactions?.has(car.transactionId) === true) return [];
    if (h.stoppedTransactions.has(car.transactionId)) return [];
    if (p.purpose === 'TxProfile' && car.transactionId !== p.transactionId) return [];
    if (p.evseId > 0 && evse.number !== p.evseId) return [];
    // A single-phase unit box feeds its EVSEs on one phase: a W floor there is one phase's 6 A.
    const onePhaseBox = model.units.find((u) => u.id === evse.unitId)?.phases === 1;
    return [{ phases: carPanelPhases(model, evse, car), wPhases: onePhaseBox ? 1 : null, car }];
  });
  if (cars.length === 0) return;
  // A station limit to a reserved station is its retry: the same floors hold (R10).
  if (station && p.stackLevel === 1 && p.evseId === 0) {
    const entry = (parseAppliedAllocations(h.row.appliedAllocations) ?? []).find(
      (e) => e.stationDbId === model.id,
    );
    if (entry?.reserved === true) h.chargingRetries += 1;
  }
  const wattsOf = (c: (typeof cars)[number]): number =>
    6 * PHASE_VOLTAGE_V * (c.wPhases ?? c.phases.length);
  const floor = station
    ? p.unit === 'A'
      ? 6 * Math.max(...PHASES.map((ph) => cars.filter((c) => c.phases.includes(ph)).length))
      : cars.reduce((sum, c) => sum + wattsOf(c), 0)
    : p.unit === 'A'
      ? 6
      : Math.max(...cars.map(wattsOf));
  h.sendFloorsChecked += 1;
  if (p.limit > 1e-9 && p.limit < floor - (p.unit === 'A' ? 0.05 : 1)) {
    h.violations.push(
      `R1 ${model.ocppId}: ${p.purpose}@${String(p.stackLevel)} e${String(p.evseId)} sent ${String(p.limit)} ${p.unit} below the session floors ${String(floor)} ${p.unit} (${cars.map((c) => c.car.transactionId).join(', ')}) ${describeStation(model)} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
    );
  }
}

/**
 * The unit rule at every publish (review M1): a station with no AC EVSE that
 * does not report A is never sent a limit in A. A DC charger may apply an A
 * limit to its DC output current and draw more than the A counts.
 */
export function checkDcAmpLimits(h: Harness, command: Command): void {
  if (command.action !== 'SetChargingProfile') return;
  const p = profileOf(command.payload);
  if (p?.unit !== 'A') return;
  const model = h.models.find((m) => m.ocppId === command.stationId);
  if (model == null || model.evses.some((e) => e.kind !== 'dc')) return;
  if (model.reportedUnits.includes('A')) return;
  h.violations.push(
    `M1 ${model.ocppId}: ${p.purpose}@${String(p.stackLevel)} e${String(p.evseId)} sent ${String(p.limit)} A to a DC station that does not report A ${describeStation(model)} TRACE ${h.trace.slice(-30).join(' | ')}`,
  );
}
