// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { INVOICE_DESCRIPTION_PARTS } from '@evtivity/lib/invoice-template-document';
import type {
  InvoiceDescriptionPart,
  InvoiceTemplateDocument,
} from '@evtivity/lib/invoice-template-document';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MoveUpIconButton } from '@/components/move-up-icon-button';
import { MoveDownIconButton } from '@/components/move-down-icon-button';
import { moveItem } from './move-item';
import { FormField } from '@/components/ui/form-field';
import { templateTextError } from '@/lib/invoice-templates';

interface Props {
  document: InvoiceTemplateDocument;
  onChange: (document: InvoiceTemplateDocument) => void;
  /** The editor's save problems: the separator shows its own. */
  problems?: readonly string[];
  disabled?: boolean;
}

/**
 * What the Description column prints: the chosen parts in print order (move
 * up or down), then the others, and the separator between them. At least
 * one part stays chosen.
 */
export function DescriptionPartsField({
  document,
  onChange,
  problems = [],
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const { parts, separator } = document.description;
  const others = INVOICE_DESCRIPTION_PARTS.filter((p) => !parts.includes(p));
  const setParts = (next: InvoiceDescriptionPart[]): void => {
    onChange({ ...document, description: { ...document.description, parts: next } });
  };

  const row = (part: InvoiceDescriptionPart, index: number | null): React.JSX.Element => {
    const name = t(`invoiceTemplates.descriptionParts.${part}`);
    const id = `invoice-description-part-${part}`;
    const checked = index != null;
    return (
      <li key={part} className="flex flex-wrap items-center gap-3 p-3" data-testid={id}>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Checkbox
            id={id}
            checked={checked}
            disabled={disabled || (checked && parts.length === 1)}
            aria-label={t('invoiceTemplates.showPart', { name })}
            onChange={(e) => {
              if (e.target.checked) setParts([...parts, part]);
              else setParts(parts.filter((p) => p !== part));
            }}
          />
          <Label htmlFor={id} className="truncate">
            {name}
          </Label>
        </div>
        {index != null && (
          <div className="flex items-center gap-1">
            <MoveUpIconButton
              title={t('invoiceTemplates.moveUp')}
              disabled={disabled || index === 0}
              onClick={() => {
                setParts(moveItem(parts, index, -1));
              }}
            />
            <MoveDownIconButton
              title={t('invoiceTemplates.moveDown')}
              disabled={disabled || index === parts.length - 1}
              onClick={() => {
                setParts(moveItem(parts, index, 1));
              }}
            />
          </div>
        )}
      </li>
    );
  };

  return (
    <div className="space-y-4" data-testid="description-parts-field">
      <ul className="divide-y rounded-md border" data-testid="description-part-list">
        {parts.map((part, index) => row(part, index))}
        {others.map((part) => row(part, null))}
      </ul>
      <FormField
        id="invoice-description-separator"
        label={t('invoiceTemplates.descriptionSeparator')}
        help={t('invoiceTemplates.descriptionSeparatorHelp')}
        error={templateTextError(problems, 'description.separator', t)}
        className="max-w-xs"
      >
        <Input
          id="invoice-description-separator"
          value={separator}
          disabled={disabled}
          onChange={(e) => {
            onChange({
              ...document,
              description: { ...document.description, separator: e.target.value },
            });
          }}
        />
      </FormField>
    </div>
  );
}
