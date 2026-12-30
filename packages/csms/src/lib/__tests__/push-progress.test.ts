// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { pushProgress } from '../push-progress';

const counts = { acceptedCount: 0, rejectedCount: 0, failedCount: 0, pendingCount: 0 };

describe('pushProgress', () => {
  it('counts the stations that still exist', () => {
    expect(pushProgress({ ...counts, acceptedCount: 1, failedCount: 1, pendingCount: 2 })).toBe(50);
    // One of three stations was deleted: the push is done with the other two.
    expect(pushProgress({ ...counts, acceptedCount: 1, rejectedCount: 1 })).toBe(100);
    expect(pushProgress({ ...counts, pendingCount: 4 })).toBe(0);
  });

  it('is null when no station is left', () => {
    expect(pushProgress(counts)).toBeNull();
  });
});
