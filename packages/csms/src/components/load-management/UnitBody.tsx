// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { formatNumberUpTo } from '@/lib/formatting';
import { type UnitBudgetUnit } from './unit-budget-types';
import { FactPair } from './FactPair';
import { continuousLoadOrDefault, continuousLoadTerm } from './continuous-load';

/**
 * The facts of one unit in two columns: its kind, its fuse rating and phases
 * (or its power) and the share of it that load management uses. The limit profiles of its EVSEs show on the station pane.
 */
export function UnitBody({ unit }: { unit: UnitBudgetUnit }): React.JSX.Element {
  const { t } = useTranslation();
  const kindText =
    unit.chargingKind === 'mixed'
      ? t('loadManagement.unitBudgetMixed')
      : unit.chargingKind === 'dc'
        ? t('loadManagement.unitBudgetKindDc')
        : t('loadManagement.unitBudgetKindAc');

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FactPair label={t('loadManagement.kind')}>{t('loadManagement.kindUnit')}</FactPair>
        <FactPair label={t('loadManagement.unitBudgetKind')}>{kindText}</FactPair>
        {unit.chargingKind === 'ac' && (
          <FactPair label={t('loadManagement.unitBudget')}>
            {unit.budget == null ? (
              <Badge variant="outline" data-testid="unit-budget-value">
                {t('loadManagement.unitBudgetNone')}
              </Badge>
            ) : (
              <span data-testid="unit-budget-value">
                {formatNumberUpTo(unit.budget.maxCurrentA ?? 0, 1)} A
              </span>
            )}
          </FactPair>
        )}
        {unit.chargingKind === 'ac' && unit.budget != null && (
          <FactPair label={t('loadManagement.unitBudgetPhases')}>
            <span data-testid="unit-budget-phases">{unit.budget.phases}</span>
          </FactPair>
        )}
        {unit.chargingKind === 'dc' && (
          <FactPair label={t('loadManagement.unitBudgetMaxPower')}>
            {unit.budget == null
              ? t('common.na')
              : `${formatNumberUpTo(unit.budget.maxPowerKw ?? 0, 2)} kW`}
          </FactPair>
        )}
        {unit.budget != null && (
          <FactPair label={t('loadManagement.continuousLoad')}>
            <span data-testid="unit-budget-continuous-load">
              {continuousLoadTerm(t, continuousLoadOrDefault(unit.budget.continuousLoad))}
            </span>
          </FactPair>
        )}
      </div>
      <p className="text-sm text-muted-foreground">{t('loadManagement.unitLimitsOnStation')}</p>
    </div>
  );
}
