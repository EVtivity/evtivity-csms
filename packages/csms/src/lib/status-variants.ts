// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { StatusTone as BadgeVariant } from '@evtivity/lib/record-status';

// Sessions, reservations, payments, invoices and support cases: `@evtivity/lib/record-status`.

/** Fleet reservation status -> badge variant (scheduled/active/partial/completed/expired/cancelled) */
export function fleetReservationStatusVariant(status: string): BadgeVariant {
  switch (status) {
    case 'scheduled':
      return 'info';
    case 'active':
      return 'success';
    case 'partial':
      return 'warning';
    case 'cancelled':
      return 'destructive';
    case 'expired':
      return 'outline';
    case 'completed':
      return 'secondary';
    default:
      return 'outline';
  }
}

/** OCPI roaming session status -> badge variant (ACTIVE/COMPLETED/INVALID) */
export function roamingSessionStatusVariant(
  status: string,
): 'default' | 'secondary' | 'destructive' | 'outline' {
  switch (status) {
    case 'ACTIVE':
      return 'default';
    case 'COMPLETED':
      return 'secondary';
    case 'INVALID':
      return 'destructive';
    default:
      return 'outline';
  }
}

/** Transaction event type -> badge variant (started/ended/updated) */
export function eventTypeVariant(
  type: string,
): 'default' | 'secondary' | 'destructive' | 'outline' {
  switch (type) {
    case 'started':
      return 'default';
    case 'ended':
      return 'secondary';
    case 'updated':
      return 'outline';
    default:
      return 'outline';
  }
}

/** Support case priority -> badge variant */
export function supportCasePriorityVariant(
  priority: string,
): 'default' | 'secondary' | 'destructive' | 'outline' {
  switch (priority) {
    case 'urgent':
      return 'destructive';
    case 'high':
      return 'destructive';
    case 'medium':
      return 'default';
    case 'low':
      return 'outline';
    default:
      return 'outline';
  }
}

/** OCPI roaming partner status -> badge variant */
export function roamingPartnerStatusVariant(
  status: string,
): 'default' | 'secondary' | 'destructive' | 'outline' {
  switch (status) {
    case 'connected':
      return 'default';
    case 'pending':
      return 'secondary';
    case 'suspended':
      return 'outline';
    case 'disconnected':
      return 'destructive';
    default:
      return 'outline';
  }
}

/** HTTP method -> badge variant (for access logs) */
export function httpMethodVariant(
  method: string,
): 'default' | 'success' | 'warning' | 'destructive' | 'secondary' {
  switch (method) {
    case 'GET':
      return 'default';
    case 'POST':
      return 'success';
    case 'PATCH':
    case 'PUT':
      return 'warning';
    case 'DELETE':
      return 'destructive';
    default:
      return 'secondary';
  }
}

/** HTTP status code -> badge variant (for access logs) */
export function httpStatusVariant(
  code: number,
): 'success' | 'warning' | 'destructive' | 'secondary' {
  if (code >= 200 && code < 300) return 'success';
  if (code >= 400 && code < 500) return 'warning';
  if (code >= 500) return 'destructive';
  return 'secondary';
}

/** Worker job status -> badge variant (for worker logs) */
export function workerStatusVariant(
  status: string,
): 'success' | 'destructive' | 'warning' | 'secondary' {
  switch (status) {
    case 'completed':
      return 'success';
    case 'failed':
      return 'destructive';
    case 'started':
      return 'warning';
    default:
      return 'secondary';
  }
}

/** Certificate status -> badge variant (for CSR requests, station/CA certificates) */
export function certificateStatusVariant(
  status: string,
): 'default' | 'destructive' | 'secondary' | 'outline' {
  if (status === 'active' || status === 'installed') return 'default';
  if (status === 'expired' || status === 'rejected') return 'destructive';
  if (status === 'refused' || status === 'lost') return 'destructive';
  if (status === 'pending' || status === 'submitted' || status === 'sent') return 'secondary';
  return 'outline';
}

/**
 * The state of a certificate on a station: one it refused, or no longer lists, was revoked by nobody.
 */
export function stationCertificateState(cert: {
  status: string;
  refusedByStation?: boolean;
  revokedReason?: string | null;
}): string {
  if (cert.status !== 'revoked') return cert.status;
  if (cert.refusedByStation === true) return 'refused';
  return cert.revokedReason === 'not_listed' ? 'lost' : 'revoked';
}

/** Station certificate status -> badge variant (simplified, for station detail cert tab) */
export function stationCertificateStatusVariant(
  status: string,
): 'default' | 'destructive' | 'outline' {
  if (status === 'active') return 'default';
  if (status === 'expired') return 'destructive';
  return 'outline';
}

/** Report status -> badge variant (for report history) */
export function reportStatusVariant(
  status: string,
): 'default' | 'secondary' | 'destructive' | 'outline' {
  switch (status) {
    case 'completed':
      return 'default';
    case 'pending':
    case 'generating':
      return 'secondary';
    case 'failed':
      return 'destructive';
    default:
      return 'outline';
  }
}

/** CDR push status -> badge variant (for OCPI CDRs) */
export function cdrPushStatusVariant(
  status: string,
): 'default' | 'secondary' | 'destructive' | 'outline' {
  switch (status) {
    case 'confirmed':
      return 'default';
    case 'sent':
      return 'secondary';
    case 'pending':
      return 'outline';
    case 'failed':
      return 'destructive';
    default:
      return 'outline';
  }
}

/**
 * AI insight status (one for the insight and its action) -> badge variant.
 * Open and pending ask for attention; done and resolved are good news.
 */
export function insightStatusVariant(status: string): BadgeVariant {
  // One color per shown status, so no two read the same.
  switch (status) {
    case 'open':
      return 'info';
    case 'pending':
      return 'warning';
    case 'done':
      return 'success';
    case 'resolved':
      return 'default';
    case 'rejected':
      return 'destructive';
    case 'dismissed':
      return 'secondary';
    default:
      return 'outline';
  }
}

/** Notification delivery status -> badge className (for notification log tabs) */
export function notificationStatusBadgeClass(status: string): string {
  switch (status) {
    case 'sent':
      return 'bg-success text-success-foreground hover:bg-success/80';
    case 'failed':
      return 'bg-destructive text-destructive-foreground hover:bg-destructive/80';
    case 'pending':
      return 'bg-warning text-warning-foreground hover:bg-warning/80';
    default:
      return '';
  }
}
