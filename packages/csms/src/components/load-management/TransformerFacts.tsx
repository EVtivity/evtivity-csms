// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { formatNumber } from '@/lib/formatting';
import { formatKva, type TransformerItem } from './load-management-types';
import { AllocationBar } from './AllocationBar';
import { FactPair } from './FactPair';
import { FactRow } from './FactRow';
import { NodeAssets } from './NodeAssets';
import { NodeLoadBars } from './NodeLoadBars';
import { type DetailNode } from './infrastructure-detail-tree';
import { transformerCapacityFormula } from './infrastructure-formulas';

/** The facts of a transformer in two columns, plus its load bars and assets. */
export function TransformerFacts({
  transformer,
  node,
}: {
  transformer: TransformerItem;
  node: DetailNode | null;
}): React.JSX.Element {
  const { t } = useTranslation();
  const capacityTip = transformerCapacityFormula(t, transformer);
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FactPair label={t('loadManagement.kind')}>{t('loadManagement.kindTransformer')}</FactPair>
        <FactPair label={t('loadManagement.transformerKind')}>
          {transformer.kind === 'step_down'
            ? t('loadManagement.kindStepDown')
            : t('loadManagement.kindService')}
        </FactPair>
        <FactPair label={t('loadManagement.ratedKva')}>
          {transformer.ratedKva != null ? (
            formatKva(transformer.ratedKva)
          ) : (
            <Badge variant="warning">{t('loadManagement.ratedKvaUnknown')}</Badge>
          )}
        </FactPair>
        <FactPair label={t('loadManagement.powerFactor')}>
          {formatNumber(transformer.powerFactor, 2)}
        </FactPair>
        <FactPair label={t('loadManagement.loadingLimit')}>
          {transformer.loadingLimitPercent}%
        </FactPair>
        <FactPair label={t('loadManagement.phases')}>{transformer.phases}</FactPair>
        {transformer.secondaryVoltageV != null && (
          <FactPair label={t('loadManagement.voltage')}>{transformer.secondaryVoltageV}V</FactPair>
        )}
      </div>
      {node != null && (
        <>
          <FactRow label={t('loadManagement.capacity')} tip={capacityTip}>
            <span className="tabular-nums">{`${formatNumber(node.maxContinuousKw, 1)} kW`}</span>
          </FactRow>
          <AllocationBar value={node.currentDrawKw} limit={node.maxContinuousKw} />
          <NodeLoadBars node={node} />
          <NodeAssets assets={node.energyAssets ?? []} />
        </>
      )}
    </>
  );
}
