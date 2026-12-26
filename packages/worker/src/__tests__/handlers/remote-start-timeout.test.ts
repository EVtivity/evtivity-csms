// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Logger } from 'pino';

const { mockClose, mockFailGuest, mockAnnounce, NotConfigured } = vi.hoisted(() => {
  class NotConfigured extends Error {
    readonly providerId: string;
    constructor(providerId: string) {
      super(`Payment provider ${providerId} is not configured`);
      this.providerId = providerId;
    }
  }
  return {
    mockClose: vi.fn(),
    mockFailGuest: vi.fn(),
    mockAnnounce: vi.fn(),
    NotConfigured,
  };
});

vi.mock('@evtivity/payments', () => ({
  announceUnstartedSession: mockAnnounce,
  closeUnstartedRemoteStart: mockClose,
  failUnstartedGuestSession: mockFailGuest,
  PaymentProviderNotConfiguredError: NotConfigured,
}));

vi.mock('../../lib/payments.js', () => ({
  paymentContext: (logger: unknown) => ({ registry: 'registry', logger }),
}));

import { handleRemoteStartTimeout } from '../../handlers/remote-start-timeout.js';

function makeLog(): Logger & Record<'info' | 'warn' | 'error', ReturnType<typeof vi.fn>> {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
}

const session = {
  id: 'ses_1',
  stationUuid: 'sta_1',
  siteId: 'sit_1',
  driverId: 'drv_1',
  reservationId: null,
};

describe('handleRemoteStartTimeout', () => {
  const pubsub = { publish: vi.fn(), subscribe: vi.fn(), close: vi.fn() };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fails an unstarted session, cancels its hold and refreshes the operator UI', async () => {
    mockClose.mockResolvedValueOnce({
      outcome: 'failed',
      session,
      hold: { status: 'cancelled', paymentRecordId: 7 },
    });
    const log = makeLog();

    await handleRemoteStartTimeout({ kind: 'session', sessionId: 'ses_1' }, log, pubsub);

    expect(mockClose).toHaveBeenCalledWith('ses_1', { registry: 'registry', logger: log });
    expect(mockAnnounce).toHaveBeenCalledWith(session, 'remote-start-timeout', log, pubsub);
    expect(log.info).toHaveBeenCalledWith(
      { sessionId: 'ses_1', outcome: 'failed', hold: 'cancelled' },
      'Remote start timeout checked',
    );
  });

  it('does nothing more for a started session', async () => {
    mockClose.mockResolvedValueOnce({ outcome: 'skipped' });

    await handleRemoteStartTimeout({ kind: 'session', sessionId: 'ses_1' }, makeLog(), pubsub);

    expect(mockAnnounce).not.toHaveBeenCalled();
  });

  it('announces nothing again when a retry finds the session closed', async () => {
    mockClose.mockResolvedValueOnce({ outcome: 'closed', session, hold: { status: 'none' } });

    await handleRemoteStartTimeout({ kind: 'session', sessionId: 'ses_1' }, makeLog(), pubsub);

    expect(mockAnnounce).not.toHaveBeenCalled();
  });

  it('fails an unstarted guest session through the payments service', async () => {
    mockFailGuest.mockResolvedValueOnce({ outcome: 'failed', holdCancelled: true });
    const log = makeLog();

    await handleRemoteStartTimeout({ kind: 'guest', guestSessionId: 301 }, log, pubsub);

    expect(mockFailGuest).toHaveBeenCalledWith(301, { registry: 'registry', logger: log });
    expect(mockClose).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(
      { guestSessionId: 301, outcome: 'failed', holdCancelled: true },
      'Remote start timeout checked (guest)',
    );
  });

  it('rethrows a provider error so the queue retries', async () => {
    mockClose.mockRejectedValueOnce(new Error('provider timeout'));

    await expect(
      handleRemoteStartTimeout({ kind: 'session', sessionId: 'ses_1' }, makeLog(), pubsub),
    ).rejects.toThrow('provider timeout');
  });

  it('logs and does not retry when the hold provider is not configured', async () => {
    mockFailGuest.mockRejectedValueOnce(new NotConfigured('adyen'));
    const log = makeLog();

    await handleRemoteStartTimeout({ kind: 'guest', guestSessionId: 302 }, log, pubsub);

    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ target: { kind: 'guest', guestSessionId: 302 } }),
      'Payment provider of the hold not configured; hold of the unstarted start left open',
    );
  });
});
