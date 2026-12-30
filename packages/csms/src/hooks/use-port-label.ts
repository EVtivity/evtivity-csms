// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useConnectorTypeLabel } from '@/hooks/use-connector-type-label';
import { formatConnectorPowerKw } from '@/lib/connector-rating';

interface Port {
  /** The EVSE number, with the connector (`1-2`) only where the EVSE has several. */
  id: number | string;
  connectorType?: string | null | undefined;
  maxPowerKw?: number | string | null | undefined;
}

/** "Port 1: Type 2 (22 kW)": how every reservation page and form names what it reserves. */
export function usePortLabel(): (port: Port) => string {
  const { t } = useTranslation();
  const typeLabel = useConnectorTypeLabel();
  return useCallback(
    ({ id, connectorType, maxPowerKw }: Port) => {
      const type = connectorType != null ? `: ${typeLabel(connectorType)}` : '';
      const power = maxPowerKw != null ? ` (${formatConnectorPowerKw(Number(maxPowerKw))} kW)` : '';
      return `${t('stations.port', { id })}${type}${power}`;
    },
    [t, typeLabel],
  );
}
