// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { invitationBillingText } from '@/lib/fleet-invitations';
import type { FleetInvitationView } from '@/lib/fleet-invitations';
import { formatDay } from '@/lib/utils';
import { useDriverTimezone } from '@/lib/timezone';

/** The company, fleet, sender, who pays and expiry of a fleet invitation. */
export function FleetInvitationSummary({
  invitation,
}: {
  invitation: FleetInvitationView;
}): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useDriverTimezone();
  return (
    <div className="space-y-2 text-sm">
      <p className="font-semibold text-base">{invitation.fleetName}</p>
      <p className="text-muted-foreground">
        {t('fleetInvitations.company', { company: invitation.companyName })}
      </p>
      {invitation.inviterName != null && (
        <p className="text-muted-foreground">
          {t('fleetInvitations.invitedBy', { name: invitation.inviterName })}
        </p>
      )}
      <p>{invitationBillingText(invitation.billing, t)}</p>
      <p className="text-muted-foreground">
        {t('fleetInvitations.expires', { date: formatDay(invitation.expiresAt, timezone) })}
      </p>
    </div>
  );
}
