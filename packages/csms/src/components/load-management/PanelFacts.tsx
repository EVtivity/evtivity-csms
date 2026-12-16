// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { formatNumber } from '@/lib/formatting';
import { AllocationBar } from './AllocationBar';
import { FactPair } from './FactPair';
import { FactRow } from './FactRow';
import { NodeAssets } from './NodeAssets';
import { NodeLoadBars } from './NodeLoadBars';
import { type DetailNode } from './infrastructure-detail-tree';
import { panelCapacityFormula } from './infrastructure-formulas';

/** The facts of a panel, plus its load bars, assets and its circuits. */
export function PanelFacts({ node }: { node: DetailNode }): React.JSX.Element {
  const { t } = useTranslation();
  const capacityTip = panelCapacityFormula(t, node);
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FactPair label={t('loadManagement.kind')}>{t('loadManagement.kindPanel')}</FactPair>
        <FactPair label={t('loadManagement.breakerRating')}>{node.breakerRatingAmps}A</FactPair>
        <FactPair label={t('loadManagement.voltage')}>{node.voltageV}V</FactPair>
        <FactPair label={t('loadManagement.phases')}>{node.phases}</FactPair>
      </div>
      {node.localController != null && (
        <FactRow label={t('loadManagement.localControllerZone')}>
          <Badge variant="secondary">
            {t('loadManagement.managedByLocalController', { name: node.localController })}
          </Badge>
        </FactRow>
      )}
      <FactRow label={t('loadManagement.capacity')} tip={capacityTip}>
        <span className="tabular-nums">{`${formatNumber(node.maxContinuousKw, 1)} kW`}</span>
        {node.totalConnectedKw > node.maxContinuousKw && (
          <Badge variant="warning" className="ml-2">
            {`${t('loadManagement.oversubscribed')} ${formatNumber(node.totalConnectedKw / node.maxContinuousKw, 2)}x`}
          </Badge>
        )}
      </FactRow>
      <AllocationBar value={node.currentDrawKw} limit={node.maxContinuousKw} />
      <NodeLoadBars node={node} />
      <NodeAssets assets={node.energyAssets ?? []} />
    </>
  );
}
