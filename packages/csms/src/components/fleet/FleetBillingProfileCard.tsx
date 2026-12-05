// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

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
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { LanguageSelect, LANGUAGES } from '@/components/ui/language-select';
import { Checkbox } from '@/components/ui/checkbox';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { formatCents } from '@/lib/formatting';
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
import type { EInvoiceFormatChoice } from '@evtivity/lib/einvoice-countries';
import { vatIdFormatProblem } from '@evtivity/lib/vat-id-format';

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
  einvoiceFormat: EInvoiceFormatChoice;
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
const MAX_PAYMENT_TERMS_DAYS = 365;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
      format: fleet.einvoiceFormat ?? 'auto',
      buyerReference: fleet.einvoiceBuyerReference ?? '',
      endpointScheme: fleet.einvoiceEndpointScheme ?? '',
      endpointId: fleet.einvoiceEndpointId ?? '',
      reverseCharge: fleet.reverseCharge === true,
    },
  };
}

const textOrNull = (value: string): string | null => (value.trim() === '' ? null : value.trim());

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
  const [form, setForm] = useState<FormState>(() => toForm(fleet));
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
      toast({
        title: t('fleets.billingProfile.updateFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
  });

  const contacts = parseContactEmails(form.contacts);
  const errors: Partial<Record<'contacts' | 'paymentTerms' | 'reverseCharge' | 'taxId', string>> =
    {};
  if (contacts.some((e) => !EMAIL_PATTERN.test(e))) {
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
    (!/^\d+$/.test(terms) || Number(terms) > MAX_PAYMENT_TERMS_DAYS)
  ) {
    errors.paymentTerms = t('fleets.billingProfile.paymentTermsInvalid', {
      max: MAX_PAYMENT_TERMS_DAYS,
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

  const discountInvalid = !managerMode && Object.keys(discount.errors).length > 0;

  function set<K extends keyof FormState>(key: K, value: FormState[K]): void {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function startEdit(): void {
    setForm(toForm(fleet));
    setHasSubmitted(false);
    setEditing(true);
  }

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0 || discountInvalid) return;
    const profile = {
      billingContactEmails: contacts,
      billingLegalName: textOrNull(form.legalName),
      billingStreet: textOrNull(form.street),
      billingCity: textOrNull(form.city),
      billingState: textOrNull(form.state),
      billingZip: textOrNull(form.zip),
      billingCountry: textOrNull(form.country),
      billingTaxId: textOrNull(form.taxId),
      invoiceLanguage: form.language,
      einvoiceFormat: form.einvoice.format,
      einvoiceBuyerReference: textOrNull(form.einvoice.buyerReference),
      einvoiceEndpointScheme: textOrNull(form.einvoice.endpointScheme),
      einvoiceEndpointId: textOrNull(form.einvoice.endpointId),
    };
    if (managerMode) {
      mutation.mutate(profile);
      return;
    }
    const body: Record<string, unknown> = {
      ...profile,
      paymentTermsDays: terms === '' ? null : Number(terms),
      autoInvoice: form.autoInvoice,
      invoiceDateMode: form.invoiceDateMode,
    };
    // Sent only when changed: each needs its own permission or release check on the server.
    const templateId = form.templateId === '' ? null : form.templateId;
    if (canAssign && templateId !== (fleet.invoiceTemplateId ?? null)) {
      body.invoiceTemplateId = templateId;
    }
    if (JSON.stringify(discount.rule) !== JSON.stringify(storedDiscountRule(fleet))) {
      body.invoiceDiscount = discount.rule;
    }
    if (form.einvoice.reverseCharge !== (fleet.reverseCharge === true)) {
      body.reverseCharge = form.einvoice.reverseCharge;
    }
    mutation.mutate(body);
  }

  const textField = (
    key: 'legalName' | 'street' | 'city' | 'state' | 'zip' | 'country' | 'taxId',
    label: string,
    maxLength: number,
    help?: string,
    error?: string,
  ): React.JSX.Element => (
    <div className="space-y-2">
      <Label htmlFor={`billing-${key}`}>{label}</Label>
      <Input
        id={`billing-${key}`}
        value={form[key]}
        maxLength={maxLength}
        className={error != null ? 'border-destructive' : undefined}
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
      {error != null && <p className="text-sm text-destructive">{error}</p>}
    </div>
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
          <EditButton label={t('common.edit')} onClick={startEdit} />
        ) : undefined
      }
      bodyClassName="text-sm"
    >
      {editing ? (
        <form onSubmit={handleSave} noValidate className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="billing-contacts">{t('fleets.billingProfile.contacts')}</Label>
            <Textarea
              id="billing-contacts"
              value={form.contacts}
              onChange={(e) => {
                set('contacts', e.target.value);
              }}
              className={hasSubmitted && errors.contacts != null ? 'border-destructive' : undefined}
            />
            <p className="text-xs text-muted-foreground">
              {t('fleets.billingProfile.contactsHelp')}
            </p>
            {hasSubmitted && errors.contacts != null && (
              <p className="text-sm text-destructive">{errors.contacts}</p>
            )}
          </div>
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
            <div className="space-y-2">
              <Label htmlFor="billing-language">{t('fleets.billingProfile.invoiceLanguage')}</Label>
              <LanguageSelect
                id="billing-language"
                value={form.language}
                onChange={(v) => {
                  set('language', v);
                }}
              />
            </div>
            {!managerMode && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="billing-terms">{t('fleets.billingProfile.paymentTerms')}</Label>
                  <Input
                    id="billing-terms"
                    inputMode="numeric"
                    value={form.paymentTerms}
                    placeholder={t('fleets.billingProfile.paymentTermsDefault')}
                    className={
                      hasSubmitted && errors.paymentTerms != null ? 'border-destructive' : ''
                    }
                    onChange={(e) => {
                      set('paymentTerms', e.target.value);
                    }}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t('fleets.billingProfile.paymentTermsHelp')}
                  </p>
                  {hasSubmitted && errors.paymentTerms != null && (
                    <p className="text-sm text-destructive">{errors.paymentTerms}</p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="billing-invoice-date">
                    {t('fleets.billingProfile.invoiceDate')}
                  </Label>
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
                  <p className="text-xs text-muted-foreground">
                    {t('fleets.billingProfile.invoiceDateHelp')}
                  </p>
                </div>
              </>
            )}
          </div>
          {!managerMode && (
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="billing-auto-invoice"
                  checked={form.autoInvoice}
                  aria-describedby="billing-auto-invoice-help"
                  onChange={(e) => {
                    set('autoInvoice', e.target.checked);
                  }}
                />
                <Label htmlFor="billing-auto-invoice">
                  {t('fleets.billingProfile.autoInvoice')}
                </Label>
              </div>
              <p id="billing-auto-invoice-help" className="text-xs text-muted-foreground">
                {t('fleets.billingProfile.autoInvoiceHelp')}
              </p>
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
            <SaveButton isPending={mutation.isPending} />
          </div>
        </form>
      ) : (
        <dl className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="md:col-span-2">
            <dt className="text-muted-foreground">{t('fleets.billingProfile.contacts')}</dt>
            <dd className="font-medium break-all">
              {savedContacts.length > 0
                ? savedContacts.join(', ')
                : t('fleets.billingProfile.noContacts')}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('fleets.billingProfile.billTo')}</dt>
            <dd className="font-medium">
              <div>{fleet.billingLegalName ?? fleet.name}</div>
              {address.map((line) => (
                <div key={line}>{line}</div>
              ))}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('fleets.billingProfile.taxId')}</dt>
            <dd className="font-medium">{fleet.billingTaxId ?? '-'}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('fleets.billingProfile.invoiceLanguage')}</dt>
            <dd className="font-medium">{languageLabel}</dd>
          </div>
          <FleetEInvoiceSummary
            format={fleet.einvoiceFormat ?? 'auto'}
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
              <div>
                <dt className="text-muted-foreground">{t('fleets.billingProfile.paymentTerms')}</dt>
                <dd className="font-medium">
                  {fleet.paymentTermsDays == null
                    ? t('fleets.billingProfile.paymentTermsDefault')
                    : String(fleet.paymentTermsDays)}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('fleets.billingProfile.invoiceDate')}</dt>
                <dd className="font-medium">
                  {fleet.invoiceDateMode === 'period_end'
                    ? t('fleets.billingProfile.invoiceDatePeriodEnd')
                    : t('fleets.billingProfile.invoiceDateRunDate')}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('fleets.billingProfile.autoInvoice')}</dt>
                <dd>
                  <Badge variant={fleet.autoInvoice === true ? 'success' : 'outline'}>
                    {fleet.autoInvoice === true ? t('fleets.billing.on') : t('fleets.billing.off')}
                  </Badge>
                </dd>
              </div>
              {canAssign && (
                <div>
                  <dt className="text-muted-foreground">
                    {t('invoiceTemplates.assignment.label')}
                  </dt>
                  <dd className="font-medium">
                    {templateName(templates, fleet.invoiceTemplateId) ??
                      t('invoiceTemplates.assignment.default')}
                  </dd>
                </div>
              )}
              <div>
                <dt className="text-muted-foreground">{t('fleets.billing.discount.title')}</dt>
                <dd className="font-medium" data-testid="fleet-discount-summary">
                  {discountSummary(fleet, currency, t)}
                </dd>
              </div>
            </>
          )}
        </dl>
      )}
    </TabPanel>
  );
}

function discountSummary(stored: StoredDiscount, currency: string, t: TFunction): string {
  const rule = storedDiscountRule(stored);
  if (rule == null) return t('fleets.billing.discount.none');
  const amount =
    rule.kind === 'percent'
      ? `${rule.percent} %`
      : `${formatCents(rule.fixedCents, currency)} (${t('fleets.billing.discount.fixed')})`;
  return `${amount}: ${rule.label}`;
}
