// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  TARIFF_PRICE_DECIMALS,
  TARIFF_PRICE_MAX,
  tariffPriceProblem,
} from '@evtivity/lib/price-display';
import type { TFunction } from 'i18next';
import { formatNumber } from '@/lib/formatting';

/** The text at a price field for a price the API refuses, or null. */
export function tariffPriceError(value: string, t: TFunction): string | null {
  switch (tariffPriceProblem(value)) {
    case null:
      return null;
    case 'not_a_number':
      return t('validation.invalidNumber');
    case 'negative':
      return t('validation.numberNegative');
    case 'decimals':
      return t('validation.numberDecimals', { count: TARIFF_PRICE_DECIMALS });
    case 'too_high':
      return t('validation.max', { max: formatNumber(TARIFF_PRICE_MAX, TARIFF_PRICE_DECIMALS) });
  }
}
