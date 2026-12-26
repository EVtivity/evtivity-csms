// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { api } from '@/lib/api';
import { usePortalFeatures } from '@/hooks/use-portal-features';
import { FLEET_INVITATIONS_QUERY_KEY } from '@/lib/fleet-invitations';
import type { FleetInvitationView } from '@/lib/fleet-invitations';
import { PressArea } from '@/components/ui/press-area';

/** The open fleet invitations of the driver, linking to the page that answers them. */
export function FleetInvitationsNotice(): React.JSX.Element | null {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const features = usePortalFeatures();
  const fleetEnabled = features.data?.fleetEnabled === true;
  const { data } = useQuery({
    queryKey: FLEET_INVITATIONS_QUERY_KEY,
    queryFn: () => api.get<FleetInvitationView[]>('/v1/portal/fleet-invitations'),
    enabled: fleetEnabled,
    staleTime: 30_000,
  });
  const count = data?.length ?? 0;
  if (!fleetEnabled || count === 0) return null;
  return (
    <PressArea
      className="block w-full cursor-pointer text-left"
      onClick={() => {
        void navigate('/fleet-invitations');
      }}
    >
      <Alert
        variant="info"
        className="flex items-center gap-3"
        data-testid="fleet-invitations-notice"
      >
        <Info className="h-4 w-4 shrink-0" />
        <AlertDescription className="text-sm font-medium">
          {t('fleetInvitations.notice', { count })}
        </AlertDescription>
      </Alert>
    </PressArea>
  );
}
