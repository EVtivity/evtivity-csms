// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { TabPanel } from '@/components/ui/tab-panel';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/form-field';
import { EditButton } from '@/components/edit-button';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { useToast } from '@/components/ui/toast';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { formatCents } from '@/lib/formatting';
import { centsToMajorInput, parseMajorInputToCents } from '@evtivity/lib/currency';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { FieldError } from '@/components/ui/field-error';

/** GET and PATCH /v1/fleets/:id/credit-limit. */
export interface FleetCreditLimit {
  creditLimitCents: number | null;
  warningPercent: number;
  exposure: {
    unbilledCents: number;
    invoicedCents: number;
    runningCents: number;
    totalCents: number;
    currency: string;
  };
  level: 'ok' | 'warning' | 'reached' | null;
}

export interface FleetCreditLimitCardProps {
  fleetId: string;
}

const LEVEL_VARIANT = { ok: 'success', warning: 'warning', reached: 'destructive' } as const;
/** The credit used bar: the level's tone (the bar is hidden while no limit is set). */
const PROGRESS_VARIANT = { ok: 'default', warning: 'warning', reached: 'destructive' } as const;
const LEVEL_LABEL = {
  ok: 'fleets.creditLimit.levelOk',
  warning: 'fleets.creditLimit.levelWarning',
  reached: 'fleets.creditLimit.levelReached',
} as const;

/** The fleet's credit limit (account starts refused at the limit) and its exposure. */
export function FleetCreditLimitCard({ fleetId }: FleetCreditLimitCardProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  // Fleet billing changes money: fleets:write and payments:write, as the API.
  const canWriteFleets = useHasPermission('fleets:write');
  const canWritePayments = useHasPermission('payments:write');
  const canWrite = canWriteFleets && canWritePayments;
  const [editing, setEditing] = useState(false);
  const [errors, setErrors] = useState<{ limit?: string; percent?: string }>({});

  const queryKey = ['fleets', fleetId, 'credit-limit'];
  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey,
    queryFn: () => api.get<FleetCreditLimit>(`/v1/fleets/${fleetId}/credit-limit`),
    staleTime: 30_000,
  });

  const [{ limit, percent }, setForm, , base] = useLoadedValues(
    {
      limit: data?.creditLimitCents != null ? centsToMajorInput(data.creditLimitCents) : '',
      percent: String(data?.warningPercent ?? ''),
    },
    undefined,
    { recordId: editing ? fleetId : 'closed' },
  );
  const setField = fieldSetter(setForm);
  const setLimit = setField('limit');
  const setPercent = setField('percent');

  const mutation = useMutation({
    mutationFn: (body: { creditLimitCents?: number | null; warningPercent?: number }) =>
      api.patch<FleetCreditLimit>(`/v1/fleets/${fleetId}/credit-limit`, body),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKey, updated);
      toast({ title: t('fleets.creditLimit.updated'), variant: 'success' });
      setEditing(false);
    },
    onError: (err) => {
      toast({
        title: t('fleets.creditLimit.updateFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
  });

  function startEdit(): void {
    if (data == null) return;
    setErrors({});
    setEditing(true);
  }

  function save(e: React.SyntheticEvent): void {
    e.preventDefault();
    const next: { limit?: string; percent?: string } = {};
    // DecimalInput accepts "10,5" and "10.5" in any language and reports the
    // canonical "10.5"; parsed from the text, so no float rounding.
    const trimmed = limit.trim();
    const limitCents = trimmed === '' ? null : parseMajorInputToCents(trimmed);
    if (trimmed !== '' && (limitCents == null || limitCents <= 0)) {
      next.limit = t('fleets.creditLimit.invalidLimit');
    }
    const warningPercent = Number(percent);
    if (!Number.isInteger(warningPercent) || warningPercent < 1 || warningPercent > 99) {
      next.percent = t('fleets.creditLimit.invalidPercent');
    }
    setErrors(next);
    if (next.limit != null || next.percent != null) return;
    mutation.mutate(
      changedFields(
        { creditLimitCents: limitCents, warningPercent },
        {
          creditLimitCents: base.limit === '' ? null : parseMajorInputToCents(base.limit),
          warningPercent: Number(base.percent),
        },
      ),
    );
  }

  const currency = data?.exposure.currency ?? '';

  return (
    <TabPanel
      data-testid="fleet-credit-limit"
      title={t('fleets.creditLimit.title')}
      description={t('fleets.creditLimit.description')}
      actions={
        canWrite && !editing && data != null ? (
          <EditButton access={canWrite} label={t('common.edit')} onClick={startEdit} />
        ) : undefined
      }
      bodyClassName="space-y-4 text-sm"
      isLoading={isLoading}
      isError={isError}
      errorMessage={t('fleets.creditLimit.loadFailed')}
      onRetry={() => {
        void refetch();
      }}
    >
      {data != null && editing && (
        <form onSubmit={save} className="space-y-4" noValidate>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 items-start">
            <FormField
              id="fleet-credit-limit"
              label={
                <>
                  {t('fleets.creditLimit.limit')}
                  {currency !== '' ? ` (${currency})` : ''}
                </>
              }
              as="custom"
            >
              <DecimalInput
                id="fleet-credit-limit"
                value={limit}
                onChange={setLimit}
                decimalScale={2}
                invalid={errors.limit != null}
              />
              {errors.limit != null ? (
                <FieldError>{errors.limit}</FieldError>
              ) : (
                <p className="text-muted-foreground">{t('fleets.creditLimit.limitHelp')}</p>
              )}
            </FormField>
            <FormField
              id="fleet-credit-warning"
              label={t('fleets.creditLimit.warningPercent')}
              as="custom"
            >
              <Input
                id="fleet-credit-warning"
                type="number"
                min={1}
                max={99}
                step={1}
                value={percent}
                onChange={(e) => {
                  setPercent(e.target.value);
                }}
                invalid={errors.percent != null}
              />
              {errors.percent != null ? (
                <FieldError>{errors.percent}</FieldError>
              ) : (
                <p className="text-muted-foreground">{t('fleets.creditLimit.warningHelp')}</p>
              )}
            </FormField>
          </div>
          <div className="flex justify-end gap-2">
            <CancelButton
              onClick={() => {
                setEditing(false);
              }}
            />
            <SaveButton access={canWrite} isPending={mutation.isPending} />
          </div>
        </form>
      )}
      {data != null && !editing && (
        <DescriptionList layout="grid">
          <DescriptionItem
            label={t('fleets.creditLimit.limit')}
            valueClassName="flex items-center gap-2"
          >
            {data.creditLimitCents != null
              ? formatCents(data.creditLimitCents, currency)
              : t('fleets.creditLimit.noLimit')}
            {data.level != null && (
              <Badge variant={LEVEL_VARIANT[data.level]}>{t(LEVEL_LABEL[data.level])}</Badge>
            )}
          </DescriptionItem>
          <DescriptionItem label={t('fleets.creditLimit.warningPercent')}>
            {data.warningPercent}
          </DescriptionItem>
          <DescriptionItem
            label={t('fleets.creditLimit.exposure')}
            valueClassName="space-y-2"
            valueTestId="fleet-credit-exposure"
          >
            <span className="block">{formatCents(data.exposure.totalCents, currency)}</span>
            {data.creditLimitCents != null && data.creditLimitCents > 0 && (
              <Progress
                value={(data.exposure.totalCents / data.creditLimitCents) * 100}
                variant={PROGRESS_VARIANT[data.level ?? 'ok']}
                aria-hidden="true"
                data-testid="fleet-credit-used"
              />
            )}
          </DescriptionItem>
          <DescriptionItem label={t('fleets.creditLimit.unbilled')}>
            {formatCents(data.exposure.unbilledCents, currency)}
          </DescriptionItem>
          <DescriptionItem label={t('fleets.creditLimit.invoiced')}>
            {formatCents(data.exposure.invoicedCents, currency)}
          </DescriptionItem>
          <DescriptionItem label={t('fleets.creditLimit.running')}>
            {formatCents(data.exposure.runningCents, currency)}
          </DescriptionItem>
        </DescriptionList>
      )}
    </TabPanel>
  );
}
