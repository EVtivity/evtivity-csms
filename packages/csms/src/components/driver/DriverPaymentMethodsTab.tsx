// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { formatCardBrand } from '@evtivity/lib/card-brand';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CreateButton } from '@/components/create-button';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { TabsContent } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { PaymentMethodForm } from '@/components/PaymentMethodForm';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { useRoleCeilingAllows } from '@/lib/permission-ceiling';
import { formatDateTime } from '@/lib/timezone';
import { providerLabel } from '@/payments/provider-label';
import { RemoveIconButton } from '@/components/remove-icon-button';

interface DriverPaymentMethod {
  id: string;
  driverId: string;
  provider: string | null;
  providerCustomerId: string | null;
  providerPaymentMethodId: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
  isDefault: boolean;
  createdAt: string;
}

export interface DriverPaymentMethodsTabProps {
  driverId: string;
  timezone: string;
}

export function DriverPaymentMethodsTab({
  driverId,
  timezone,
}: DriverPaymentMethodsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [addingPaymentMethod, setAddingPaymentMethod] = useState(false);
  const [deletePaymentMethodId, setDeletePaymentMethodId] = useState<string | null>(null);

  const {
    data: paymentMethods,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['drivers', driverId, 'payment-methods'],
    queryFn: () => api.get<DriverPaymentMethod[]>(`/v1/drivers/${driverId}/payment-methods`),
  });

  // The payment method routes take payments:write within a ceiling that reaches driver accounts.
  const hasPaymentsWrite = useHasPermission('payments:write');
  const ceilingReachesDrivers = useRoleCeilingAllows('drivers:write');
  const canWrite = hasPaymentsWrite && ceilingReachesDrivers;

  const deletePaymentMethodMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (pmId: string) =>
      api.delete(`/v1/drivers/${driverId}/payment-methods/${encodeURIComponent(pmId)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['drivers', driverId, 'payment-methods'] });
    },
  });

  const setDefaultMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (pmId: string) =>
      api.patch(`/v1/drivers/${driverId}/payment-methods/${encodeURIComponent(pmId)}/default`, {}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['drivers', driverId, 'payment-methods'] });
    },
  });

  return (
    <TabsContent value="payment-methods">
      <TabPanel
        title={t('payments.paymentMethods')}
        actions={
          !addingPaymentMethod ? (
            <CreateButton
              access={canWrite}
              label={t('payments.createPaymentMethod')}
              onClick={() => {
                setAddingPaymentMethod(true);
              }}
            />
          ) : undefined
        }
      >
        {addingPaymentMethod ? (
          <PaymentMethodForm
            driverId={driverId}
            onSuccess={() => {
              setAddingPaymentMethod(false);
              void queryClient.invalidateQueries({
                queryKey: ['drivers', driverId, 'payment-methods'],
              });
            }}
            onCancel={() => {
              setAddingPaymentMethod(false);
            }}
          />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('payments.provider')}</TableHead>
                  <TableHead>{t('payments.cardBrand')}</TableHead>
                  <TableHead>{t('payments.cardLast4')}</TableHead>
                  <TableHead>{t('payments.default')}</TableHead>
                  <TableHead>{t('common.created')}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading && (
                  <TableStateRow colSpan={6}>
                    <LoadingState />
                  </TableStateRow>
                )}
                {isError && (
                  <TableStateRow colSpan={6}>
                    <ErrorState
                      onRetry={() => {
                        void refetch();
                      }}
                    />
                  </TableStateRow>
                )}
                {paymentMethods?.map((pm) => (
                  <TableRow key={pm.id}>
                    <TableCell>
                      {pm.provider != null ? (
                        <Badge variant="secondary">{providerLabel(pm.provider, t)}</Badge>
                      ) : (
                        '-'
                      )}
                    </TableCell>
                    <TableCell>{formatCardBrand(pm.cardBrand) || '-'}</TableCell>
                    <TableCell>{pm.cardLast4 != null ? `****${pm.cardLast4}` : '-'}</TableCell>
                    <TableCell>
                      {pm.isDefault ? (
                        <Badge variant="default">{t('payments.default')}</Badge>
                      ) : canWrite ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setDefaultMutation.mutate(pm.id);
                          }}
                          disabled={setDefaultMutation.isPending}
                        >
                          {t('payments.setAsDefault')}
                        </Button>
                      ) : null}
                    </TableCell>
                    <TableCell>{formatDateTime(pm.createdAt, timezone)}</TableCell>
                    <TableCell>
                      <RemoveIconButton
                        access={canWrite}
                        title={t('common.delete')}
                        onClick={() => {
                          setDeletePaymentMethodId(pm.id);
                        }}
                        disabled={deletePaymentMethodMutation.isPending}
                      />
                    </TableCell>
                  </TableRow>
                ))}
                {!isLoading &&
                  !isError &&
                  (paymentMethods == null || paymentMethods.length === 0) && (
                    <TableStateRow colSpan={6}>
                      <EmptyState>{t('payments.noPaymentMethods')}</EmptyState>
                    </TableStateRow>
                  )}
              </TableBody>
            </Table>
          </div>
        )}
        <ConfirmDialog
          open={deletePaymentMethodId != null}
          onOpenChange={(open) => {
            if (!open) setDeletePaymentMethodId(null);
          }}
          title={t('common.delete')}
          description={t('payments.confirmDeletePaymentMethod', {
            brand: formatCardBrand(
              paymentMethods?.find((pm) => pm.id === deletePaymentMethodId)?.cardBrand,
            ),
            last4:
              paymentMethods?.find((pm) => pm.id === deletePaymentMethodId)?.cardLast4 ?? '****',
          })}
          confirmLabel={t('common.delete')}
          onConfirm={() => {
            if (deletePaymentMethodId != null) {
              deletePaymentMethodMutation.mutate(deletePaymentMethodId);
            }
          }}
          variant="destructive"
          isPending={deletePaymentMethodMutation.isPending}
        />
      </TabPanel>
    </TabsContent>
  );
}
