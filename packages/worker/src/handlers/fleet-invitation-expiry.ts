// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client, db, expireFleetInvitations, fleetAuditLog, writeAudit } from '@evtivity/database';
import type { Logger } from '@evtivity/lib';
import { notifyFleetInvitationInviter } from '@evtivity/services/fleet-invitation-notice';

// Hourly cron: marks pending fleet invitations past their expiry as expired,
// audits each and tells the user who sent it. Readers already treat a pending
// row past its expiry as expired, so a late run changes no decision.
export async function fleetInvitationExpiryHandler(log: Logger): Promise<void> {
  const expired = await expireFleetInvitations(client);
  for (const invitation of expired) {
    await writeAudit(
      { table: fleetAuditLog, idColumn: 'fleet_id' },
      {
        entityId: invitation.fleetId,
        entityIdSnapshot: invitation.fleetId,
        action: 'invitation_expired',
        actor: 'system',
        actorLabel: 'fleet-invitation-expiry',
        after: { invitationId: invitation.id, email: invitation.email },
      },
      db,
      log,
    );
    await notifyFleetInvitationInviter('fleet.InvitationExpired', invitation, log);
  }
  log.info({ expired: expired.length }, 'fleet-invitation-expiry: completed');
}
