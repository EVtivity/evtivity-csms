// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Textarea } from '@/components/ui/textarea';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2, ChevronLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CreateButton } from '@/components/create-button';
import { Card, CardContent } from '@/components/ui/card';
import { Pagination } from '@/components/ui/pagination';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { Input } from '@/components/ui/input';
import { DateInput } from '@/components/ui/date-input';
import { Label } from '@/components/ui/label';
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
import { api } from '@/lib/api';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { LoadingLogo } from '@/components/loading-logo';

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

  // The server pages the holidays by date, earliest first.
  const {
    data: holidays,
    page,
    totalPages,
    setPage,
    isLoading,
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

  function handleBulkAdd(): void {
    const lines = bulkText
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    const parsed: { name: string; date: string }[] = [];
    for (const line of lines) {
      const match = /^(\d{4}-\d{2}-\d{2})\s+(.+)$/.exec(line);
      if (match != null && match[1] != null && match[2] != null) {
        parsed.push({ date: match[1], name: match[2].trim() });
      }
    }

    if (parsed.length === 0) return;
    bulkMutation.mutate({ holidays: parsed });
  }

  const sorted = holidays ?? [];

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Link
          to="/pricing"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ChevronLeft className="h-4 w-4" />
          {t('pricing.title')}
        </Link>
      </div>

      <div className="flex flex-col gap-4 *:w-full sm:flex-row sm:items-start sm:justify-between sm:*:w-auto">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">{t('pricing.holidays')}</h1>
          <p className="text-sm text-muted-foreground">{t('pricing.holidaysSubtitle')}</p>
        </div>
        {canWrite && (
          <div className="flex items-center gap-2">
            <CreateButton
              label={t('pricing.bulkAdd')}
              variant="outline"
              onClick={() => {
                setBulkOpen(true);
              }}
            />
            <CreateButton
              label={t('pricing.addHoliday')}
              onClick={() => {
                setCreateOpen(true);
              }}
            />
          </div>
        )}
      </div>

      {isLoading && <LoadingLogo size="inline" />}

      {sorted.length === 0 && !isLoading && (
        <p className="text-center text-sm text-muted-foreground">{t('pricing.noHolidays')}</p>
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
                    <TableCell>{holiday.date}</TableCell>
                    <TableCell>{holiday.name}</TableCell>
                    {canWrite && (
                      <TableCell className="text-right">
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t('pricing.deleteHoliday')}
                          onClick={() => {
                            setDeleteTarget(holiday);
                          }}
                        >
                          <Trash2 className="h-4 w-4 text-destructive" />
                        </Button>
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
              <div className="grid gap-2">
                <Label htmlFor="holiday-name">{t('pricing.holidayName')}</Label>
                <Input
                  id="holiday-name"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                  }}
                  placeholder="New Year's Day"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="holiday-date">{t('pricing.holidayDate')}</Label>
                <DateInput
                  id="holiday-date"
                  aria-label={t('pricing.holidayDate')}
                  value={date}
                  onChange={(value) => {
                    setDate(value);
                  }}
                />
              </div>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setCreateOpen(false);
                }}
              >
                {t('common.cancel')}
              </Button>
              <CreateButton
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
            <div className="grid gap-2">
              <Label htmlFor="holiday-bulk">{t('pricing.holidays')}</Label>
              <Textarea
                id="holiday-bulk"
                className="min-h-40"
                value={bulkText}
                onChange={(e) => {
                  setBulkText(e.target.value);
                }}
                placeholder={t('pricing.bulkAddPlaceholder')}
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setBulkOpen(false);
                }}
              >
                {t('common.cancel')}
              </Button>
              <CreateButton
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
        description={deleteTarget != null ? `${deleteTarget.name} (${deleteTarget.date})` : ''}
        confirmLabel={t('common.delete')}
        onConfirm={() => {
          if (deleteTarget != null) {
            deleteMutation.mutate(deleteTarget.id);
          }
        }}
        isPending={deleteMutation.isPending}
        variant="destructive"
      />
    </div>
  );
}
