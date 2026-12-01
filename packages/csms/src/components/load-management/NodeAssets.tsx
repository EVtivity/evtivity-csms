// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { supplyStateKey, supplyStateVariant, type NodeEnergyAsset } from './load-management-types';

/** The batteries and solar arrays connected at a node, with their supply state. */
export function NodeAssets({ assets }: { assets: NodeEnergyAsset[] }): React.JSX.Element | null {
  const { t } = useTranslation();
  if (assets.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {assets.map((asset) => (
        <Badge
          key={asset.id}
          variant={supplyStateVariant(asset.supply.state)}
          title={t(supplyStateKey(asset.supply.state))}
        >
          {asset.name}
        </Badge>
      ))}
    </div>
  );
}
