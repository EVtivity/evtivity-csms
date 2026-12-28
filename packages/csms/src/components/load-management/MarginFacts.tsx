// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { formatNumber } from '@/lib/formatting';
import { AllocationBar } from './AllocationBar';
import { FactRow } from './FactRow';
import { limitAfterMargin } from './safety-margin';
import type { DetailNode } from './infrastructure-detail-tree';

/** The safety margin of a panel or transformer, the limit it leaves, and the one bar of the load against it, with the credit. */
export function MarginFacts({ node }: { node: DetailNode }): React.JSX.Element {
  const { t } = useTranslation();
  const limitKw = limitAfterMargin(node);
  return (
    <>
      {node.safetyMarginKw > 0 && (
        <>
          <FactRow label={t('loadManagement.safetyMargin')}>
            <span className="tabular-nums">{`${formatNumber(node.safetyMarginKw, 1)} kW`}</span>
          </FactRow>
          <FactRow label={t('loadManagement.limitAfterMargin')}>
            <span className="tabular-nums">{`${formatNumber(limitKw, 1)} kW`}</span>
          </FactRow>
        </>
      )}
      <AllocationBar
        value={node.currentDrawKw}
        limit={limitKw}
        max={node.maxContinuousKw}
        creditKw={node.supplyCreditKw ?? 0}
      />
    </>
  );
}
