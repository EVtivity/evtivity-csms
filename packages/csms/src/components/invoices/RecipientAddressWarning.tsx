// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';

/** Whether the billing address of a driver has no street or no city; false while not known. */
export function useDriverAddressMissing(driverId: string | null, enabled: boolean): boolean {
  const canRead = useHasPermission('drivers:read');
  const { data } = useQuery({
    queryKey: ['drivers', driverId ?? '', 'billing-address'],
    queryFn: () =>
      api.get<{ billingStreet: string | null; billingCity: string | null }>(
        `/v1/drivers/${driverId ?? ''}/billing-address`,
      ),
    enabled: enabled && canRead && driverId != null,
    staleTime: 60_000,
  });
  if (data == null) return false;
  return (data.billingStreet ?? '').trim() === '' || (data.billingCity ?? '').trim() === '';
}

/** In the question before an invoice is issued: its recipient has no complete address. */
export function RecipientAddressWarning(): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Alert variant="warning" data-testid="invoice-recipient-address-missing">
      <AlertTriangle className="h-4 w-4" />
      <AlertDescription>{t('invoices.recipientAddressMissing')}</AlertDescription>
    </Alert>
  );
}
