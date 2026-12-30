// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { formatDecimal } from '@/lib/formatting';
import type { TariffRestrictions } from '@/lib/tariff-restrictions';

/** One tariff of `GET /v1/pricing-groups/:id/schedule`. */
export interface TariffScheduleItem {
  id: string;
  name: string;
  pricePerKwh: string | null;
  pricePerMinute: string | null;
  pricePerSession: string | null;
  idleFeePricePerMinute: string | null;
  reservationFeePerMinute: string | null;
  taxRate: string | null;
  restrictions: TariffRestrictions | null;
  priority: number;
  isDefault: boolean;
  isCurrent: boolean;
  currentFor?: Array<'ac' | 'dc'>;
  currentAtSomeSites?: boolean;
}

/** Everything a tariff charges, in one line; Free only when it charges nothing at all. */
export function tariffCostFormula(
  item: Pick<
    TariffScheduleItem,
    | 'pricePerKwh'
    | 'pricePerMinute'
    | 'pricePerSession'
    | 'idleFeePricePerMinute'
    | 'reservationFeePerMinute'
  >,
  t: TFunction,
  currency: string | undefined,
): string {
  const parts: string[] = [];
  const add = (
    key: 'energy' | 'time' | 'session' | 'idle' | 'reservation',
    price: string | null,
  ): void => {
    if (price == null || Number(price) === 0) return;
    parts.push(t(`pricing.costParts.${key}`, { price: formatDecimal(price) }));
  };
  add('energy', item.pricePerKwh);
  add('time', item.pricePerMinute);
  add('session', item.pricePerSession);
  add('idle', item.idleFeePricePerMinute);
  add('reservation', item.reservationFeePerMinute);
  if (parts.length === 0) return t('pricing.free');
  return `${currency != null ? `${currency} ` : ''}${parts.join(' + ')}`;
}
