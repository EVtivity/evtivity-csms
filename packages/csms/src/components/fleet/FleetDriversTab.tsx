// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Trash2 } from 'lucide-react';
import { CreateButton } from '@/components/create-button';
import { TabPanel } from '@/components/ui/tab-panel';
import { Pagination } from '@/components/ui/pagination';
import { DriversTable, DRIVER_SORT_KEYS, type DriverSortKey } from '@/components/DriversTable';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { activeTexts } from '@/lib/sort-texts';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SaveError } from '@/components/ui/field-error';
import { Toggle } from '@/components/ui/toggle';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { useCanAddFleetMemberDirectly } from '@/components/fleet/use-fleet-member-add';
import { useHasAllSiteAccess, useHasPermission, useIsFleetUser } from '@/lib/auth';
import { fleetMemberName } from '@/components/fleet/FleetMemberCombobox';
import { getErrorMessage } from '@/lib/error-message';
import { useUserTimezone } from '@/lib/timezone';
import type { AvatarData } from '@/components/AccountAvatar';
import { FleetInviteDriverDialog } from '@/components/fleet/FleetInviteDriverDialog';
import { FleetInvitationsCard } from '@/components/fleet/FleetInvitationsCard';
import { useListPage } from '@/hooks/use-list-page';

interface FleetDriver {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  isActive: boolean;
  /** The member pays by card although the fleet bills on account. */
  accountBillingOptOut?: boolean;
  createdAt: string;
  avatar?: AvatarData | null;
}

interface FleetDriversTabProps {
  fleetId: string;
  /** The fleet bills its members' sessions on account. */
  accountBillingEnabled?: boolean;
  /** The user may add and remove members (see FleetDetail). */
  canManageMembers?: boolean;
}

/** The member columns a fleet user gets: the API leaves out contact data and dates. */
const FLEET_USER_MEMBER_COLUMNS = { email: false, phone: false, created: false };

export function FleetDriversTab({
  fleetId,
  accountBillingEnabled = false,
  canManageMembers = true,
}: FleetDriversTabProps): React.JSX.Element {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const timezone = useUserTimezone();

  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const [removal, setRemoval] = useState<{ driverId: string; name: string } | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [billingChange, setBillingChange] = useState<{
    driverId: string;
    optOut: boolean;
  } | null>(null);
  const { toast } = useToast();
  const canWrite = useHasPermission('fleets:write');
  // The opt-out of charge on account also needs payments:write, as the API.
  const canWritePayments = useHasPermission('payments:write');
  // The member opt-out applies at every site: all-site users only.
  const hasAllSiteAccess = useHasAllSiteAccess();
  // A fleet user sees the members' names and status only, with no driver pages.
  const isFleetUser = useIsFleetUser();
  // Fleet users manage members with Manage Fleet Members; operators with fleets:write.
  const canManageFleetMembers = useHasPermission('fleetMembers:write');
  const canReadFleetMembers = useHasPermission('fleetMembers:read');
  // An operator adds, invites and removes members only with fleets:write, as the API.
  const canAddMembers = canManageMembers && canWrite;
  // A new member of a fleet that bills on account charges on it: payments:write too, as the API.
  const canAddDirectly = useCanAddFleetMemberDirectly(canManageMembers, accountBillingEnabled);
  const canRemove = isFleetUser ? canManageFleetMembers : canAddMembers;
  const canInvite = isFleetUser ? canManageFleetMembers : canAddMembers;
  const canReadInvitations = isFleetUser ? canReadFleetMembers : canManageMembers;
  const urlSort = useListSort(DRIVER_SORT_KEYS, activeTexts(t));
  // A new sort starts again at page 1.
  const listSort: ListSort<DriverSortKey> = {
    ...urlSort,
    toggle: (key) => {
      setPage(1);
      urlSort.toggle(key);
    },
  };
  const sortQuery = new URLSearchParams(urlSort.params).toString();

  const {
    data: response,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['fleets', fleetId, 'drivers', page, limit, urlSort.params],
    queryFn: () =>
      api.get<{ data: FleetDriver[]; total: number }>(
        `/v1/fleets/${fleetId}/drivers?page=${String(page)}&limit=${String(limit)}${
          sortQuery === '' ? '' : `&${sortQuery}`
        }`,
      ),
  });

  const totalPages = pageCount(response?.total ?? 0);

  const removeDriverMutation = useMutation({
    mutationFn: (driverId: string) => api.delete(`/v1/fleets/${fleetId}/drivers/${driverId}`),
    onSuccess: () => {
      setRemoval(null);
      void queryClient.invalidateQueries({ queryKey: ['fleets', fleetId, 'drivers'] });
      void queryClient.invalidateQueries({ queryKey: ['fleets', fleetId, 'vehicles'] });
    },
  });

  const billingMutation = useMutation({
    mutationFn: (change: { driverId: string; optOut: boolean }) =>
      api.patch(`/v1/fleets/${fleetId}/drivers/${change.driverId}`, {
        accountBillingOptOut: change.optOut,
      }),
    onSuccess: () => {
      toast({ title: t('fleets.billing.memberUpdated'), variant: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['fleets', fleetId, 'drivers'] });
      setBillingChange(null);
    },
    onError: (err) => {
      toast({
        title: t('fleets.billing.updateFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
      setBillingChange(null);
    },
  });

  return (
    <>
      <TabPanel
        title={t('fleets.drivers')}
        description={
          isFleetUser ? undefined : (
            <>
              <span className="block">{t('fleets.addDriverNote')}</span>
              {!accountBillingEnabled && (
                <span className="block">{t('fleets.billing.memberNoteOff')}</span>
              )}
              {!canManageMembers && (
                <span className="block">{t('fleets.membersAllSitesOnly')}</span>
              )}
              {canAddMembers && !canAddDirectly && (
                <span className="block">{t('fleets.addDriverNeedsPayments')}</span>
              )}
            </>
          )
        }
        actions={
          canAddMembers || canInvite ? (
            <div className="flex flex-wrap gap-2">
              {canInvite && (
                <CreateButton
                  access={canInvite}
                  label={t('fleets.invitations.invite')}
                  variant={canAddDirectly ? 'outline' : 'default'}
                  testId="fleet-invite-driver"
                  onClick={() => {
                    setInviteOpen(true);
                  }}
                />
              )}
              {canAddDirectly && (
                <CreateButton
                  access={canAddDirectly}
                  label={t('fleets.addDriver')}
                  onClick={() => {
                    void navigate(`/fleets/${fleetId}/drivers/add`);
                  }}
                />
              )}
            </div>
          ) : undefined
        }
      >
        <DriversTable
          drivers={response?.data}
          page={page}
          totalPages={totalPages}
          onPageChange={setPage}
          timezone={timezone}
          emptyMessage={t('fleets.noDrivers')}
          sort={listSort}
          isLoading={isLoading}
          isError={isError}
          onRetry={() => {
            void refetch();
          }}
          {...(isFleetUser ? { linkRows: false, visibility: FLEET_USER_MEMBER_COLUMNS } : {})}
          {...(isFleetUser
            ? {}
            : {
                extraColumn: {
                  header: t('fleets.billing.memberColumn'),
                  render: (driver) => {
                    const member = driver as FleetDriver;
                    const onAccount = member.accountBillingOptOut !== true;
                    return (
                      <Toggle
                        size="sm"
                        checked={onAccount}
                        disabled={
                          !canWrite ||
                          !canWritePayments ||
                          !hasAllSiteAccess ||
                          billingMutation.isPending
                        }
                        aria-label={t('fleets.billing.memberColumn')}
                        data-testid={`member-billing-${driver.id}`}
                        onCheckedChange={() => {
                          setBillingChange({ driverId: driver.id, optOut: onAccount });
                        }}
                      />
                    );
                  },
                },
              })}
          {...(canRemove
            ? {
                removeAccess: canRemove,
                onRemove: (driverId: string): void => {
                  // The name is kept: the list may be read again while the question is open.
                  const driver = response?.data.find((row) => row.id === driverId);
                  setRemoval({
                    driverId,
                    name: fleetMemberName(driver ?? { firstName: null, lastName: null }),
                  });
                },
              }
            : {})}
        />
        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      </TabPanel>

      {canReadInvitations && <FleetInvitationsCard fleetId={fleetId} canWrite={canInvite} />}
      {canInvite && (
        <FleetInviteDriverDialog fleetId={fleetId} open={inviteOpen} onOpenChange={setInviteOpen} />
      )}

      <ConfirmDialog
        open={billingChange != null}
        onOpenChange={(open) => {
          if (!open) setBillingChange(null);
        }}
        title={
          billingChange?.optOut === true
            ? t('fleets.billing.optOutTitle')
            : t('fleets.billing.optInTitle')
        }
        description={
          billingChange?.optOut === true
            ? t('fleets.billing.optOutConfirm')
            : t('fleets.billing.optInConfirm')
        }
        confirmLabel={t('common.confirm')}
        variant="default"
        isPending={billingMutation.isPending}
        onConfirm={() => {
          if (billingChange != null) billingMutation.mutate(billingChange);
          return false;
        }}
      />

      <ConfirmDialog
        open={removal != null}
        onOpenChange={(open) => {
          if (open) return;
          setRemoval(null);
          removeDriverMutation.reset();
        }}
        title={t('fleets.removeDriverTitle')}
        description={t('fleets.confirmRemoveDriver', { name: removal?.name ?? '' })}
        confirmLabel={t('fleets.removeDriver')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        isPending={removeDriverMutation.isPending}
        onConfirm={() => {
          if (removal != null) removeDriverMutation.mutate(removal.driverId);
          return false;
        }}
      >
        {removeDriverMutation.isError && <SaveError error={removeDriverMutation.error} />}
      </ConfirmDialog>
    </>
  );
}
