// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { INVOICE_PAGE_NUMBER_POSITIONS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { Radio } from '@/components/ui/radio';
import { Label } from '@/components/ui/label';

interface Props {
  document: InvoiceTemplateDocument;
  onChange: (document: InvoiceTemplateDocument) => void;
  disabled?: boolean;
}

/** The page number corner, as a 2 by 2 grid in the order the corners sit on the page. */
export function PageNumberField({
  document,
  onChange,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <fieldset className="space-y-2" data-testid="page-number-field">
      <legend className="text-sm font-medium leading-none">
        {t('invoiceTemplates.pageNumberPosition')}
      </legend>
      <p className="text-xs text-muted-foreground">
        {t('invoiceTemplates.pageNumberPositionHelp')}
      </p>
      <div className="grid max-w-sm grid-cols-2 items-start gap-2">
        {INVOICE_PAGE_NUMBER_POSITIONS.map((position) => (
          <Label
            key={position}
            className="font-normal leading-5 flex items-center gap-2 rounded-md border p-3"
          >
            <Radio
              name="invoice-page-number-position"
              value={position}
              checked={document.pageNumber.position === position}
              disabled={disabled}
              onChange={() => {
                onChange({ ...document, pageNumber: { position } });
              }}
            />
            {t(`invoiceTemplates.pageNumberPositions.${position}`)}
          </Label>
        ))}
      </div>
    </fieldset>
  );
}
