// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Ban } from 'lucide-react';
import { TabPanel } from '@/components/ui/tab-panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SaveError } from '@/components/ui/field-error';
import { useToast } from '@/components/ui/toast';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { api } from '@/lib/api';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';

export type FleetInvitationStatus = 'pending' | 'accepted' | 'declined' | 'revoked' | 'expired';

export interface FleetInvitation {
  id: string;
  email: string;
  status: FleetInvitationStatus;
  /** Revoked because a newer invitation to the same address took its place. */
  replaced?: boolean;
  inviterName: string | null;
  createdAt: string;
  expiresAt: string;
  respondedAt: string | null;
}

const STATUS_VARIANT: Record<FleetInvitationStatus, 'info' | 'success' | 'outline'> = {
  pending: 'info',
  accepted: 'success',
  declined: 'outline',
  revoked: 'outline',
  expired: 'outline',
};

interface FleetInvitationsCardProps {
  fleetId: string;
  /** The user may revoke invitations. */
  canWrite: boolean;
}

/** The invitations of a fleet, newest first, with Revoke on the pending ones. */
export function FleetInvitationsCard({
  fleetId,
  canWrite,
}: FleetInvitationsCardProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const timezone = useUserTimezone();
  const queryClient = useQueryClient();
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const { data, page, totalPages, setPage, isLoading, isError, refetch } =
    usePaginatedQuery<FleetInvitation>(
      ['fleets', fleetId, 'invitations'],
      `/v1/fleets/${fleetId}/invitations`,
    );
  const rows = data ?? [];

  const revokeMutation = useMutation({
    mutationFn: (invitationId: string) =>
      api.delete(`/v1/fleets/${fleetId}/invitations/${invitationId}`),
    onSuccess: () => {
      setRevokeId(null);
      toast({ title: t('fleets.invitations.revoked'), variant: 'success' });
    },
    // Also after a refusal: the driver may have answered the invitation meanwhile.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['fleets', fleetId, 'invitations'] }),
  });

  return (
    <>
      <TabPanel
        title={t('fleets.invitations.title')}
        description={t('fleets.invitations.description')}
        body="flush"
        isLoading={isLoading}
        isError={isError}
        onRetry={refetch}
        isEmpty={rows.length === 0}
        emptyMessage={t('fleets.invitations.empty')}
      >
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('common.email')}</TableHead>
                <TableHead>{t('fleets.invitations.invitedBy')}</TableHead>
                <TableHead>{t('fleets.invitations.sentAt')}</TableHead>
                <TableHead>{t('fleets.invitations.expiresAt')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                {canWrite && <TableHead className="w-0" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((invitation) => (
                <TableRow key={invitation.id} data-testid={`fleet-invitation-${invitation.id}`}>
                  <TableCell className="wrap-anywhere">{invitation.email}</TableCell>
                  <TableCell className="wrap-anywhere">{invitation.inviterName ?? ''}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {formatDateTime(invitation.createdAt, timezone)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {formatDateTime(invitation.expiresAt, timezone)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={STATUS_VARIANT[invitation.status]}>
                      {t(
                        invitation.replaced === true
                          ? 'fleets.invitations.replaced'
                          : `fleets.invitations.status.${invitation.status}`,
                      )}
                    </Badge>
                  </TableCell>
                  {canWrite && (
                    <TableCell>
                      {invitation.status === 'pending' && (
                        <Button
                          variant="outline"
                          size="sm"
                          data-testid={`fleet-invitation-revoke-${invitation.id}`}
                          onClick={() => {
                            setRevokeId(invitation.id);
                          }}
                        >
                          {t('fleets.invitations.revoke')}
                        </Button>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </TabPanel>
      {totalPages > 1 && <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />}
      <ConfirmDialog
        open={revokeId != null}
        onOpenChange={(open) => {
          if (open) return;
          setRevokeId(null);
          revokeMutation.reset();
        }}
        title={t('fleets.invitations.revokeTitle')}
        description={t('fleets.invitations.revokeConfirm')}
        confirmLabel={t('fleets.invitations.revoke')}
        confirmIcon={<Ban className="h-4 w-4" />}
        isPending={revokeMutation.isPending}
        onConfirm={() => {
          if (revokeId != null) revokeMutation.mutate(revokeId);
          return false;
        }}
      >
        {revokeMutation.isError && <SaveError error={revokeMutation.error} />}
      </ConfirmDialog>
    </>
  );
}
