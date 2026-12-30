// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { EditButton } from '@/components/edit-button';
import { InfoNote } from '@/components/ui/info-note';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { type CircuitStationStatus } from './CircuitStationTable';
import { UnitBudgetDialog } from './UnitBudgetDialog';
import { UnitRatingNotice, type UnitWithoutRatings } from './UnitRatingNotice';
import { UnitBody } from './UnitBody';
import { useStationUnits } from './use-station-units';
import { SiblingNavButtons } from './SiblingNavButtons';
import { infrastructureSiblings } from './infrastructure-siblings';
import { type InfrastructureSelection } from './load-management-types';

/** The card of one unit: its name, its Edit action and its budget facts. */
export function UnitCard({
  siteId,
  station,
  unitId,
  canWrite,
  unitsWithoutRatings,
  onSelect,
}: {
  siteId: string;
  station: CircuitStationStatus;
  unitId: string;
  canWrite: boolean;
  unitsWithoutRatings: readonly UnitWithoutRatings[];
  /** The tree's selection setter, for the previous and next unit arrows. */
  onSelect: (selection: InfrastructureSelection) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [editOpen, setEditOpen] = useState(false);
  const unitsQuery = useStationUnits(siteId, station);
  if (unitsQuery.isLoading || unitsQuery.isLoadingError) {
    return (
      <Card data-testid="infrastructure-detail">
        <CardContent className="pt-6">
          {unitsQuery.isLoadingError ? (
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
  const current: InfrastructureSelection = { kind: 'unit', id: unitId, stationId: station.id };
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
      <CardHeader
        variant="actions"
        actionsPosition="wrap"
        title={unit.name}
        actions={
          canWrite &&
          unit.chargingKind !== 'mixed' && (
            <EditButton
              access={canWrite}
              label={t('common.edit')}
              onClick={() => {
                setEditOpen(true);
              }}
            />
          )
        }
        titleAside={
          <SiblingNavButtons
            siblings={infrastructureSiblings(
              current,
              [],
              [],
              [],
              (unitsQuery.data?.units ?? []).map((u) => u.unitId),
            )}
            current={current}
            onSelect={onSelect}
          />
        }
      />
      <CardContent className="space-y-3">
        {unit.budget?.kind === 'ac' && unit.chargingKind === 'dc' && (
          <InfoNote tone="warning">{t('loadManagement.unitBudgetAcOnDc')}</InfoNote>
        )}
        <UnitRatingNotice units={unitsWithoutRatings.filter((u) => u.unitId === unitId)} />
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
