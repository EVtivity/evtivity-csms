// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { noticesAfterReply, noticesSent } from '../lib/notices-after-reply.js';

describe('noticesAfterReply', () => {
  it('returns at once, sends five at a time, and goes on after one that fails', async () => {
    let [open, most] = [0, 0];
    const sent: number[] = [];
    const notices = Array.from({ length: 23 }, (_, i) => async () => {
      open += 1;
      most = Math.max(most, open);
      await Promise.resolve();
      open -= 1;
      if (i === 3) throw new Error('no mail server');
      sent.push(i);
    });
    noticesAfterReply(notices);
    expect(sent).toHaveLength(0);
    await noticesSent();
    expect(sent).toHaveLength(22);
    expect(most).toBe(5);
  });
});
