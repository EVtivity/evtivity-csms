// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { MoveUpIconButton } from '@/components/move-up-icon-button';
import { MoveDownIconButton } from '@/components/move-down-icon-button';
import { moveItem } from './move-item';

interface Props {
  document: InvoiceTemplateDocument;
  onChange: (document: InvoiceTemplateDocument) => void;
  disabled?: boolean;
}

/** The recipient details under the recipient's name, in print order: show or hide each, move it. */
export function RecipientFieldsList({
  document,
  onChange,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const fields = document.recipientFields;
  const set = (next: InvoiceTemplateDocument['recipientFields']): void => {
    onChange({ ...document, recipientFields: next });
  };
  return (
    <ul className="divide-y rounded-md border" data-testid="recipient-field-list">
      {fields.map((item, index) => {
        const name = t(`invoiceTemplates.recipientFields.${item.field}`);
        const id = `invoice-recipient-field-${item.field}`;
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
            {item.field === 'taxId' && !item.visible && (
              <p className="w-full text-xs text-muted-foreground sm:order-last">
                {t('invoiceTemplates.rules.recipientTaxIdNote')}
              </p>
            )}
            <div className="flex items-center gap-1">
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
