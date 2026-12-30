// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { callErrorText } from '@/lib/station-error-text';

/** The reply of `POST /v1/ocpp/commands/...`: the API's own status, and what the station answered. */
export interface CommandResponse {
  /** `accepted` only means that the station answered; its own status is in `response`. */
  status: string;
  stationId?: string;
  action?: string;
  response?: Record<string, unknown>;
  error?: string;
  /** Why EVtivity refused the RFID card of a remote start (`tokens.reasons`). */
  refusedReason?: string;
  /** A remote start the station accepted: it may authorize the ID later. */
  start?: { idToken: string; requestedAt: string };
}

/** A status label or a sentence about one answer, in the alert color it shows in. */
export interface CommandResultLine {
  tone: 'success' | 'warning' | 'destructive' | 'info';
  text: string;
}

// The station did what was asked, or will do it.
const DONE: Record<string, { tone: CommandResultLine['tone']; key: string }> = {
  Accepted: { tone: 'success', key: 'accepted' },
  AcceptedCanceled: { tone: 'success', key: 'acceptedCanceled' },
  Unlocked: { tone: 'success', key: 'unlocked' },
  Unpublished: { tone: 'success', key: 'accepted' },
  Scheduled: { tone: 'warning', key: 'scheduled' },
  RebootRequired: { tone: 'warning', key: 'rebootRequired' },
};

// The station answered, but there was nothing to do or to report.
const NOTHING_FOUND = new Set([
  'EmptyResultSet',
  'NoProfile',
  'NoProfiles',
  'NoTariff',
  'NoFirmware',
  'NotFound',
  'Unknown',
]);

const REFUSED: Record<string, string> = {
  Rejected: 'rejected',
  Failed: 'failed',
  UnlockFailed: 'unlockFailed',
  OngoingAuthorizedTransaction: 'ongoingTransaction',
  UnknownConnector: 'unknownConnector',
  NotSupported: 'notSupported',
  NotImplemented: 'notSupported',
  Occupied: 'connectorInUse',
  Faulted: 'connectorFaulted',
  Unavailable: 'connectorUnavailable',
};

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value != null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function translate(
  t: TFunction,
  key: string,
  params: Record<string, unknown> & { count?: number } = {},
): string {
  // The same `replace` form as getErrorMessage: the key is built at run time.
  // `count` also outside `replace`: there it picks the singular or the plural.
  return t(`commands.result.${key}` as 'commands.result.value', {
    replace: params,
    ...(params.count != null && { count: params.count }),
  });
}

function statusLine(t: TFunction, status: string): CommandResultLine {
  const done = DONE[status];
  if (done != null) return { tone: done.tone, text: translate(t, done.key) };
  if (NOTHING_FOUND.has(status)) return { tone: 'info', text: translate(t, 'nothingFound') };
  const refused = REFUSED[status];
  return {
    tone: 'destructive',
    text:
      refused != null
        ? translate(t, refused)
        : translate(t, 'otherAnswer', { status: status.replace(/([a-z])([A-Z])/g, '$1 $2') }),
  };
}

/** Why EVtivity refused the RFID card of a start, in words; null for a reason without any. */
export function startRefusedLine(t: TFunction, reason: string): CommandResultLine | null {
  // `concurrent_session <session id>`: the first word names the reason.
  const key = `tokens.reasons.${reason.split(' ')[0] ?? ''}` as 'tokens.reasons.usage_limit';
  const words: string = t(key, { defaultValue: '' });
  if (words === '' || words === key) return null;
  return { tone: 'destructive', text: translate(t, 'startRefused', { reason: words }) };
}

/** The reason a station gives beside its status (OCPP `statusInfo`). */
function reasonLine(t: TFunction, response: Record<string, unknown>): CommandResultLine | null {
  const info = record(response['statusInfo']);
  const reason = text(info?.['additionalInfo']) || text(info?.['reasonCode']);
  if (reason === '') return null;
  return { tone: 'info', text: translate(t, 'reason', { reason }) };
}

function variableLine(t: TFunction, item: unknown, read: boolean): CommandResultLine {
  const result = record(item) ?? {};
  const component = text(record(result['component'])?.['name']);
  const variable = text(record(result['variable'])?.['name']);
  const name = [component, variable].filter((part) => part !== '').join('.');
  switch (text(result['attributeStatus'])) {
    case 'Accepted':
      return read
        ? {
            tone: 'success',
            text: translate(t, 'value', { name, value: text(result['attributeValue']) }),
          }
        : { tone: 'success', text: translate(t, 'valueSaved', { name }) };
    case 'RebootRequired':
      return { tone: 'warning', text: translate(t, 'valueSavedReboot', { name }) };
    case 'UnknownComponent':
    case 'UnknownVariable':
      return { tone: 'destructive', text: translate(t, 'valueUnknown', { name }) };
    default:
      return { tone: 'destructive', text: translate(t, 'valueRefused', { name }) };
  }
}

/** The OCPP 1.6 GetConfiguration answer: one value by name, more as a count. */
function configurationLines(
  t: TFunction,
  response: Record<string, unknown>,
): CommandResultLine[] | null {
  const keys = response['configurationKey'];
  const unknown = response['unknownKey'];
  if (!Array.isArray(keys) && !Array.isArray(unknown)) return null;
  const lines: CommandResultLine[] = [];
  const known = Array.isArray(keys) ? keys : [];
  const only = known.length === 1 ? record(known[0]) : null;
  if (only != null) {
    lines.push({
      tone: 'success',
      text: translate(t, 'value', { name: text(only['key']), value: text(only['value']) }),
    });
  } else if (known.length > 0) {
    lines.push({ tone: 'success', text: translate(t, 'valueCount', { count: known.length }) });
  }
  for (const name of Array.isArray(unknown) ? unknown : []) {
    lines.push({
      tone: 'destructive',
      text: translate(t, 'valueUnknown', { name: text(name) }),
    });
  }
  return lines.length > 0 ? lines : null;
}

/** More answers than this (many variables at once) show as a count. */
const MAX_VARIABLE_LINES = 5;

/**
 * What the station answered, in plain sentences: the first line is the result,
 * a second one the station's reason. Accepted shows only when the station
 * itself accepted, never because a reply came back.
 */
export function commandResultLines(result: CommandResponse, t: TFunction): CommandResultLine[] {
  if (result.status === 'queued') return [{ tone: 'warning', text: translate(t, 'queued') }];
  if (result.status === 'timeout') {
    return [{ tone: 'destructive', text: translate(t, 'noAnswer') }];
  }
  if (result.status === 'error') {
    const refused = callErrorText(t, result.error ?? '');
    if (refused == null) {
      return [{ tone: 'destructive', text: result.error ?? translate(t, 'failed') }];
    }
    return [
      { tone: 'destructive', text: refused.text },
      ...(refused.reason != null ? [{ tone: 'info' as const, text: refused.reason }] : []),
    ];
  }
  const response = result.response ?? {};
  for (const [field, read] of [
    ['getVariableResult', true],
    ['setVariableResult', false],
  ] as const) {
    const items = response[field];
    if (!Array.isArray(items) || items.length === 0) continue;
    if (items.length <= MAX_VARIABLE_LINES) {
      return items.map((item: unknown) => variableLine(t, item, read));
    }
    const accepted = items.filter((item: unknown) =>
      ['Accepted', 'RebootRequired'].includes(text(record(item)?.['attributeStatus'])),
    ).length;
    return [
      {
        tone: accepted === items.length ? 'success' : 'warning',
        text: translate(t, 'variableCount', { accepted, count: items.length }),
      },
    ];
  }
  // One answer per monitor (SetVariableMonitoring, ClearVariableMonitoring).
  const monitors = response['setMonitoringResult'] ?? response['clearMonitoringResult'];
  if (Array.isArray(monitors) && monitors.length > 0) {
    const answers = monitors.map((item: unknown) => text(record(item)?.['status']));
    const different = [...new Set(answers)];
    if (different.length === 1) return different.map((answer) => statusLine(t, answer));
    // Mixed answers: how many it took, then each reason. "Accepted" alone would read as all.
    const accepted = answers.filter((answer) => answer === 'Accepted').length;
    return [
      {
        tone: 'warning',
        text: translate(t, 'entryCount', { accepted, count: monitors.length }),
      },
      ...different.filter((answer) => answer !== 'Accepted').map((answer) => statusLine(t, answer)),
    ];
  }
  const configuration = configurationLines(t, response);
  if (configuration != null) return configuration;
  const refusal = result.refusedReason == null ? null : startRefusedLine(t, result.refusedReason);
  // A reason without words of its own keeps the code of the station.
  if (refusal != null) return [refusal];
  if (result.start != null) return [{ tone: 'success', text: translate(t, 'startAccepted') }];
  // The answer to GetLocalListVersion has no status, only the version (OCPP 1.6 and 2.x name it
  // differently). 0 is a station without a list, -1 a 1.6 station that keeps none.
  const listVersion = response['listVersion'] ?? response['versionNumber'];
  if (result.action === 'GetLocalListVersion' && typeof listVersion === 'number') {
    return [
      listVersion > 0
        ? { tone: 'success', text: translate(t, 'listVersion', { version: listVersion }) }
        : { tone: 'info', text: translate(t, 'listEmpty') },
    ];
  }
  const status = text(response['status']) || text(response['genericStatus']);
  if (status === '') return [{ tone: 'success', text: translate(t, 'confirmed') }];
  const reason = reasonLine(t, response);
  // OCPP 1.6 has one answer for a connector without a lock and for one it does not have.
  if (result.action === 'UnlockConnector' && status === 'NotSupported') {
    return [{ tone: 'destructive', text: translate(t, 'cannotUnlock') }];
  }
  // OCPP 1.6 ChangeConfiguration: NotSupported is a key the station does not know.
  if (result.action === 'ChangeConfiguration' && status === 'NotSupported') {
    return [{ tone: 'destructive', text: translate(t, 'unknownKey') }];
  }
  return [statusLine(t, status), ...(reason != null ? [reason] : [])];
}

/** The JSON behind Details: what the station answered, else the API's error. */
export function commandResultJson(result: CommandResponse): string {
  if (result.response == null) return JSON.stringify(result, null, 2);
  return JSON.stringify(result.response, null, 2);
}
