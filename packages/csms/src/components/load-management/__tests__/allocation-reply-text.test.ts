// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { allocationReplyText } from '../allocation-chart-data';

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts == null ? key : `${key} ${JSON.stringify(opts)}`) as unknown as TFunction;

describe('allocationReplyText', () => {
  it('names the stations a raise not sent waits for', () => {
    expect(
      allocationReplyText(t, { reply: 'not_sent', awaitingReadingFrom: ['CS-1', 'CS-2'] }),
    ).toBe('loadManagement.replyStates.not_sent_awaiting_reading {"stations":"CS-1, CS-2"}');
  });

  it('shows the wait for a reading beside Accepted', () => {
    expect(allocationReplyText(t, { reply: 'accepted', awaitingReading: true })).toBe(
      'loadManagement.replyStates.accepted_awaiting_reading',
    );
  });

  it('keeps the plain reply otherwise', () => {
    expect(allocationReplyText(t, { reply: 'not_sent' })).toBe(
      'loadManagement.replyStates.not_sent',
    );
    expect(allocationReplyText(t, { reply: 'not_sent', awaitingReadingFrom: [] })).toBe(
      'loadManagement.replyStates.not_sent',
    );
    expect(allocationReplyText(t, { reply: 'rejected', awaitingReading: true })).toBe(
      'loadManagement.replyStates.rejected',
    );
    expect(allocationReplyText(t, { reply: 'accepted' })).toBe(
      'loadManagement.replyStates.accepted',
    );
  });
});
