// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { parsePushReason } from '../push-reasons.js';

describe('parsePushReason', () => {
  it.each([
    ['Push interrupted', 'push_interrupted'],
    ['Interrupted', 'push_interrupted'],
    ['Internal error', 'internal_error'],
    ['No status in response', 'no_status_in_answer'],
    ['LocalGeneration profiles cannot be cleared by the CSMS', 'purpose_not_clearable'],
    ['Replaced by a newer switch', 'replaced_by_newer_switch'],
    ['The station moved to another site before the push reached it', 'station_moved_site'],
  ])('reads the words %j of an earlier version', (words, reason) => {
    expect(parsePushReason(words)).toBe(reason);
  });

  it.each(['push_interrupted', 'no_matching_profile', 'load_managed_clear', 'charging_plan'])(
    'reads the code %s',
    (code) => {
      expect(parsePushReason(code)).toBe(code);
    },
  );

  it.each([
    'Rejected',
    'in_use',
    'Internal error; disk full',
    'InvalidSchedule: limit too high',
    'CALLERROR InternalError: Internal error',
    'constructor',
  ])('leaves the answer %j of a station alone', (answer) => {
    expect(parsePushReason(answer)).toBeNull();
  });
});
