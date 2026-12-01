// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EditButton } from '@/components/edit-button';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { type CircuitStationStatus } from './CircuitStationTable';
import { UnitBudgetDialog } from './UnitBudgetDialog';
import { UnitBody } from './UnitBody';
import { useStationUnits } from './use-station-units';

/** The card of one unit: its name, its Edit action and its budget facts. */
export function UnitCard({
  siteId,
  station,
  unitId,
  canWrite,
}: {
  siteId: string;
  station: CircuitStationStatus;
  unitId: string;
  canWrite: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [editOpen, setEditOpen] = useState(false);
  const unitsQuery = useStationUnits(siteId, station);
  if (unitsQuery.isLoading || unitsQuery.isError) {
    return (
      <Card data-testid="infrastructure-detail">
        <CardContent className="pt-6">
          {unitsQuery.isError ? (
            <ErrorState
              onRetry={() => {
                void unitsQuery.refetch();
              }}
            />
          ) : (
            <LoadingState />
          )}
        </CardContent>
      </Card>
    );
  }
  const unit = unitsQuery.data?.units.find((u) => u.unitId === unitId);
  if (unit == null) {
    return (
      <Card>
        <CardContent className="pt-6">
          <EmptyState>{t('loadManagement.selectItem')}</EmptyState>
        </CardContent>
      </Card>
    );
  }
  return (
    <Card data-testid="infrastructure-detail">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="min-w-0 truncate">{unit.name}</CardTitle>
        {canWrite && unit.chargingKind !== 'mixed' && (
          <EditButton
            label={t('common.edit')}
            onClick={() => {
              setEditOpen(true);
            }}
          />
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        <UnitBody unit={unit} />
      </CardContent>
      {editOpen && (
        <UnitBudgetDialog
          siteId={siteId}
          stationId={station.id}
          unit={unit}
          defaultPhases={unitsQuery.data?.defaultPhases ?? null}
          open
          onClose={() => {
            setEditOpen(false);
          }}
        />
      )}
    </Card>
  );
}
