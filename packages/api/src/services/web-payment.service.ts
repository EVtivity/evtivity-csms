// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import crypto from 'node:crypto';
import { and, eq, gte, isNull } from 'drizzle-orm';
import {
  AppError,
  TOTP_VERSION_V1,
  decryptString,
  encryptString,
  matchTotpV1Interval,
} from '@evtivity/lib';
import {
  db,
  getWebPaymentSettings,
  chargingStations,
  evses,
  stationAuditLog,
  stationConfigurations,
  stationWebPaymentConfigs,
  writeAudit,
} from '@evtivity/database';
import { sendOcppCommandAndWait } from '@evtivity/services/ocpp-command';
import type { AuditActorInfo } from '../lib/audit-actor.js';
import { config } from '../lib/config.js';
import { resetWebPaymentHoldCodes } from './web-payment-hold.service.js';
import { portalUrl } from '../lib/portal-url.js';
import { qrCheckableStation } from '../lib/public-station.js';
import { isOcpp21 } from '@evtivity/lib/ocpp-version';
import { isLoopbackPortalUrl } from '@evtivity/lib/portal-url';
import type { QrCodeQuality } from '@evtivity/lib/web-payment-settings';

// The only writer of station_web_payment_configs. Dynamic QR codes (OCPP 2.1
// C25): the CSMS sets WebPaymentsCtrlr on the station (URL template, TOTP
// parameters, shared secret) and keeps the secret, encrypted, so it can check
// the time-based one-time password in a scanned QR code URL (C25.FR.07-09).

/** Path of the portal page a dynamic QR code opens (C25.FR.50 placeholders). */
export const QR_PATH_TEMPLATE = '/qr/{chargingstationid}/{evse}/{totp}/{version}';

const COMPONENT = 'WebPaymentsCtrlr';

interface Logger {
  warn: (obj: unknown, msg?: string) => void;
}

/** A stored device model report this recent answers a support check without asking the station. */
export const STORED_SUPPORT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type WebPaymentSupportStatus = 'supported' | 'not_supported' | 'unknown';

export type WebPaymentSupportReason =
  | 'reported'
  | 'not_available'
  | 'unknown_component'
  | 'unknown_variable'
  | 'ocpp_version'
  | 'offline'
  | 'timeout'
  | 'command_failed'
  | 'unexpected_response'
  | 'not_checked';

export interface WebPaymentSupportView {
  status: WebPaymentSupportStatus;
  reason: WebPaymentSupportReason;
  /** Where the answer came from: a live GetVariables, the stored device model, or neither. */
  source: 'station' | 'device_model' | 'none';
  /** WebPaymentsCtrlr.Enabled as the station reported it, null when not reported. */
  stationEnabled: boolean | null;
  /** When the station answered (live) or last reported the component (stored), ISO 8601. */
  checkedAt: string | null;
  /**
   * WebPaymentsCtrlr.URLParameters as reported (maxtime, maxenergy, maxcost),
   * an empty list when the station has none, null when not reported.
   */
  urlParameters: string[] | null;
  /**
   * Whether the station has WebPaymentsCtrlr.QRCodeQuality (optional variable):
   * true when reported, false when the station answered UnknownVariable, null
   * when not known.
   */
  qrCodeQualityAvailable: boolean | null;
}

export interface WebPaymentContext {
  actor: AuditActorInfo;
  log: Logger;
}

export interface WebPaymentSettings {
  /** WebPaymentsCtrlr.ValidityTime, 6 to 3600 seconds; the company default when absent. */
  validitySeconds?: number | undefined;
  /** WebPaymentsCtrlr.Length, at least 6; the company default when absent. */
  totpLength?: number | undefined;
  /**
   * WebPaymentsCtrlr.QRCodeQuality; the company default when absent, null sends
   * none. An optional variable: a station without it never fails the enable.
   */
  qrCodeQuality?: QrCodeQuality | null | undefined;
}

/** What the station did with the optional QRCodeQuality at an Enable or Rotate. */
export type QrCodeQualityStatus = 'accepted' | 'not_sent' | 'not_supported' | 'rejected';

export interface WebPaymentConfigView {
  enabled: boolean;
  validitySeconds: number | null;
  totpLength: number | null;
  totpVersion: string | null;
  urlTemplate: string | null;
  /** The URLTemplate Enable or Rotate would send now, from the resolved portal URL. */
  currentUrlTemplate: string;
  /** Whether the resolved portal URL is localhost or a loopback address phones cannot open. */
  portalUrlLoopback: boolean;
  /** WebPaymentsCtrlr.QRCodeQuality the station accepted, null when none. */
  qrCodeQuality: string | null;
  /** The company defaults Enable and Rotate use (Settings > Payment). */
  defaults: { validitySeconds: number; totpLength: number; qrCodeQuality: QrCodeQuality | null };
  /** Only on an Enable or Rotate answer: what the station did with QRCodeQuality. */
  qrCodeQualityStatus?: QrCodeQualityStatus;
}

export type QrValidationReason =
  | 'malformed_url'
  | 'missing_parameter'
  | 'unknown_station'
  | 'unsupported_version'
  | 'invalid_totp'
  | 'unknown_evse';

export type QrValidationResult =
  | { valid: true; stationId: string; evseId: number }
  | { valid: false; reason: QrValidationReason };

/** What a valid scan tells the EVSE hold (never sent to the client). */
export interface QrScan {
  stationDbId: string;
  stationOcppId: string;
  ocppProtocol: string | null;
  evseId: number;
  /** Start of the time interval of the scanned code: a newer code starts later. */
  codeStartedAt: Date;
}

function encryptionKey(): string {
  return config.SETTINGS_ENCRYPTION_KEY;
}

export async function qrUrlTemplate(): Promise<string> {
  return `${await portalUrl()}${QR_PATH_TEMPLATE}`;
}

async function loadStation(stationDbId: string) {
  const [station] = await db
    .select({
      id: chargingStations.id,
      stationId: chargingStations.stationId,
      ocppProtocol: chargingStations.ocppProtocol,
      isOnline: chargingStations.isOnline,
    })
    .from(chargingStations)
    .where(eq(chargingStations.id, stationDbId));
  if (station == null) throw new AppError('Station not found', 404, 'STATION_NOT_FOUND');
  return station;
}

function assertReachable(station: { isOnline: boolean; ocppProtocol: string | null }): void {
  if (!station.isOnline) throw new AppError('Station is offline', 409, 'STATION_OFFLINE');
  if (!isOcpp21(station.ocppProtocol)) {
    throw new AppError(
      'Dynamic QR codes need a station that uses OCPP 2.1',
      400,
      'OCPP_VERSION_MISMATCH',
    );
  }
}

const NOT_SUPPORTED_MESSAGE = 'The station does not support dynamic QR codes (WebPaymentsCtrlr)';

function notSupported(): AppError {
  return new AppError(NOT_SUPPORTED_MESSAGE, 409, 'WEB_PAYMENTS_NOT_SUPPORTED');
}

/** Variables a station may lack: their answer never fails the change. */
const OPTIONAL_VARIABLES: ReadonlySet<string> = new Set(['QRCodeQuality']);

function isAccepted(status: string | undefined): boolean {
  return status === 'Accepted' || status === 'RebootRequired';
}

interface SetVariablesOptions {
  refuseUnsupported: boolean;
  /**
   * Runs when the station took some required variables but not all, so its
   * configuration is no longer the one the CSMS stored. Returns the note the
   * error message ends with.
   */
  onPartialChange?: () => Promise<string>;
}

async function setWebPaymentVariables(
  stationOcppId: string,
  values: Array<[string, string]>,
  options: SetVariablesOptions = { refuseUnsupported: false },
): Promise<ReadonlyMap<string, string | undefined>> {
  const result = await sendOcppCommandAndWait(stationOcppId, 'SetVariables', {
    setVariableData: values.map(([variable, attributeValue]) => ({
      component: { name: COMPONENT },
      variable: { name: variable },
      attributeValue,
    })),
  });
  if (result.error != null) {
    throw new AppError(
      `SetVariables ${COMPONENT} failed: ${result.error}`,
      502,
      'OCPP_COMMAND_FAILED',
    );
  }
  const results =
    (result.response?.['setVariableResult'] as
      | { attributeStatus?: string; variable?: { name?: string } }[]
      | undefined) ?? [];
  // A station without the component (B06) cannot show dynamic QR codes at all:
  // say so, instead of reporting a refused setting.
  const required = results.filter(
    (r) => r.variable?.name == null || !OPTIONAL_VARIABLES.has(r.variable.name),
  );
  const statusOf = (variable: string): string | undefined =>
    results.find((r) => r.variable?.name === variable)?.attributeStatus;
  const requiredValues = values.filter(([variable]) => !OPTIONAL_VARIABLES.has(variable));
  const refused = requiredValues.filter(([variable]) => !isAccepted(statusOf(variable)));
  if (refused.length === 0) {
    return new Map(values.map(([variable]) => [variable, statusOf(variable)]));
  }
  // Some variables changed on the station and others did not: put it back in
  // a state the CSMS knows before reporting the refusal.
  const partlyApplied = requiredValues.some(([variable]) => isAccepted(statusOf(variable)));
  const note =
    partlyApplied && options.onPartialChange != null ? await options.onPartialChange() : '';
  // A station without the component (B06) cannot show dynamic QR codes at all:
  // say so, instead of reporting a refused setting.
  if (
    options.refuseUnsupported &&
    required.some(
      (r) => r.attributeStatus === 'UnknownComponent' || r.attributeStatus === 'UnknownVariable',
    )
  ) {
    throw new AppError(`${NOT_SUPPORTED_MESSAGE}${note}`, 409, 'WEB_PAYMENTS_NOT_SUPPORTED');
  }
  throw new AppError(
    `The station did not accept ${refused.map(([v]) => `${COMPONENT}.${v}`).join(', ')}${note}`,
    502,
    'STATION_SECURITY_CHANGE_REJECTED',
  );
}

type StoredConfig = typeof stationWebPaymentConfigs.$inferSelect;

/**
 * After a partly applied Enable or rotate: send the stored configuration back
 * (its secret included), so the QR codes the station shows still validate.
 * Without a stored configuration, or when the station does not take it back,
 * dynamic QR codes are turned off on both sides (fails closed: scans are
 * refused until the operator enables again).
 */
async function restoreAfterPartialChange(
  station: { id: string; stationId: string },
  previous: StoredConfig | null,
  ctx: WebPaymentContext,
): Promise<string> {
  try {
    if (previous != null) {
      const restored = await setWebPaymentVariables(station.stationId, [
        ['URLTemplate', previous.urlTemplate],
        ['TOTPVersion', previous.totpVersion],
        ['ValidityTime', String(previous.validitySeconds)],
        ['Length', String(previous.totpLength)],
        ['SharedSecret', decryptString(previous.sharedSecretEnc, encryptionKey())],
        ['Enabled', 'true'],
      ]).catch((err: unknown) => {
        ctx.log.warn({ err, stationId: station.stationId }, 'Restoring WebPaymentsCtrlr failed');
        return null;
      });
      if (restored != null) {
        await audit(station.id, 'Dynamic QR code change refused, earlier settings sent back', ctx);
        return '; the earlier dynamic QR code settings were sent back';
      }
    }
    await setWebPaymentVariables(station.stationId, [['Enabled', 'false']]).catch(
      (err: unknown) => {
        ctx.log.warn({ err, stationId: station.stationId }, 'Turning WebPaymentsCtrlr off failed');
      },
    );
    const removed = await db
      .delete(stationWebPaymentConfigs)
      .where(eq(stationWebPaymentConfigs.stationId, station.id))
      .returning({ stationId: stationWebPaymentConfigs.stationId });
    if (removed.length > 0 || previous == null) {
      await audit(
        station.id,
        'Dynamic QR code payments disabled after a partly applied change',
        ctx,
      );
    }
    return '; dynamic QR codes were turned off, enable them again';
  } catch (err: unknown) {
    ctx.log.warn(
      { err, stationId: station.stationId },
      'Recovering a partly applied change failed',
    );
    return '';
  }
}

function qualityStatus(sent: boolean, status: string | undefined): QrCodeQualityStatus {
  if (!sent) return 'not_sent';
  if (status === 'Accepted' || status === 'RebootRequired') return 'accepted';
  if (
    status === 'UnknownVariable' ||
    status === 'UnknownComponent' ||
    status === 'NotSupportedAttributeType'
  ) {
    return 'not_supported';
  }
  return 'rejected';
}

async function audit(stationDbId: string, notes: string, ctx: WebPaymentContext): Promise<void> {
  await writeAudit(
    { table: stationAuditLog, idColumn: 'station_id' },
    {
      entityId: stationDbId,
      entityIdSnapshot: stationDbId,
      action: 'updated',
      ...ctx.actor,
      notes,
    },
    db,
    ctx.log,
  );
}

/**
 * Whether the CSMS configured dynamic QR codes on the station. A guest start
 * there needs the scan token of a valid QR code URL (C25.FR.20).
 */
export async function stationHasDynamicQr(stationDbId: string): Promise<boolean> {
  const [row] = await db
    .select({ stationId: stationWebPaymentConfigs.stationId })
    .from(stationWebPaymentConfigs)
    .where(eq(stationWebPaymentConfigs.stationId, stationDbId));
  return row != null;
}

export async function getWebPaymentConfig(stationDbId: string): Promise<WebPaymentConfigView> {
  await loadStation(stationDbId);
  const [[row], resolvedPortalUrl, settings] = await Promise.all([
    db
      .select()
      .from(stationWebPaymentConfigs)
      .where(eq(stationWebPaymentConfigs.stationId, stationDbId)),
    portalUrl(),
    getWebPaymentSettings(),
  ]);
  const portal = {
    currentUrlTemplate: `${resolvedPortalUrl}${QR_PATH_TEMPLATE}`,
    portalUrlLoopback: isLoopbackPortalUrl(resolvedPortalUrl),
    defaults: {
      validitySeconds: settings.qrValiditySeconds,
      totpLength: settings.qrLength,
      qrCodeQuality: settings.qrCodeQuality,
    },
  };
  if (row == null) {
    return {
      enabled: false,
      validitySeconds: null,
      totpLength: null,
      totpVersion: null,
      urlTemplate: null,
      qrCodeQuality: null,
      ...portal,
    };
  }
  return {
    enabled: true,
    validitySeconds: row.validitySeconds,
    totpLength: row.totpLength,
    totpVersion: row.totpVersion,
    urlTemplate: row.urlTemplate,
    qrCodeQuality: row.qrCodeQuality,
    ...portal,
  };
}

/**
 * Configures dynamic QR codes on an online OCPP 2.1 station with a fresh shared
 * secret. The secret is stored only after the station accepts every variable,
 * so the CSMS never validates against a secret the station does not use.
 */
export async function enableWebPayments(
  stationDbId: string,
  settings: WebPaymentSettings,
  ctx: WebPaymentContext,
): Promise<WebPaymentConfigView> {
  const station = await loadStation(stationDbId);
  assertReachable(station);
  // The last device model report decides first; a station that never reported
  // the component is asked by the SetVariables below (enabling before a
  // support check is allowed).
  const stored = await storedSupport(station.id, Date.now());
  if (stored?.status === 'not_supported') throw notSupported();

  const defaults = await getWebPaymentSettings();
  const validitySeconds = settings.validitySeconds ?? defaults.qrValiditySeconds;
  const totpLength = settings.totpLength ?? defaults.qrLength;
  const quality =
    settings.qrCodeQuality === undefined ? defaults.qrCodeQuality : settings.qrCodeQuality;

  const [previous] = await db
    .select()
    .from(stationWebPaymentConfigs)
    .where(eq(stationWebPaymentConfigs.stationId, station.id));
  const sharedSecret = crypto.randomBytes(24).toString('base64url');
  const urlTemplate = await qrUrlTemplate();
  const variables: Array<[string, string]> = [
    ['URLTemplate', urlTemplate],
    ['TOTPVersion', TOTP_VERSION_V1],
    ['ValidityTime', String(validitySeconds)],
    ['Length', String(totpLength)],
    ['SharedSecret', sharedSecret],
    ['Enabled', 'true'],
  ];
  if (quality != null) variables.push(['QRCodeQuality', quality]);
  const statuses = await setWebPaymentVariables(station.stationId, variables, {
    refuseUnsupported: true,
    onPartialChange: () => restoreAfterPartialChange(station, previous ?? null, ctx),
  });
  const qrCodeQualityStatus = qualityStatus(quality != null, statuses.get('QRCodeQuality'));
  if (qrCodeQualityStatus === 'not_supported' || qrCodeQualityStatus === 'rejected') {
    ctx.log.warn(
      { stationId: station.stationId, status: statuses.get('QRCodeQuality') },
      'Station did not take WebPaymentsCtrlr.QRCodeQuality, dynamic QR codes enabled without it',
    );
  }

  const values = {
    sharedSecretEnc: encryptString(sharedSecret, encryptionKey()),
    validitySeconds,
    totpLength,
    totpVersion: TOTP_VERSION_V1,
    urlTemplate,
    // Not sent or not taken: the station keeps the quality it held before,
    // known only when an earlier change set it (else null, shown as not known).
    qrCodeQuality: qrCodeQualityStatus === 'accepted' ? quality : (previous?.qrCodeQuality ?? null),
    updatedAt: new Date(),
  };
  await db
    .insert(stationWebPaymentConfigs)
    .values({ stationId: station.id, ...values })
    .onConflictDoUpdate({ target: stationWebPaymentConfigs.stationId, set: values });
  // A new secret or ValidityTime restarts the code intervals: holds must not
  // wait for a code newer than one of the old setup.
  await resetWebPaymentHoldCodes(station.id);
  await audit(
    station.id,
    `Dynamic QR code payments enabled (ValidityTime ${String(validitySeconds)}s, Length ${String(totpLength)}, QRCodeQuality ${values.qrCodeQuality ?? 'not known'})`,
    ctx,
  );
  return { ...(await getWebPaymentConfig(station.id)), qrCodeQualityStatus };
}

/**
 * Turns dynamic QR codes off. An online station gets WebPaymentsCtrlr.Enabled =
 * false first; the stored secret is removed either way, so a QR code the
 * station still shows is no longer accepted (fails closed).
 */
export async function disableWebPayments(
  stationDbId: string,
  ctx: WebPaymentContext,
): Promise<WebPaymentConfigView> {
  const station = await loadStation(stationDbId);
  if (station.isOnline && isOcpp21(station.ocppProtocol)) {
    await setWebPaymentVariables(station.stationId, [['Enabled', 'false']]);
  }
  const removed = await db
    .delete(stationWebPaymentConfigs)
    .where(eq(stationWebPaymentConfigs.stationId, station.id))
    .returning({ stationId: stationWebPaymentConfigs.stationId });
  if (removed.length > 0) {
    await audit(station.id, 'Dynamic QR code payments disabled', ctx);
  }
  return getWebPaymentConfig(station.id);
}

// WebPaymentsCtrlr (OCPP 2.1 part 2, 2.4.2) has no Available variable of its
// own: its mandatory readable variables are URLTemplate, TOTPVersion,
// ValidityTime and Length, and C25.FR.01 reads its Enabled. A station without
// the component answers UnknownComponent (B06.FR.06), one without a variable
// UnknownVariable (B06.FR.07). Available is asked too, as on other
// controllers: a station that reports it false lacks the feature.
// URLParameters and QRCodeQuality are optional: they only tell which URL
// parameters the station fills in and whether it takes a QR code quality.
const SUPPORT_VARIABLES = [
  'TOTPVersion',
  'Enabled',
  'Available',
  'URLParameters',
  'QRCodeQuality',
] as const;

const URL_PARAMETERS = ['maxtime', 'maxenergy', 'maxcost'] as const;

/** The reported MemberList as its known members, in the spec order. */
function parseUrlParameters(value: string | null | undefined): string[] {
  const members = new Set(
    (value ?? '')
      .split(',')
      .map((m) => m.trim().toLowerCase())
      .filter((m) => m !== ''),
  );
  return URL_PARAMETERS.filter((p) => members.has(p));
}

interface ReportedVariable {
  variable: string;
  value: string | null;
  updatedAt: Date;
}

function parseBoolean(value: string | null | undefined): boolean | null {
  if (value == null) return null;
  const v = value.trim().toLowerCase();
  if (v === 'true') return true;
  if (v === 'false') return false;
  return null;
}

function supportFromStored(rows: ReportedVariable[]): WebPaymentSupportView | null {
  const [first, ...rest] = rows;
  if (first == null) return null;
  const latest = rest.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a), first);
  const stationEnabled = parseBoolean(rows.find((r) => r.variable === 'Enabled')?.value);
  const available = parseBoolean(rows.find((r) => r.variable === 'Available')?.value);
  const urlParameters = rows.find((r) => r.variable === 'URLParameters');
  // A stored report never proves absence, so a missing row is unknown.
  const quality = rows.some((r) => r.variable === 'QRCodeQuality');
  return {
    status: available === false ? 'not_supported' : 'supported',
    reason: available === false ? 'not_available' : 'reported',
    source: 'device_model',
    stationEnabled,
    checkedAt: latest.updatedAt.toISOString(),
    urlParameters: urlParameters == null ? null : parseUrlParameters(urlParameters.value),
    qrCodeQualityAvailable: quality ? true : null,
  };
}

async function storedSupport(
  stationDbId: string,
  nowMs: number,
): Promise<WebPaymentSupportView | null> {
  const rows = await db
    .select({
      variable: stationConfigurations.variable,
      value: stationConfigurations.value,
      updatedAt: stationConfigurations.updatedAt,
    })
    .from(stationConfigurations)
    .where(
      and(
        eq(stationConfigurations.stationId, stationDbId),
        eq(stationConfigurations.component, COMPONENT),
        isNull(stationConfigurations.instance),
        isNull(stationConfigurations.evseId),
        eq(stationConfigurations.attributeType, 'Actual'),
        gte(stationConfigurations.updatedAt, new Date(nowMs - STORED_SUPPORT_MAX_AGE_MS)),
      ),
    );
  return supportFromStored(rows);
}

function unchecked(
  status: WebPaymentSupportStatus,
  reason: WebPaymentSupportReason,
): WebPaymentSupportView {
  return {
    status,
    reason,
    source: 'none',
    stationEnabled: null,
    checkedAt: null,
    urlParameters: null,
    qrCodeQualityAvailable: null,
  };
}

async function liveSupport(
  stationOcppId: string,
  log: Logger,
  nowMs: number,
): Promise<WebPaymentSupportView> {
  const result = await sendOcppCommandAndWait(stationOcppId, 'GetVariables', {
    getVariableData: SUPPORT_VARIABLES.map((variable) => ({
      component: { name: COMPONENT },
      variable: { name: variable },
    })),
  });
  const checkedAt = new Date(nowMs).toISOString();
  const optional: Pick<WebPaymentSupportView, 'urlParameters' | 'qrCodeQualityAvailable'> = {
    urlParameters: null,
    qrCodeQualityAvailable: null,
  };
  const live = (
    status: WebPaymentSupportStatus,
    reason: WebPaymentSupportReason,
    stationEnabled: boolean | null = null,
  ): WebPaymentSupportView => ({
    status,
    reason,
    source: 'station',
    stationEnabled,
    checkedAt,
    ...optional,
  });

  if (result.error != null) {
    // A support check is advisory: report unknown, log, and let the operator retry.
    log.warn(
      { stationId: stationOcppId, error: result.error },
      'WebPaymentsCtrlr support check failed',
    );
    return live('unknown', result.error.startsWith('No response') ? 'timeout' : 'command_failed');
  }
  const results =
    (result.response?.['getVariableResult'] as
      | {
          attributeStatus?: string;
          attributeValue?: string;
          component?: { name?: string };
          variable?: { name?: string };
        }[]
      | undefined) ?? [];
  const byVariable = (name: string) =>
    results.find((r) => r.component?.name === COMPONENT && r.variable?.name === name);

  if (results.some((r) => r.attributeStatus === 'UnknownComponent')) {
    return live('not_supported', 'unknown_component');
  }
  // URLParameters: when absent, none of the parameters are supported.
  const urlParameters = byVariable('URLParameters');
  if (urlParameters?.attributeStatus === 'Accepted') {
    optional.urlParameters = parseUrlParameters(urlParameters.attributeValue);
  } else if (urlParameters?.attributeStatus === 'UnknownVariable') {
    optional.urlParameters = [];
  }
  const quality = byVariable('QRCodeQuality');
  if (quality?.attributeStatus === 'Accepted') optional.qrCodeQualityAvailable = true;
  else if (quality?.attributeStatus === 'UnknownVariable') optional.qrCodeQualityAvailable = false;
  const enabled = byVariable('Enabled');
  const stationEnabled =
    enabled?.attributeStatus === 'Accepted' ? parseBoolean(enabled.attributeValue) : null;
  const available = byVariable('Available');
  if (
    available?.attributeStatus === 'Accepted' &&
    parseBoolean(available.attributeValue) === false
  ) {
    return live('not_supported', 'not_available', stationEnabled);
  }
  const totpVersion = byVariable('TOTPVersion');
  if (totpVersion?.attributeStatus === 'Accepted') {
    return live('supported', 'reported', stationEnabled);
  }
  if (totpVersion?.attributeStatus === 'UnknownVariable') {
    // The component exists but lacks a variable C25 requires.
    return live('not_supported', 'unknown_variable', stationEnabled);
  }
  return live('unknown', 'unexpected_response', stationEnabled);
}

/**
 * Whether a station can show dynamic QR codes (WebPaymentsCtrlr, OCPP 2.1 C25).
 * Without `live` it answers from the stored device model (NotifyReport or an
 * earlier GetVariables, at most 24 hours old) and never contacts the station.
 * With `live` it asks an online OCPP 2.1 station with GetVariables; an offline
 * station falls back to the stored device model. A stored report can only show
 * support: only the station's UnknownComponent answer proves it is missing.
 */
export async function checkWebPaymentSupport(
  stationDbId: string,
  options: { live: boolean; log: Logger },
  nowMs: number = Date.now(),
): Promise<WebPaymentSupportView> {
  const station = await loadStation(stationDbId);
  if (!isOcpp21(station.ocppProtocol)) return unchecked('not_supported', 'ocpp_version');
  if (options.live && station.isOnline) {
    return liveSupport(station.stationId, options.log, nowMs);
  }
  const stored = await storedSupport(station.id, nowMs);
  if (stored != null) return stored;
  return station.isOnline ? unchecked('unknown', 'not_checked') : unchecked('unknown', 'offline');
}

/**
 * Decodes a scanned QR code URL against the URL template and checks its
 * time-based one-time password (C25.FR.07-09). Only a valid URL lets the EV
 * driver continue to the payment page (C25.FR.08, C25.FR.20).
 */
export async function validateQrCodeUrl(
  url: string,
  nowMs: number = Date.now(),
): Promise<QrValidationResult> {
  return (await checkQrCodeUrl(url, nowMs)).result;
}

/**
 * `validateQrCodeUrl` with the scan a valid URL describes, for the EVSE hold.
 * The scan stays on the server: only `result` goes to the client.
 */
export async function checkQrCodeUrl(
  url: string,
  nowMs: number = Date.now(),
): Promise<{ result: QrValidationResult; scan: QrScan | null }> {
  const invalid = (reason: QrValidationReason) => ({
    result: { valid: false as const, reason },
    scan: null,
  });
  const parsedUrl = URL.parse(url);
  if (parsedUrl == null) return invalid('malformed_url');
  const pathname = parsedUrl.pathname;

  // The template ends in qr/{chargingstationid}/{evse}/{totp}/{version}; an
  // omitted parameter leaves an empty or missing path segment.
  const parts = pathname.replace(/\/+$/, '').split('/');
  const segments = parts.slice(-5);
  if (segments.length < 5 || segments[0] !== 'qr') {
    return invalid('missing_parameter');
  }
  let decoded: string[];
  try {
    decoded = segments.slice(1).map((s) => decodeURIComponent(s));
  } catch (err) {
    if (err instanceof URIError) return invalid('malformed_url');
    throw err;
  }
  const [chargingStationId = '', evse = '', totp = '', version = ''] = decoded;
  if (chargingStationId === '' || evse === '' || totp === '' || version === '') {
    return invalid('missing_parameter');
  }
  const evseId = /^[1-9]\d{0,4}$/.test(evse) ? Number(evse) : null;
  if (evseId == null) return invalid('missing_parameter');

  const [row] = await db
    .select({
      stationDbId: chargingStations.id,
      ocppProtocol: chargingStations.ocppProtocol,
      sharedSecretEnc: stationWebPaymentConfigs.sharedSecretEnc,
      validitySeconds: stationWebPaymentConfigs.validitySeconds,
      totpLength: stationWebPaymentConfigs.totpLength,
      totpVersion: stationWebPaymentConfigs.totpVersion,
    })
    .from(stationWebPaymentConfigs)
    .innerJoin(chargingStations, eq(chargingStations.id, stationWebPaymentConfigs.stationId))
    // A station the portal does not serve (pending or blocked) answers like an
    // unknown one, so the check never tells which of them have dynamic QR. A
    // station taken out of the portal listings is checked. Accepted
    // conformance stations are checked too (TC_C_131_CSMS).
    .where(and(eq(chargingStations.stationId, chargingStationId), qrCheckableStation()));
  if (row == null) return invalid('unknown_station');
  if (version !== row.totpVersion) return invalid('unsupported_version');

  const sharedSecret = decryptString(row.sharedSecretEnc, encryptionKey());
  const params = {
    sharedSecret,
    validitySeconds: row.validitySeconds,
    length: row.totpLength,
  };
  const interval = matchTotpV1Interval(totp, params, nowMs);
  if (interval == null) return invalid('invalid_totp');

  const [evseRow] = await db
    .select({ id: evses.id })
    .from(evses)
    .where(and(eq(evses.stationId, row.stationDbId), eq(evses.evseId, evseId)));
  if (evseRow == null) return invalid('unknown_evse');

  return {
    result: { valid: true, stationId: chargingStationId, evseId },
    scan: {
      stationDbId: row.stationDbId,
      stationOcppId: chargingStationId,
      ocppProtocol: row.ocppProtocol,
      evseId,
      codeStartedAt: new Date(Number(interval) * row.validitySeconds * 1000),
    },
  };
}
