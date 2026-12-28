// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isoWeekdayNames } from '@/lib/depot-time';
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Button } from '@/components/ui/button';
import { CreateButton } from '@/components/create-button';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { TabPanel } from '@/components/ui/tab-panel';
import { Pagination } from '@/components/ui/pagination';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import { formatRatePerKwh } from '@/lib/formatting';
import { SaveButton } from '@/components/save-button';
import { CancelButton } from '@/components/cancel-button';
import { SaveError } from '@/components/ui/field-error';
import { useFormErrors } from '@/hooks/use-form-errors';
import { changedFields, useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { useToast } from '@/components/ui/toast';
import { RecalculateElectricityCostAction } from '@/components/ElectricityCostNotices';
import { TimeInput } from '@/components/ui/time-input';
import { EditIconButton } from '@/components/edit-icon-button';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { FormField } from '@/components/ui/form-field';
import { EMPTY_RESTRICTION_FIELDS, restrictionErrors } from '@/lib/tariff-restrictions';

interface RateRestrictions {
  timeRange?: { startTime: string; endTime: string };
  daysOfWeek?: number[];
  dateRange?: { startDate: string; endDate: string };
}

interface ElectricityRate {
  id: number;
  siteId: string;
  name: string;
  ratePerKwh: number;
  restrictions: RateRestrictions | null;
  priority: number;
  isDefault: boolean;
}

type RestrictionType = 'always' | 'time' | 'timeDays' | 'date';

/** The weekday names in the language of the page, Sunday first (`daysOfWeek` counts from Sunday). */
function dayLabels(): string[] {
  const monday = isoWeekdayNames();
  return [monday[6] ?? '', ...monday.slice(0, 6)];
}

interface FormState {
  name: string;
  ratePerKwh: string;
  type: RestrictionType;
  startTime: string;
  endTime: string;
  daysOfWeek: number[];
  startDate: string;
  endDate: string;
}

const EMPTY_FORM: FormState = {
  name: '',
  ratePerKwh: '',
  type: 'always',
  startTime: '09:00',
  endTime: '17:00',
  daysOfWeek: [1, 2, 3, 4, 5],
  startDate: '06-01',
  endDate: '09-30',
};

function restrictionTypeOf(r: RateRestrictions | null): RestrictionType {
  if (r == null) return 'always';
  if (r.dateRange != null) return 'date';
  if (r.daysOfWeek != null && r.timeRange != null) return 'timeDays';
  if (r.timeRange != null) return 'time';
  return 'always';
}

function buildRestrictions(form: FormState): RateRestrictions | null {
  switch (form.type) {
    case 'time':
      return { timeRange: { startTime: form.startTime, endTime: form.endTime } };
    case 'timeDays':
      return {
        timeRange: { startTime: form.startTime, endTime: form.endTime },
        daysOfWeek: form.daysOfWeek,
      };
    case 'date':
      return { dateRange: { startDate: form.startDate, endDate: form.endDate } };
    default:
      return null;
  }
}

function rateForm(rate: ElectricityRate): FormState {
  return {
    name: rate.name,
    ratePerKwh: String(rate.ratePerKwh),
    type: restrictionTypeOf(rate.restrictions),
    startTime: rate.restrictions?.timeRange?.startTime ?? EMPTY_FORM.startTime,
    endTime: rate.restrictions?.timeRange?.endTime ?? EMPTY_FORM.endTime,
    daysOfWeek: rate.restrictions?.daysOfWeek ?? EMPTY_FORM.daysOfWeek,
    startDate: rate.restrictions?.dateRange?.startDate ?? EMPTY_FORM.startDate,
    endDate: rate.restrictions?.dateRange?.endDate ?? EMPTY_FORM.endDate,
  };
}

function rateBody(form: FormState): {
  name: string;
  ratePerKwh: number;
  restrictions: RateRestrictions | null;
} {
  return {
    name: form.name.trim(),
    ratePerKwh: Number(form.ratePerKwh),
    restrictions: buildRestrictions(form),
  };
}

/** What the form still needs: an empty rate is no rate of 0, that has to be typed. */
function formErrors(form: FormState, t: TFunction): Record<string, string> {
  const errors: Record<string, string> = {};
  if (form.name.trim() === '') errors.name = t('validation.required');
  if (form.ratePerKwh.trim() === '') errors.ratePerKwh = t('validation.required');
  else if (!Number.isFinite(Number(form.ratePerKwh))) {
    errors.ratePerKwh = t('validation.invalidNumber');
  }
  const type =
    form.type === 'time'
      ? 'time'
      : form.type === 'timeDays'
        ? 'dayTime'
        : form.type === 'date'
          ? 'seasonal'
          : 'default';
  const incomplete = restrictionErrors(type, {
    ...EMPTY_RESTRICTION_FIELDS,
    startTime: form.startTime,
    endTime: form.endTime,
    days: form.daysOfWeek,
    startDate: form.startDate,
    endDate: form.endDate,
  });
  for (const [field, key] of Object.entries(incomplete)) errors[field] = t(key);
  return errors;
}

export function SiteElectricityRatesTab({
  siteId,
  siteName,
}: {
  siteId: string;
  siteName: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  const canWrite = useHasPermission('sites:write');
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ElectricityRate | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ElectricityRate | null>(null);

  const queryKey = ['site-electricity-rates', siteId];
  const { currency } = useCompanyCurrency();

  // Rate periods by priority, highest first, paged on the server.
  const {
    data: pageRates,
    page,
    totalPages,
    setPage,
    isLoading,
    isError,
    refetch,
  } = usePaginatedQuery<ElectricityRate>(queryKey, `/v1/sites/${siteId}/electricity-rates`);
  const rates = pageRates ?? [];

  // The rate as the list holds it now, else as it was opened.
  const rate = editing == null ? null : (rates.find((r) => r.id === editing.id) ?? editing);
  const [form, setForm, , base] = useLoadedValues<FormState>(
    rate == null ? EMPTY_FORM : rateForm(rate),
    undefined,
    { recordId: dialogOpen ? String(editing?.id ?? 'new') : 'closed' },
  );

  // A delete that empties the last page steps back to the page before it.
  useEffect(() => {
    if (pageRates != null && page > totalPages) setPage(totalPages);
  }, [pageRates, page, totalPages, setPage]);

  function invalidate(): void {
    void queryClient.invalidateQueries({ queryKey });
  }

  function describeRestrictions(r: RateRestrictions | null): string {
    if (r == null) return t('sites.electricityRateAlways');
    const parts: string[] = [];
    if (r.daysOfWeek != null) {
      parts.push(r.daysOfWeek.map((d) => dayLabels()[d]).join(', '));
    }
    if (r.timeRange != null) {
      parts.push(`${r.timeRange.startTime}–${r.timeRange.endTime}`);
    }
    if (r.dateRange != null) {
      parts.push(`${r.dateRange.startDate} – ${r.dateRange.endDate}`);
    }
    return parts.join(' · ');
  }

  const saveMutation = useMutation({
    mutationFn: () =>
      editing == null
        ? api.post<ElectricityRate>(`/v1/sites/${siteId}/electricity-rates`, rateBody(form))
        : api.patch<ElectricityRate>(
            `/v1/sites/${siteId}/electricity-rates/${String(editing.id)}`,
            changedFields(rateBody(form), rateBody(base)),
          ),
    onSuccess: () => {
      toast({
        title:
          editing == null ? t('sites.electricityRateCreated') : t('sites.electricityRateUpdated'),
        variant: 'success',
      });
      setDialogOpen(false);
      invalidate();
    },
  });
  // A refusal of the server shows at its field.
  const { errors, saveError } = useFormErrors(saveMutation, submitted ? formErrors(form, t) : {}, {
    name: form.name,
    ratePerKwh: form.ratePerKwh,
    restrictions: buildRestrictions(form),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) =>
      api.delete<{ success: boolean }>(`/v1/sites/${siteId}/electricity-rates/${String(id)}`),
    onSuccess: () => {
      toast({ title: t('sites.electricityRateDeleted'), variant: 'success' });
      setDeleteTarget(null);
      invalidate();
    },
    onError: (err: unknown) => {
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
      // A rate that somebody else deleted meanwhile leaves the list.
      invalidate();
    },
  });

  function openCreate(): void {
    setEditing(null);
    setSubmitted(false);
    saveMutation.reset();
    setDialogOpen(true);
  }

  function openEdit(rate: ElectricityRate): void {
    setEditing(rate);
    setSubmitted(false);
    saveMutation.reset();
    setDialogOpen(true);
  }

  function toggleDay(day: number): void {
    setForm((f) => ({
      ...f,
      daysOfWeek: f.daysOfWeek.includes(day)
        ? f.daysOfWeek.filter((d) => d !== day)
        : [...f.daysOfWeek, day].sort((a, b) => a - b),
    }));
  }

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setSubmitted(true);
    if (Object.keys(formErrors(form, t)).length > 0) return;
    saveMutation.mutate();
  }

  return (
    <>
      <TabPanel
        title={t('sites.electricityRates')}
        isLoading={isLoading}
        isError={isError}
        onRetry={refetch}
        isEmpty={rates.length === 0}
        emptyMessage={
          <>
            <span className="block font-medium text-foreground">
              {t('sites.noElectricityRates')}
            </span>
            <span className="block">{t('sites.noElectricityRatesDescription')}</span>
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
            {rates.length > 0 && (
              <RecalculateElectricityCostAction
                siteId={siteId}
                siteName={siteName}
                size="default"
              />
            )}
            {canWrite && (
              <CreateButton
                access="sites:write"
                label={t('sites.addElectricityRate')}
                onClick={openCreate}
              />
            )}
          </div>
        }
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('sites.electricityRateName')}</TableHead>
              <TableHead className="text-right">{t('sites.ratePerKwh')}</TableHead>
              <TableHead>{t('sites.electricityRateRestrictions')}</TableHead>
              {canWrite && <TableHead className="text-right">{t('common.actions')}</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rates.map((rate) => (
              <TableRow key={rate.id}>
                <TableCell>{rate.name}</TableCell>
                <TableCell className="text-right">
                  {currency != null ? formatRatePerKwh(rate.ratePerKwh, currency) : '-'}
                </TableCell>
                <TableCell>{describeRestrictions(rate.restrictions)}</TableCell>
                {canWrite && (
                  <TableCell className="text-right">
                    <EditIconButton
                      access="sites:write"
                      title={t('common.edit')}
                      onClick={() => {
                        openEdit(rate);
                      }}
                    />
                    <RemoveIconButton
                      access="sites:write"
                      title={t('sites.deleteElectricityRate')}
                      onClick={() => {
                        setDeleteTarget(rate);
                      }}
                    />
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      </TabPanel>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editing == null ? t('sites.addElectricityRate') : t('sites.electricityRate')}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit} noValidate className="grid gap-4">
            <FormField id="rate-name" label={t('sites.electricityRateName')} error={errors.name}>
              <Input
                id="rate-name"
                value={form.name}
                onChange={(e) => {
                  setForm((f) => ({ ...f, name: e.target.value }));
                }}
                required
              />
            </FormField>
            <FormField id="rate-value" label={t('sites.ratePerKwh')} error={errors.ratePerKwh}>
              <DecimalInput
                id="rate-value"
                value={form.ratePerKwh}
                onChange={(value) => {
                  setForm((f) => ({ ...f, ratePerKwh: value }));
                }}
                required
              />
            </FormField>
            <FormField id="rate-type" label={t('sites.electricityRateRestrictions')}>
              <Select
                id="rate-type"
                value={form.type}
                onChange={(e) => {
                  setForm((f) => ({ ...f, type: e.target.value as RestrictionType }));
                }}
              >
                <option value="always">{t('sites.electricityRateAlways')}</option>
                <option value="time">{t('sites.electricityRateTimeOfDay')}</option>
                <option value="timeDays">{t('sites.electricityRateDayAndTime')}</option>
                <option value="date">{t('sites.electricityRateSeasonal')}</option>
              </Select>
            </FormField>

            {(form.type === 'time' || form.type === 'timeDays') && (
              <div className="grid grid-cols-2 gap-4 items-start">
                <FormField
                  id="rate-start-time"
                  label={t('pricing.startTime')}
                  error={errors.startTime}
                >
                  <TimeInput
                    id="rate-start-time"
                    value={form.startTime}
                    onChange={(next) => {
                      setForm((f) => ({ ...f, startTime: next }));
                    }}
                  />
                </FormField>
                <FormField id="rate-end-time" label={t('pricing.endTime')} error={errors.endTime}>
                  <TimeInput
                    id="rate-end-time"
                    value={form.endTime}
                    onChange={(next) => {
                      setForm((f) => ({ ...f, endTime: next }));
                    }}
                  />
                </FormField>
              </div>
            )}

            {form.type === 'timeDays' && (
              <FormField
                id="field-sites-electricity-rate-days-of-week"
                label={t('sites.electricityRateDaysOfWeek')}
                as="group"
                error={errors.days}
              >
                <div className="flex flex-wrap gap-2">
                  {dayLabels().map((label, day) => (
                    <Button
                      key={label}
                      type="button"
                      variant={form.daysOfWeek.includes(day) ? 'default' : 'outline'}
                      size="sm"
                      aria-pressed={form.daysOfWeek.includes(day)}
                      onClick={() => {
                        toggleDay(day);
                      }}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              </FormField>
            )}

            {form.type === 'date' && (
              <div className="grid grid-cols-2 gap-4 items-start">
                <FormField
                  id="rate-start-date"
                  label={t('pricing.startDate')}
                  error={errors.startDate}
                >
                  <Input
                    id="rate-start-date"
                    placeholder="MM-DD"
                    value={form.startDate}
                    onChange={(e) => {
                      setForm((f) => ({ ...f, startDate: e.target.value }));
                    }}
                  />
                </FormField>
                <FormField id="rate-end-date" label={t('pricing.endDate')} error={errors.endDate}>
                  <Input
                    id="rate-end-date"
                    placeholder="MM-DD"
                    value={form.endDate}
                    onChange={(e) => {
                      setForm((f) => ({ ...f, endDate: e.target.value }));
                    }}
                  />
                </FormField>
              </div>
            )}

            {saveMutation.isError && saveError != null && <SaveError error={saveError} />}
            <DialogFooter>
              <CancelButton
                onClick={() => {
                  setDialogOpen(false);
                }}
              />
              <SaveButton access="sites:write" isPending={saveMutation.isPending} />
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteTarget != null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={t('sites.deleteElectricityRate')}
        description={t('sites.confirmDeleteElectricityRate')}
        confirmLabel={t('common.delete')}
        variant="destructive"
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          if (deleteTarget != null) deleteMutation.mutate(deleteTarget.id);
        }}
      />
    </>
  );
}
