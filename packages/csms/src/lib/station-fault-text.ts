// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import type { StationFault } from '@/hooks/use-station-faults';

/** `HighTemperature` as words, for a code without a translation (a manufacturer's own). */
function codeWords(code: string): string {
  return code.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
}

/** The cause of a fault in words, with the value or text the station sent: `High Temperature (95.0)`. */
export function stationFaultText(fault: StationFault, t: TFunction): string {
  const cause =
    fault.code == null
      ? t('stations.faultCodes.none')
      : t(`stations.faultCodes.${fault.code}`, { defaultValue: codeWords(fault.code) });
  return fault.detail != null ? `${cause} (${fault.detail})` : cause;
}
