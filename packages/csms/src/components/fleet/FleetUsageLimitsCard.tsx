// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { centsToMajorInput, parseMajorInputToCents } from '@evtivity/lib/currency';
import { USAGE_LIMIT_BOUNDS } from '@evtivity/lib/fleet-usage-limits';
import { TabPanel } from '@/components/ui/tab-panel';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EditButton } from '@/components/edit-button';
import { SaveButton } from '@/components/save-button';
import { useSavedToast } from '@/components/saved-message';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { useHasPermission, useIsFleetUser } from '@/lib/auth';
import { formatCents, formatNumber, formatNumberUpTo } from '@/lib/formatting';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import { parseUsageLimitInput } from '@/components/fleet/FleetCardChargeFields';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { CancelButton } from '@/components/cancel-button';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

type UsageKind = 'daily_sessions' | 'concurrent_sessions' | 'energy' | 'pool_spend';

/** GET and PATCH /v1/fleets/:id/usage-limits. Spend fields are null without payments:read. */
export interface FleetUsageLimits {
  dailySessionLimit: number | null;
  concurrentSessionLimit: number | null;
  monthlyEnergyLimitKwh: number | null;
  monthlySpendLimitCents: number | null;
  memberMonthlySpendLimitCents: number | null;
  usageAlertPercent: number;
  usage: { kind: UsageKind; limit: number | null; used: number | null }[];
}

type LimitKey = 'daily' | 'concurrent' | 'energy' | 'spend' | 'memberSpend';
type CountField = 'dailySessionLimit' | 'concurrentSessionLimit' | 'monthlyEnergyLimitKwh';
type SpendField = 'monthlySpendLimitCents' | 'memberMonthlySpendLimitCents';

const COUNT_FIELDS: readonly {
  field: CountField;
  key: 'daily' | 'concurrent' | 'energy';
  bounds: { min: number; max: number };
}[] = [
  { field: 'dailySessionLimit', key: 'daily', bounds: USAGE_LIMIT_BOUNDS.fleetDailySessions },
  {
    field: 'concurrentSessionLimit',
    key: 'concurrent',
    bounds: USAGE_LIMIT_BOUNDS.fleetConcurrentSessions,
  },
  {
    field: 'monthlyEnergyLimitKwh',
    key: 'energy',
    bounds: USAGE_LIMIT_BOUNDS.fleetMonthlyEnergyKwh,
  },
];

const SPEND_FIELDS: readonly {
  field: SpendField;
  key: 'spend' | 'memberSpend';
  bounds: { min: number; max: number };
}[] = [
  {
    field: 'monthlySpendLimitCents',
    key: 'spend',
    bounds: USAGE_LIMIT_BOUNDS.fleetMonthlySpendCents,
  },
  {
    field: 'memberMonthlySpendLimitCents',
    key: 'memberSpend',
    bounds: USAGE_LIMIT_BOUNDS.memberMonthlySpendCents,
  },
];

const USAGE_KIND: Partial<Record<CountField | SpendField, UsageKind>> = {
  dailySessionLimit: 'daily_sessions',
  concurrentSessionLimit: 'concurrent_sessions',
  monthlyEnergyLimitKwh: 'energy',
  monthlySpendLimitCents: 'pool_spend',
};

const USED_KEY = {
  daily_sessions: 'fleets.usageLimits.usedToday',
  concurrent_sessions: 'fleets.usageLimits.usedNow',
  energy: 'fleets.usageLimits.usedThisMonth',
  pool_spend: 'fleets.usageLimits.usedThisMonth',
} as const satisfies Record<UsageKind, string>;

/** A spend limit typed in major units: null for empty, the cents within bounds, else 'invalid'. */
function parseSpendInput(
  text: string,
  bounds: { min: number; max: number },
): number | null | 'invalid' {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const cents = parseMajorInputToCents(trimmed);
  if (cents == null || cents < bounds.min || cents > bounds.max) return 'invalid';
  return cents;
}

/**
 * The usage limits of the fleet's account sessions with their use this
 * period, edited in a dialog by users who may change them. Spend limits show
 * only with payments:read.
 */
export function FleetUsageLimitsCard({ fleetId }: { fleetId: string }): React.JSX.Element {
  const { t } = useTranslation();
  const isFleetUser = useIsFleetUser();
  const canReadPayments = useHasPermission('payments:read');
  // As the API: operators need fleets:write and payments:write, fleet users fleetBilling:write.
  const canWriteFleets = useHasPermission('fleets:write');
  const canWritePayments = useHasPermission('payments:write');
  const canWriteFleetBilling = useHasPermission('fleetBilling:write');
  const canWrite = isFleetUser ? canWriteFleetBilling : canWriteFleets && canWritePayments;
  const currency = useCompanyCurrency().currency ?? '';
  const [editing, setEditing] = useState(false);
  const queryClient = useQueryClient();

  const queryKey = ['fleets', fleetId, 'usage-limits'];
  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey,
    queryFn: () => api.get<FleetUsageLimits>(`/v1/fleets/${fleetId}/usage-limits`),
    staleTime: 30_000,
  });

  function amount(field: CountField | SpendField, value: number): string {
    if (field === 'monthlyEnergyLimitKwh') return `${formatNumberUpTo(value, 1)} kWh`;
    if (field === 'monthlySpendLimitCents' || field === 'memberMonthlySpendLimitCents') {
      return formatCents(value, currency);
    }
    return formatNumber(value, 0);
  }

  function valueText(field: CountField | SpendField, limit: number | null): React.JSX.Element {
    if (limit == null) {
      return <span className="text-muted-foreground">{t('fleets.usageLimits.noLimit')}</span>;
    }
    const kind = USAGE_KIND[field];
    const state = kind == null ? undefined : data?.usage.find((s) => s.kind === kind);
    if (kind == null || state?.used == null) return <span>{amount(field, limit)}</span>;
    const reached = state.used >= limit;
    return (
      <span className={reached ? 'text-destructive' : undefined}>
        {t(USED_KEY[kind], { used: amount(field, state.used), limit: amount(field, limit) })}
      </span>
    );
  }

  const rows: { field: CountField | SpendField; key: LimitKey }[] = [
    ...COUNT_FIELDS,
    ...(canReadPayments ? SPEND_FIELDS : []),
  ];

  return (
    <>
      <TabPanel
        data-testid="fleet-usage-limits"
        title={t('fleets.usageLimits.title')}
        description={t('fleets.usageLimits.description')}
        actions={
          canWrite && data != null ? (
            <EditButton
              access={canWrite}
              label={t('common.edit')}
              onClick={() => {
                setEditing(true);
              }}
            />
          ) : undefined
        }
        bodyClassName="text-sm"
        isLoading={isLoading}
        isError={isError}
        errorMessage={t('fleets.usageLimits.loadFailed')}
        onRetry={() => {
          void refetch();
        }}
      >
        {data != null && (
          <DescriptionList layout="grid">
            {rows.map(({ field, key }) => (
              <DescriptionItem
                key={field}
                label={t(`fleets.usageLimits.${key}`)}
                valueClassName="tabular-nums"
              >
                {valueText(field, data[field])}
              </DescriptionItem>
            ))}
            <DescriptionItem label={t('fleets.usageLimits.alertPercent')}>
              {data.usageAlertPercent}
            </DescriptionItem>
          </DescriptionList>
        )}
      </TabPanel>
      {editing && data != null && (
        <FleetUsageLimitsDialog
          fleetId={fleetId}
          limits={data}
          currency={currency}
          withSpend={canReadPayments}
          canWrite={canWrite}
          onSaved={(updated) => {
            queryClient.setQueryData(queryKey, updated);
          }}
          onClose={() => {
            setEditing(false);
          }}
        />
      )}
    </>
  );
}

/** The limits as typed, empty for no limit. */
function limitsForm(limits: FleetUsageLimits): {
  counts: Record<CountField, string>;
  spends: Record<SpendField, string>;
  percent: string;
} {
  const count = (value: number | null): string => (value == null ? '' : String(value));
  const money = (value: number | null): string => (value == null ? '' : centsToMajorInput(value));
  return {
    counts: {
      dailySessionLimit: count(limits.dailySessionLimit),
      concurrentSessionLimit: count(limits.concurrentSessionLimit),
      monthlyEnergyLimitKwh: count(limits.monthlyEnergyLimitKwh),
    },
    spends: {
      monthlySpendLimitCents: money(limits.monthlySpendLimitCents),
      memberMonthlySpendLimitCents: money(limits.memberMonthlySpendLimitCents),
    },
    percent: String(limits.usageAlertPercent),
  };
}

function FleetUsageLimitsDialog({
  fleetId,
  limits,
  currency,
  withSpend,
  canWrite,
  onSaved,
  onClose,
}: {
  fleetId: string;
  limits: FleetUsageLimits;
  currency: string;
  withSpend: boolean;
  canWrite: boolean;
  onSaved: (updated: FleetUsageLimits) => void;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const [form, setForm, , base] = useLoadedValues(limitsForm(limits), undefined, {
    recordId: fleetId,
  });
  const { counts, spends, percent } = form;
  const setCounts = (update: (prev: typeof counts) => typeof counts): void => {
    setForm((prev) => ({ ...prev, counts: update(prev.counts) }));
  };
  const setSpends = (update: (prev: typeof spends) => typeof spends): void => {
    setForm((prev) => ({ ...prev, spends: update(prev.spends) }));
  };
  const setPercent = fieldSetter(setForm)('percent');
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const mutation = useMutation({
    mutationFn: (body: Record<string, number | null>) =>
      api.patch<FleetUsageLimits>(`/v1/fleets/${fleetId}/usage-limits`, body),
    onSuccess: (updated) => {
      onSaved(updated);
      savedToast();
      onClose();
    },
  });

  const parsedCounts = COUNT_FIELDS.map((f) => ({
    ...f,
    value: parseUsageLimitInput(counts[f.field], f.bounds),
  }));
  const parsedSpends = withSpend
    ? SPEND_FIELDS.map((f) => ({ ...f, value: parseSpendInput(spends[f.field], f.bounds) }))
    : [];
  const percentValue = parseUsageLimitInput(percent, USAGE_LIMIT_BOUNDS.alertPercent);
  const hasErrors =
    parsedCounts.some((f) => f.value === 'invalid') ||
    parsedSpends.some((f) => f.value === 'invalid') ||
    percentValue == null ||
    percentValue === 'invalid';

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (hasErrors) return;
    const edited = {
      ...changedFields(counts, base.counts),
      ...changedFields(spends, base.spends),
    };
    const body: Record<string, number | null> = {};
    for (const f of [...parsedCounts, ...parsedSpends]) {
      if (f.value !== 'invalid' && f.field in edited) body[f.field] = f.value;
    }
    if (typeof percentValue === 'number' && percent !== base.percent) {
      body['usageAlertPercent'] = percentValue;
    }
    if (Object.keys(body).length === 0) {
      onClose();
      return;
    }
    mutation.mutate(body);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent scrollable className="max-w-[95vw] md:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('fleets.usageLimits.editTitle')}</DialogTitle>
        </DialogHeader>
        <DialogForm onSubmit={handleSubmit} noValidate>
          <DialogBody className="grid gap-4">
            {parsedCounts.map(({ field, key, bounds, value }) => {
              const id = `fleet-usage-${key}`;
              const invalid = hasSubmitted && value === 'invalid';
              return (
                <div key={field} className="grid gap-2">
                  <Label htmlFor={id}>{t(`fleets.usageLimits.${key}`)}</Label>
                  <Input
                    id={id}
                    type="number"
                    min={bounds.min}
                    max={bounds.max}
                    step={1}
                    value={counts[field]}
                    onChange={(e) => {
                      setCounts((prev) => ({ ...prev, [field]: e.target.value }));
                      mutation.reset();
                    }}
                    aria-describedby={`${id}-hint`}
                    aria-invalid={invalid ? true : undefined}
                    invalid={invalid}
                  />
                  {invalid && (
                    <FieldError>
                      {t('fleets.usageLimits.invalidWhole', {
                        min: formatNumber(bounds.min, 0),
                        max: formatNumber(bounds.max, 0),
                      })}
                    </FieldError>
                  )}
                  <p id={`${id}-hint`} className="text-xs text-muted-foreground">
                    {t(`fleets.usageLimits.${key}Hint`)}
                  </p>
                </div>
              );
            })}
            {parsedSpends.map(({ field, key, bounds, value }) => {
              const id = `fleet-usage-${key}`;
              const invalid = hasSubmitted && value === 'invalid';
              return (
                <div key={field} className="grid gap-2">
                  <Label htmlFor={id}>
                    {t(`fleets.usageLimits.${key}`)}
                    {currency !== '' ? ` (${currency})` : ''}
                  </Label>
                  <DecimalInput
                    id={id}
                    value={spends[field]}
                    onChange={(next) => {
                      setSpends((prev) => ({ ...prev, [field]: next }));
                      mutation.reset();
                    }}
                    decimalScale={2}
                    aria-describedby={`${id}-hint`}
                    aria-invalid={invalid ? true : undefined}
                    invalid={invalid}
                  />
                  {invalid && (
                    <FieldError>
                      {t('fleets.usageLimits.invalidAmount', {
                        min: formatCents(bounds.min, currency),
                        max: formatCents(bounds.max, currency),
                      })}
                    </FieldError>
                  )}
                  <p id={`${id}-hint`} className="text-xs text-muted-foreground">
                    {t(`fleets.usageLimits.${key}Hint`)}
                  </p>
                </div>
              );
            })}
            <FormField
              id="fleet-usage-alert"
              label={t('fleets.usageLimits.alertPercent')}
              help={t('fleets.usageLimits.alertPercentHint')}
              error={
                hasSubmitted && typeof percentValue !== 'number'
                  ? t('fleets.creditLimit.invalidPercent')
                  : undefined
              }
            >
              <Input
                id="fleet-usage-alert"
                type="number"
                min={USAGE_LIMIT_BOUNDS.alertPercent.min}
                max={USAGE_LIMIT_BOUNDS.alertPercent.max}
                step={1}
                value={percent}
                onChange={(e) => {
                  setPercent(e.target.value);
                  mutation.reset();
                }}
                aria-invalid={hasSubmitted && typeof percentValue !== 'number' ? true : undefined}
              />
            </FormField>
          </DialogBody>
          {mutation.isError && <SaveError error={mutation.error} />}
          <DialogFooter>
            <CancelButton onClick={onClose} />
            <SaveButton access={canWrite} isPending={mutation.isPending} />
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}
