// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { api } from '@/lib/api';

const NAMED = 10;

/**
 * Names the online target stations load management controls, before a push: it sets
 * the limit of each session there, so the lower of the two limits applies and
 * the pushed limit alone does not decide.
 */
export function LoadManagedStationsNote({
  templateId,
}: {
  templateId: string;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const { data } = useQuery({
    queryKey: ['smart-charging-templates', templateId, 'matching-stations', 'load-managed'],
    queryFn: () =>
      api.get<{ data: { id: string; stationId: string }[]; total: number }>(
        `/v1/smart-charging/templates/${templateId}/matching-stations?loadManaged=true&status=online&limit=${String(NAMED)}`,
      ),
    enabled: templateId !== '',
  });
  if (data == null || data.total === 0) return null;
  const names = data.data.map((s) => s.stationId).join(', ');
  return (
    <Alert variant="warning">
      <AlertTriangle className="h-4 w-4" aria-hidden="true" />
      <AlertDescription>
        {data.total > data.data.length
          ? t('smartCharging.loadManagedStationsMore', {
              stations: names,
              count: data.total - data.data.length,
            })
          : t('smartCharging.loadManagedStations', { stations: names })}
      </AlertDescription>
    </Alert>
  );
}
