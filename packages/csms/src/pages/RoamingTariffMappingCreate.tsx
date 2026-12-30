// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { Card, CardContent } from '@/components/ui/card';
import {
  EMPTY_TARIFF_MAPPING,
  TariffMappingFields,
  tariffMappingBody,
  tariffMappingErrors,
  tariffMappingFormValues,
} from '@/components/roaming/TariffMappingFields';
import type {
  TariffMappingBody,
  TariffMappingValues,
} from '@/components/roaming/TariffMappingFields';
import { api } from '@/lib/api';
import { useFormErrors } from '@/hooks/use-form-errors';
import { useCreatedToast } from '@/components/saved-message';
import { SaveError } from '@/components/ui/field-error';

interface TariffMapping {
  id: number;
}

export function RoamingTariffMappingCreate(): React.JSX.Element {
  const { t } = useTranslation();
  const createdToast = useCreatedToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [values, setValues] = useState<TariffMappingValues>(EMPTY_TARIFF_MAPPING);
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const createMutation = useCreateMutation({
    mutationFn: (body: TariffMappingBody) =>
      api.post<TariffMapping>('/v1/ocpi/tariff-mappings', body),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['ocpi-tariff-mappings'] });
      createdToast();
      void navigate(`/roaming/tariffs/${String(created.id)}`);
    },
  });

  const clientErrors = tariffMappingErrors(values, t);
  const { errors, saveError } = useFormErrors(
    createMutation,
    clientErrors,
    tariffMappingFormValues(values),
  );

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    createMutation.mutate(tariffMappingBody(values));
  }

  return (
    <DetailPage backTo="/roaming/tariffs" title={t('roaming.tariffs.createMapping')}>
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <TariffMappingFields
              idPrefix="mapping"
              values={values}
              onChange={setValues}
              errors={hasSubmitted ? errors : {}}
            />
            {createMutation.isError && <SaveError error={saveError} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  void navigate('/roaming/tariffs');
                }}
              />
              <CreateButton
                access="roaming:write"
                label={t('common.create')}
                type="submit"
                disabled={createMutation.isPending}
              />
            </div>
          </form>
        </CardContent>
      </Card>
    </DetailPage>
  );
}
