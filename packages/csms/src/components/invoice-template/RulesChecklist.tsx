// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, AlertTriangle, CheckCircle2, Clock, MinusCircle } from 'lucide-react';
import { formatCurrencyAmount } from '@evtivity/lib/currency';
import { invoiceRulesChecklist, resolveInvoiceRulesProfile } from '@evtivity/lib/invoice-rules';
import type {
  InvoiceRuleCondition,
  InvoiceRuleResult,
  InvoiceTemplateFacts,
} from '@evtivity/lib/invoice-rules';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { Badge } from '@/components/ui/badge';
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

function StatusIcon({ result }: { result: InvoiceRuleResult }): React.JSX.Element {
  switch (result.status) {
    case 'shown':
      return <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />;
    case 'missing':
      return result.blocking ? (
        <AlertCircle className="h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
      ) : (
        <AlertTriangle className="h-4 w-4 shrink-0 text-warning-text" aria-hidden="true" />
      );
    case 'conditional':
      return <Clock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />;
    case 'notRequired':
      return <MinusCircle className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />;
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
      <ul className="divide-y rounded-md border" aria-label={t('invoiceTemplates.rules.checklist')}>
        {results.map((result) => (
          <li
            key={result.key}
            className="flex items-start gap-3 p-3"
            data-testid={`rules-item-${result.key}`}
            data-status={result.status}
          >
            <StatusIcon result={result} />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">
                  {t(`invoiceTemplates.rules.items.${result.key}`)}
                </span>
                <Badge variant={result.severity === 'refuse' ? 'secondary' : 'outline'}>
                  {t(`invoiceTemplates.rules.severity.${result.severity}`)}
                </Badge>
                <span
                  className={
                    result.blocking ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'
                  }
                >
                  {t(`invoiceTemplates.rules.status.${result.status}`)}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">{condition(result.condition)}</p>
              <p className="text-xs text-muted-foreground wrap-anywhere">
                {t('invoiceTemplates.rules.source', { source: result.source })}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
