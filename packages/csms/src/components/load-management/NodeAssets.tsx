// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Tooltip } from '@/components/ui/tooltip';
import { supplyStateKey, supplyStateVariant, type NodeEnergyAsset } from './load-management-types';

/** The batteries and solar arrays connected at a node, with their supply state. */
export function NodeAssets({ assets }: { assets: NodeEnergyAsset[] }): React.JSX.Element | null {
  const { t } = useTranslation();
  if (assets.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {assets.map((asset) => (
        <Tooltip key={asset.id} content={t(supplyStateKey(asset.supply.state))}>
          <Badge className="normal-case" variant={supplyStateVariant(asset.supply.state)}>
            {asset.name}
          </Badge>
        </Tooltip>
      ))}
    </div>
  );
}
