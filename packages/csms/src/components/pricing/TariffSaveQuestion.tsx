// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import { api } from '@/lib/api';
import { DEFAULT_TAX_BASIS } from '@evtivity/lib/price-display';
import { useCompanyTaxBasis } from '@/hooks/use-company-tax-basis';
import { formatDecimal, formatTaxPercent } from '@/lib/formatting';

/**
 * Prices above these amounts (company currency) are asked about once before a
 * save: they are far above any real tariff, so the usual cause is a slip.
 */
export const UNUSUAL_PRICE = Object.freeze({
  pricePerKwh: 100,
  pricePerMinute: 100,
  pricePerSession: 1000,
  idleFeePricePerMinute: 100,
  reservationFeePerMinute: 100,
});

export type TariffPrices = Record<keyof typeof UNUSUAL_PRICE, string>;

/** The prices above their usual limit. */
export function unusualPrices(prices: TariffPrices): Array<keyof TariffPrices> {
  return (Object.keys(UNUSUAL_PRICE) as Array<keyof TariffPrices>).filter(
    (key) => Number(prices[key]) > UNUSUAL_PRICE[key],
  );
}

interface GroupTariff {
  id: string;
  isDefault: boolean;
  taxRate: string | null;
}

/**
 * What to ask before a tariff is saved, one sentence each, none when nothing
 * is unusual: a price far above any real tariff, a tax rate below 1 percent, and a tariff without tax in a
 * pricing group whose default tariff has tax.
 */
export function useTariffQuestions(
  groupId: string,
  tariffId: string | null,
): (prices: TariffPrices, taxRate: string) => string[] {
  const { t } = useTranslation();
  const { currency } = useCompanyCurrency();
  const taxBasis = useCompanyTaxBasis() ?? DEFAULT_TAX_BASIS;
  const { data: tariffs } = useQuery({
    queryKey: ['tariffs', groupId],
    queryFn: () => api.get<GroupTariff[]>(`/v1/pricing-groups/${groupId}/tariffs`),
    enabled: groupId !== '',
  });
  const defaultRate = Number(
    tariffs?.find((tariff) => tariff.isDefault && tariff.id !== tariffId)?.taxRate ?? 0,
  );
  return (prices, taxRate) => {
    const questions = unusualPrices(prices).map((key) =>
      t('pricing.unusualPrice', {
        field: t(`pricing.${key}`, { context: taxBasis }),
        price: `${formatDecimal(prices[key])} ${currency ?? ''}`.trim(),
      }),
    );
    // Percent is typed now: 0.19 in the field is 0.19 %, not 19 %.
    if (Number(taxRate) > 0 && Number(taxRate) < 0.01) {
      questions.push(
        t('pricing.unusualTaxRate', {
          rate: t('invoices.taxRateValue', { rate: formatTaxPercent(Number(taxRate)) }),
        }),
      );
    }
    if (defaultRate > 0 && (taxRate.trim() === '' || Number(taxRate) === 0)) {
      questions.push(
        t('pricing.noTaxButDefaultHasTax', {
          rate: t('invoices.taxRateValue', { rate: formatTaxPercent(defaultRate) }),
        }),
      );
    }
    return questions;
  };
}

interface TariffSaveQuestionProps {
  /** The open questions; empty closes the dialog. */
  questions: string[];
  onClose: () => void;
  onSave: () => void;
}

/** Asks once before a tariff with unusual values is saved. */
export function TariffSaveQuestion({
  questions,
  onClose,
  onSave,
}: TariffSaveQuestionProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open={questions.length > 0}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('pricing.saveQuestionTitle')}
      description={questions.join(' ')}
      confirmLabel={t('pricing.saveAnyway')}
      variant="default"
      onConfirm={onSave}
    />
  );
}
