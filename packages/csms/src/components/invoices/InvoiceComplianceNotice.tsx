// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

const PROBLEM_LABELS = {
  seller_name_missing: 'invoices.compliance.problems.seller_name_missing',
  seller_address_missing: 'invoices.compliance.problems.seller_address_missing',
  seller_tax_id_missing: 'invoices.compliance.problems.seller_tax_id_missing',
  recipient_address_missing: 'invoices.compliance.problems.recipient_address_missing',
  service_period_missing: 'invoices.compliance.problems.service_period_missing',
  zero_rate_note_missing: 'invoices.compliance.problems.zero_rate_note_missing',
} as const;

function isKnownProblem(problem: string): problem is keyof typeof PROBLEM_LABELS {
  return Object.hasOwn(PROBLEM_LABELS, problem);
}

interface Props {
  problems: string[];
  /** The notice of the company settings (seller problems) or of one issued invoice. */
  scope: 'invoice' | 'settings';
}

/**
 * What an invoice lacks of the content German VAT law asks for (§ 14 UStG).
 * A warning only: invoices are issued anyway. Hidden in print.
 */
export function InvoiceComplianceNotice({ problems, scope }: Props): React.JSX.Element | null {
  const { t } = useTranslation();
  if (problems.length === 0) return null;
  return (
    <Alert
      variant="warning"
      className="print-hidden items-start"
      data-testid="invoice-compliance-notice"
    >
      <AlertTriangle className="mt-0.5" />
      <div>
        <AlertTitle>
          {scope === 'invoice'
            ? t('invoices.compliance.invoiceTitle')
            : t('invoices.compliance.settingsTitle')}
        </AlertTitle>
        <AlertDescription>
          <ul className="list-disc space-y-1 pl-4">
            {problems.filter(isKnownProblem).map((problem) => (
              <li key={problem}>{t(PROBLEM_LABELS[problem])}</li>
            ))}
          </ul>
        </AlertDescription>
      </div>
    </Alert>
  );
}
