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
import { DriverCombobox } from '@/components/driver-combobox';
import { EntityPickForm } from '@/components/entity-pick-form';
import { LoadingLogo } from '@/components/loading-logo';
import { useFleetMemberAddAccess } from '@/components/fleet/use-fleet-member-add';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';

export function FleetAddDriver(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  // Reached by URL too: the same check as the fleet tab's add button.
  const addAccess = useFleetMemberAddAccess(id);
  const [driver, setDriver] = useState<{ id: string; name: string } | null>(null);

  const addDriverMutation = useCreateMutation({
    mutationFn: (driverId: string) => api.post(`/v1/fleets/${id ?? ''}/drivers`, { driverId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['fleets', id, 'drivers'] });
      void queryClient.invalidateQueries({ queryKey: ['fleets', id, 'vehicles'] });
      void navigate(`/fleets/${id ?? ''}?tab=drivers`);
    },
  });

  if (addAccess.isLoading) return <LoadingLogo />;
  if (!addAccess.canAdd) return <Navigate to={`/fleets/${id ?? ''}?tab=drivers`} replace />;

  return (
    <DetailPage backTo={`/fleets/${id ?? ''}?tab=drivers`} title={t('fleets.addDriver')}>
      <Card>
        <CardContent className="pt-6">
          <EntityPickForm
            id="fleet-add-driver"
            label={t('sessions.driver')}
            picked={driver != null}
            onSubmit={() => {
              if (driver != null) addDriverMutation.mutate(driver.id);
            }}
            action={
              <CreateButton
                type="submit"
                label={t('fleets.addDriver')}
                access={addAccess.canAdd}
                pending={addDriverMutation.isPending}
              />
            }
            error={
              addDriverMutation.isError ? getErrorMessage(addDriverMutation.error, t) : undefined
            }
          >
            {(field) => (
              <DriverCombobox
                id={field.id}
                invalid={field.invalid}
                aria-describedby={field['aria-describedby']}
                value={driver}
                onSelect={(next) => {
                  setDriver(next);
                  addDriverMutation.reset();
                }}
              />
            )}
          </EntityPickForm>
        </CardContent>
      </Card>
    </DetailPage>
  );
}
