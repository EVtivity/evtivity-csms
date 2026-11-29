// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';

const { clearInterruptedLimitChecks } = vi.hoisted(() => ({
  clearInterruptedLimitChecks: vi.fn(),
}));

vi.mock('@evtivity/services/station-limit-check.service', () => ({
  clearInterruptedLimitChecks,
  defaultLimitCheckDeps: vi.fn(() => ({})),
}));

import { limitCheckCleanupHandler } from '../../handlers/limit-check-cleanup.js';

describe('limitCheckCleanupHandler', () => {
  it('clears the interrupted runs of every station and logs what it cleared', async () => {
    const log = pino({ level: 'silent' });
    const info = vi.spyOn(log, 'info');
    clearInterruptedLimitChecks.mockResolvedValue({ abandoned: 1, cleared: 2 });
    await limitCheckCleanupHandler(log);
    expect(clearInterruptedLimitChecks).toHaveBeenCalledWith({});
    expect(info).toHaveBeenCalledWith({ abandoned: 1, cleared: 2 }, expect.any(String));
  });

  it('logs nothing when nothing was left', async () => {
    const log = pino({ level: 'silent' });
    const info = vi.spyOn(log, 'info');
    clearInterruptedLimitChecks.mockResolvedValue({ abandoned: 0, cleared: 0 });
    await limitCheckCleanupHandler(log);
    expect(info).not.toHaveBeenCalled();
  });
});
