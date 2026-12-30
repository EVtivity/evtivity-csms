// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EntityCombobox, type EntityComboboxProps } from '@/components/entity-combobox';
import { formatCents } from '@/lib/formatting';

/** An invoice that can take a payment, as `GET /v1/invoices` lists it. */
export interface PayableInvoice {
  id: string;
  invoiceNumber: string;
  currency: string;
  outstandingCents: number;
  recipientName?: string | null;
  driverName?: string | null;
  fleetName?: string | null;
}

type InvoiceComboboxProps = Omit<EntityComboboxProps<PayableInvoice>, 'placeholder'> & {
  /** Only invoices in this currency are offered: a payment pays invoices of its own currency. */
  currency: string;
  /** Only invoices of this driver or fleet are offered. */
  payer?: { driverId: string } | { fleetId: string } | undefined;
};

/** Search the issued invoices of one currency by number or recipient and pick one. */
export function InvoiceCombobox({
  currency,
  payer,
  ...props
}: InvoiceComboboxProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <EntityCombobox<PayableInvoice>
      {...props}
      placeholder={t('finance.payments.invoicePlaceholder')}
      queryKey="invoices"
      source="/invoices"
      listPath="/v1/invoices"
      listParams={{ status: 'issued', kind: 'invoice', currency, ...payer }}
      itemPath={(id) => `/v1/invoices/${encodeURIComponent(id)}`}
      getLabel={(invoice) => invoice.invoiceNumber}
      renderItem={(invoice) => (
        <>
          <span className="font-medium">{invoice.invoiceNumber}</span>{' '}
          <span className="ml-2 text-muted-foreground">
            {invoice.recipientName ?? invoice.driverName ?? invoice.fleetName ?? ''}
          </span>{' '}
          <span className="ml-2 text-muted-foreground">
            {t('finance.payments.outstanding', {
              amount: formatCents(invoice.outstandingCents, invoice.currency),
            })}
          </span>
        </>
      )}
    />
  );
}
