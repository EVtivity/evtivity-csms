// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { DomainEvent, Logger } from '@evtivity/lib';
import { transactionKey } from './projection-queue.js';

interface BufferedEvent {
  event: DomainEvent;
  bufferedAt: number;
}

interface BufferedTransaction {
  stationId: string;
  transactionId: string;
  entries: BufferedEvent[];
}

/**
 * The identity of a dropped event for the warning: the TransactionEvent type,
 * seqNo and timestamp. The event itself stays in domain_events (the event bus
 * persists every ocpp.TransactionEvent at publish, aggregate Transaction keyed
 * by the transactionId), so an operator can find and replay it.
 */
function droppedEventIdentity(event: DomainEvent): Record<string, unknown> {
  return {
    eventType: event.payload.eventType,
    seqNo: event.payload.seqNo,
    timestamp: event.payload.timestamp,
  };
}

interface TransactionBufferOptions {
  maxSize?: number;
  ttlMs?: number;
  cleanupIntervalMs?: number;
  logger?: Logger;
}

/**
 * Events of a transaction that arrived before its Started was projected, held
 * until Started drains them. Keyed by station and transactionId: an OCPP 2.1
 * transactionId is unique per charging station only. The places are shared by
 * every station: when they run out, the station that holds the most gives up its
 * oldest event, so one station sending events of unknown transactions never
 * takes the places of the others (finding F14).
 */
export class TransactionBuffer {
  private readonly buffer = new Map<string, BufferedTransaction>();
  private readonly maxSize: number;
  private readonly ttlMs: number;
  private readonly cleanupTimer: ReturnType<typeof setInterval>;
  private readonly logger: Logger | undefined;
  private totalCount = 0;
  /** Buffered events per station. */
  private readonly countByStation = new Map<string, number>();

  constructor(opts: TransactionBufferOptions = {}) {
    this.maxSize = opts.maxSize ?? 1000;
    this.ttlMs = opts.ttlMs ?? 30_000;
    this.logger = opts.logger;
    this.cleanupTimer = setInterval(() => {
      this.cleanup();
    }, opts.cleanupIntervalMs ?? 10_000);
  }

  get size(): number {
    return this.totalCount;
  }

  add(stationId: string, transactionId: string, event: DomainEvent): boolean {
    if (this.totalCount >= this.maxSize && !this.makeRoomFor(stationId)) {
      this.warnFull(stationId, transactionId, event);
      return false;
    }

    const key = transactionKey(stationId, transactionId);
    const existing = this.buffer.get(key) ?? { stationId, transactionId, entries: [] };
    existing.entries.push({ event, bufferedAt: Date.now() });
    this.buffer.set(key, existing);
    this.count(stationId, 1);
    return true;
  }

  private count(stationId: string, change: number): void {
    this.totalCount += change;
    const left = (this.countByStation.get(stationId) ?? 0) + change;
    if (left > 0) this.countByStation.set(stationId, left);
    else this.countByStation.delete(stationId);
  }

  /**
   * Drops the oldest event of the station that holds the most, when that is
   * more than `stationId` holds with the new one. False when `stationId` is
   * itself (one of) the largest: its own event is the one refused.
   */
  private makeRoomFor(stationId: string): boolean {
    let largest: string | null = null;
    let most = (this.countByStation.get(stationId) ?? 0) + 1;
    for (const [station, count] of this.countByStation) {
      if (count > most) {
        largest = station;
        most = count;
      }
    }
    if (largest == null) return false;
    let oldest: { key: string; held: BufferedTransaction; at: number } | null = null;
    for (const [key, held] of this.buffer) {
      const at = held.entries[0]?.bufferedAt;
      if (held.stationId === largest && at != null && (oldest == null || at < oldest.at)) {
        oldest = { key, held, at };
      }
    }
    const dropped = oldest?.held.entries.shift();
    if (oldest == null || dropped == null) return false;
    if (oldest.held.entries.length === 0) this.buffer.delete(oldest.key);
    this.count(largest, -1);
    this.warnFull(largest, oldest.held.transactionId, dropped.event);
    return true;
  }

  private warnFull(stationId: string, transactionId: string, event: DomainEvent): void {
    this.logger?.warn(
      {
        stationId,
        transactionId,
        maxSize: this.maxSize,
        dropped: [droppedEventIdentity(event)],
      },
      'Transaction event buffer full; event for a transaction without a Started dropped (kept in domain_events)',
    );
  }

  drain(stationId: string, transactionId: string): DomainEvent[] {
    const key = transactionKey(stationId, transactionId);
    const entries = this.buffer.get(key)?.entries;
    if (entries == null) return [];

    this.buffer.delete(key);
    const now = Date.now();
    const valid = entries.filter((e) => now - e.bufferedAt < this.ttlMs);
    const expired = entries.filter((e) => now - e.bufferedAt >= this.ttlMs);
    if (expired.length > 0) {
      this.logger?.warn(
        {
          stationId,
          transactionId,
          expired: expired.length,
          ttlMs: this.ttlMs,
          dropped: expired.map((e) => droppedEventIdentity(e.event)),
        },
        'Buffered transaction events expired before Started arrived (dropped at drain, kept in domain_events)',
      );
    }
    this.count(stationId, -entries.length);
    return valid.map((e) => e.event);
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [key, { stationId, transactionId, entries }] of this.buffer) {
      const remaining = entries.filter((e) => now - e.bufferedAt < this.ttlMs);
      const expired = entries.filter((e) => now - e.bufferedAt >= this.ttlMs);
      this.count(stationId, -expired.length);
      if (expired.length > 0) {
        // Silent expiry hides cases where a station sends Updated/Ended for a
        // transaction whose Started never arrived: revenue loss with no signal
        // to the operator. Each dropped event is named (type, seqNo,
        // timestamp) so it can be found in domain_events.
        this.logger?.warn(
          {
            stationId,
            transactionId,
            expired: expired.length,
            ttlMs: this.ttlMs,
            dropped: expired.map((e) => droppedEventIdentity(e.event)),
          },
          'Buffered transaction events expired in cleanup sweep (Started never arrived, kept in domain_events)',
        );
      }
      if (remaining.length === 0) {
        this.buffer.delete(key);
      } else {
        this.buffer.set(key, { stationId, transactionId, entries: remaining });
      }
    }
  }

  destroy(): void {
    clearInterval(this.cleanupTimer);
    this.buffer.clear();
    this.countByStation.clear();
    this.totalCount = 0;
  }
}
