// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useCanOpenPath } from '@/navigation/route-access';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { AttachButton } from '@/components/attach-button';
import { EntityCombobox } from '@/components/entity-combobox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { FormField } from '@/components/ui/form-field';
import { Pagination } from '@/components/ui/pagination';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { CreateButton } from '@/components/create-button';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { useUserTimezone } from '@/lib/timezone';
import { PairingFields, type PairingValue } from './PairingFields';
import { TerminalOnlineStatus } from './PaymentTerminalsTable';
import {
  PAYMENT_TERMINALS_KEY,
  terminalName,
  usePaymentTerminalFeature,
  type PaymentTerminal,
} from './payment-terminal-types';
import { FieldError, SaveError } from '@/components/ui/field-error';

const COLUMN_COUNT = 4;

/** The terminals that can be paired here: active and not paired to a station. */
const UNPAIRED_TERMINALS = { paired: 'false', status: 'active' };

/**
 * The payment terminals paired to a station (station Payment Terminals tab), with Pair
 * for an unpaired terminal and New Payment Terminal with the station chosen.
 * Renders nothing without `paymentTerminals:read` or while the feature is off.
 */
export function StationPaymentTerminalsCard({
  stationId,
}: {
  stationId: string;
}): React.JSX.Element | null {
  const canRead = useHasPermission('paymentTerminals:read');
  const { available } = usePaymentTerminalFeature();
  if (!canRead || !available) return null;
  return <StationPaymentTerminalsPanel stationId={stationId} />;
}

function StationPaymentTerminalsPanel({ stationId }: { stationId: string }): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const timezone = useUserTimezone();
  const hasTerminalWrite = useHasPermission('paymentTerminals:write');
  const hasStationsWrite = useHasPermission('stations:write');
  const canPair = hasTerminalWrite && hasStationsWrite;
  const [pairOpen, setPairOpen] = useState(false);
  const [terminalId, setTerminalId] = useState('');
  const [terminalLabel, setTerminalLabel] = useState('');
  const [pairing, setPairing] = useState<PairingValue>({ stationId, evseId: '' });
  const [pairSubmitted, setPairSubmitted] = useState(false);

  const { data, isLoading, isError, refetch, page, totalPages, setPage } =
    usePaginatedQuery<PaymentTerminal>(
      [...PAYMENT_TERMINALS_KEY, 'station', stationId],
      '/v1/payment-terminals',
      { stationId },
    );

  // Whether there is a terminal to pair here at all.
  const { data: candidates } = useQuery({
    queryKey: [...PAYMENT_TERMINALS_KEY, 'unpaired'],
    queryFn: () =>
      api.get<{ total: number }>('/v1/payment-terminals?paired=false&status=active&limit=1'),
    enabled: pairOpen,
  });

  const pair = useMutation({
    mutationFn: () =>
      api.post(`/v1/payment-terminals/${terminalId}/pair`, {
        stationId,
        evseId: pairing.evseId === '' ? null : pairing.evseId,
      }),
    onSuccess: () => {
      setPairOpen(false);
      toast({ variant: 'success', title: t('paymentTerminals.pairing.pairSuccess') });
      void queryClient.invalidateQueries({ queryKey: PAYMENT_TERMINALS_KEY });
    },
  });

  return (
    <TabPanel
      title={t('paymentTerminals.stationCard.title')}
      description={t('paymentTerminals.stationCard.description')}
      body="flush"
      actions={
        canPair ? (
          <div className="flex flex-wrap gap-2">
            <AttachButton
              access={['paymentTerminals:write', 'stations:write']}
              label={t('paymentTerminals.pairing.pair')}
              onClick={() => {
                setTerminalId('');
                setTerminalLabel('');
                setPairing({ stationId, evseId: '' });
                setPairSubmitted(false);
                pair.reset();
                setPairOpen(true);
              }}
            />
            <CreateButton
              access="paymentTerminals:write"
              label={t('paymentTerminals.create')}
              onClick={() => {
                void navigate(`/payment-terminals/new?stationId=${encodeURIComponent(stationId)}`);
              }}
            />
          </div>
        ) : undefined
      }
    >
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('paymentTerminals.columns.label')}</TableHead>
              <TableHead>{t('paymentTerminals.columns.connector')}</TableHead>
              <TableHead>{t('paymentTerminals.columns.status')}</TableHead>
              <TableHead>{t('paymentTerminals.columns.online')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <LoadingState />
              </TableStateRow>
            )}
            {isError && !isLoading && (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <ErrorState
                  onRetry={() => {
                    refetch();
                  }}
                />
              </TableStateRow>
            )}
            {!isLoading && !isError && data?.length === 0 && (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <EmptyState>{t('paymentTerminals.stationCard.empty')}</EmptyState>
              </TableStateRow>
            )}
            {data?.map((terminal) => (
              <TableRow
                key={terminal.id}
                className={
                  canOpen(`/payment-terminals/${terminal.id}`) ? 'cursor-pointer' : undefined
                }
                data-testid={`station-terminal-row-${terminal.id}`}
                onClick={
                  canOpen(`/payment-terminals/${terminal.id}`)
                    ? () => {
                        void navigate(`/payment-terminals/${terminal.id}`);
                      }
                    : undefined
                }
              >
                <TableCell className="font-medium text-link" data-testid="row-click-target">
                  {terminalName(terminal, t)}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {terminal.evseNumber != null
                    ? t('paymentTerminals.connector', { number: terminal.evseNumber })
                    : t('paymentTerminals.wholeStation')}
                </TableCell>
                <TableCell>
                  <Badge variant={terminal.status === 'active' ? 'success' : 'secondary'}>
                    {t(`paymentTerminals.status.${terminal.status}`)}
                  </Badge>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <TerminalOnlineStatus terminal={terminal} timezone={timezone} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {totalPages > 1 && (
        <div className="px-6 pb-6">
          <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
        </div>
      )}
      <ConfirmDialog
        open={pairOpen}
        onOpenChange={setPairOpen}
        variant="default"
        asForm
        title={t('paymentTerminals.stationCard.pairTitle')}
        description={t('paymentTerminals.stationCard.pairDescription')}
        confirmLabel={t('paymentTerminals.pairing.pair')}
        isPending={pair.isPending}
        onConfirm={() => {
          setPairSubmitted(true);
          if (terminalId === '') return false;
          pair.mutate();
          return false;
        }}
      >
        <div className="space-y-4">
          <FormField
            id="station-terminal-pick"
            label={t('paymentTerminals.stationCard.terminal')}
            as="custom"
          >
            <EntityCombobox<PaymentTerminal>
              id="station-terminal-pick"
              value={terminalId}
              valueLabel={terminalLabel}
              invalid={pairSubmitted && terminalId === ''}
              onChange={(id, terminal) => {
                setTerminalId(id);
                setTerminalLabel(terminal == null ? '' : terminalName(terminal, t));
                pair.reset();
              }}
              placeholder={t('paymentTerminals.stationCard.selectTerminal')}
              source="/payment-terminals"
              queryKey={PAYMENT_TERMINALS_KEY[0]}
              listPath="/v1/payment-terminals"
              listParams={UNPAIRED_TERMINALS}
              getLabel={(terminal) => terminalName(terminal, t)}
            />
            {pairSubmitted && terminalId === '' && (
              <FieldError>{t('validation.selectRequired')}</FieldError>
            )}
            {candidates?.total === 0 && (
              <p className="text-xs text-muted-foreground">
                {t('paymentTerminals.stationCard.noUnpaired')}
              </p>
            )}
          </FormField>
          <PairingFields
            idPrefix="station-terminal-pair"
            value={pairing}
            fixedStationId={stationId}
            onChange={(next) => {
              setPairing(next);
              pair.reset();
            }}
          />
          {pair.isError && <SaveError error={pair.error} />}
        </div>
      </ConfirmDialog>
    </TabPanel>
  );
}
