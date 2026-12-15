// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import {
  INVOICE_COLUMN_ALIGNS,
  INVOICE_COLUMN_MAX_DECIMALS,
  INVOICE_COLUMN_SIZES,
  INVOICE_NUMBER_COLUMNS,
  INVOICE_UNIT_COLUMNS,
} from '@evtivity/lib/invoice-template-document';
import type {
  InvoiceColumnFormat,
  InvoiceTableColumn,
  SessionTableColumn,
} from '@evtivity/lib/invoice-template-document';
import {
  INVOICE_COLUMN_MAX_WEIGHT,
  INVOICE_COLUMN_START_WEIGHT,
} from '@evtivity/lib/invoice-table-layout';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { AddIconButton } from '@/components/add-icon-button';
import { MinusIconButton } from '@/components/minus-icon-button';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { FormField } from '@/components/ui/form-field';
import { RadioField } from '@/components/ui/radio-field';

interface Props {
  column: InvoiceTableColumn;
  onChange: (column: InvoiceTableColumn) => void;
  disabled?: boolean;
}

const DECIMAL_CHOICES = Array.from({ length: INVOICE_COLUMN_MAX_DECIMALS + 1 }, (_, i) => i);

/** Width, alignment and text format of one line table column. */
export function ColumnFormatFields({
  column,
  onChange,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const id = `invoice-column-${column.key}`;
  const setFormat = (format: Partial<InvoiceColumnFormat>): void => {
    onChange({ ...column, format: { ...column.format, ...format } });
  };
  const weight = column.width === 'auto' ? INVOICE_COLUMN_START_WEIGHT : column.width;
  const setWidth = (next: number): void => {
    onChange({ ...column, width: Math.min(INVOICE_COLUMN_MAX_WEIGHT, Math.max(1, next)) });
  };
  const key = column.key as SessionTableColumn;
  const numeric = column.key !== 'custom' && INVOICE_NUMBER_COLUMNS.includes(key);
  const withUnit = column.key !== 'custom' && INVOICE_UNIT_COLUMNS.includes(key);

  return (
    <div className="space-y-4 pt-3" data-testid={`${id}-format`}>
      <div className="space-y-2">
        <span className="text-sm font-medium" id={`${id}-width-label`}>
          {t('invoiceTemplates.columnFormat.width')}
        </span>
        <div className="flex items-center gap-2" aria-labelledby={`${id}-width-label`}>
          <MinusIconButton
            title={t('invoiceTemplates.columnFormat.narrower')}
            disabled={disabled || (column.width !== 'auto' && column.width <= 1)}
            onClick={() => {
              setWidth(weight - 1);
            }}
          />
          <span className="min-w-12 text-center text-sm" data-testid={`${id}-width`}>
            {column.width === 'auto'
              ? t('invoiceTemplates.columnFormat.widthAuto')
              : String(column.width)}
          </span>
          <AddIconButton
            access="local"
            title={t('invoiceTemplates.columnFormat.wider')}
            disabled={
              disabled || (column.width !== 'auto' && column.width >= INVOICE_COLUMN_MAX_WEIGHT)
            }
            onClick={() => {
              setWidth(weight + 1);
            }}
          />
          {column.width !== 'auto' && (
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                onChange({ ...column, width: 'auto' });
              }}
            >
              {t('invoiceTemplates.columnFormat.resetWidth')}
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {t('invoiceTemplates.columnFormat.widthHelp')}
        </p>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium leading-none">
          {t('invoiceTemplates.columnFormat.align')}
        </legend>
        <div className="flex flex-wrap items-center gap-4">
          {INVOICE_COLUMN_ALIGNS.map((align) => (
            <RadioField
              key={align}
              id={`${id}-align-${align}`}
              label={t(`invoiceTemplates.columnFormat.aligns.${align}`)}
              labelClassName="font-normal leading-5"
              name={`${id}-align`}
              value={align}
              checked={column.align === align}
              disabled={disabled}
              onChange={() => {
                onChange({ ...column, align });
              }}
            />
          ))}
        </div>
      </fieldset>

      <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <CheckboxField
            id={`${id}-bold`}
            label={t('invoiceTemplates.columnFormat.bold')}
            help={t('invoiceTemplates.columnFormat.boldHelp')}
            helpId={`${id}-bold-help`}
            checked={column.format.weight === 'bold'}
            disabled={disabled}
            onChange={(e) => {
              setFormat({ weight: e.target.checked ? 'bold' : 'regular' });
            }}
          />
        </div>
        <div className="space-y-2">
          <CheckboxField
            id={`${id}-italic`}
            label={t('invoiceTemplates.columnFormat.italic')}
            help={t('invoiceTemplates.columnFormat.italicHelp')}
            helpId={`${id}-italic-help`}
            checked={column.format.italic}
            disabled={disabled}
            onChange={(e) => {
              setFormat({ italic: e.target.checked });
            }}
          />
        </div>
        <div className="space-y-2">
          <CheckboxField
            id={`${id}-underline`}
            label={t('invoiceTemplates.columnFormat.underline')}
            help={t('invoiceTemplates.columnFormat.underlineHelp')}
            helpId={`${id}-underline-help`}
            checked={column.format.underline}
            disabled={disabled}
            onChange={(e) => {
              setFormat({ underline: e.target.checked });
            }}
          />
        </div>
        <FormField id={`${id}-size`} label={t('invoiceTemplates.columnFormat.size')}>
          <Select
            id={`${id}-size`}
            value={column.format.size}
            disabled={disabled}
            onChange={(e) => {
              setFormat({ size: e.target.value as InvoiceColumnFormat['size'] });
            }}
          >
            {INVOICE_COLUMN_SIZES.map((size) => (
              <option key={size} value={size}>
                {t(`invoiceTemplates.columnFormat.sizes.${size}`)}
              </option>
            ))}
          </Select>
        </FormField>
        {numeric && (
          <FormField
            id={`${id}-decimals`}
            label={t('invoiceTemplates.columnFormat.decimals')}
            as="custom"
          >
            <Select
              id={`${id}-decimals`}
              value={column.format.decimals == null ? '' : String(column.format.decimals)}
              disabled={disabled}
              aria-describedby={`${id}-decimals-help`}
              onChange={(e) => {
                setFormat({ decimals: e.target.value === '' ? null : Number(e.target.value) });
              }}
            >
              <option value="">{t('invoiceTemplates.columnFormat.decimalsStandard')}</option>
              {DECIMAL_CHOICES.map((n) => (
                <option key={n} value={String(n)}>
                  {String(n)}
                </option>
              ))}
            </Select>
            <p id={`${id}-decimals-help`} className="text-xs text-muted-foreground">
              {t('invoiceTemplates.columnFormat.decimalsHelp')}
            </p>
          </FormField>
        )}
        {withUnit && (
          <div className="space-y-2">
            <CheckboxField
              id={`${id}-unit`}
              label={t('invoiceTemplates.columnFormat.showUnit')}
              help={t('invoiceTemplates.columnFormat.showUnitHelp')}
              helpId={`${id}-unit-help`}
              checked={column.format.showUnit}
              disabled={disabled}
              onChange={(e) => {
                setFormat({ showUnit: e.target.checked });
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
