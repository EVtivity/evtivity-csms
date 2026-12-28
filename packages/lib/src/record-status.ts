// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The statuses of sessions, reservations, payments, invoices and support cases: their groups and
// the color each one has. The one place for them: the API, the CSMS and the portal import it, the
// mobile app has a generated copy. Charger statuses are in `charger-status/`.

/** A badge variant of the UI libraries. */
export type StatusTone =
  | 'default'
  | 'secondary'
  | 'destructive'
  | 'outline'
  | 'success'
  | 'warning'
  | 'info';

/** The tones a driver sees: the badges of the portal and of the app have these. */
export type DriverTone = 'secondary' | 'destructive' | 'success' | 'warning' | 'info';

interface Tones {
  operator: StatusTone;
  driver: DriverTone;
}

/** Green works, blue is planned or finished well, amber waits for somebody, red went wrong. */
const TONES = {
  session: {
    active: { operator: 'success', driver: 'success' },
    completed: { operator: 'secondary', driver: 'info' },
    invalid: { operator: 'warning', driver: 'warning' },
    faulted: { operator: 'destructive', driver: 'destructive' },
    failed: { operator: 'destructive', driver: 'destructive' },
  },
  reservation: {
    scheduled: { operator: 'info', driver: 'info' },
    active: { operator: 'default', driver: 'success' },
    in_use: { operator: 'success', driver: 'success' },
    used: { operator: 'secondary', driver: 'secondary' },
    cancelled: { operator: 'destructive', driver: 'destructive' },
    expired: { operator: 'outline', driver: 'warning' },
  },
  payment: {
    pending: { operator: 'warning', driver: 'info' },
    pre_authorized: { operator: 'warning', driver: 'info' },
    captured: { operator: 'success', driver: 'success' },
    partially_refunded: { operator: 'outline', driver: 'warning' },
    refunded: { operator: 'outline', driver: 'warning' },
    failed: { operator: 'destructive', driver: 'destructive' },
    cancelled: { operator: 'secondary', driver: 'secondary' },
  },
  invoice: {
    draft: { operator: 'outline', driver: 'secondary' },
    issued: { operator: 'warning', driver: 'info' },
    paid: { operator: 'success', driver: 'success' },
    void: { operator: 'secondary', driver: 'secondary' },
    credited: { operator: 'secondary', driver: 'secondary' },
  },
  // Amber is the one case that waits for the driver's reply.
  supportCase: {
    ai_assist: { operator: 'info', driver: 'info' },
    open: { operator: 'default', driver: 'info' },
    in_progress: { operator: 'secondary', driver: 'info' },
    waiting_on_driver: { operator: 'outline', driver: 'warning' },
    resolved: { operator: 'secondary', driver: 'success' },
    closed: { operator: 'outline', driver: 'secondary' },
  },
} as const satisfies Record<string, Record<string, Tones>>;

export type RecordKind = keyof typeof TONES;

function tones(kind: RecordKind, status: string): Tones | undefined {
  const table: Record<string, Tones> = TONES[kind];
  return Object.hasOwn(table, status) ? table[status] : undefined;
}

/** The badge of a status in the CSMS. A status this version does not know is plain. */
export function operatorTone(kind: RecordKind, status: string): StatusTone {
  return tones(kind, status)?.operator ?? 'outline';
}

/** The badge of a status in the portal and the app. A status this version does not know is grey. */
export function driverTone(kind: RecordKind, status: string): DriverTone {
  return tones(kind, status)?.driver ?? 'secondary';
}

/** Every status of a kind. */
export function statusesOf(kind: RecordKind): string[] {
  return Object.keys(TONES[kind]);
}

// ---- Reservations ----

/** Not started yet: it holds its time and can be cancelled. */
export const OPEN_RESERVATION_STATUSES = ['active', 'scheduled'] as const;
/** Its time has begun: the station holds the port, or the car of the reservation charges now. */
export const STARTED_RESERVATION_STATUSES = ['active', 'in_use'] as const;
/** Not over: open, or the car of the reservation charges now. */
export const LIVE_RESERVATION_STATUSES = ['active', 'scheduled', 'in_use'] as const;

/** It holds its time and can be cancelled. */
export function isOpenReservation(status: string): boolean {
  return (OPEN_RESERVATION_STATUSES as readonly string[]).includes(status);
}

// ---- Payments ----

/** Money was taken, whatever was paid back later. */
export const COLLECTED_PAYMENT_STATUSES = ['captured', 'partially_refunded', 'refunded'] as const;
/** Money was taken and not all of it was paid back. */
export const REFUNDABLE_PAYMENT_STATUSES = ['captured', 'partially_refunded'] as const;

export function isCollectedPayment(status: string): boolean {
  return (COLLECTED_PAYMENT_STATUSES as readonly string[]).includes(status);
}

export function isRefundablePayment(status: string): boolean {
  return (REFUNDABLE_PAYMENT_STATUSES as readonly string[]).includes(status);
}

/** A group of statuses as the text of `status IN (...)`. Code constants only, never user input. */
export function statusGroupSql(group: readonly string[]): string {
  return group.map((s) => `'${s}'`).join(', ');
}

// ---- Sessions ----

export type PausedBy = 'vehicle' | 'charger';

/** Who paused a running session that gets no power, null while it charges and after it ended. */
export function sessionPausedBy(session: {
  status: string;
  pausedBy?: PausedBy | null | undefined;
  idleStartedAt?: string | null | undefined;
}): PausedBy | null {
  if (session.status !== 'active') return null;
  // An older server says only that the car stopped charging.
  return session.pausedBy ?? (session.idleStartedAt != null ? 'vehicle' : null);
}

/**
 * What a driver reads about a session: a stored status, or what the stored status does not say.
 * The server also calls a session completed that a fault ended.
 */
export type DriverSessionState =
  | 'charging'
  | 'paused_by_vehicle'
  | 'paused_by_charger'
  | 'ended_by_fault'
  | (string & {});

export function driverSessionState(
  session: Parameters<typeof sessionPausedBy>[0],
  endedByFault: boolean,
): DriverSessionState {
  const paused = sessionPausedBy(session);
  if (paused != null) return `paused_by_${paused}`;
  if (session.status === 'active') return 'charging';
  if (session.status === 'completed' && endedByFault) return 'ended_by_fault';
  return session.status;
}

export function driverSessionTone(state: DriverSessionState): DriverTone {
  if (state === 'charging') return 'success';
  if (state === 'paused_by_vehicle' || state === 'paused_by_charger') return 'warning';
  if (state === 'ended_by_fault') return 'destructive';
  return driverTone('session', state);
}

/** A session in the CSMS: the stored status, amber while it is paused. */
export function operatorSessionTone(session: Parameters<typeof sessionPausedBy>[0]): StatusTone {
  return sessionPausedBy(session) != null ? 'warning' : operatorTone('session', session.status);
}
