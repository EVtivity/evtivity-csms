// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { Card, CardContent } from '@/components/ui/card';
import { CreateButton } from '@/components/create-button';
import { DriverCombobox } from '@/components/driver-combobox';
import { EntityPickForm } from '@/components/entity-pick-form';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';

export function FleetAddDriver(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const [driver, setDriver] = useState<{ id: string; name: string } | null>(null);

  const addDriverMutation = useMutation({
    mutationFn: (driverId: string) => api.post(`/v1/fleets/${id ?? ''}/drivers`, { driverId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['fleets', id, 'drivers'] });
      void queryClient.invalidateQueries({ queryKey: ['fleets', id, 'vehicles'] });
      void navigate(`/fleets/${id ?? ''}?tab=drivers`);
    },
  });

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
