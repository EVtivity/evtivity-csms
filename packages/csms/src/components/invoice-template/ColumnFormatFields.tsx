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
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Radio } from '@/components/ui/radio';
import { Select } from '@/components/ui/select';
import { AddIconButton } from '@/components/add-icon-button';
import { MinusIconButton } from '@/components/minus-icon-button';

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
            <label key={align} className="flex items-center gap-2 text-sm">
              <Radio
                name={`${id}-align`}
                value={align}
                checked={column.align === align}
                disabled={disabled}
                onChange={() => {
                  onChange({ ...column, align });
                }}
              />
              {t(`invoiceTemplates.columnFormat.aligns.${align}`)}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Checkbox
              id={`${id}-bold`}
              checked={column.format.weight === 'bold'}
              disabled={disabled}
              aria-describedby={`${id}-bold-help`}
              onChange={(e) => {
                setFormat({ weight: e.target.checked ? 'bold' : 'regular' });
              }}
            />
            <Label htmlFor={`${id}-bold`}>{t('invoiceTemplates.columnFormat.bold')}</Label>
          </div>
          <p id={`${id}-bold-help`} className="text-xs text-muted-foreground">
            {t('invoiceTemplates.columnFormat.boldHelp')}
          </p>
        </div>
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Checkbox
              id={`${id}-italic`}
              checked={column.format.italic}
              disabled={disabled}
              aria-describedby={`${id}-italic-help`}
              onChange={(e) => {
                setFormat({ italic: e.target.checked });
              }}
            />
            <Label htmlFor={`${id}-italic`}>{t('invoiceTemplates.columnFormat.italic')}</Label>
          </div>
          <p id={`${id}-italic-help`} className="text-xs text-muted-foreground">
            {t('invoiceTemplates.columnFormat.italicHelp')}
          </p>
        </div>
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Checkbox
              id={`${id}-underline`}
              checked={column.format.underline}
              disabled={disabled}
              aria-describedby={`${id}-underline-help`}
              onChange={(e) => {
                setFormat({ underline: e.target.checked });
              }}
            />
            <Label htmlFor={`${id}-underline`}>
              {t('invoiceTemplates.columnFormat.underline')}
            </Label>
          </div>
          <p id={`${id}-underline-help`} className="text-xs text-muted-foreground">
            {t('invoiceTemplates.columnFormat.underlineHelp')}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-size`}>{t('invoiceTemplates.columnFormat.size')}</Label>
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
        </div>
        {numeric && (
          <div className="space-y-2">
            <Label htmlFor={`${id}-decimals`}>{t('invoiceTemplates.columnFormat.decimals')}</Label>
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
          </div>
        )}
        {withUnit && (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Checkbox
                id={`${id}-unit`}
                checked={column.format.showUnit}
                disabled={disabled}
                aria-describedby={`${id}-unit-help`}
                onChange={(e) => {
                  setFormat({ showUnit: e.target.checked });
                }}
              />
              <Label htmlFor={`${id}-unit`}>{t('invoiceTemplates.columnFormat.showUnit')}</Label>
            </div>
            <p id={`${id}-unit-help`} className="text-xs text-muted-foreground">
              {t('invoiceTemplates.columnFormat.showUnitHelp')}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
