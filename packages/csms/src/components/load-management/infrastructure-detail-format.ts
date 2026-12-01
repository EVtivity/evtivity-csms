// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { formatNumber } from '@/lib/formatting';

/** The draw merged into a capacity value: "213.8 kW · draw 0.0 kW (0%)". */
export function capacityValue(
  t: TFunction,
  node: {
    currentDrawKw: number;
    maxContinuousKw: number;
  },
): string {
  const percent =
    node.maxContinuousKw > 0 ? Math.round((node.currentDrawKw / node.maxContinuousKw) * 100) : 0;
  return `${formatNumber(node.maxContinuousKw, 1)} kW · ${t('loadManagement.capacityDraw', {
    kw: formatNumber(node.currentDrawKw, 1),
    percent: String(percent),
  })}`;
}
