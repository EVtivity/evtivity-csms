// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { invitationBillingText } from '../fleet-invitations';

const t = ((key: string, opts?: { fleet?: string }) =>
  opts?.fleet != null ? `${key}:${opts.fleet}` : key) as unknown as TFunction;

describe('invitationBillingText', () => {
  it('names the own payment method for a fleet without account billing', () => {
    expect(invitationBillingText({ mode: 'card', fleetName: null, invoicedTo: null }, t)).toBe(
      'fleetInvitations.billingCard',
    );
    expect(invitationBillingText({ mode: 'card', fleetName: 'Vans', invoicedTo: 'fleet' }, t)).toBe(
      'fleetInvitations.billingCard',
    );
  });

  it('names the fleet that pays, or the member invoice', () => {
    expect(
      invitationBillingText({ mode: 'account', fleetName: 'Vans', invoicedTo: 'fleet' }, t),
    ).toBe('fleetInvitations.billingFleet:Vans');
    expect(
      invitationBillingText({ mode: 'account', fleetName: 'Vans', invoicedTo: 'member' }, t),
    ).toBe('fleetInvitations.billingMember:Vans');
    expect(invitationBillingText({ mode: 'account', fleetName: 'Vans', invoicedTo: null }, t)).toBe(
      'fleetInvitations.billingFleet:Vans',
    );
  });

  it('falls back to the own payment method when the fleet name is missing', () => {
    expect(
      invitationBillingText({ mode: 'account', fleetName: null, invoicedTo: 'member' }, t),
    ).toBe('fleetInvitations.billingCard');
  });
});
