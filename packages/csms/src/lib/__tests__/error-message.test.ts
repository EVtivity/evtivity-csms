// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll } from 'vitest';
import i18next, { type TFunction } from 'i18next';
import en from '../../i18n/locales/en.json';
import { tooManyRowsMessage } from '@evtivity/lib/csv-parse';
import { ocpp201ChargingProfileRefusal } from '@evtivity/lib/ocpp201-charging-profile';
import { ApiError } from '../api';
import { getErrorMessage, rateLimitedMessage } from '../error-message';

let t: TFunction;

beforeAll(async () => {
  const instance = i18next.createInstance();
  await instance.init({
    lng: 'en',
    resources: {
      en: {
        translation: {
          errors: {
            RATE_LIMITED: 'Too many requests. Wait a moment and try again.',
            COMMAND_ERROR: 'Command failed',
            unknown: 'An unexpected error occurred',
            networkError: 'The server could not be reached.',
            STATION_NOT_FOUND: 'Station not found',
            RESERVATION_CONFLICT: 'The station is reserved in this time',
            RESERVATION_CONFLICT_connector: 'Port {{connector}} is reserved in this time',
            INSUFFICIENT_PERMISSIONS: 'Insufficient permissions',
            INSUFFICIENT_PERMISSIONS_sims: 'This needs the SIMs write permission',
            PERMISSIONS_EXCEED_OWN: 'More than you may do',
            PERMISSIONS_EXCEED_OWN_role: 'The role {{role}} may do more than you',
            RESERVATION_REJECTED: 'Not taken. Its answer: {{stationAnswer}}',
            INVALID_PERMISSIONS: 'These do not exist: {{permissions}}',
            OVERSUBSCRIPTION_EXCEEDED:
              'Total connected capacity ({{connectedKw}} kW) exceeds panel effective capacity ({{allowedKw}} kW)',
          },
          validation: {
            tooManyRows: 'The file has more than {{max}} rows.',
            fileNoColumn: 'The file has no column {{column}}.',
          },
          stations: { uploadFailed: 'Image upload failed' },
          commands: {
            result: { notSupported: 'Geht hier nicht.', reason: 'Grund: {{reason}}' },
          },
          states: { version_mismatch: 'Version passt nicht' },
        },
      },
    },
  });
  t = instance.t;
});

describe('getErrorMessage', () => {
  it('names the connector of a refusal that is about one connector', () => {
    const conflict = (details?: Record<string, unknown>) =>
      getErrorMessage(
        new ApiError(409, { code: 'RESERVATION_CONFLICT', ...(details != null && { details }) }),
        t,
      );
    expect(conflict({ connector: 2 })).toBe('Port 2 is reserved in this time');
    expect(conflict()).toBe('The station is reserved in this time');
  });

  it('names the right to SIMs when that is the missing one', () => {
    const refused = (details?: Record<string, unknown>) =>
      getErrorMessage(
        new ApiError(403, {
          code: 'INSUFFICIENT_PERMISSIONS',
          ...(details != null && { details }),
        }),
        t,
      );
    expect(refused({ permission: 'sims:write' })).toBe('This needs the SIMs write permission');
    expect(refused({ permission: 'other:write' })).toBe('Insufficient permissions');
    expect(refused()).toBe('Insufficient permissions');
  });

  it('names the role that has more permissions than the person', () => {
    const refused = (details?: Record<string, unknown>) =>
      getErrorMessage(
        new ApiError(403, {
          code: 'PERMISSIONS_EXCEED_OWN',
          ...(details != null && { details }),
        }),
        t,
      );
    expect(refused({ role: 'Admin' })).toBe('The role Admin may do more than you');
    expect(refused()).toBe('More than you may do');
  });

  it('fills the translated message with the values of the reply details', () => {
    const err = new ApiError(400, {
      error: 'Total connected capacity (45.0 kW) exceeds panel effective capacity (19.2 kW)',
      code: 'OVERSUBSCRIPTION_EXCEEDED',
      details: { connectedKw: 45, allowedKw: 19.2, count: 3, nested: { a: 1 } },
    });
    expect(getErrorMessage(err, t)).toBe(
      'Total connected capacity (45 kW) exceeds panel effective capacity (19.2 kW)',
    );
  });

  it('names what the station answered in the language of the page', () => {
    const refused = (stationAnswer: string) =>
      getErrorMessage(
        new ApiError(502, { code: 'RESERVATION_REJECTED', details: { stationAnswer } }),
        t,
      );
    expect(refused('VersionMismatch')).toBe('Not taken. Its answer: Version passt nicht');
    expect(refused('CALLERROR NotImplemented: no')).toBe(
      'Not taken. Its answer: Geht hier nicht. Grund: no',
    );
    const failed = (error: string) =>
      getErrorMessage(new ApiError(502, { code: 'COMMAND_ERROR', error }), t);
    expect(failed('CALLERROR NotImplemented: no')).toBe('Geht hier nicht. Grund: no');
    expect(failed('Socket closed')).toBe('Command failed');
  });

  it('names the texts of a list', () => {
    const err = new ApiError(400, {
      code: 'INVALID_PERMISSIONS',
      details: { permissions: ['a:b', 'c:d'] },
    });
    expect(getErrorMessage(err, t)).toBe('These do not exist: a:b, c:d');
  });

  it('returns the translation for a known error code', () => {
    const err = new ApiError(404, { error: 'English text', code: 'STATION_NOT_FOUND' });
    expect(getErrorMessage(err, t)).toBe('Station not found');
  });

  it('falls back to body.error when the code has no translation', () => {
    const err = new ApiError(400, { error: 'Server said no', code: 'NOT_A_REAL_CODE' });
    expect(getErrorMessage(err, t)).toBe('Server said no');
  });

  it('falls back to body.error when there is no code', () => {
    expect(getErrorMessage(new ApiError(400, { error: 'Server said no' }), t)).toBe(
      'Server said no',
    );
  });

  it('returns errors.unknown instead of "API error N" when the body is null', () => {
    expect(getErrorMessage(new ApiError(400, null), t)).toBe('An unexpected error occurred');
  });

  it('returns errors.unknown instead of "API error N" when the body is not an object', () => {
    expect(getErrorMessage(new ApiError(500, 'Internal'), t)).toBe('An unexpected error occurred');
  });

  it('says the server could not be reached for a gateway answer without a body', () => {
    for (const status of [502, 503, 504]) {
      expect(getErrorMessage(new ApiError(status, 'Bad Gateway'), t)).toBe(
        'The server could not be reached.',
      );
    }
    // A gateway answer the API itself wrote keeps its own text.
    expect(getErrorMessage(new ApiError(502, { error: 'Station rejected' }), t)).toBe(
      'Station rejected',
    );
  });

  it('says the server could not be reached when the request never left the page', () => {
    expect(getErrorMessage(new TypeError('Failed to fetch'), t)).toBe(
      'The server could not be reached.',
    );
  });

  it('returns errors.unknown when the body has neither code nor error', () => {
    expect(getErrorMessage(new ApiError(500, {}), t)).toBe('An unexpected error occurred');
  });

  it('keeps the message of a plain Error thrown by the caller', () => {
    expect(getErrorMessage(new Error('Reboot rejected: Rejected'), t)).toBe(
      'Reboot rejected: Rejected',
    );
  });

  it('returns the fallback key for an ApiError with no usable body', () => {
    expect(getErrorMessage(new ApiError(500, null), t, 'stations.uploadFailed')).toBe(
      'Image upload failed',
    );
  });

  it('returns the fallback key for a network failure instead of "Failed to fetch"', () => {
    expect(getErrorMessage(new TypeError('Failed to fetch'), t, 'stations.uploadFailed')).toBe(
      'Image upload failed',
    );
  });

  it('returns the fallback key for non-Error values', () => {
    expect(getErrorMessage('boom', t, 'stations.uploadFailed')).toBe('Image upload failed');
  });

  it('returns errors.unknown for non-Error values', () => {
    expect(getErrorMessage('boom', t)).toBe('An unexpected error occurred');
  });
});

describe('a refused field inside a record', () => {
  it('is named as the form names it, not after its record', async () => {
    const i18n = i18next.createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const refused = (path: string): string =>
      getErrorMessage(
        new ApiError(400, {
          error: 'Validation error',
          code: 'VALIDATION_ERROR',
          details: { [path]: 'wrong' },
        }),
        i18n.t,
      );
    expect(refused('idtech/apiSecret')).toBe('Check these fields: API Secret: wrong');
    expect(refused('idtech/webhookSecret')).toBe('Check these fields: Webhook Secret: wrong');
    expect(refused('texts/de')).toBe('Check these fields: Texts (Deutsch): wrong');
    expect(refused('texts/xx')).toBe('Check these fields: Texts: wrong');
    expect(refused('idtech/other')).toMatch(/^Check these fields: Idtech: /);
  });
});

describe('an import file with too many rows', () => {
  it('is named as such, not as a field of the request', () => {
    const err = new ApiError(400, {
      error: 'body/rows must NOT have more than 10000 items',
      code: 'VALIDATION_ERROR',
      details: { rows: 'must NOT have more than 10000 items' },
    });
    expect(getErrorMessage(err, t)).toBe('The file has more than 10,000 rows.');
  });

  it('says what is wrong with the text of a file without naming a field csv', () => {
    const refused = (error: string) =>
      getErrorMessage(
        new ApiError(400, { error, code: 'VALIDATION_ERROR', details: { field: 'csv' } }),
        t,
      );
    expect(refused(tooManyRowsMessage(2000))).toBe('The file has more than 2,000 rows.');
    expect(refused('The CSV file has no idToken column')).toBe('The file has no column idToken.');
    expect(refused('The CSV file has no energy_kwh or soc_percent column')).toBe(
      'The file has no column energy_kwh / soc_percent.',
    );
    expect(refused('The CSV file is empty')).toBe('The CSV file is empty');
  });
});

describe('rateLimitedMessage', () => {
  it('returns the RATE_LIMITED translation for a 429', () => {
    const err = new ApiError(429, {
      error: 'Rate limit exceeded, retry in 11 seconds',
      code: 'RATE_LIMITED',
    });
    expect(rateLimitedMessage(err, t)).toBe('Too many requests. Wait a moment and try again.');
  });

  it('returns the translation for a 429 without a body', () => {
    expect(rateLimitedMessage(new ApiError(429, null), t)).toBe(
      'Too many requests. Wait a moment and try again.',
    );
  });

  it('returns null for other errors', () => {
    expect(rateLimitedMessage(new ApiError(401, { code: 'INVALID_CREDENTIALS' }), t)).toBeNull();
    expect(rateLimitedMessage(new Error('boom'), t)).toBeNull();
    expect(rateLimitedMessage(undefined, t)).toBeNull();
  });
});

describe('getErrorMessage number details', () => {
  const de =
    'Die angeschlossene Gesamtleistung ({{connectedKw}} kW) übersteigt die effektive Kapazität des Verteilers ({{allowedKw}} kW)';
  const en =
    'Total connected capacity ({{connectedKw}} kW) exceeds panel effective capacity ({{allowedKw}} kW)';
  const reply = () =>
    new ApiError(400, {
      error: 'Total connected capacity (4590.0 kW) exceeds panel effective capacity (19.2 kW)',
      code: 'OVERSUBSCRIPTION_EXCEEDED',
      details: { connectedKw: 4590, allowedKw: 19.2 },
    });

  beforeAll(async () => {
    await i18next.init({
      lng: 'en',
      resources: {
        en: { translation: { errors: { OVERSUBSCRIPTION_EXCEEDED: en } } },
        de: { translation: { errors: { OVERSUBSCRIPTION_EXCEEDED: de } } },
      },
    });
  });

  it('formats numbers in German', async () => {
    await i18next.changeLanguage('de');
    expect(getErrorMessage(reply(), i18next.t)).toBe(
      'Die angeschlossene Gesamtleistung (4.590 kW) übersteigt die effektive Kapazität des Verteilers (19,2 kW)',
    );
  });

  it('formats numbers in English', async () => {
    await i18next.changeLanguage('en');
    expect(getErrorMessage(reply(), i18next.t)).toBe(
      'Total connected capacity (4,590 kW) exceeds panel effective capacity (19.2 kW)',
    );
  });
});

// The rules of the product write the reasons, so a new sentence without a text fails here.
describe('a part of OCPP that an OCPP 2.0.1 station does not have', () => {
  let real: TFunction;
  beforeAll(async () => {
    const instance = i18next.createInstance();
    await instance.init({ lng: 'en', resources: { en: { translation: en } } });
    real = instance.t;
  });
  const text = (error: string) =>
    getErrorMessage(new ApiError(400, { code: 'OCPP_VERSION_MISMATCH', error }), real);
  const pushed = (period: Record<string, unknown>, profile: Record<string, unknown> = {}) =>
    text(
      `The template cannot be sent to an OCPP 2.0.1 station: ${String(
        ocpp201ChargingProfileRefusal({
          chargingProfilePurpose: 'TxDefaultProfile',
          chargingProfileKind: 'Absolute',
          chargingSchedule: [{ chargingSchedulePeriod: [{ limit: 10, ...period }] }],
          ...profile,
        }),
      )}`,
    );
  const uses = 'This station uses OCPP 2.0.1, which';

  it('names the purpose as the page does', () => {
    expect(pushed({}, { chargingProfilePurpose: 'PriorityCharging' })).toBe(
      `${uses} does not have the profile purpose Priority Charging.`,
    );
    expect(pushed({}, { chargingProfilePurpose: 'LocalGeneration' })).toBe(
      `${uses} does not have the profile purpose Local Generation.`,
    );
  });

  it('names the kind, a field and a limit below 0', () => {
    expect(pushed({}, { chargingProfileKind: 'Dynamic' })).toBe(
      `${uses} does not have the schedule kind Dynamic.`,
    );
    expect(pushed({ setpoint: 5 })).toBe(`${uses} does not have setpoint.`);
    expect(pushed({}, { dynUpdateInterval: 5 })).toBe(`${uses} does not have dynUpdateInterval.`);
    expect(pushed({ limit: -5 })).toBe(
      `${uses} cannot discharge a car. A limit below 0 is not possible.`,
    );
  });

  it('names what a command holds, or the command', () => {
    const command = (action: string, reason: string) =>
      text(`${action} cannot be sent to an OCPP 2.0.1 station: ${reason}`);
    expect(command('ClearTariffs', 'the action is not defined in OCPP 2.0.1')).toBe(
      `${uses} does not have ClearTariffs.`,
    );
    expect(
      command(
        'SetNetworkProfile',
        'connectionData.identity is not defined in OCPP 2.0.1 (the station id is the user)',
      ),
    ).toBe(`${uses} does not have identity.`);
    expect(text('Monitor type TargetDelta is not available in OCPP 2.0.1')).toBe(
      `${uses} does not have type TargetDelta.`,
    );
  });

  it('keeps the general text for a command of another version', () => {
    expect(text('Station uses OCPP 1.6')).toBe(en.errors.OCPP_VERSION_MISMATCH);
  });
});
