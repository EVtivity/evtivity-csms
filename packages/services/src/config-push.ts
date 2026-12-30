// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import {
  db,
  configTemplatePushes,
  configTemplatePushStations,
  chargingStations,
  isOperatorStation,
} from '@evtivity/database';
import {
  createLogger,
  isBootOwnedStationSetting,
  PUSH_STATION_MOVED,
  type PubSubClient,
} from '@evtivity/lib';
import { OCPP_PROTOCOLS, isOcpp2x } from '@evtivity/lib/ocpp-version';
import type { OcppProtocol } from '@evtivity/lib/ocpp-version';
import { sendOcppCommandAndWait, type CommandResult } from './ocpp-command.js';

const logger = createLogger('config-push');

const CONCURRENCY_LIMIT = 10;
/** The rows of a push are compared with each other and with switches: one clock, the database's. */
const DB_NOW = sql`clock_timestamp()`;
/** The error text of a command a station got before its boot was accepted. */
const NOT_READY = 'CALLERROR SecurityError';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A configuration template variable. OCPP 1.6 keys have no component and no instance. */
export interface ConfigPushVariable {
  component: string;
  variable: string;
  variableInstance?: string | null | undefined;
  value: string;
}

/** A station of a push: `rowId` is its `config_template_push_stations` row, the claim of its sender. */
export interface ConfigPushStation {
  rowId: number;
  id: string;
  stationId: string;
}

export interface ConfigPushOptions {
  /** Never hold a command for a station that is not connected (its row goes `failed`). */
  noQueue?: boolean;
  /** Sends through this client instead of the process-wide one (the OCPP server). */
  pubsub?: PubSubClient;
  /** Stop for a station that left this site before a command went out. */
  siteId?: string;
}

/**
 * The station protocols a configuration or charging profile template of an
 * OCPP version reaches. A 2.1 template holds the OCPP 2.x model, so it also
 * reaches OCPP 2.0.1 stations.
 */
export function templateStationProtocols(ocppVersion: string): OcppProtocol[] {
  return OCPP_PROTOCOLS.filter((p) => (ocppVersion === '1.6' ? !isOcpp2x(p) : isOcpp2x(p)));
}

/**
 * The station condition of a template's OCPP version. Conformance test
 * stations are never a template target, so the condition leaves them out.
 */
export function templateProtocolCondition(ocppVersion: string): SQL {
  const protocols = inArray(chargingStations.ocppProtocol, templateStationProtocols(ocppVersion));
  return and(protocols, isOperatorStation()) ?? protocols;
}

/** The OCPP 2.x VariableType of a template variable: the instance only when set. */
export function setVariableTarget(v: ConfigPushVariable): { name: string; instance?: string } {
  return v.variableInstance != null && v.variableInstance !== ''
    ? { name: v.variable, instance: v.variableInstance }
    : { name: v.variable };
}

/** `Component.Variable[Instance]`, the name a push result reports. */
export function setVariableLabel(
  component: string | undefined,
  variable: string | undefined,
  instance: string | undefined,
): string {
  const base = `${component ?? ''}.${variable ?? ''}`;
  return instance != null && instance !== '' ? `${base}[${instance}]` : base;
}

/** One entry of a SetVariables answer, as far as a push reads it. */
interface SetVariableResult {
  attributeStatus?: string;
  component?: { name?: string };
  variable?: { name?: string; instance?: string };
}

/** The variables the answer of the station leaves out: it does not say that it took them. */
export function unansweredVariables(
  variables: readonly ConfigPushVariable[],
  results: readonly SetVariableResult[],
): ConfigPushVariable[] {
  const answered = results.map((r) =>
    setVariableLabel(r.component?.name, r.variable?.name, r.variable?.instance).toLowerCase(),
  );
  return variables.filter((v) => {
    const { name, instance } = setVariableTarget(v);
    const at = answered.indexOf(setVariableLabel(v.component, name, instance).toLowerCase());
    if (at === -1) return true;
    answered.splice(at, 1);
    return false;
  });
}

/**
 * What a station took of a push it refused in part: the variables `errorInfo` does not name
 * (`sendVariables` writes them there). Empty when it names none: the station refused the
 * whole command.
 */
export function takenVariables(
  errorInfo: string | null,
  variables: readonly ConfigPushVariable[],
  ocppVersion: string,
): ConfigPushVariable[] {
  const refused = `; ${errorInfo ?? ''}`.toLowerCase();
  const taken = variables.filter((v) => {
    const { name, instance } = setVariableTarget(v);
    const label =
      ocppVersion === '1.6' ? v.variable : setVariableLabel(v.component, name, instance);
    return !refused.includes(`; ${label}: `.toLowerCase());
  });
  return taken.length === variables.length ? [] : taken;
}

/**
 * The variables of a template no operator is sending: boot-owned rows of a
 * template saved before the template guard are left out with a warning
 * instead of refused, since the boot push owns those values.
 */
export function pushableTemplateVariables(template: {
  id: string;
  ocppVersion: string;
  variables: unknown;
}): ConfigPushVariable[] {
  const stored = template.variables as ConfigPushVariable[];
  const variables = stored.filter(
    (v) => !isBootOwnedStationSetting(template.ocppVersion, v.component, v.variable),
  );
  if (variables.length < stored.length) {
    logger.warn(
      { templateId: template.id, skipped: stored.length - variables.length },
      'Site template push skipped heartbeat and meter value rows the data plan owns',
    );
  }
  return variables;
}

/** What a push passes on to each command. */
function commandOptions({ noQueue, pubsub }: ConfigPushOptions) {
  return { ...(noQueue != null ? { noQueue } : {}), ...(pubsub != null ? { pubsub } : {}) };
}

/** Writes the `pending` rows of a push, the claim each station's sender works on. */
export async function addPushStations(
  tx: Pick<Tx, 'insert'>,
  pushId: string,
  stations: { id: string; stationId: string }[],
): Promise<ConfigPushStation[]> {
  if (stations.length === 0) return [];
  const rows = await tx
    .insert(configTemplatePushStations)
    .values(
      stations.map((s) => ({
        pushId,
        stationId: s.id,
        status: 'pending' as const,
        updatedAt: DB_NOW,
      })),
    )
    .returning({
      rowId: configTemplatePushStations.id,
      id: configTemplatePushStations.stationId,
    });
  const names = new Map(stations.map((s) => [s.id, s.stationId]));
  return rows.map((r) => ({ ...r, stationId: names.get(r.id) ?? '' }));
}

/**
 * Whether the row still belongs to this sender, touched for the command that
 * follows. A row another attempt replaced or a newer switch ended is not.
 */
async function claimSend(station: ConfigPushStation, siteId: string | undefined): Promise<boolean> {
  const rows = await db
    .update(configTemplatePushStations)
    .set({ updatedAt: DB_NOW })
    .where(
      and(
        eq(configTemplatePushStations.id, station.rowId),
        eq(configTemplatePushStations.status, 'pending'),
        siteId == null
          ? undefined
          : sql`EXISTS (SELECT 1 FROM ${chargingStations} WHERE ${chargingStations.id} = ${station.id} AND ${chargingStations.siteId} = ${siteId})`,
      ),
    )
    .returning({ id: configTemplatePushStations.id });
  return rows.length > 0;
}

export interface StationOutcome {
  status: 'accepted' | 'rejected' | 'failed';
  errorInfo: string | null;
}

/** Whether the station refused a command because its boot was not accepted yet. */
export function wasNotReady(outcome: StationOutcome): boolean {
  return outcome.status === 'failed' && outcome.errorInfo?.includes(NOT_READY) === true;
}

/** The station took the value; with RebootRequired it holds after the next boot. */
export function isTaken(status: string | undefined): boolean {
  return status === 'Accepted' || status === 'RebootRequired';
}

/** Stores the outcome while the row is still this sender's (status guard). */
async function storeOutcome(
  station: ConfigPushStation,
  { status, errorInfo }: StationOutcome,
): Promise<boolean> {
  const rows = await db
    .update(configTemplatePushStations)
    .set({ status, errorInfo, updatedAt: DB_NOW })
    .where(
      and(
        eq(configTemplatePushStations.id, station.rowId),
        eq(configTemplatePushStations.status, 'pending'),
      ),
    )
    .returning({ id: configTemplatePushStations.id });
  return rows.length > 0;
}

/**
 * Whether the station decided on the command: it answered, with a CALLERROR
 * too, or its OCPP version cannot take it. A SecurityError is no decision: a
 * station answers every command with it until its boot is accepted. Otherwise
 * nobody knows whether it got the command.
 */
function isAnswered(result: CommandResult): boolean {
  if (result.callError === true) return result.error?.startsWith(NOT_READY) !== true;
  return result.error == null || result.code != null;
}

const LEFT_THE_SITE: StationOutcome = {
  status: 'failed',
  errorInfo: PUSH_STATION_MOVED,
};

/**
 * Sends the variables to one station. Stops at the first command its row no
 * longer allows; a replaced or ended row keeps what it says (`storeOutcome`).
 */
async function sendVariables(
  station: ConfigPushStation,
  variables: ConfigPushVariable[],
  ocppVersion: string,
  options: ConfigPushOptions,
): Promise<StationOutcome> {
  const { siteId } = options;
  if (ocppVersion === '1.6') {
    // OCPP 1.6: one SetVariables per variable (translated to
    // ChangeConfiguration), collect all results. A 1.6 key has no
    // variable instance, so none is sent.
    const errors: string[] = [];
    let answered = true;
    for (const v of variables) {
      if (!(await claimSend(station, siteId))) return LEFT_THE_SITE;
      const result = await sendOcppCommandAndWait(
        station.stationId,
        'SetVariables',
        {
          setVariableData: [
            {
              component: { name: v.component },
              variable: { name: v.variable },
              attributeValue: v.value,
            },
          ],
        },
        undefined,
        commandOptions(options),
      );

      if (result.error != null) {
        errors.push(`${v.variable}: ${result.error}`);
        answered &&= isAnswered(result);
      } else {
        const setResult = result.response as {
          setVariableResult?: Array<{ attributeStatus?: string }>;
          // OCPP 1.6 mapped response
          status?: string;
        } | null;
        const status = setResult?.setVariableResult?.[0]?.attributeStatus ?? setResult?.status;
        if (!isTaken(status)) {
          errors.push(`${v.variable}: ${status ?? 'Unknown'}`);
        }
      }
    }
    if (errors.length === 0) return { status: 'accepted', errorInfo: null };
    return { status: answered ? 'rejected' : 'failed', errorInfo: errors.join('; ') };
  }

  // OCPP 2.x: bulk SetVariables
  if (!(await claimSend(station, siteId))) return LEFT_THE_SITE;
  const result = await sendOcppCommandAndWait(
    station.stationId,
    'SetVariables',
    {
      setVariableData: variables.map((v) => ({
        component: { name: v.component },
        variable: setVariableTarget(v),
        attributeValue: v.value,
      })),
    },
    ocppVersion,
    commandOptions(options),
  );
  if (result.error != null) {
    return { status: isAnswered(result) ? 'rejected' : 'failed', errorInfo: result.error };
  }
  const response = result.response as { setVariableResult?: SetVariableResult[] } | null;
  const results = response?.setVariableResult ?? [];
  const rejected: SetVariableResult[] = [
    ...results.filter((r) => !isTaken(r.attributeStatus)),
    ...unansweredVariables(variables, results).map((v) => ({
      component: { name: v.component },
      variable: setVariableTarget(v),
    })),
  ];
  if (rejected.length === 0) return { status: 'accepted', errorInfo: null };
  return {
    status: 'rejected',
    errorInfo: rejected
      .map(
        (r) =>
          `${setVariableLabel(r.component?.name, r.variable?.name, r.variable?.instance)}: ${r.attributeStatus ?? 'Unknown'}`,
      )
      .join('; '),
  };
}

/** Reads the station's configuration again after it took a push (the Configurations tab). */
async function refreshStationConfiguration(
  pushId: string,
  station: ConfigPushStation,
  ocppVersion: string,
  options: ConfigPushOptions,
): Promise<void> {
  const [action, payload] =
    ocppVersion === '1.6'
      ? (['GetConfiguration', {}] as const)
      : ([
          'GetBaseReport',
          { requestId: Math.floor(Math.random() * 2147483647), reportBase: 'FullInventory' },
        ] as const);
  try {
    await sendOcppCommandAndWait(
      station.stationId,
      action,
      payload,
      ocppVersion,
      commandOptions(options),
    );
  } catch (err) {
    logger.warn(
      { err, pushId, stationId: station.stationId },
      `${action} refresh after the config push failed, keeping the push result`,
    );
  }
}

async function pushToStation(
  pushId: string,
  station: ConfigPushStation,
  variables: ConfigPushVariable[],
  ocppVersion: string,
  options: ConfigPushOptions,
): Promise<StationOutcome> {
  let outcome: StationOutcome;
  try {
    outcome = await sendVariables(station, variables, ocppVersion, options);
  } catch (err) {
    logger.warn(
      { err, pushId, stationId: station.stationId },
      'Config push to the station failed, marking the station failed',
    );
    outcome = { status: 'failed', errorInfo: 'Internal error' };
  }
  let stored = false;
  try {
    stored = await storeOutcome(station, outcome);
  } catch (err) {
    // The other stations of the push go on. The row stays pending: the sweep of
    // stuck pushes ends it, a Free Vend station gets the push at its next connection.
    logger.error(
      { err, pushId, stationId: station.stationId, status: outcome.status },
      'Storing the answer of a station to a config push failed',
    );
  }
  if (stored && outcome.status === 'accepted') {
    await refreshStationConfiguration(pushId, station, ocppVersion, options);
  }
  return outcome;
}

/** Marks a push completed once none of its stations is still to answer. */
export async function completePush(pushId: string): Promise<void> {
  await db
    .update(configTemplatePushes)
    .set({ status: 'completed', updatedAt: new Date() })
    .where(
      and(
        eq(configTemplatePushes.id, pushId),
        sql`NOT EXISTS (SELECT 1 FROM ${configTemplatePushStations} WHERE ${configTemplatePushStations.pushId} = ${pushId} AND ${configTemplatePushStations.status} = 'pending')`,
      ),
    );
}

/**
 * Sends the variables to the stations of a push, ten at a time, and stores
 * what each answered: `accepted`, `rejected` (the station refused it) or
 * `failed` (no answer). Every write holds only while the station's row is
 * still this sender's. Returns what each station answered.
 */
export async function processConfigPush(
  pushId: string,
  stations: ConfigPushStation[],
  variables: ConfigPushVariable[],
  ocppVersion: string,
  options: ConfigPushOptions = {},
): Promise<StationOutcome[]> {
  const outcomes: StationOutcome[] = [];
  try {
    for (let i = 0; i < stations.length; i += CONCURRENCY_LIMIT) {
      outcomes.push(
        ...(await Promise.all(
          stations
            .slice(i, i + CONCURRENCY_LIMIT)
            .map((station) => pushToStation(pushId, station, variables, ocppVersion, options)),
        )),
      );
    }
    await completePush(pushId);
  } catch (err) {
    logger.error({ err, pushId }, 'Config push failed, marking the push completed');
    await completePush(pushId).catch((markErr: unknown) => {
      logger.warn({ err: markErr, pushId }, 'Marking the config push completed failed');
    });
  }
  return outcomes;
}
