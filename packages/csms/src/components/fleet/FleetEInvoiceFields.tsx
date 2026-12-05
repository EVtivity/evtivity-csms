// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EINVOICE_FORMAT_CHOICES } from '@evtivity/lib/einvoice-countries';
import type { EInvoiceFormatChoice } from '@evtivity/lib/einvoice-countries';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';

export const EINVOICE_BUYER_REFERENCE_MAX = 100;
export const EINVOICE_ENDPOINT_ID_MAX = 100;

export interface EInvoiceForm {
  format: EInvoiceFormatChoice;
  buyerReference: string;
  /** EAS scheme of the fleet's registered endpoint (four digits), '' for none. */
  endpointScheme: string;
  endpointId: string;
  reverseCharge: boolean;
}

export interface FleetEInvoiceFieldsProps {
  value: EInvoiceForm;
  onChange: (value: EInvoiceForm) => void;
  /** Reverse charge is an operator's tax decision; a fleet manager never sees the switch. */
  showReverseCharge: boolean;
  /** The refusal of reverse charge without a VAT ID, shown after a save attempt. */
  reverseChargeError?: string | undefined;
}

/** The e-invoice format, buyer reference and reverse charge of the fleet billing profile form. */
export function FleetEInvoiceFields({
  value,
  onChange,
  showReverseCharge,
  reverseChargeError,
}: FleetEInvoiceFieldsProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <fieldset className="space-y-4" data-testid="fleet-einvoice-fields">
      <legend className="text-sm font-medium">{t('fleets.billingProfile.einvoice.title')}</legend>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 items-start">
        <div className="space-y-2">
          <Label htmlFor="billing-einvoice-format">
            {t('fleets.billingProfile.einvoice.format')}
          </Label>
          <Select
            id="billing-einvoice-format"
            value={value.format}
            aria-describedby="billing-einvoice-format-help"
            onChange={(e) => {
              const format = EINVOICE_FORMAT_CHOICES.find((f) => f === e.target.value) ?? 'auto';
              onChange({ ...value, format });
            }}
          >
            {EINVOICE_FORMAT_CHOICES.map((format) => (
              <option key={format} value={format}>
                {t(`fleets.billingProfile.einvoice.formats.${format}`)}
              </option>
            ))}
          </Select>
          <p id="billing-einvoice-format-help" className="text-xs text-muted-foreground">
            {t('fleets.billingProfile.einvoice.formatHelp')}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="billing-einvoice-reference">
            {t('fleets.billingProfile.einvoice.buyerReference')}
          </Label>
          <Input
            id="billing-einvoice-reference"
            value={value.buyerReference}
            maxLength={EINVOICE_BUYER_REFERENCE_MAX}
            aria-describedby="billing-einvoice-reference-help"
            onChange={(e) => {
              onChange({ ...value, buyerReference: e.target.value });
            }}
          />
          <p id="billing-einvoice-reference-help" className="text-xs text-muted-foreground">
            {t('fleets.billingProfile.einvoice.buyerReferenceHelp')}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="billing-einvoice-endpoint-scheme">
            {t('fleets.billingProfile.einvoice.endpointScheme')}
          </Label>
          <Input
            id="billing-einvoice-endpoint-scheme"
            value={value.endpointScheme}
            maxLength={4}
            inputMode="numeric"
            aria-describedby="billing-einvoice-endpoint-help"
            onChange={(e) => {
              onChange({ ...value, endpointScheme: e.target.value });
            }}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="billing-einvoice-endpoint-id">
            {t('fleets.billingProfile.einvoice.endpointId')}
          </Label>
          <Input
            id="billing-einvoice-endpoint-id"
            value={value.endpointId}
            maxLength={EINVOICE_ENDPOINT_ID_MAX}
            aria-describedby="billing-einvoice-endpoint-help"
            onChange={(e) => {
              onChange({ ...value, endpointId: e.target.value });
            }}
          />
        </div>
        <p
          id="billing-einvoice-endpoint-help"
          className="text-xs text-muted-foreground md:col-span-2"
        >
          {t('fleets.billingProfile.einvoice.endpointHelp')}
        </p>
      </div>
      {showReverseCharge && (
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Checkbox
              id="billing-reverse-charge"
              checked={value.reverseCharge}
              aria-describedby="billing-reverse-charge-help"
              onChange={(e) => {
                onChange({ ...value, reverseCharge: e.target.checked });
              }}
            />
            <Label htmlFor="billing-reverse-charge">
              {t('fleets.billingProfile.einvoice.reverseCharge')}
            </Label>
          </div>
          <p id="billing-reverse-charge-help" className="text-xs text-muted-foreground">
            {t('fleets.billingProfile.einvoice.reverseChargeHelp')}
          </p>
          {reverseChargeError != null && (
            <p className="text-sm text-destructive">{reverseChargeError}</p>
          )}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {t('fleets.billingProfile.einvoice.deliveryNote')}
      </p>
    </fieldset>
  );
}

export interface FleetEInvoiceSummaryProps {
  format: EInvoiceFormatChoice;
  buyerReference: string | null;
  /** The registered endpoint as "scheme:id", or null. */
  endpoint?: string | null;
  reverseCharge: boolean | null;
}

/** The read-only rows of the e-invoice settings; reverse charge only when the caller shows it. */
export function FleetEInvoiceSummary({
  format,
  buyerReference,
  endpoint,
  reverseCharge,
}: FleetEInvoiceSummaryProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <>
      <div>
        <dt className="text-muted-foreground">{t('fleets.billingProfile.einvoice.format')}</dt>
        <dd className="font-medium" data-testid="fleet-einvoice-format">
          {t(`fleets.billingProfile.einvoice.formats.${format}`)}
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground">
          {t('fleets.billingProfile.einvoice.buyerReference')}
        </dt>
        <dd className="font-medium break-all">{buyerReference ?? '-'}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">{t('fleets.billingProfile.einvoice.endpoint')}</dt>
        <dd className="font-medium break-all" data-testid="fleet-einvoice-endpoint">
          {endpoint ?? '-'}
        </dd>
      </div>
      {reverseCharge != null && (
        <div>
          <dt className="text-muted-foreground">
            {t('fleets.billingProfile.einvoice.reverseCharge')}
          </dt>
          <dd>
            <Badge variant={reverseCharge ? 'success' : 'outline'}>
              {reverseCharge ? t('fleets.billing.on') : t('fleets.billing.off')}
            </Badge>
          </dd>
        </div>
      )}
    </>
  );
}
