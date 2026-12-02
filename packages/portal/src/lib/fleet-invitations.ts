// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';

export interface FleetInvitationBilling {
  mode: 'account' | 'card';
  fleetName: string | null;
  invoicedTo: 'fleet' | 'member' | null;
}

export interface FleetInvitationView {
  id: string;
  fleetName: string;
  companyName: string;
  operatorName: string;
  inviterName: string | null;
  expiresAt: string;
  billing: FleetInvitationBilling;
}

export const FLEET_INVITATIONS_QUERY_KEY = ['portal-fleet-invitations'] as const;

/** Who pays the driver's charging after joining, as one sentence. */
export function invitationBillingText(billing: FleetInvitationBilling, t: TFunction): string {
  if (billing.mode === 'card' || billing.fleetName == null) {
    return t('fleetInvitations.billingCard');
  }
  return billing.invoicedTo === 'member'
    ? t('fleetInvitations.billingMember', { fleet: billing.fleetName })
    : t('fleetInvitations.billingFleet', { fleet: billing.fleetName });
}
