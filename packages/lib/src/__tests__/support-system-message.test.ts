// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  parseSupportSystemMessage,
  supportSystemMessageText,
  type SupportSystemMessage,
} from '../support-system-message.js';

const MESSAGES: SupportSystemMessage[] = [
  { kind: 'statusChanged', from: 'open', to: 'waiting_on_driver' },
  { kind: 'priorityChanged', from: 'low', to: 'urgent' },
  { kind: 'categoryChanged', from: 'general_inquiry', to: 'payment_problem' },
  { kind: 'assigned', name: 'Morgan Lee' },
  { kind: 'assignmentRemoved' },
  { kind: 'refundRequested', amount: '$1.30', session: 'CS-0157 #12' },
  { kind: 'refundIssued', amount: '1,30 €', session: 'CS-0157 #12' },
  { kind: 'driverClosed' },
  { kind: 'driverReopened' },
];

describe('support system messages', () => {
  it.each(MESSAGES)('reads the stored text of $kind back', (message) => {
    expect(parseSupportSystemMessage(supportSystemMessageText(message))).toEqual(message);
  });

  it('knows no other text', () => {
    expect(parseSupportSystemMessage('Please restart the station')).toBeNull();
    expect(parseSupportSystemMessage('Status changed from open')).toBeNull();
  });
});
