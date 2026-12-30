// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import {
  INVOICE_ADDRESS_PRESETS,
  INVOICE_FONTS,
  INVOICE_SERIF_FONTS,
  INVOICE_LETTERHEAD_MARGIN_MAX_MM,
  INVOICE_LOGO_POSITIONS,
  INVOICE_NUMBER_FORMATS,
  INVOICE_STYLES,
} from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { formatInvoiceAmount } from '@evtivity/lib/invoice-number-format';
import { INVOICE_LANGUAGES } from '@evtivity/lib/invoice-labels';
import type { InvoiceLanguage } from '@evtivity/lib/invoice-labels';
import { accentHidesText } from '@evtivity/lib/invoice-template-rules';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { LetterheadField } from './LetterheadField';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { FieldError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { LETTERHEAD_MARGIN_INVALID } from '@/lib/invoice-templates';

interface Props {
  document: InvoiceTemplateDocument;
  onChange: (document: InvoiceTemplateDocument) => void;
  letterheadSha256: string | null;
  onLetterheadChange: (sha256: string | null) => void;
  /** The invoice language the number format example uses. */
  language: InvoiceLanguage;
  currency: string;
  /** The typed values the document cannot hold, by their problem code (`TemplateEditor`). */
  refused: Readonly<Record<string, string>>;
  /** Hands a refused value to the editor, or null once the field holds an allowed one. */
  onRefused: (code: string, text: string | null) => void;
  disabled?: boolean;
}

const EXAMPLE_CENTS = 123_456;

function toLanguage(value: string): InvoiceLanguage {
  return (INVOICE_LANGUAGES as readonly string[]).includes(value)
    ? (value as InvoiceLanguage)
    : 'en';
}

const TOP_MARGIN = `${LETTERHEAD_MARGIN_INVALID}:letterheadTopMm`;
const BOTTOM_MARGIN = `${LETTERHEAD_MARGIN_INVALID}:letterheadBottomMm`;

/**
 * A letterhead margin field: the refused text while there is one, else the document's
 * number. A text that is no whole number in the range goes to the editor, which stops Save.
 */
function MarginField({
  id,
  label,
  value,
  refused,
  onChange,
  onRefused,
  disabled,
}: {
  id: string;
  label: string;
  value: number;
  refused: string | undefined;
  onChange: (value: number) => void;
  onRefused: (text: string | null) => void;
  disabled: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <FormField
      id={id}
      label={label}
      error={refused != null ? t('invoiceTemplates.letterheadMarginInvalid') : undefined}
    >
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        value={refused ?? String(value)}
        disabled={disabled}
        onChange={(e) => {
          const next = Number(e.target.value);
          if (
            e.target.value.trim() === '' ||
            !Number.isInteger(next) ||
            next < 0 ||
            next > INVOICE_LETTERHEAD_MARGIN_MAX_MM
          ) {
            onRefused(e.target.value);
            return;
          }
          if (refused != null) onRefused(null);
          onChange(next);
        }}
      />
    </FormField>
  );
}

/** The font picker lists the sans-serif families first, then the serif ones. */
const FONT_GROUPS = [
  { key: 'sansSerif', fonts: INVOICE_FONTS.filter((f) => !INVOICE_SERIF_FONTS.includes(f)) },
  { key: 'serif', fonts: INVOICE_FONTS.filter((f) => INVOICE_SERIF_FONTS.includes(f)) },
] as const;

/** Style, colors, font, number format, positions, profiles and the letterhead of a template. */
export function StyleFields({
  document,
  onChange,
  letterheadSha256,
  onLetterheadChange,
  language,
  currency,
  refused,
  onRefused,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const set = <K extends keyof InvoiceTemplateDocument>(
    key: K,
    value: InvoiceTemplateDocument[K],
  ): void => {
    onChange({ ...document, [key]: value });
  };
  const lowContrast = accentHidesText(document);
  const exampleLanguage = toLanguage(language);
  const hasLetterhead = letterheadSha256 != null;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
        <FormField id="invoice-style" label={t('invoiceTemplates.style')}>
          <Select
            id="invoice-style"
            value={document.style}
            disabled={disabled}
            onChange={(e) => {
              set('style', e.target.value as InvoiceTemplateDocument['style']);
            }}
          >
            {INVOICE_STYLES.map((s) => (
              <option key={s} value={s}>
                {t(`invoiceTemplates.styles.${s}`)}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField id="invoice-accent" label={t('invoiceTemplates.accentColor')} as="custom">
          <div className="flex items-center gap-2">
            <input
              id="invoice-accent"
              type="color"
              value={document.accentColor}
              disabled={disabled}
              aria-describedby="invoice-accent-help"
              className="h-10 w-16 cursor-pointer rounded-md border bg-background p-1 disabled:cursor-not-allowed"
              onChange={(e) => {
                set('accentColor', e.target.value.toLowerCase());
              }}
            />
            <span className="text-sm">{document.accentColor}</span>
          </div>
          <p id="invoice-accent-help" className="text-xs text-muted-foreground">
            {t('invoiceTemplates.accentColorHelp')}
          </p>
          {lowContrast && (
            <FieldError data-testid="accent-contrast-error">
              {t('invoiceTemplates.codes.accent_low_contrast')}
            </FieldError>
          )}
        </FormField>
        <FormField
          id="invoice-font"
          label={t('invoiceTemplates.font')}
          help={t('invoiceTemplates.fontHelp')}
        >
          <Select
            id="invoice-font"
            value={document.font}
            disabled={disabled}
            onChange={(e) => {
              set('font', e.target.value as InvoiceTemplateDocument['font']);
            }}
          >
            {FONT_GROUPS.map((group) => (
              <optgroup key={group.key} label={t(`invoiceTemplates.fontGroups.${group.key}`)}>
                {group.fonts.map((f) => (
                  <option key={f} value={f}>
                    {t(`invoiceTemplates.fonts.${f}`)}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
        </FormField>
        <FormField
          id="invoice-number-format"
          label={t('invoiceTemplates.numberFormat')}
          as="custom"
        >
          <Select
            id="invoice-number-format"
            value={document.numberFormat}
            disabled={disabled}
            onChange={(e) => {
              set('numberFormat', e.target.value as InvoiceTemplateDocument['numberFormat']);
            }}
          >
            {INVOICE_NUMBER_FORMATS.map((f) => (
              <option key={f} value={f}>
                {t(`invoiceTemplates.numberFormats.${f}`)}
              </option>
            ))}
          </Select>
          <p className="text-xs text-muted-foreground" data-testid="number-format-example">
            {t('invoiceTemplates.numberFormatExample', {
              amount: formatInvoiceAmount(
                EXAMPLE_CENTS,
                currency,
                exampleLanguage,
                document.numberFormat,
              ),
            })}
          </p>
        </FormField>
        <FormField
          id="invoice-logo-position"
          label={t('invoiceTemplates.logoPosition')}
          help={t('invoiceTemplates.logoPositionHelp')}
        >
          <Select
            id="invoice-logo-position"
            value={document.logoPosition}
            disabled={disabled}
            onChange={(e) => {
              set('logoPosition', e.target.value as InvoiceTemplateDocument['logoPosition']);
            }}
          >
            {INVOICE_LOGO_POSITIONS.map((p) => (
              <option key={p} value={p}>
                {t(`invoiceTemplates.logoPositions.${p}`)}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField id="invoice-address-preset" label={t('invoiceTemplates.addressPreset')}>
          <Select
            id="invoice-address-preset"
            value={document.addressPreset}
            disabled={disabled}
            onChange={(e) => {
              set('addressPreset', e.target.value as InvoiceTemplateDocument['addressPreset']);
            }}
          >
            {INVOICE_ADDRESS_PRESETS.map((p) => (
              <option key={p} value={p}>
                {t(`invoiceTemplates.addressPresets.${p}`)}
              </option>
            ))}
          </Select>
        </FormField>
      </div>

      {document.addressPreset !== 'standard' && (
        <div className="space-y-1">
          <CheckboxField
            id="invoice-fold-marks"
            label={t('invoiceTemplates.printFoldMarks')}
            help={t('invoiceTemplates.printFoldMarksHelp')}
            helpId="invoice-fold-marks-help"
            checked={document.printFoldMarks}
            disabled={disabled}
            onChange={(e) => {
              set('printFoldMarks', e.target.checked);
            }}
          />
        </div>
      )}

      <div className="space-y-1">
        <CheckboxField
          id="invoice-small-profile"
          label={t('invoiceTemplates.smallInvoiceProfile')}
          help={t('invoiceTemplates.smallInvoiceProfileHelp')}
          helpId="invoice-small-profile-help"
          checked={document.smallInvoiceProfile}
          disabled={disabled}
          onChange={(e) => {
            set('smallInvoiceProfile', e.target.checked);
          }}
        />
      </div>

      <LetterheadField
        letterheadSha256={letterheadSha256}
        disabled={disabled}
        onChange={(sha) => {
          onLetterheadChange(sha);
          if (sha == null) {
            // The margin fields go with the letterhead, and what was typed in them too.
            onRefused(TOP_MARGIN, null);
            onRefused(BOTTOM_MARGIN, null);
          }
          if (sha == null && document.letterheadCarriesSellerDetails) {
            set('letterheadCarriesSellerDetails', false);
          }
        }}
      />

      {hasLetterhead && (
        <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
          <MarginField
            id="invoice-letterhead-top"
            label={t('invoiceTemplates.letterheadTopMm')}
            value={document.letterheadTopMm}
            refused={refused[TOP_MARGIN]}
            onRefused={(text) => {
              onRefused(TOP_MARGIN, text);
            }}
            disabled={disabled}
            onChange={(v) => {
              set('letterheadTopMm', v);
            }}
          />
          <MarginField
            id="invoice-letterhead-bottom"
            label={t('invoiceTemplates.letterheadBottomMm')}
            value={document.letterheadBottomMm}
            refused={refused[BOTTOM_MARGIN]}
            onRefused={(text) => {
              onRefused(BOTTOM_MARGIN, text);
            }}
            disabled={disabled}
            onChange={(v) => {
              set('letterheadBottomMm', v);
            }}
          />
          <p className="text-xs text-muted-foreground sm:col-span-2">
            {t('invoiceTemplates.letterheadMarginHelp')}
          </p>
        </div>
      )}

      <div className="space-y-1">
        <CheckboxField
          id="invoice-seller-on-letterhead"
          label={t('invoiceTemplates.sellerOnLetterhead')}
          help={t('invoiceTemplates.sellerOnLetterheadHelp')}
          helpId="invoice-seller-on-letterhead-help"
          checked={document.letterheadCarriesSellerDetails}
          disabled={disabled || !hasLetterhead}
          onChange={(e) => {
            set('letterheadCarriesSellerDetails', e.target.checked);
          }}
        />
      </div>
    </div>
  );
}
