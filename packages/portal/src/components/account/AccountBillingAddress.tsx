// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InfoNote } from '@/components/ui/info-note';
import { useAuth } from '@/lib/auth';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { SavedMessage } from '@/components/saved-message';
import { usePortalFeatures } from '@/hooks/use-portal-features';
import { changedFields, useLoadedValues } from '@/hooks/use-loaded-values';
import { SectionHeading } from '@/components/ui/section-heading';
import { Label } from '@/components/ui/label';
import { SaveError } from '@/components/ui/field-error';

/** The driver billing address (GET /v1/portal/auth/me `billingAddress`). */
export interface DriverBillingAddress {
  billingName: string | null;
  billingStreet: string | null;
  billingCity: string | null;
  billingState: string | null;
  billingZip: string | null;
  billingCountry: string | null;
}

type FieldKey = keyof DriverBillingAddress;

interface PortalMe {
  billing?: { invoicedTo?: 'fleet' | 'member' | null };
  /** Null while fleet management is off. */
  billingAddress?: DriverBillingAddress | null;
}

/** The fields in form order, with the column widths of the API. */
const FIELDS: { key: FieldKey; label: string; maxLength: number; autoComplete: string }[] = [
  { key: 'billingName', label: 'name', maxLength: 255, autoComplete: 'name' },
  { key: 'billingStreet', label: 'street', maxLength: 255, autoComplete: 'street-address' },
  { key: 'billingZip', label: 'zip', maxLength: 20, autoComplete: 'postal-code' },
  { key: 'billingCity', label: 'city', maxLength: 100, autoComplete: 'address-level2' },
  { key: 'billingState', label: 'state', maxLength: 100, autoComplete: 'address-level1' },
  { key: 'billingCountry', label: 'country', maxLength: 100, autoComplete: 'country-name' },
];

type FormState = Record<FieldKey, string>;

function toForm(address: DriverBillingAddress | undefined): FormState {
  const form = {} as FormState;
  for (const { key } of FIELDS) form[key] = address?.[key] ?? '';
  return form;
}

/** What the API takes: trimmed values, null for an empty field. */
function toBody(form: FormState): DriverBillingAddress {
  const body = {} as DriverBillingAddress;
  for (const { key } of FIELDS) body[key] = form[key].trim() === '' ? null : form[key].trim();
  return body;
}

/** True when no address line is set (the name alone is not an address). */
function isAddressEmpty(address: DriverBillingAddress | undefined): boolean {
  return FIELDS.every(({ key }) => key === 'billingName' || (address?.[key] ?? null) == null);
}

/**
 * The bill-to block of the invoices a fleet addresses to the driver. Shared
 * query key with the driver billing (same endpoint), so one request serves both.
 */
export function AccountBillingAddress(): React.JSX.Element | null {
  const { t } = useTranslation();
  const { data: features } = usePortalFeatures();
  const queryClient = useQueryClient();
  const driver = useAuth((s) => s.driver);
  const { data } = useQuery({
    queryKey: ['portal-driver-billing'],
    queryFn: () => api.get<PortalMe>('/v1/portal/auth/me'),
    staleTime: 60_000,
  });
  const address = data?.billingAddress ?? undefined;
  const [form, setForm, takeNextLoad, base] = useLoadedValues(toForm(address), undefined, {
    recordId: driver?.id ?? '',
  });
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  // eslint-disable-next-line @typescript-eslint/no-deprecated
  async function handleSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setMessage('');
    setSaved(false);
    setSaving(true);
    try {
      // Only the edited fields: one an operator or the app changed meanwhile stays.
      await api.patch(
        '/v1/portal/driver/billing-address',
        changedFields(toBody(form), toBody(base)),
      );
      takeNextLoad(form);
      await queryClient.invalidateQueries({ queryKey: ['portal-driver-billing'] });
      setSaved(true);
    } catch (err) {
      setMessage(getErrorMessage(err, t, 'billingAddress.updateFailed'));
    } finally {
      setSaving(false);
    }
  }

  const fullName = `${driver?.firstName ?? ''} ${driver?.lastName ?? ''}`.trim();
  const showNudge = data?.billing?.invoicedTo === 'member' && isAddressEmpty(address);

  // A billing address is a fleet feature: hidden while fleet management is off.
  if (features?.fleetEnabled === false || data?.billingAddress === null) return null;

  return (
    <>
      <hr className="border-border" />
      <form
        onSubmit={(e) => void handleSubmit(e)}
        noValidate
        className="space-y-4"
        data-testid="account-billing-address"
      >
        <SectionHeading
          title={t('billingAddress.title')}
          description={t('billingAddress.description')}
        />
        {showNudge && <InfoNote>{t('billingAddress.nudge')}</InfoNote>}
        {FIELDS.map(({ key, label, maxLength, autoComplete }) => (
          <div key={key} className="space-y-2">
            <Label htmlFor={`bill-${key}`}>{t(`billingAddress.${label}`)}</Label>
            <Input
              id={`bill-${key}`}
              value={form[key]}
              maxLength={maxLength}
              autoComplete={autoComplete}
              disabled={address == null}
              {...(key === 'billingName' && fullName !== '' ? { placeholder: fullName } : {})}
              onChange={(e) => {
                setForm((prev) => ({ ...prev, [key]: e.target.value }));
              }}
            />
            {key === 'billingName' && (
              <p className="text-xs text-muted-foreground">{t('billingAddress.nameHelp')}</p>
            )}
          </div>
        ))}
        <Button type="submit" className="relative w-full" disabled={saving || address == null}>
          <ButtonPendingLabel pending={saving}>{t('common.save')}</ButtonPendingLabel>
        </Button>
        {saved && <SavedMessage>{t('billingAddress.updated')}</SavedMessage>}
        {message !== '' && <SaveError>{message}</SaveError>}
      </form>
    </>
  );
}
