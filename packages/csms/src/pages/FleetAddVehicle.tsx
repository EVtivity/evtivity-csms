// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { Navigate, useParams, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { Card, CardContent } from '@/components/ui/card';
import { CreateButton } from '@/components/create-button';
import { EntityCombobox } from '@/components/entity-combobox';
import { EntityPickForm } from '@/components/entity-pick-form';
import { LoadingLogo } from '@/components/loading-logo';
import { useFleetMemberAddAccess } from '@/components/fleet/use-fleet-member-add';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';

interface SearchableVehicle {
  id: string;
  driverId: string;
  driverName: string;
  make: string | null;
  model: string | null;
  year: string | null;
  licensePlate: string | null;
}

function vehicleName(vehicle: SearchableVehicle): string {
  return [vehicle.make, vehicle.model].filter((part) => part != null && part !== '').join(' ');
}

export function FleetAddVehicle(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  // Reached by URL too: the same check as the fleet tab's add button.
  const addAccess = useFleetMemberAddAccess(id);
  const [vehicle, setVehicle] = useState<SearchableVehicle | null>(null);

  // Adding a vehicle adds its driver to the fleet, with every vehicle of that driver.
  const addDriverMutation = useCreateMutation({
    mutationFn: (driverId: string) => api.post(`/v1/fleets/${id ?? ''}/drivers`, { driverId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['fleets', id, 'drivers'] });
      void queryClient.invalidateQueries({ queryKey: ['fleets', id, 'vehicles'] });
      void navigate(`/fleets/${id ?? ''}?tab=vehicles`);
    },
  });

  if (addAccess.isLoading) return <LoadingLogo />;
  if (!addAccess.canAdd) return <Navigate to={`/fleets/${id ?? ''}?tab=vehicles`} replace />;

  return (
    <DetailPage backTo={`/fleets/${id ?? ''}?tab=vehicles`} title={t('fleets.addVehicle')}>
      <Card>
        <CardContent className="pt-6">
          <EntityPickForm
            id="fleet-add-vehicle"
            label={t('vehicles.vehicle')}
            picked={vehicle != null}
            onSubmit={() => {
              if (vehicle != null) addDriverMutation.mutate(vehicle.driverId);
            }}
            action={
              <CreateButton
                type="submit"
                label={t('fleets.addVehicle')}
                access={addAccess.canAdd}
                pending={addDriverMutation.isPending}
              />
            }
            error={
              addDriverMutation.isError ? getErrorMessage(addDriverMutation.error, t) : undefined
            }
          >
            {(field) => (
              <EntityCombobox<SearchableVehicle>
                id={field.id}
                invalid={field.invalid}
                aria-describedby={field['aria-describedby']}
                value={vehicle?.id ?? ''}
                valueLabel={vehicle == null ? null : vehicleName(vehicle)}
                onChange={(_vehicleId, next) => {
                  setVehicle(next);
                  addDriverMutation.reset();
                }}
                placeholder={t('fleets.searchVehiclesPlaceholder')}
                queryKey="fleets"
                source="/fleets"
                listPath={`/v1/fleets/${id ?? ''}/vehicles/available`}
                listResponse="array"
                getLabel={vehicleName}
                renderItem={(item) => (
                  <>
                    <span className="font-medium">{vehicleName(item)}</span>
                    {item.year != null && (
                      <>
                        {' '}
                        <span className="ml-2 text-muted-foreground">{item.year}</span>
                      </>
                    )}
                    {item.licensePlate != null && (
                      <>
                        {' '}
                        <span className="ml-2 text-muted-foreground">{item.licensePlate}</span>
                      </>
                    )}{' '}
                    <span className="ml-2 text-muted-foreground">{item.driverName}</span>
                  </>
                )}
              />
            )}
          </EntityPickForm>
        </CardContent>
      </Card>
    </DetailPage>
  );
}
