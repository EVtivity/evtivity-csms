// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import { displayQrReply } from '../lib/display-qr.js';

describe('displayQrReply', () => {
  it('gives the code shown now and an expired one', () => {
    const lookup = vi.fn(
      (id: string, evse: number, at: number) => `${id}/${String(evse)}/${String(at)}`,
    );
    expect(displayQrReply('/display/CS%201/2', lookup, 86_400_001)).toEqual({
      status: 200,
      body: { current: 'CS 1/2/86400001', expired: 'CS 1/2/1' },
    });
  });

  it('answers 404 for a station without a dynamic QR code or a malformed name', () => {
    expect(displayQrReply('/display/CS-1/1', () => null)?.status).toBe(404);
    expect(displayQrReply('/display/%E0%A4%A/1', () => 'x')?.status).toBe(404);
  });

  it('leaves the health check alone', () => {
    expect(displayQrReply('/health', () => 'x')).toBeNull();
    expect(displayQrReply(undefined, () => 'x')).toBeNull();
  });
});
