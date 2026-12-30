// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { connectorNeedsMaxPower } from '@evtivity/lib/connector-power';

/**
 * Under Max Power: for a NACS, GB/T or Tesla connector its power decides AC or
 * DC, and so which tariffs price it. A connector of the type "Other" always
 * counts as AC.
 */
export function MaxPowerKindHint({
  connectorType,
}: {
  connectorType: string | null | undefined;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  if (connectorType !== 'Unknown' && !connectorNeedsMaxPower(connectorType)) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {connectorType === 'Unknown' ? t('stations.otherTypeHint') : t('stations.maxPowerKindHint')}
    </p>
  );
}
