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
import { capacityValue } from './infrastructure-detail-format';
import { type DetailNode } from './infrastructure-detail-tree';

/** The facts of a panel, plus its load bars, assets and its circuits. */
export function PanelFacts({ node }: { node: DetailNode }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FactPair label={t('loadManagement.kind')}>{t('loadManagement.kindPanel')}</FactPair>
        <FactPair label={t('loadManagement.breakerRating')}>{node.breakerRatingAmps}A</FactPair>
        <FactPair label={t('loadManagement.voltage')}>{node.voltageV}V</FactPair>
        <FactPair label={t('loadManagement.phases')}>{node.phases}</FactPair>
      </div>
      <FactRow label={t('loadManagement.capacity')}>
        {capacityValue(t, node)}
        {node.totalConnectedKw > node.maxContinuousKw && (
          <Badge variant="warning" className="ml-2">
            {t('loadManagement.oversubscribed')}{' '}
            {formatNumber(node.totalConnectedKw / node.maxContinuousKw, 2)}x
          </Badge>
        )}
      </FactRow>
      <AllocationBar currentKw={node.currentDrawKw} limitKw={node.maxContinuousKw} />
      <NodeLoadBars node={node} />
      <NodeAssets assets={node.energyAssets ?? []} />
    </>
  );
}
