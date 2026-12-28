// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useCanOpenPath } from '@/navigation/route-access';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Trash2 } from 'lucide-react';
import { CreateButton } from '@/components/create-button';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  VehiclesTable,
  VEHICLE_SORT_KEYS,
  type Vehicle,
  type VehicleSortKey,
} from '@/components/VehiclesTable';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { api } from '@/lib/api';
import { useHasPermission, useIsFleetUser } from '@/lib/auth';
import { useCanAddFleetMemberDirectly } from '@/components/fleet/use-fleet-member-add';
import { useListPage } from '@/hooks/use-list-page';

interface FleetVehiclesTabProps {
  fleetId: string;
  /** The user may add and remove members (see FleetDetail). */
  canManageMembers?: boolean;
  /** The fleet bills its members' sessions on account. */
  accountBillingEnabled?: boolean;
}

export function FleetVehiclesTab({
  fleetId,
  canManageMembers = true,
  accountBillingEnabled = false,
}: FleetVehiclesTabProps): React.JSX.Element {
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  // A fleet user has no driver or vehicle pages and never sees a VIN.
  const isFleetUser = useIsFleetUser();
  // Adding and removing a member vehicle's driver needs fleets:write (operators only).
  const canWriteFleets = useHasPermission('fleets:write');
  const canWriteMembers = canManageMembers && canWriteFleets;
  // Adding a vehicle adds its driver as a member: the same check as Add Driver.
  const canAddDirectly = useCanAddFleetMemberDirectly(canManageMembers, accountBillingEnabled);

  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const [removeDriverId, setRemoveDriverId] = useState<string | null>(null);
  const urlSort = useListSort(VEHICLE_SORT_KEYS);
  // A new sort starts again at page 1.
  const listSort: ListSort<VehicleSortKey> = {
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
    queryKey: ['fleets', fleetId, 'vehicles', page, limit, urlSort.params],
    queryFn: () =>
      api.get<{ data: Vehicle[]; total: number }>(
        `/v1/fleets/${fleetId}/vehicles?page=${String(page)}&limit=${String(limit)}${
          sortQuery === '' ? '' : `&${sortQuery}`
        }`,
      ),
  });

  const totalPages = pageCount(response?.total ?? 0);

  const removeDriverMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (driverId: string) => api.delete(`/v1/fleets/${fleetId}/drivers/${driverId}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['fleets', fleetId, 'drivers'] });
      void queryClient.invalidateQueries({ queryKey: ['fleets', fleetId, 'vehicles'] });
    },
  });

  return (
    <>
      <TabPanel
        title={t('fleets.vehicles')}
        description={isFleetUser ? undefined : t('fleets.addVehicleNote')}
        actions={
          canAddDirectly ? (
            <CreateButton
              access={canAddDirectly}
              label={t('fleets.addVehicle')}
              onClick={() => {
                void navigate(`/fleets/${fleetId}/vehicles/add`);
              }}
            />
          ) : undefined
        }
      >
        <VehiclesTable
          vehicles={response?.data}
          page={page}
          totalPages={totalPages}
          onPageChange={setPage}
          showDriver
          sort={listSort}
          isLoading={isLoading}
          isError={isError}
          onRetry={() => {
            void refetch();
          }}
          {...(isFleetUser
            ? { hideVin: true, plainDriver: true }
            : canOpen('/drivers')
              ? {
                  onRowClick: (vehicle: { id: string; driverId: string }): void => {
                    void navigate(`/drivers/${vehicle.driverId}/vehicles/${vehicle.id}`);
                  },
                }
              : { plainDriver: true })}
          {...(canWriteMembers
            ? {
                actionAccess: 'fleets:write' as const,
                onDelete: (vehicle: { driverId: string }): void => {
                  setRemoveDriverId(vehicle.driverId);
                },
              }
            : {})}
        />
      </TabPanel>

      <ConfirmDialog
        open={removeDriverId != null}
        onOpenChange={(open) => {
          if (!open) setRemoveDriverId(null);
        }}
        title={t('fleets.removeVehicle')}
        description={t('fleets.confirmRemoveVehicle')}
        confirmLabel={t('common.delete')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        isPending={removeDriverMutation.isPending}
        onConfirm={() => {
          if (removeDriverId != null) {
            removeDriverMutation.mutate(removeDriverId);
            setRemoveDriverId(null);
          }
        }}
      />
    </>
  );
}
