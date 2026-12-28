// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { DetailPage } from '@/components/ui/detail-page';
import { Textarea } from '@/components/ui/textarea';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CreateButton } from '@/components/create-button';
import { Card, CardContent } from '@/components/ui/card';
import { Pagination } from '@/components/ui/pagination';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { Input } from '@/components/ui/input';
import { DateInput } from '@/components/ui/date-input';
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
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import { SaveError } from '@/components/ui/field-error';
import { api } from '@/lib/api';
import { formatCalendarDate } from '@/lib/formatting';
import { parseHolidayLines } from '@/lib/holiday-lines';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { LoadingLogo } from '@/components/loading-logo';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { EmptyState, ErrorState } from '@/components/ui/content-state';
import { CancelButton } from '@/components/cancel-button';
import { FormField } from '@/components/ui/form-field';

interface Holiday {
  id: number;
  name: string;
  date: string;
  createdAt: string;
}

interface BulkCreateResult {
  created: Holiday[];
  skipped: { date: string; reason: 'duplicate' }[];
}

function longDate(date: string): string {
  return formatCalendarDate(date, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function PricingHolidays(): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // Holiday writes are company-wide: the API answers 404 to a site-restricted user.
  const canWrite = useHasCompanyWidePermission('pricing:write');

  const [createOpen, setCreateOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Holiday | null>(null);

  const [name, setName] = useState('');
  const [date, setDate] = useState('');
  const [bulkText, setBulkText] = useState('');
  const [bulkSubmitted, setBulkSubmitted] = useState(false);

  // The server pages the holidays by date, earliest first.
  const {
    data: holidays,
    page,
    totalPages,
    setPage,
    isLoading,
    isError,
    refetch,
  } = usePaginatedQuery<Holiday>('pricing-holidays', '/v1/pricing-holidays');

  // A delete that empties the last page steps back to the page before it.
  useEffect(() => {
    if (holidays != null && page > totalPages) setPage(totalPages);
  }, [holidays, page, totalPages, setPage]);

  const createMutation = useMutation({
    mutationFn: (body: { name: string; date: string }) => api.post('/v1/pricing-holidays', body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['pricing-holidays'] });
      setCreateOpen(false);
      setName('');
      setDate('');
    },
  });

  const bulkMutation = useMutation({
    mutationFn: (body: { holidays: { name: string; date: string }[] }) =>
      api.post<BulkCreateResult>('/v1/pricing-holidays/bulk', body),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: ['pricing-holidays'] });
      setBulkOpen(false);
      setBulkText('');
      setBulkSubmitted(false);
      const createdCount = data.created.length;
      const skippedCount = data.skipped.length;
      if (skippedCount > 0) {
        toast({
          title: t('pricing.bulkHolidaySummary', {
            created: createdCount,
            skipped: skippedCount,
          }),
          variant: createdCount > 0 ? 'success' : 'warning',
        });
      } else if (createdCount > 0) {
        toast({
          title: t('pricing.bulkHolidayAllImported', { count: createdCount }),
          variant: 'success',
        });
      }
    },
  });

  const deleteMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (id: number) => api.delete(`/v1/pricing-holidays/${String(id)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['pricing-holidays'] });
      setDeleteTarget(null);
    },
  });

  function handleCreate(): void {
    if (name.trim() === '' || date.trim() === '') return;
    createMutation.mutate({ name: name.trim(), date: date.trim() });
  }

  const { holidays: parsed, wrongLine } = parseHolidayLines(bulkText);

  function handleBulkAdd(): void {
    setBulkSubmitted(true);
    if (wrongLine != null || parsed.length === 0) return;
    bulkMutation.mutate({ holidays: parsed });
  }

  const sorted = holidays ?? [];

  return (
    <DetailPage
      backTo="/pricing"
      title={t('pricing.holidays')}
      subtitle={<p className="text-sm text-muted-foreground">{t('pricing.holidaysSubtitle')}</p>}
      actions={
        canWrite ? (
          <>
            <CreateButton
              access={canWrite}
              label={t('pricing.bulkAdd')}
              variant="outline"
              onClick={() => {
                bulkMutation.reset();
                setBulkOpen(true);
              }}
            />
            <CreateButton
              access={canWrite}
              label={t('pricing.addHoliday')}
              onClick={() => {
                createMutation.reset();
                setCreateOpen(true);
              }}
            />
          </>
        ) : null
      }
    >
      {isLoading && <LoadingLogo size="inline" />}

      {isError && <ErrorState onRetry={refetch} />}

      {sorted.length === 0 && !isLoading && !isError && (
        <EmptyState>{t('pricing.noHolidays')}</EmptyState>
      )}

      {sorted.length > 0 && (
        <Card>
          <CardContent className="overflow-x-auto p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('pricing.holidayDate')}</TableHead>
                  <TableHead>{t('pricing.holidayName')}</TableHead>
                  {canWrite && <TableHead className="w-16" />}
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map((holiday) => (
                  <TableRow key={holiday.id}>
                    <TableCell>{longDate(holiday.date)}</TableCell>
                    <TableCell>{holiday.name}</TableCell>
                    {canWrite && (
                      <TableCell className="text-right">
                        <RemoveIconButton
                          access={canWrite}
                          title={t('pricing.deleteHoliday')}
                          onClick={() => {
                            setDeleteTarget(holiday);
                          }}
                        />
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('pricing.addHoliday')}</DialogTitle>
            <DialogDescription>{t('pricing.addHolidayDescription')}</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleCreate();
            }}
            noValidate
            className="grid gap-4"
            data-testid="holiday-create-form"
          >
            <div className="grid gap-4">
              <FormField id="holiday-name" label={t('pricing.holidayName')}>
                <Input
                  id="holiday-name"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                  }}
                  placeholder="New Year's Day"
                />
              </FormField>
              <FormField id="holiday-date" label={t('pricing.holidayDate')}>
                <DateInput
                  id="holiday-date"
                  aria-label={t('pricing.holidayDate')}
                  value={date}
                  onChange={(value) => {
                    setDate(value);
                  }}
                />
              </FormField>
            </div>
            {createMutation.isError && <SaveError error={createMutation.error} />}
            <DialogFooter>
              <CancelButton
                onClick={() => {
                  setCreateOpen(false);
                }}
              />
              <CreateButton
                access={canWrite}
                type="submit"
                disabled={createMutation.isPending || name.trim() === '' || date.trim() === ''}
                label={t('common.create')}
              />
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={bulkOpen} onOpenChange={setBulkOpen}>
        <DialogContent className="max-w-[95vw] md:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('pricing.bulkAdd')}</DialogTitle>
            <DialogDescription>{t('pricing.bulkAddDescription')}</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleBulkAdd();
            }}
            noValidate
            className="grid gap-4"
            data-testid="holiday-bulk-form"
          >
            <FormField
              id="holiday-bulk"
              label={t('pricing.holidays')}
              error={
                bulkSubmitted &&
                wrongLine != null &&
                t('pricing.bulkHolidayWrongLine', {
                  number: wrongLine.number,
                  line: wrongLine.text,
                })
              }
            >
              <Textarea
                id="holiday-bulk"
                className="min-h-40"
                value={bulkText}
                onChange={(e) => {
                  setBulkText(e.target.value);
                }}
                placeholder={t('pricing.bulkAddPlaceholder')}
              />
            </FormField>
            {bulkMutation.isError && <SaveError error={bulkMutation.error} />}
            <DialogFooter>
              <CancelButton
                onClick={() => {
                  setBulkOpen(false);
                }}
              />
              <CreateButton
                access={canWrite}
                type="submit"
                disabled={bulkMutation.isPending || bulkText.trim() === ''}
                label={t('pricing.bulkAdd')}
              />
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteTarget != null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={t('pricing.deleteHoliday')}
        description={
          deleteTarget != null ? `${deleteTarget.name} (${longDate(deleteTarget.date)})` : ''
        }
        confirmLabel={t('common.delete')}
        onConfirm={() => {
          if (deleteTarget != null) {
            deleteMutation.mutate(deleteTarget.id);
          }
        }}
        isPending={deleteMutation.isPending}
        variant="destructive"
      />
    </DetailPage>
  );
}
