// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { formatCurrencyAmount } from '@evtivity/lib/currency';
import { invoiceRulesChecklist, resolveInvoiceRulesProfile } from '@evtivity/lib/invoice-rules';
import type {
  InvoiceRuleCondition,
  InvoiceRuleResult,
  InvoiceTemplateFacts,
} from '@evtivity/lib/invoice-rules';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { Badge } from '@/components/ui/badge';
import { CheckList, type CheckListState } from '@/components/ui/check-list';
import { uiLocale } from '@/lib/formatting';

interface Props {
  document: InvoiceTemplateDocument;
  companyCountry: string | null;
  /** What the save knows: an active 0 % tariff and the company currency. */
  facts: InvoiceTemplateFacts;
}

function conditionKey(condition: InvoiceRuleCondition): string {
  if (condition.kind === 'fullInvoice' && condition.zeroRateNeedsFull === true) {
    return 'fullInvoiceZero';
  }
  return condition.kind;
}

function checkState(result: InvoiceRuleResult): CheckListState {
  switch (result.status) {
    case 'shown':
      return 'ok';
    case 'missing':
      return result.blocking ? 'problem' : 'warning';
    case 'conditional':
      return 'conditional';
    case 'notRequired':
      return 'not_needed';
  }
}

/** Every item of the template's rules profile, checked live against the draft, with its condition and legal source. */
export function RulesChecklist({ document, companyCountry, facts }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const profile = useMemo(
    () => resolveInvoiceRulesProfile(document.rulesProfile, companyCountry),
    [document.rulesProfile, companyCountry],
  );
  const { zeroRateTariffActive, currency } = facts;
  const results = useMemo(
    () => invoiceRulesChecklist(document, profile, undefined, { zeroRateTariffActive, currency }),
    [document, profile, zeroRateTariffActive, currency],
  );
  const condition = (c: InvoiceRuleCondition): string => {
    const key = `invoiceTemplates.rules.conditions.${conditionKey(c)}`;
    return 'limit' in c
      ? t(key as never, {
          limit: formatCurrencyAmount(c.limit.cents, c.limit.currency, uiLocale()),
        })
      : t(key as never);
  };
  return (
    <div className="space-y-3" data-testid="rules-checklist">
      <p className="text-sm font-medium">
        {t('invoiceTemplates.rules.resolved', {
          profile: t(`invoiceTemplates.rules.profiles.${profile.id}`),
        })}
      </p>
      <CheckList
        divided
        aria-label={t('invoiceTemplates.rules.checklist')}
        items={results.map((result) => ({
          id: result.key,
          state: checkState(result),
          testId: `rules-item-${result.key}`,
          text: (
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{t(`invoiceTemplates.rules.items.${result.key}`)}</span>
              <Badge variant={result.severity === 'refuse' ? 'secondary' : 'outline'}>
                {t(`invoiceTemplates.rules.severity.${result.severity}`)}
              </Badge>
              <span className={result.blocking ? 'text-destructive' : 'text-muted-foreground'}>
                {t(`invoiceTemplates.rules.status.${result.status}`)}
              </span>
            </span>
          ),
          detail: (
            <div className="space-y-1">
              <p>{condition(result.condition)}</p>
              <p>{t('invoiceTemplates.rules.source', { source: result.source })}</p>
            </div>
          ),
        }))}
      />
    </div>
  );
}
