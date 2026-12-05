// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { INVOICE_SELLER_FIELD_PLACEMENTS } from '@evtivity/lib/invoice-template-document';
import type {
  InvoiceSellerFieldPlacement,
  InvoiceTemplateDocument,
} from '@evtivity/lib/invoice-template-document';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { MoveUpIconButton } from '@/components/move-up-icon-button';
import { MoveDownIconButton } from '@/components/move-down-icon-button';
import { moveItem } from './move-item';

interface Props {
  document: InvoiceTemplateDocument;
  onChange: (document: InvoiceTemplateDocument) => void;
  disabled?: boolean;
}

/** The seller details in print order: show or hide each, print it in the seller block or the footer, move it. */
export function SellerFieldsList({
  document,
  onChange,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const fields = document.sellerFields;
  const set = (next: InvoiceTemplateDocument['sellerFields']): void => {
    onChange({ ...document, sellerFields: next });
  };
  return (
    <ul className="divide-y rounded-md border" data-testid="seller-field-list">
      {fields.map((item, index) => {
        const name = t(`invoiceTemplates.sellerFields.${item.field}`);
        const id = `invoice-seller-field-${item.field}`;
        return (
          <li key={item.field} className="flex flex-wrap items-center gap-3 p-3" data-testid={id}>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Checkbox
                id={id}
                checked={item.visible}
                disabled={disabled}
                aria-label={t('invoiceTemplates.showField', { name })}
                onChange={(e) => {
                  const visible = e.target.checked;
                  set(fields.map((f, i) => (i === index ? { ...f, visible } : f)));
                }}
              />
              <Label htmlFor={id} className="truncate">
                {name}
              </Label>
            </div>
            <div className="flex items-center gap-1">
              <Select
                id={`${id}-placement`}
                className="w-auto"
                value={item.placement}
                disabled={disabled}
                aria-label={t('invoiceTemplates.sellerFieldPlacement', { name })}
                onChange={(e) => {
                  const placement = e.target.value as InvoiceSellerFieldPlacement;
                  set(fields.map((f, i) => (i === index ? { ...f, placement } : f)));
                }}
              >
                {INVOICE_SELLER_FIELD_PLACEMENTS.map((placement) => (
                  <option key={placement} value={placement}>
                    {t(`invoiceTemplates.sellerFieldPlacements.${placement}`)}
                  </option>
                ))}
              </Select>
              <MoveUpIconButton
                title={t('invoiceTemplates.moveUp')}
                disabled={disabled || index === 0}
                onClick={() => {
                  set(moveItem(fields, index, -1));
                }}
              />
              <MoveDownIconButton
                title={t('invoiceTemplates.moveDown')}
                disabled={disabled || index === fields.length - 1}
                onClick={() => {
                  set(moveItem(fields, index, 1));
                }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
