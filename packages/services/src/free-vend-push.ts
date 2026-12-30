// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The station side of the Free Vend switch:
// `endOpenFreeVendPushes` in the switch transaction, `pushFreeVendSwitch` to the
// online stations after the commit, `pushFreeVendOnReady` to a station that
// connects or boots later. The switch is `sites.free_vend_switched_at`; what a
// station did with it is its newest push row of the template since then.

import { and, desc, eq, inArray, notExists, or, sql, type SQL } from 'drizzle-orm';
import {
  db,
  sites,
  configTemplates,
  configTemplatePushes,
  configTemplatePushStations,
  chargingStations,
  isOperatorStation,
} from '@evtivity/database';
import { createLogger, PUSH_REPLACED, type PubSubClient } from '@evtivity/lib';
import { isOcpp2x } from '@evtivity/lib/ocpp-version';
import {
  addPushStations,
  processConfigPush,
  pushableTemplateVariables,
  setVariableTarget,
  takenVariables,
  templateProtocolCondition,
  wasNotReady,
  type ConfigPushStation,
  type ConfigPushVariable,
} from './config-push.js';
import { createLimiter } from './limiter.js';
import { sendOcppCommandAndWait } from './ocpp-command.js';

const logger = createLogger('free-vend-push');

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

interface FreeVendTemplates {
  freeVendTemplateId21: string | null;
  freeVendTemplateId16: string | null;
  freeVendRestoreTemplateId21: string | null;
  freeVendRestoreTemplateId16: string | null;
}

/**
 * Ends what earlier switches of the site still have to send, in the
 * transaction of the new switch: their senders check the row before each
 * command, so none starts after the commit.
 */
export async function endOpenFreeVendPushes(tx: Tx, site: FreeVendTemplates): Promise<void> {
  const templateIds = [
    site.freeVendTemplateId21,
    site.freeVendTemplateId16,
    site.freeVendRestoreTemplateId21,
    site.freeVendRestoreTemplateId16,
  ].filter((id) => id != null);
  if (templateIds.length === 0) return;
  await tx
    .update(configTemplatePushStations)
    .set({
      status: 'failed',
      errorInfo: PUSH_REPLACED,
      updatedAt: sql`clock_timestamp()`,
    })
    .where(
      and(
        eq(configTemplatePushStations.status, 'pending'),
        inArray(
          configTemplatePushStations.pushId,
          tx
            .select({ id: configTemplatePushes.id })
            .from(configTemplatePushes)
            .where(inArray(configTemplatePushes.templateId, templateIds)),
        ),
      ),
    );
}

/**
 * The pushes of a template that belong to the current switch of the site row
 * joined to them. A site switched before `free_vend_switched_at` existed was
 * last switched off at its newest push of a restore template.
 */
const sinceSwitch = (): SQL =>
  sql`${configTemplatePushes.createdAt} >= COALESCE(
    ${sites.freeVendSwitchedAt},
    (SELECT max(off_push.created_at) FROM config_template_pushes off_push
      WHERE off_push.template_id IN (${sites.freeVendRestoreTemplateId21}, ${sites.freeVendRestoreTemplateId16})),
    '-infinity')`;

/**
 * A switch off: a value of the site's Free Vend templates that waits in the
 * offline queue of one of its stations never goes out. A value the restore
 * templates hold too stays.
 */
export async function expireQueuedFreeVendValues(
  tx: Tx,
  siteId: string,
  site: FreeVendTemplates,
): Promise<void> {
  await tx.execute(sql`
    WITH held AS (
      SELECT t.id, v->>'component' AS component, v->>'variable' AS variable, v->>'value' AS value
      FROM config_templates t, jsonb_array_elements(t.variables) v
      WHERE t.id IN (${site.freeVendTemplateId21}, ${site.freeVendTemplateId16},
        ${site.freeVendRestoreTemplateId21}, ${site.freeVendRestoreTemplateId16})
    ),
    free_value AS (
      SELECT component, variable, value FROM held
      WHERE id IN (${site.freeVendTemplateId21}, ${site.freeVendTemplateId16})
      EXCEPT
      SELECT component, variable, value FROM held
      WHERE id IN (${site.freeVendRestoreTemplateId21}, ${site.freeVendRestoreTemplateId16})
    )
    UPDATE offline_command_queue q
    SET status = 'expired', failed_reason = 'Free Vend was switched off',
      payload = public.evtivity_mask_url_passwords_jsonb(q.payload)
    FROM charging_stations cs
    WHERE cs.station_id = q.station_id AND cs.site_id = ${siteId} AND q.status = 'pending'
      AND (
        (q.action = 'SetVariables' AND EXISTS (
          SELECT 1 FROM free_value f,
            jsonb_array_elements(CASE jsonb_typeof(q.payload->'setVariableData')
              WHEN 'array' THEN q.payload->'setVariableData' ELSE '[]'::jsonb END) d
          WHERE d->'component'->>'name' = f.component AND d->'variable'->>'name' = f.variable
            AND d->>'attributeValue' = f.value))
        OR (q.action = 'ChangeConfiguration' AND EXISTS (
          SELECT 1 FROM free_value f
          WHERE q.payload->>'key' = f.variable AND q.payload->>'value' = f.value))
      )
  `);
}

/** The newest push of the current switch, null while no station got the template. */
async function findCurrentPush(tx: Tx, siteId: string, templateId: string): Promise<string | null> {
  const [push] = await tx
    .select({ id: configTemplatePushes.id })
    .from(configTemplatePushes)
    .innerJoin(sites, eq(sites.id, siteId))
    .where(and(eq(configTemplatePushes.templateId, templateId), sinceSwitch()))
    .orderBy(desc(configTemplatePushes.createdAt))
    .limit(1);
  return push?.id ?? null;
}

/**
 * The push the stations of the current switch join, created for the first one.
 * The caller holds the site lock. `clock_timestamp()`: a transaction that
 * waited for the lock began before the switch.
 */
async function currentPush(tx: Tx, siteId: string, templateId: string): Promise<string> {
  const current = await findCurrentPush(tx, siteId, templateId);
  if (current != null) return current;
  const [push] = await tx
    .insert(configTemplatePushes)
    .values({ templateId, status: 'active', createdAt: sql`clock_timestamp()` })
    .returning({ id: configTemplatePushes.id });
  if (push == null) throw new Error('The Free Vend push was not created');
  return push.id;
}

/** Writes the stations into the push and marks it active until they answered. */
async function claimStations(
  tx: Tx,
  pushId: string,
  stations: { id: string; stationId: string }[],
  added: number,
): Promise<ConfigPushStation[]> {
  const claimed = await addPushStations(tx, pushId, stations);
  await tx
    .update(configTemplatePushes)
    .set({
      status: 'active',
      updatedAt: new Date(),
      stationCount: sql`${configTemplatePushes.stationCount} + ${added}`,
    })
    .where(eq(configTemplatePushes.id, pushId));
  return claimed;
}

interface Pushable {
  variables: ConfigPushVariable[];
  ocppVersion: string;
}

async function readTemplate(tx: Pick<Tx, 'select'>, templateId: string): Promise<Pushable | null> {
  const [template] = await tx
    .select()
    .from(configTemplates)
    .where(eq(configTemplates.id, templateId));
  const variables = template == null ? [] : pushableTemplateVariables(template);
  return template == null || variables.length === 0
    ? null
    : { variables, ocppVersion: template.ocppVersion };
}

/**
 * Sends the template of a switch, on or off, to the site's online stations of
 * its protocol, except those that connected since the commit and have it
 * already. Returns the push, '' when no station got it.
 */
export async function pushFreeVendSwitch(
  siteId: string,
  templateId: string,
  enabled: boolean,
  switchedAt: Date,
): Promise<string> {
  const claim = await db.transaction(async (tx) => {
    const [site] = await tx
      .select({ freeVendEnabled: sites.freeVendEnabled, switchedAt: sites.freeVendSwitchedAt })
      .from(sites)
      .where(eq(sites.id, siteId))
      .for('no key update');
    // Another switch came between: its own push decides.
    if (site?.freeVendEnabled !== enabled || site.switchedAt?.getTime() !== switchedAt.getTime()) {
      return null;
    }
    const template = await readTemplate(tx, templateId);
    if (template == null) return null;
    const targets = await tx
      .select({ id: chargingStations.id, stationId: chargingStations.stationId })
      .from(chargingStations)
      .innerJoin(sites, eq(sites.id, chargingStations.siteId))
      .where(
        and(
          eq(chargingStations.isOnline, true),
          templateProtocolCondition(template.ocppVersion),
          eq(chargingStations.siteId, siteId),
          notExists(
            tx
              .select({ one: sql`1` })
              .from(configTemplatePushStations)
              .innerJoin(
                configTemplatePushes,
                eq(configTemplatePushes.id, configTemplatePushStations.pushId),
              )
              .where(
                and(
                  eq(configTemplatePushStations.stationId, chargingStations.id),
                  eq(configTemplatePushes.templateId, templateId),
                  sinceSwitch(),
                ),
              ),
          ),
        ),
      );
    if (targets.length === 0) {
      // Every online station came back since the commit and has its own row.
      const pushId = (await findCurrentPush(tx, siteId, templateId)) ?? '';
      return { ...template, pushId, stations: [] };
    }
    const pushId = await currentPush(tx, siteId, templateId);
    const stations = await claimStations(tx, pushId, targets, targets.length);
    return { ...template, pushId, stations };
  });
  if (claim == null) return '';
  if (claim.stations.length > 0) {
    // Free Vend on skips the offline queue: a station that dropped gets the
    // template when it connects, and a queued copy would reach it twice. The
    // restore template has no such second way, so it waits in the queue.
    void processConfigPush(claim.pushId, claim.stations, claim.variables, claim.ocppVersion, {
      siteId,
      noQueue: enabled,
    });
  }
  return claim.pushId;
}

/** A station's newest row in the pushes of the current switch. */
export interface FreeVendPushRow {
  status: 'pending' | 'accepted' | 'rejected' | 'failed';
  errorInfo: string | null;
  updatedAt: Date;
  /** A `rejected` row: the station took some of the values (`takenVariables`). */
  tookSome: boolean;
}

/** The moment a decision is made for, in the clock of this process. */
export interface FreeVendMoment {
  /** When the connection began. */
  connectedAt: Date;
  /** When the CSMS accepted the boot, null for a connection without one. */
  bootAt: Date | null;
}

/** What earlier versions stored as a refusal of an OCPP 1.6 station that never answered. */
const LEGACY_NO_ANSWER =
  /No response within|Timeout wait|Station offline|not connected|connection closed|sending command/i;

/**
 * What a station still has to get of the current switch. The one decision about
 * it, all times in database time:
 * - `send`: it never got the template, nobody knows whether it did, or it reported other values;
 * - `check`: it took the template, or some of its values, and booted since, so it may have lost them;
 * - `wait`: another sender works on it since this connection began;
 * - `done`: it answered, once per switch is enough. What it refused is not asked for again.
 */
export function decideFreeVendPush(
  row: FreeVendPushRow | null,
  station: { siteSince: Date | null; switchedAt: Date | null },
  moment: FreeVendMoment,
  lostValues: boolean,
): 'send' | 'check' | 'wait' | 'done' {
  if (row == null) return 'send';
  // From before the station came to the site: it says nothing any more.
  if (station.siteSince != null && row.updatedAt < station.siteSince) return 'send';
  switch (row.status) {
    case 'failed':
      return 'send';
    case 'pending':
      return row.updatedAt < moment.connectedAt ? 'send' : 'wait';
    case 'rejected':
      if (station.switchedAt == null && LEGACY_NO_ANSWER.test(row.errorInfo ?? '')) return 'send';
      if (!row.tookSome) return 'done';
    // falls through: what it took it can lose, as a station that took everything
    case 'accepted':
      if (moment.bootAt == null || row.updatedAt >= moment.bootAt) return 'done';
      return lostValues ? 'send' : 'check';
  }
}

interface Due {
  decision: 'send' | 'check' | 'wait';
  siteId: string;
  stationId: string;
  templateId: string;
  /** What the station said to a template it refused in part: only the rest is checked. */
  refusal: string | null;
  /** The push and row of the earlier attempt a send replaces. */
  replaces: { pushId: string; rowId: number } | null;
}

/** What the station still has to get, or null: not at a Free Vend site, or done. */
async function dueFreeVendPush(
  executor: Pick<Tx, 'select'>,
  stationDbId: string,
  moment: FreeVendMoment,
  lostValues: boolean,
): Promise<Due | null> {
  const [station] = await executor
    .select({
      stationId: chargingStations.stationId,
      ocppProtocol: chargingStations.ocppProtocol,
      siteSince: chargingStations.siteSince,
      siteId: sites.id,
      switchedAt: sites.freeVendSwitchedAt,
      templateId21: sites.freeVendTemplateId21,
      templateId16: sites.freeVendTemplateId16,
      nowMs: sql<number>`extract(epoch from clock_timestamp()) * 1000`.mapWith(Number),
    })
    .from(chargingStations)
    .innerJoin(sites, eq(chargingStations.siteId, sites.id))
    .where(
      and(
        eq(chargingStations.id, stationDbId),
        eq(sites.freeVendEnabled, true),
        isOperatorStation(),
      ),
    );
  if (station?.ocppProtocol == null) return null;
  const templateId = isOcpp2x(station.ocppProtocol) ? station.templateId21 : station.templateId16;
  if (templateId == null) return null;
  const [row] = await executor
    .select({
      id: configTemplatePushStations.id,
      pushId: configTemplatePushStations.pushId,
      status: configTemplatePushStations.status,
      errorInfo: configTemplatePushStations.errorInfo,
      updatedAt: configTemplatePushStations.updatedAt,
    })
    .from(configTemplatePushStations)
    .innerJoin(configTemplatePushes, eq(configTemplatePushes.id, configTemplatePushStations.pushId))
    .innerJoin(sites, eq(sites.id, station.siteId))
    .where(
      and(
        eq(configTemplatePushStations.stationId, stationDbId),
        eq(configTemplatePushes.templateId, templateId),
        sinceSwitch(),
      ),
    )
    .orderBy(desc(configTemplatePushStations.id))
    .limit(1);
  // The rows carry database time; the moment moves there by its age.
  const offsetMs = station.nowMs - Date.now();
  const inDatabaseTime = (at: Date): Date => new Date(at.getTime() + offsetMs);
  const template =
    row?.status === 'rejected' && moment.bootAt != null
      ? await readTemplate(executor, templateId)
      : null;
  const tookSome =
    row != null &&
    template != null &&
    takenVariables(row.errorInfo, template.variables, template.ocppVersion).length > 0;
  const decision = decideFreeVendPush(
    row == null ? null : { ...row, tookSome },
    station,
    {
      connectedAt: inDatabaseTime(moment.connectedAt),
      bootAt: moment.bootAt == null ? null : inDatabaseTime(moment.bootAt),
    },
    lostValues,
  );
  if (decision === 'done') return null;
  return {
    decision,
    siteId: station.siteId,
    stationId: station.stationId,
    templateId,
    refusal: tookSome ? row.errorInfo : null,
    replaces: row == null ? null : { pushId: row.pushId, rowId: row.id },
  };
}

const sameValue = (reported: string, wanted: string): boolean => {
  const [a, b] = [reported.trim(), wanted.trim()];
  if (a === b) return true;
  const lower = b.toLowerCase();
  return (lower === 'true' || lower === 'false') && a.toLowerCase() === lower;
};

const sameName = (a: string | undefined, b: string | null | undefined): boolean =>
  (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

/**
 * Whether the station reports another value than the template for one of its
 * variables. A value it does not know or does not show counts for nothing, and
 * so does a read without an answer.
 */
async function reportsOtherValues(
  stationOcppId: string,
  template: Pushable,
  pubsub: PubSubClient,
): Promise<boolean> {
  const options = { noQueue: true, pubsub };
  if (template.ocppVersion === '1.6') {
    // The key the push sets: the variable, else the component (command-translation.ts).
    const wanted = template.variables.map((v) => ({
      key: v.variable === '' ? v.component : v.variable,
      value: v.value,
    }));
    const result = await sendOcppCommandAndWait(
      stationOcppId,
      'GetConfiguration',
      { key: wanted.map((w) => w.key) },
      '1.6',
      options,
    );
    const keys = (result.response?.['configurationKey'] ?? []) as {
      key?: string;
      value?: string;
    }[];
    return wanted.some((w) => {
      const value = keys.find((k) => sameName(k.key, w.key))?.value;
      return value != null && !sameValue(value, w.value);
    });
  }
  const result = await sendOcppCommandAndWait(
    stationOcppId,
    'GetVariables',
    {
      getVariableData: template.variables.map((v) => ({
        component: { name: v.component },
        variable: setVariableTarget(v),
      })),
    },
    template.ocppVersion,
    options,
  );
  const values = (result.response?.['getVariableResult'] ?? []) as {
    attributeStatus?: string;
    attributeValue?: string;
    component?: { name?: string };
    variable?: { name?: string; instance?: string };
  }[];
  return template.variables.some((v) => {
    const found = values.find(
      (r) =>
        r.attributeStatus === 'Accepted' &&
        sameName(r.component?.name, v.component) &&
        sameName(r.variable?.name, v.variable) &&
        sameName(r.variable?.instance, v.variableInstance),
    );
    return found?.attributeValue != null && !sameValue(found.attributeValue, v.value);
  });
}

/** Claims take a database connection and the site lock. */
const limitClaims = createLimiter(5);
/** Template conversations with stations (a read or a send): a reconnect wave waits here. */
const limitConversations = createLimiter(20);

/** A station that reboots all the time is read once in this time. */
const CHECK_PAUSE_MS = 10 * 60_000;
const MAX_PAUSED = 10_000;
const checkPausedUntil = new Map<string, number>();

function startCheckPause(stationDbId: string): boolean {
  const until = checkPausedUntil.get(stationDbId);
  if (until != null && until > Date.now()) return false;
  checkPausedUntil.delete(stationDbId);
  if (checkPausedUntil.size >= MAX_PAUSED) {
    const oldest = checkPausedUntil.keys().next().value;
    if (oldest != null) checkPausedUntil.delete(oldest);
  }
  checkPausedUntil.set(stationDbId, Date.now() + CHECK_PAUSE_MS);
  return true;
}

/** Tests: a station booted in one case is read in the next. */
export function clearFreeVendCheckPauses(): void {
  checkPausedUntil.clear();
}

type ReadyResult = 'sent' | 'done' | 'wait' | 'not_ready';

/** Claims the station under the site lock, then sends. A changed state between the two is seen. */
async function claimAndSend(
  stationDbId: string,
  moment: FreeVendMoment,
  lostValues: boolean,
  pubsub: PubSubClient,
): Promise<ReadyResult> {
  const claim = await limitClaims(() =>
    db.transaction(async (tx) => {
      const [station] = await tx
        .select({ siteId: chargingStations.siteId })
        .from(chargingStations)
        .where(eq(chargingStations.id, stationDbId));
      if (station?.siteId == null) return 'done';
      await tx
        .select({ id: sites.id })
        .from(sites)
        .where(eq(sites.id, station.siteId))
        .for('no key update');
      const due = await dueFreeVendPush(tx, stationDbId, moment, lostValues);
      // Moved since the read above: the site locked is not its site.
      if (due == null || due.siteId !== station.siteId) return 'done';
      if (due.decision !== 'send') return 'wait';
      const template = await readTemplate(tx, due.templateId);
      if (template == null) return 'done';
      if (due.replaces != null) {
        // The earlier attempt loses its row, so its sender stops.
        await tx
          .delete(configTemplatePushStations)
          .where(eq(configTemplatePushStations.id, due.replaces.rowId));
      }
      const pushId = due.replaces?.pushId ?? (await currentPush(tx, due.siteId, due.templateId));
      const stations = await claimStations(
        tx,
        pushId,
        [{ id: stationDbId, stationId: due.stationId }],
        due.replaces == null ? 1 : 0,
      );
      return { ...template, pushId, stations, siteId: due.siteId };
    }),
  );
  if (typeof claim === 'string') return claim;
  const [outcome] = await processConfigPush(
    claim.pushId,
    claim.stations,
    claim.variables,
    claim.ocppVersion,
    { siteId: claim.siteId, noQueue: true, pubsub },
  );
  return outcome != null && wasNotReady(outcome) ? 'not_ready' : 'sent';
}

async function runOnce(
  stationDbId: string,
  moment: FreeVendMoment,
  pubsub: PubSubClient,
): Promise<ReadyResult> {
  // Most connections end here: one read, no lock, no place in the line.
  const seen = await dueFreeVendPush(db, stationDbId, moment, false);
  if (seen == null) return 'done';
  if (seen.decision === 'wait') return 'wait';
  if (seen.decision === 'send') {
    return limitConversations(() => claimAndSend(stationDbId, moment, false, pubsub));
  }
  if (!startCheckPause(stationDbId)) return 'done';
  return limitConversations(async () => {
    const template = await readTemplate(db, seen.templateId);
    if (template == null) return 'done';
    // A value the station refused never counts as lost: it would be sent at every boot.
    const taken =
      seen.refusal == null
        ? template
        : {
            ...template,
            variables: takenVariables(seen.refusal, template.variables, template.ocppVersion),
          };
    if (!(await reportsOtherValues(seen.stationId, taken, pubsub))) return 'done';
    logger.info(
      { stationId: seen.stationId },
      'Station reports other values than its Free Vend template after a boot, sending it again',
    );
    return claimAndSend(stationDbId, moment, true, pubsub);
  });
}

/** When to look again while another sender works on the station: longer than a command waits. */
export const FREE_VEND_RECHECK_MS: readonly number[] = [1000, 4000, 10_000, 20_000, 40_000, 75_000];

/** The newest moment of each station with a run in this process: an older run ends. */
const newestRun = new Map<string, symbol>();

/**
 * Gives a station that connected or booted the template of its Free Vend site
 * (`decideFreeVendPush`), after which its configuration is read again. The claim
 * is written under the site lock and before the send, so a switch or a second
 * process never sends beside it. While another sender holds the station it looks
 * again, and once more after a send the station refused for its boot although the
 * CSMS had accepted it. Resolves when nothing is left to do; true when it sent.
 */
export async function pushFreeVendOnReady(
  stationDbId: string,
  moment: FreeVendMoment,
  pubsub: PubSubClient,
  recheckMs: readonly number[] = FREE_VEND_RECHECK_MS,
): Promise<boolean> {
  const run = Symbol(stationDbId);
  newestRun.set(stationDbId, run);
  let repeated = false;
  try {
    for (const delay of [0, ...recheckMs]) {
      if (delay > 0) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, delay).unref();
        });
      }
      if (newestRun.get(stationDbId) !== run) return false;
      const result = await runOnce(stationDbId, moment, pubsub);
      if (result === 'done') return false;
      if (result === 'sent') return true;
      if (result === 'not_ready') {
        // Without an accepted boot the boot itself starts the next run.
        if (moment.bootAt == null || repeated) return true;
        repeated = true;
      }
    }
    return repeated;
  } finally {
    if (newestRun.get(stationDbId) === run) newestRun.delete(stationDbId);
  }
}

/** Whether the template is the one a Free Vend site gives its stations now. */
export async function isActiveFreeVendTemplate(templateId: string): Promise<boolean> {
  const [site] = await db
    .select({ id: sites.id })
    .from(sites)
    .where(
      and(
        eq(sites.freeVendEnabled, true),
        or(eq(sites.freeVendTemplateId21, templateId), eq(sites.freeVendTemplateId16, templateId)),
      ),
    )
    .limit(1);
  return site != null;
}
