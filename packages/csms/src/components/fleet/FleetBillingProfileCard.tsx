// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { INVOICE_PAYMENT_TERMS_MAX_DAYS } from '@evtivity/lib/number-settings';
import { isEmailAddress } from '@evtivity/lib/email-address';
import { Textarea } from '@/components/ui/textarea';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { CancelButton } from '@/components/cancel-button';
import { EditButton } from '@/components/edit-button';
import { SaveButton } from '@/components/save-button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { LanguageSelect, LANGUAGES } from '@/components/ui/language-select';
import { useToast } from '@/components/ui/toast';
import { changedFields, useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { formatPercentUpTo, formatCents } from '@/lib/formatting';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import { discountFormFrom, discountRuleFromForm, storedDiscountRule } from '@/lib/invoice-discount';
import type { DiscountForm, StoredDiscount } from '@/lib/invoice-discount';
import { TemplateSelect } from '@/components/invoice-template/TemplateSelect';
import {
  templateName,
  useTemplateOptions,
} from '@/components/invoice-template/use-template-options';
import { FleetDiscountFields } from './FleetDiscountFields';
import { FleetEInvoiceFields, FleetEInvoiceSummary } from './FleetEInvoiceFields';
import type { EInvoiceForm } from './FleetEInvoiceFields';
import { vatIdFormatProblem } from '@evtivity/lib/vat-id-format';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { FormField } from '@/components/ui/form-field';

/** The fleet billing profile as the API returns it on the fleet. */
export interface FleetBillingProfile {
  billingContactEmails: string[];
  billingLegalName: string | null;
  billingStreet: string | null;
  billingCity: string | null;
  billingState: string | null;
  billingZip: string | null;
  billingCountry: string | null;
  billingTaxId: string | null;
  invoiceLanguage: string;
  paymentTermsDays: number | null;
  autoInvoice: boolean;
  invoiceDateMode: InvoiceDateMode;
  invoiceTemplateId: string | null;
  invoiceDiscountKind: 'percent' | 'fixed' | null;
  invoiceDiscountPercent: string | null;
  invoiceDiscountFixedCents: number | null;
  invoiceDiscountLabel: string | null;
  reverseCharge: boolean;
  einvoiceBuyerReference: string | null;
  einvoiceEndpointScheme?: string | null;
  einvoiceEndpointId?: string | null;
}

/** The date of the fleet's account invoices: the issue day or the last day of the billed month. */
export type InvoiceDateMode = 'run_date' | 'period_end';

export interface FleetBillingProfileCardProps {
  fleet: { id: string; name: string } & Partial<FleetBillingProfile>;
  /**
   * A fleet user's view: the contacts, the bill-to name and address, the VAT
   * ID and the invoice language, edited with fleetBilling:write. The payment
   * terms, the invoice date and automatic invoicing stay with operators.
   */
  managerMode?: boolean;
}

export const MAX_BILLING_CONTACTS = 10;
interface FormState {
  contacts: string;
  legalName: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  country: string;
  taxId: string;
  language: string;
  paymentTerms: string;
  autoInvoice: boolean;
  invoiceDateMode: InvoiceDateMode;
  templateId: string;
  discount: DiscountForm;
  einvoice: EInvoiceForm;
}

/** Splits the contacts field (one per line, or comma or semicolon separated). */
export function parseContactEmails(value: string): string[] {
  return value
    .split(/[\n,;]/)
    .map((e) => e.trim())
    .filter((e) => e !== '');
}

function toForm(fleet: FleetBillingProfileCardProps['fleet']): FormState {
  return {
    contacts: (fleet.billingContactEmails ?? []).join('\n'),
    legalName: fleet.billingLegalName ?? '',
    street: fleet.billingStreet ?? '',
    city: fleet.billingCity ?? '',
    state: fleet.billingState ?? '',
    zip: fleet.billingZip ?? '',
    country: fleet.billingCountry ?? '',
    taxId: fleet.billingTaxId ?? '',
    language: fleet.invoiceLanguage ?? 'en',
    paymentTerms: fleet.paymentTermsDays == null ? '' : String(fleet.paymentTermsDays),
    autoInvoice: fleet.autoInvoice === true,
    invoiceDateMode: fleet.invoiceDateMode === 'period_end' ? 'period_end' : 'run_date',
    templateId: fleet.invoiceTemplateId ?? '',
    discount: discountFormFrom(fleet),
    einvoice: {
      buyerReference: fleet.einvoiceBuyerReference ?? '',
      endpointScheme: fleet.einvoiceEndpointScheme ?? '',
      endpointId: fleet.einvoiceEndpointId ?? '',
      reverseCharge: fleet.reverseCharge === true,
    },
  };
}

const textOrNull = (value: string): string | null => (value.trim() === '' ? null : value.trim());

function profileBody(form: FormState) {
  const terms = form.paymentTerms.trim();
  return {
    billingContactEmails: parseContactEmails(form.contacts),
    billingLegalName: textOrNull(form.legalName),
    billingStreet: textOrNull(form.street),
    billingCity: textOrNull(form.city),
    billingState: textOrNull(form.state),
    billingZip: textOrNull(form.zip),
    billingCountry: textOrNull(form.country),
    billingTaxId: textOrNull(form.taxId),
    invoiceLanguage: form.language,
    einvoiceBuyerReference: textOrNull(form.einvoice.buyerReference),
    einvoiceEndpointScheme: textOrNull(form.einvoice.endpointScheme),
    einvoiceEndpointId: textOrNull(form.einvoice.endpointId),
    paymentTermsDays: terms === '' ? null : Number(terms),
    autoInvoice: form.autoInvoice,
    invoiceDateMode: form.invoiceDateMode,
    invoiceTemplateId: form.templateId === '' ? null : form.templateId,
    invoiceDiscount: discountRuleFromForm(form.discount).rule,
    reverseCharge: form.einvoice.reverseCharge,
  };
}

/** Fleet billing profile: who the fleet invoice goes to and how it is issued. */
export function FleetBillingProfileCard({
  fleet,
  managerMode = false,
}: FleetBillingProfileCardProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  // Fleet billing changes money: fleets:write and payments:write, as the API.
  const canWriteFleets = useHasPermission('fleets:write');
  const canWritePayments = useHasPermission('payments:write');
  const canWriteProfile = useHasPermission('fleetBilling:write');
  const canWrite = managerMode ? canWriteProfile : canWriteFleets && canWritePayments;
  const [editing, setEditing] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [form, setForm, , base] = useLoadedValues<FormState>(toForm(fleet), undefined, {
    recordId: editing ? fleet.id : 'closed',
  });
  const { canAssign, templates } = useTemplateOptions();
  const { currency = 'EUR' } = useCompanyCurrency();

  const mutation = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.patch(`/v1/fleets/${fleet.id}/billing-profile`, body),
    onSuccess: () => {
      toast({ title: t('fleets.billingProfile.updated'), variant: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['fleets', fleet.id] });
      setEditing(false);
      setHasSubmitted(false);
    },
    onError: (err) => {
      // Somebody else changed the fleet: the fields nobody touched here take its values.
      void queryClient.invalidateQueries({ queryKey: ['fleets', fleet.id] });
      toast({
        title: t('fleets.billingProfile.updateFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
  });

  const contacts = parseContactEmails(form.contacts);
  const errors: Partial<
    Record<
      'contacts' | 'paymentTerms' | 'reverseCharge' | 'taxId' | 'endpointScheme' | 'endpointId',
      string
    >
  > = {};
  if (contacts.some((e) => !isEmailAddress(e))) {
    errors.contacts = t('fleets.billingProfile.contactsInvalid');
  } else if (contacts.length > MAX_BILLING_CONTACTS) {
    errors.contacts = t('fleets.billingProfile.contactsTooMany', { max: MAX_BILLING_CONTACTS });
  } else if (form.autoInvoice && contacts.length === 0) {
    errors.contacts = t('errors.FLEET_BILLING_CONTACT_REQUIRED');
  }
  const discount = discountRuleFromForm(form.discount);
  const terms = form.paymentTerms.trim();
  if (
    !managerMode &&
    terms !== '' &&
    (!/^\d+$/.test(terms) || Number(terms) > INVOICE_PAYMENT_TERMS_MAX_DAYS)
  ) {
    errors.paymentTerms = t('fleets.billingProfile.paymentTermsInvalid', {
      max: INVOICE_PAYMENT_TERMS_MAX_DAYS,
    });
  }

  // The API checks the same format when the VAT ID or the country is saved (OD-20).
  const taxIdChanged =
    form.taxId.trim() !== (fleet.billingTaxId ?? '') ||
    form.country.trim() !== (fleet.billingCountry ?? '');
  const taxIdFormat =
    form.taxId.trim() !== '' ? vatIdFormatProblem(form.taxId, textOrNull(form.country)) : null;
  if (taxIdChanged && taxIdFormat != null) {
    errors.taxId =
      taxIdFormat.billingCountry != null
        ? t('fleets.billingProfile.taxIdCountryMismatch', { country: taxIdFormat.country })
        : t('fleets.billingProfile.taxIdFormatInvalid', { country: taxIdFormat.country });
  }

  if (!managerMode && form.einvoice.reverseCharge && form.taxId.trim() === '') {
    errors.reverseCharge = t('errors.FLEET_REVERSE_CHARGE_NEEDS_VAT_ID');
  }

  // The endpoint is a scheme and an ID, both or neither, as the API checks it.
  const endpointScheme = form.einvoice.endpointScheme.trim();
  const endpointId = form.einvoice.endpointId.trim();
  if (endpointScheme !== '' || endpointId !== '') {
    if (!/^\d{4}$/.test(endpointScheme)) {
      errors.endpointScheme = t('settings.invoiceSellerEndpointSchemeInvalid');
    } else if (endpointId === '') {
      errors.endpointId = t('fleets.billingProfile.einvoice.endpointIdMissing');
    }
  }

  const discountInvalid = !managerMode && Object.keys(discount.errors).length > 0;

  function set<K extends keyof FormState>(key: K, value: FormState[K]): void {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function startEdit(): void {
    setHasSubmitted(false);
    setEditing(true);
  }

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0 || discountInvalid) return;
    const {
      paymentTermsDays,
      autoInvoice,
      invoiceDateMode,
      invoiceTemplateId,
      invoiceDiscount,
      reverseCharge,
      ...profile
    } = changedFields(profileBody(form), profileBody(base));
    if (managerMode) {
      mutation.mutate(profile);
      return;
    }
    mutation.mutate({
      ...profile,
      ...(paymentTermsDays !== undefined ? { paymentTermsDays } : {}),
      ...(autoInvoice !== undefined ? { autoInvoice } : {}),
      ...(invoiceDateMode !== undefined ? { invoiceDateMode } : {}),
      ...(canAssign && invoiceTemplateId !== undefined ? { invoiceTemplateId } : {}),
      ...(invoiceDiscount !== undefined ? { invoiceDiscount } : {}),
      ...(reverseCharge !== undefined ? { reverseCharge } : {}),
    });
  }

  const textField = (
    key: 'legalName' | 'street' | 'city' | 'state' | 'zip' | 'country' | 'taxId',
    label: string,
    maxLength: number,
    help?: string,
    error?: string,
  ): React.JSX.Element => (
    <FormField
      id={`billing-${key}`}
      label={label}
      as="custom"
      error={error != null ? error : undefined}
    >
      <Input
        id={`billing-${key}`}
        value={form[key]}
        maxLength={maxLength}
        invalid={error != null}
        aria-describedby={help != null ? `billing-${key}-help` : undefined}
        onChange={(e) => {
          set(key, e.target.value);
        }}
      />
      {help != null && (
        <p id={`billing-${key}-help`} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
    </FormField>
  );

  const languageLabel =
    LANGUAGES.find((l) => l.code === (fleet.invoiceLanguage ?? 'en'))?.label ?? 'English';
  const address = [
    fleet.billingStreet,
    [fleet.billingZip, fleet.billingCity].filter((v) => v != null && v !== '').join(' '),
    fleet.billingState,
    fleet.billingCountry,
  ].filter((v) => v != null && v !== '');
  const savedContacts = fleet.billingContactEmails ?? [];

  return (
    <TabPanel
      data-testid="fleet-billing-profile"
      title={t('fleets.billingProfile.title')}
      description={
        managerMode
          ? t('fleets.billingProfile.managerDescription')
          : t('fleets.billingProfile.description')
      }
      actions={
        canWrite && !editing ? (
          <EditButton access={canWrite} label={t('common.edit')} onClick={startEdit} />
        ) : undefined
      }
      bodyClassName="text-sm"
    >
      {editing ? (
        <form onSubmit={handleSave} noValidate className="space-y-4">
          <FormField
            id="billing-contacts"
            label={t('fleets.billingProfile.contacts')}
            help={t('fleets.billingProfile.contactsHelp')}
            error={hasSubmitted && errors.contacts != null ? errors.contacts : undefined}
          >
            <Textarea
              id="billing-contacts"
              value={form.contacts}
              onChange={(e) => {
                set('contacts', e.target.value);
              }}
            />
          </FormField>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 items-start">
            {textField('legalName', t('fleets.billingProfile.legalName'), 255)}
            {textField(
              'taxId',
              t('fleets.billingProfile.taxId'),
              50,
              managerMode ? t('fleets.billingProfile.taxIdHelp') : undefined,
              hasSubmitted ? errors.taxId : undefined,
            )}
            {textField('street', t('fleets.billingProfile.street'), 255)}
            {textField('city', t('fleets.billingProfile.city'), 100)}
            {textField('state', t('fleets.billingProfile.state'), 100)}
            {textField('zip', t('fleets.billingProfile.zip'), 20)}
            {textField('country', t('fleets.billingProfile.country'), 100)}
            <FormField id="billing-language" label={t('fleets.billingProfile.invoiceLanguage')}>
              <LanguageSelect
                id="billing-language"
                value={form.language}
                onChange={(v) => {
                  set('language', v);
                }}
              />
            </FormField>
            {!managerMode && (
              <>
                <FormField
                  id="billing-terms"
                  label={t('fleets.billingProfile.paymentTerms')}
                  help={t('fleets.billingProfile.paymentTermsHelp')}
                  error={
                    hasSubmitted && errors.paymentTerms != null ? errors.paymentTerms : undefined
                  }
                >
                  <Input
                    id="billing-terms"
                    inputMode="numeric"
                    value={form.paymentTerms}
                    placeholder={t('fleets.billingProfile.paymentTermsDefault')}
                    onChange={(e) => {
                      set('paymentTerms', e.target.value);
                    }}
                  />
                </FormField>
                <FormField
                  id="billing-invoice-date"
                  label={t('fleets.billingProfile.invoiceDate')}
                  help={t('fleets.billingProfile.invoiceDateHelp')}
                >
                  <Select
                    id="billing-invoice-date"
                    value={form.invoiceDateMode}
                    onChange={(e) => {
                      set(
                        'invoiceDateMode',
                        e.target.value === 'period_end' ? 'period_end' : 'run_date',
                      );
                    }}
                  >
                    <option value="run_date">
                      {t('fleets.billingProfile.invoiceDateRunDate')}
                    </option>
                    <option value="period_end">
                      {t('fleets.billingProfile.invoiceDatePeriodEnd')}
                    </option>
                  </Select>
                </FormField>
              </>
            )}
          </div>
          {!managerMode && (
            <div className="space-y-1">
              <CheckboxField
                id="billing-auto-invoice"
                label={t('fleets.billingProfile.autoInvoice')}
                help={t('fleets.billingProfile.autoInvoiceHelp')}
                helpId="billing-auto-invoice-help"
                checked={form.autoInvoice}
                onChange={(e) => {
                  set('autoInvoice', e.target.checked);
                }}
              />
            </div>
          )}
          {!managerMode && canAssign && (
            <TemplateSelect
              id="billing-invoice-template"
              value={form.templateId}
              templates={templates}
              help={t('invoiceTemplates.assignment.fleetHelp')}
              onChange={(v) => {
                set('templateId', v);
              }}
            />
          )}
          <FleetEInvoiceFields
            value={form.einvoice}
            onChange={(v) => {
              set('einvoice', v);
            }}
            showReverseCharge={!managerMode}
            reverseChargeError={hasSubmitted ? errors.reverseCharge : undefined}
            endpointErrors={
              hasSubmitted ? { scheme: errors.endpointScheme, id: errors.endpointId } : undefined
            }
          />
          {!managerMode && (
            <FleetDiscountFields
              value={form.discount}
              onChange={(v) => {
                set('discount', v);
              }}
              errors={discount.errors}
              showErrors={hasSubmitted}
              currency={currency}
            />
          )}
          <div className="flex justify-end gap-2">
            <CancelButton
              onClick={() => {
                setEditing(false);
              }}
            />
            <SaveButton access={canWrite} isPending={mutation.isPending} />
          </div>
        </form>
      ) : (
        <DescriptionList layout="grid">
          <DescriptionItem label={t('fleets.billingProfile.contacts')} span={2}>
            {savedContacts.length > 0
              ? savedContacts.join(', ')
              : t('fleets.billingProfile.noContacts')}
          </DescriptionItem>
          <DescriptionItem label={t('fleets.billingProfile.billTo')}>
            <div>{fleet.billingLegalName ?? fleet.name}</div>
            {address.map((line) => (
              <div key={line}>{line}</div>
            ))}
          </DescriptionItem>
          <DescriptionItem label={t('fleets.billingProfile.taxId')}>
            {fleet.billingTaxId ?? '-'}
          </DescriptionItem>
          <DescriptionItem label={t('fleets.billingProfile.invoiceLanguage')}>
            {languageLabel}
          </DescriptionItem>
          <FleetEInvoiceSummary
            buyerReference={fleet.einvoiceBuyerReference ?? null}
            endpoint={
              fleet.einvoiceEndpointScheme != null && fleet.einvoiceEndpointId != null
                ? `${fleet.einvoiceEndpointScheme}:${fleet.einvoiceEndpointId}`
                : null
            }
            reverseCharge={managerMode ? null : fleet.reverseCharge === true}
          />
          {!managerMode && (
            <>
              <DescriptionItem label={t('fleets.billingProfile.paymentTerms')}>
                {fleet.paymentTermsDays == null
                  ? t('fleets.billingProfile.paymentTermsDefault')
                  : String(fleet.paymentTermsDays)}
              </DescriptionItem>
              <DescriptionItem label={t('fleets.billingProfile.invoiceDate')}>
                {fleet.invoiceDateMode === 'period_end'
                  ? t('fleets.billingProfile.invoiceDatePeriodEnd')
                  : t('fleets.billingProfile.invoiceDateRunDate')}
              </DescriptionItem>
              <DescriptionItem
                label={t('fleets.billingProfile.autoInvoice')}
                valueClassName="font-normal"
              >
                <Badge variant={fleet.autoInvoice === true ? 'success' : 'outline'}>
                  {fleet.autoInvoice === true ? t('fleets.billing.on') : t('fleets.billing.off')}
                </Badge>
              </DescriptionItem>
              {canAssign && (
                <DescriptionItem label={t('invoiceTemplates.assignment.label')}>
                  {templateName(templates, fleet.invoiceTemplateId) ??
                    t('invoiceTemplates.assignment.default')}
                </DescriptionItem>
              )}
              <DescriptionItem
                label={t('fleets.billing.discount.title')}
                valueTestId="fleet-discount-summary"
              >
                {discountSummary(fleet, currency, t)}
              </DescriptionItem>
            </>
          )}
        </DescriptionList>
      )}
    </TabPanel>
  );
}

function discountSummary(stored: StoredDiscount, currency: string, t: TFunction): string {
  const rule = storedDiscountRule(stored);
  if (rule == null) return t('fleets.billing.discount.none');
  const amount =
    rule.kind === 'percent'
      ? formatPercentUpTo(Number(rule.percent), 2)
      : `${formatCents(rule.fixedCents, currency)} (${t('fleets.billing.discount.fixed')})`;
  return `${amount}: ${rule.label}`;
}
