// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { DescriptionItem } from '@/components/ui/description-list';
import { FieldError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

export const EINVOICE_BUYER_REFERENCE_MAX = 100;
export const EINVOICE_ENDPOINT_ID_MAX = 100;

export interface EInvoiceForm {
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
  /** Shown after a save attempt. */
  endpointErrors?: { scheme?: string | undefined; id?: string | undefined } | undefined;
}

/** The e-invoice buyer reference, endpoint and reverse charge of the fleet billing profile form. */
export function FleetEInvoiceFields({
  value,
  onChange,
  showReverseCharge,
  reverseChargeError,
  endpointErrors,
}: FleetEInvoiceFieldsProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <fieldset className="space-y-4" data-testid="fleet-einvoice-fields">
      <legend className="text-sm font-medium">{t('fleets.billingProfile.einvoice.title')}</legend>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 items-start">
        <FormField
          id="billing-einvoice-reference"
          label={t('fleets.billingProfile.einvoice.buyerReference')}
          help={t('fleets.billingProfile.einvoice.buyerReferenceHelp')}
        >
          <Input
            id="billing-einvoice-reference"
            value={value.buyerReference}
            maxLength={EINVOICE_BUYER_REFERENCE_MAX}
            onChange={(e) => {
              onChange({ ...value, buyerReference: e.target.value });
            }}
          />
        </FormField>
        <FormField
          id="billing-einvoice-endpoint-scheme"
          label={t('fleets.billingProfile.einvoice.endpointScheme')}
          error={endpointErrors?.scheme}
        >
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
        </FormField>
        <FormField
          id="billing-einvoice-endpoint-id"
          label={t('fleets.billingProfile.einvoice.endpointId')}
          error={endpointErrors?.id}
        >
          <Input
            id="billing-einvoice-endpoint-id"
            value={value.endpointId}
            maxLength={EINVOICE_ENDPOINT_ID_MAX}
            aria-describedby="billing-einvoice-endpoint-help"
            onChange={(e) => {
              onChange({ ...value, endpointId: e.target.value });
            }}
          />
        </FormField>
        <p
          id="billing-einvoice-endpoint-help"
          className="text-xs text-muted-foreground md:col-span-2"
        >
          {t('fleets.billingProfile.einvoice.endpointHelp')}
        </p>
      </div>
      {showReverseCharge && (
        <div className="space-y-1">
          <CheckboxField
            id="billing-reverse-charge"
            label={t('fleets.billingProfile.einvoice.reverseCharge')}
            help={t('fleets.billingProfile.einvoice.reverseChargeHelp')}
            helpId="billing-reverse-charge-help"
            checked={value.reverseCharge}
            onChange={(e) => {
              onChange({ ...value, reverseCharge: e.target.checked });
            }}
          />
          {reverseChargeError != null && <FieldError>{reverseChargeError}</FieldError>}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {t('fleets.billingProfile.einvoice.deliveryNote')}
      </p>
    </fieldset>
  );
}

export interface FleetEInvoiceSummaryProps {
  buyerReference: string | null;
  /** The registered endpoint as "scheme:id", or null. */
  endpoint?: string | null;
  reverseCharge: boolean | null;
}

/** The read-only rows of the e-invoice settings; reverse charge only when the caller shows it. */
export function FleetEInvoiceSummary({
  buyerReference,
  endpoint,
  reverseCharge,
}: FleetEInvoiceSummaryProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <>
      <DescriptionItem label={t('fleets.billingProfile.einvoice.buyerReference')}>
        {buyerReference ?? '-'}
      </DescriptionItem>
      <DescriptionItem
        label={t('fleets.billingProfile.einvoice.endpoint')}
        valueTestId="fleet-einvoice-endpoint"
      >
        {endpoint ?? '-'}
      </DescriptionItem>
      {reverseCharge != null && (
        <DescriptionItem
          label={t('fleets.billingProfile.einvoice.reverseCharge')}
          valueClassName="font-normal"
        >
          <Badge variant={reverseCharge ? 'success' : 'outline'}>
            {reverseCharge ? t('fleets.billing.on') : t('fleets.billing.off')}
          </Badge>
        </DescriptionItem>
      )}
    </>
  );
}
