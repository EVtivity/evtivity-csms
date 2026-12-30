// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { createInstance } from 'i18next';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import { isStateCode, stationErrorText } from '../station-error-text';

const i18n = createInstance({
  lng: 'en',
  resources: { en: { translation: en }, de: { translation: de } },
  interpolation: { escapeValue: false },
});
await i18n.init();
const { t } = i18n;

describe('stationErrorText', () => {
  it.each([
    ['No response within 35s', 'The station did not answer in time.'],
    ['No response from station', 'The station did not answer in time.'],
    ['Station offline, command not queued', 'Station is offline'],
    ['Interval: Rejected', 'Interval: Rejected'],
    [
      'A: No response within 35s; B: RebootRequired',
      `A: The station did not answer in time.; B: ${en.states.reboot_required}`,
    ],
    ['push_interrupted', en.commands.pushReasons.push_interrupted],
    // Stored by earlier versions.
    ['Push interrupted', en.commands.pushReasons.push_interrupted],
    ['Interrupted', en.commands.pushReasons.push_interrupted],
    ['Internal error', en.commands.pushReasons.internal_error],
    ['Internal error; disk full', `${en.commands.pushReasons.internal_error}; disk full`],
    ['no_matching_profile', en.commands.pushReasons.no_matching_profile],
    ['load_managed', en.commands.pushReasons.load_managed],
    ['profile_id_reserved', en.errors.CHARGING_PROFILE_ID_RESERVED],
    // One sentence with a semicolon, stored by earlier versions.
    [
      'The clear could remove the load management limit of the station; on a station load management manages, only load management clears it',
      en.commands.pushReasons.load_managed_clear,
    ],
    // The words of a station stay as they are, never in title case.
    ['NotSupported: this key is read only', 'NotSupported: this key is read only'],
  ])('shows %j for people', (stored, text) => {
    expect(stationErrorText(t, stored)).toBe(text);
  });

  it.each([
    ['InternalError: disk full', `${en.commands.result.failed} Reason the station gave: disk full`],
    ['InternalError: ', en.commands.result.failed],
    ['VendorCode: a; b', `${en.commands.result.failed} Reason the station gave: a; b`],
    ['NotImplemented: ', en.commands.result.notSupported],
    ['SecurityError: ', en.commands.result.securityReason],
    ['OccurenceConstraintViolation: ', en.commands.result.unreadable],
  ])('says what the OCPP error %j means', (error, text) => {
    expect(stationErrorText(t, `CALLERROR ${error}`)).toBe(text);
  });

  it('says which limit a station lost when a push failed after the clear', () => {
    expect(stationErrorText(t, 'Rejected; limit_removed ChargingStationMaxProfile 0 0')).toBe(
      'Rejected; The station removed its earlier limit first (Station Max, stack level 0, whole station) and did not take the new one. It has no limit from this template now. Push the template again or set another limit.',
    );
    expect(
      stationErrorText(t, 'No response within 35s; limit_maybe_removed TxDefaultProfile 2 1'),
    ).toBe(
      `${en.commands.result.noAnswer}; The station may have removed its earlier limit (Transaction Default, stack level 2, EVSE 1) without taking the new one. Check the charging profiles of the station.`,
    );
  });

  it('keeps the variable an OCPP error is about', () => {
    expect(stationErrorText(t, 'A: Rejected; B: CALLERROR NotSupported: no')).toBe(
      `A: Rejected; B: ${en.commands.result.notSupported} Reason the station gave: no`,
    );
  });

  it('speaks the language of the user', () => {
    expect(stationErrorText(i18n.getFixedT('de'), 'No response within 35s')).toBe(
      de.commands.result.noAnswer,
    );
    expect(stationErrorText(i18n.getFixedT('de'), 'CALLERROR InternalError: voll')).toBe(
      `${de.commands.result.failed} Grund laut Station: voll`,
    );
  });

  it('tells a state from an error text', () => {
    expect(isStateCode('RebootRequired')).toBe(true);
    expect(isStateCode('no_matching_profile')).toBe(true);
    expect(isStateCode('No response within 35s')).toBe(false);
  });
});
