// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { EntityLink } from '@/components/entity-link';
import { GenerateButton } from '@/components/generate-button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SaveError } from '@/components/ui/field-error';
import {
  RecipientAddressWarning,
  useDriverAddressMissing,
} from '@/components/invoices/RecipientAddressWarning';
import { api } from '@/lib/api';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { formatCents } from '@/lib/formatting';

export interface SessionOwed {
  cents: number;
  currency: string;
  /** The invoice the session is on, null when it is on none. */
  invoiceId: string | null;
  /** The session can go on an invoice (it completed). */
  invoiceable: boolean;
  /** What the invoice bills: the whole cost of the session. */
  costCents: number;
  driverId: string | null;
}

/** What a driver still owes after a failed payment, and the invoice that collects it. */
export function SessionOwedNotice({
  sessionId,
  owed,
  children,
}: {
  sessionId: string;
  owed: SessionOwed;
  /** Why the payment needs an operator, with what the operator can do. */
  children?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Invoices span every site, so they need access to all of them.
  const canCreate = useHasCompanyWidePermission('invoices:write');
  const invoice = useCreateMutation({
    mutationFn: () =>
      api.post<{ invoice: { id: string } }>(`/v1/invoices/session/${sessionId}`, {}),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
      void queryClient.invalidateQueries({ queryKey: ['invoices'] });
      void navigate(`/invoices/${created.invoice.id}`);
    },
  });
  const [confirmOpen, setConfirmOpen] = useState(false);
  const addressMissing = useDriverAddressMissing(owed.driverId, confirmOpen);
  const offerInvoice = owed.invoiceId == null && owed.invoiceable && canCreate;
  return (
    <Alert variant="warning" className="mb-4 items-start" data-testid="session-owed">
      <AlertTriangle className="mt-0.5 h-4 w-4" />
      <div className="flex-1 space-y-2">
        <AlertTitle>{`${t('sessions.owed')}: ${formatCents(owed.cents, owed.currency)}`}</AlertTitle>
        {children != null && children !== false && <div className="text-sm">{children}</div>}
        {(offerInvoice || owed.invoiceId != null) && (
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{offerInvoice ? t('sessions.owedHelp') : t('sessions.owedInvoiced')}</span>
            {offerInvoice ? (
              <GenerateButton
                access={canCreate}
                label={t('sessions.generateInvoice')}
                pending={invoice.isPending}
                onClick={() => {
                  setConfirmOpen(true);
                }}
              />
            ) : (
              owed.invoiceId != null && (
                <EntityLink
                  fallback={null}
                  to={`/invoices/${owed.invoiceId}`}
                  className="text-link hover:underline"
                >
                  {t('sessions.noPaymentReason.viewInvoice')}
                </EntityLink>
              )
            )}
          </AlertDescription>
        )}
        {/* The dialog keeps its own text color inside the colored notice. */}
        <div className="text-foreground">
          <ConfirmDialog
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            variant="default"
            title={t('sessions.generateInvoice')}
            description={t('invoices.issueConfirm', {
              amount: formatCents(owed.costCents, owed.currency),
            })}
            confirmLabel={t('sessions.generateInvoice')}
            isPending={invoice.isPending}
            onConfirm={() => {
              if (!invoice.isPending) invoice.mutate();
              return false;
            }}
          >
            {addressMissing && <RecipientAddressWarning />}
            {invoice.isError && <SaveError error={invoice.error} />}
          </ConfirmDialog>
        </div>
      </div>
    </Alert>
  );
}
