// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** Spec example values (OCPP 2.x E13), used when the device model holds no valid value. */
export const DEFAULT_TRANSACTION_MESSAGE_ATTEMPTS = 3;
export const DEFAULT_TRANSACTION_MESSAGE_RETRY_INTERVAL_S = 60;

export interface TransactionRetrySettings {
  /** Total transmissions of one message, the first one included. */
  attempts: number;
  /** Seconds; the wait before a resend is this times the transmissions so far. */
  intervalSeconds: number;
}

export interface TransactionRetryDeps {
  isConnected: () => boolean;
  settings: () => TransactionRetrySettings;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (action: string, attempt: number, waitMs: number, err: unknown) => void;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });
}

/**
 * Resends a transaction-related message the CSMS did not answer or refused (timeout or
 * CALLERROR) while the socket stays up: OCPP 2.x E13 (MessageAttempts and
 * MessageAttemptInterval of TransactionEvent) and OCPP 1.6 section 4.10
 * (TransactionMessageAttempts, TransactionMessageRetryInterval). The wait before a resend is
 * the interval times the transmissions so far. After the last attempt the error is thrown, so
 * the caller discards the message and goes on. A message that fails while the socket is down
 * is thrown at once for the caller's offline queue. While one message is being retried, later
 * transaction messages wait for it, so they never overtake it.
 */
export class TransactionMessageRetry {
  private lane: Promise<void> | null = null;

  constructor(private readonly deps: TransactionRetryDeps) {}

  async send<T>(action: string, sendOnce: () => Promise<T>): Promise<T> {
    while (this.lane != null) await this.lane;
    try {
      return await sendOnce();
    } catch (err) {
      if (!this.deps.isConnected()) throw err;
      const { attempts, intervalSeconds } = this.deps.settings();
      if (attempts <= 1) throw err;
      return this.retry(action, sendOnce, err, attempts, intervalSeconds);
    }
  }

  private async retry<T>(
    action: string,
    sendOnce: () => Promise<T>,
    firstErr: unknown,
    attempts: number,
    intervalSeconds: number,
  ): Promise<T> {
    let release: () => void = () => {};
    this.lane = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sleep = this.deps.sleep ?? defaultSleep;
    let lastErr = firstErr;
    try {
      for (let sent = 1; sent < attempts; sent++) {
        const waitMs = intervalSeconds * sent * 1000;
        this.deps.onRetry?.(action, sent + 1, waitMs, lastErr);
        await sleep(waitMs);
        if (!this.deps.isConnected()) throw lastErr;
        try {
          return await sendOnce();
        } catch (err) {
          lastErr = err;
          if (!this.deps.isConnected()) throw err;
        }
      }
      throw lastErr;
    } finally {
      this.lane = null;
      release();
    }
  }
}

/** Reads a retry setting from the device model: a non-negative integer, else the fallback. */
export function retrySetting(value: string | undefined, fallback: number): number {
  if (value == null || value.trim() === '') return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}
