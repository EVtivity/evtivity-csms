// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { Card, CardContent } from '@/components/ui/card';
import { CreateButton } from '@/components/create-button';
import { EntityPickForm } from '@/components/entity-pick-form';
import { StationCombobox, type StationSelection } from '@/components/station-combobox';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';

export function FleetAddStation(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const [station, setStation] = useState<StationSelection | null>(null);

  const addStationMutation = useCreateMutation({
    mutationFn: (stationId: string) => api.post(`/v1/fleets/${id ?? ''}/stations`, { stationId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['fleets', id, 'stations'] });
      void navigate(`/fleets/${id ?? ''}?tab=stations`);
    },
  });

  return (
    <DetailPage backTo={`/fleets/${id ?? ''}?tab=stations`} title={t('fleets.addStation')}>
      <Card>
        <CardContent className="pt-6">
          <EntityPickForm
            id="fleet-add-station"
            label={t('sessions.station')}
            picked={station != null}
            onSubmit={() => {
              if (station != null) addStationMutation.mutate(station.id);
            }}
            action={
              <CreateButton
                type="submit"
                label={t('fleets.addStation')}
                access="fleets:write"
                pending={addStationMutation.isPending}
              />
            }
            error={
              addStationMutation.isError ? getErrorMessage(addStationMutation.error, t) : undefined
            }
          >
            {(field) => (
              <StationCombobox
                id={field.id}
                invalid={field.invalid}
                aria-describedby={field['aria-describedby']}
                value={station}
                onSelect={(next) => {
                  setStation(next);
                  addStationMutation.reset();
                }}
              />
            )}
          </EntityPickForm>
        </CardContent>
      </Card>
    </DetailPage>
  );
}
