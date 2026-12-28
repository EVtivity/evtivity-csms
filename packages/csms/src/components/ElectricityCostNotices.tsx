// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SaveError } from '@/components/ui/field-error';
import { InfoNote } from '@/components/ui/info-note';
import { Label } from '@/components/ui/label';
import { DateRangeControl } from '@/components/DateRangeControl';
import { useToast } from '@/components/ui/toast';
import { RecalculateButton } from '@/components/recalculate-button';
import { getErrorMessage } from '@/lib/error-message';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { useUserTimezone } from '@/lib/timezone';
import { toZonedInput } from '@evtivity/lib/timezone';

interface ReplaceResult {
  replaced: number;
  kept: number;
  next: string | null;
}

interface RecalculateResult {
  updated: number;
  remaining: number;
  next: string | null;
}

interface Totals {
  updated: number;
  remaining: number;
  replaced: number;
  kept: number;
}

/**
 * Recalculate electricity cost of one site (POST
 * /v1/sites/:id/electricity-cost/recalculate) behind a ConfirmDialog. Repeats
 * the request until every session was read. A second choice, off by
 * default, also replaces the stored costs of chosen days. Hidden from users
 * who cannot edit sites.
 */
export function RecalculateElectricityCostAction({
  siteId,
  siteName,
  timezone,
  size = 'sm',
}: {
  siteId: string;
  siteName: string;
  /** The time zone of the site, which its days are in; on a page of the site it is known. */
  timezone?: string | null | undefined;
  size?: 'default' | 'sm';
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canEditSites = useHasPermission('sites:write');
  const pageTimezone = useUserTimezone();
  const today = toZonedInput(new Date(), timezone ?? pageTimezone).slice(0, 10);
  const [open, setOpen] = useState(false);
  const [replace, setReplace] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const daysValid = from !== '' && to !== '' && from <= to;
  const days = new URLSearchParams({ from, to }).toString();
  const stored = useQuery({
    queryKey: ['sites', siteId, 'stored-electricity-costs', from, to],
    queryFn: () =>
      api.get<{ sessions: number }>(`/v1/sites/${siteId}/electricity-cost/stored?${days}`),
    enabled: open && replace && daysValid,
    staleTime: 0,
  });
  // The question names the number, so nothing is replaced before it is known, nor on an old one.
  const countFailed = stored.isLoadingError || stored.isRefetchError;
  const blockedReason = !replace
    ? null
    : !daysValid
      ? t('sites.electricityCostReplaceDays')
      : stored.isFetching
        ? t('sites.electricityCostCounting')
        : countFailed || stored.data == null
          ? t('sites.electricityCostCountUnknown')
          : null;

  const mutation = useMutation({
    mutationFn: async (): Promise<Totals> => {
      const total: Totals = { updated: 0, remaining: 0, replaced: 0, kept: 0 };
      let after: string | null = null;
      do {
        const result: RecalculateResult = await api.post<RecalculateResult>(
          `/v1/sites/${siteId}/electricity-cost/recalculate`,
          after != null ? { after } : {},
        );
        total.updated += result.updated;
        total.remaining = result.remaining;
        after = result.next;
      } while (after != null);
      if (replace) {
        do {
          const result: ReplaceResult = await api.post<ReplaceResult>(
            `/v1/sites/${siteId}/electricity-cost/replace`,
            { from, to, ...(after != null ? { after } : {}) },
          );
          total.replaced += result.replaced;
          total.kept += result.kept;
          after = result.next;
        } while (after != null);
      }
      return total;
    },
    onSuccess: (result) => {
      setOpen(false);
      const remaining =
        result.remaining > 0
          ? t('sites.electricityCostRecalculateRemaining', { count: result.remaining })
          : undefined;
      const replacedText = replace
        ? t('sites.electricityCostReplaced', { replaced: result.replaced, kept: result.kept })
        : undefined;
      const description = [replacedText, remaining].filter((text) => text != null).join(' ');
      toast({
        title:
          result.updated > 0
            ? t('sites.electricityCostRecalculated', { count: result.updated })
            : result.replaced > 0
              ? t('sites.electricityCostReplacedTitle')
              : result.kept > 0
                ? t('sites.electricityCostKeptTitle')
                : t('sites.electricityCostRecalculateNone'),
        ...(description !== '' ? { description } : {}),
        variant: result.updated + result.replaced > 0 ? 'success' : 'default',
      });
    },
    onError: (err: unknown) => {
      toast({
        title: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
    // After an error too: earlier requests of the same click stored their part.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
      void queryClient.invalidateQueries({ queryKey: ['sites', siteId] });
      void queryClient.invalidateQueries({ queryKey: ['stations'] });
    },
  });

  if (!canEditSites) return null;

  return (
    <>
      <RecalculateButton
        access="sites:write"
        label={t('sites.electricityCostRecalculate')}
        size={size}
        disabled={mutation.isPending}
        onClick={() => {
          // Every opening starts without the second choice, on the current month.
          setReplace(false);
          setFrom(`${today.slice(0, 8)}01`);
          setTo(today);
          setOpen(true);
        }}
      />
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t('sites.electricityCostRecalculateTitle')}
        description={t('sites.electricityCostRecalculateConfirm', { site: siteName })}
        confirmLabel={
          replace ? t('sites.electricityCostReplaceConfirm') : t('sites.electricityCostRecalculate')
        }
        variant={replace ? 'destructive' : 'default'}
        isPending={mutation.isPending}
        confirmDisabledReason={blockedReason}
        onConfirm={() => {
          mutation.mutate();
          return false;
        }}
      >
        <div className="flex items-start gap-2">
          <Checkbox
            id="electricity-cost-replace"
            checked={replace}
            onChange={(e) => {
              setReplace(e.target.checked);
            }}
          />
          <Label htmlFor="electricity-cost-replace">{t('sites.electricityCostReplace')}</Label>
        </div>
        {replace && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 items-start">
              <DateRangeControl
                layout="fields"
                id="electricity-cost-replace"
                from={from}
                to={to}
                onFromChange={setFrom}
                onToChange={setTo}
                errors={{ to: daysValid ? undefined : t('sites.electricityCostReplaceDays') }}
              />
            </div>
            {daysValid && stored.isFetching && (
              <p role="status" className="text-sm text-muted-foreground">
                {blockedReason}
              </p>
            )}
            {daysValid && !stored.isFetching && countFailed && (
              <SaveError>
                {getErrorMessage(stored.error, t)} {blockedReason}
              </SaveError>
            )}
            {daysValid && !countFailed && stored.data != null && (
              <InfoNote tone="warning">
                {t('sites.electricityCostReplaceQuestion', { count: stored.data.sessions })}
              </InfoNote>
            )}
          </div>
        )}
      </ConfirmDialog>
    </>
  );
}

/** GET /v1/sites/:id/electricity-rates, read for its totals only. */
interface RatePeriodSummary {
  total: number;
  hasDefault: boolean;
}

/**
 * Site page notice: the site has no electricity rate period, or only
 * restricted ones without a default, so some or all of its sessions get no
 * electricity cost and are left out of profit. Hidden from users who cannot
 * edit sites.
 */
export function SiteElectricityRatesNotice({
  siteId,
  onOpenRates,
}: {
  siteId: string;
  onOpenRates: () => void;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const canEditSites = useHasPermission('sites:write');
  // Under the Electricity Rates tab's key, so a rate change refreshes both. One row is
  // enough: the reply counts every period and says whether one is the default.
  const { data: summary } = useQuery({
    queryKey: ['site-electricity-rates', siteId, 'summary'],
    queryFn: () =>
      api.get<RatePeriodSummary>(`/v1/sites/${siteId}/electricity-rates?page=1&limit=1`),
    enabled: canEditSites && siteId !== '',
  });
  if (!canEditSites || summary == null) return null;

  const message =
    summary.total === 0
      ? t('sites.electricityRatesMissing')
      : summary.hasDefault
        ? null
        : t('sites.electricityRatesNoDefault');
  if (message == null) return null;

  return (
    <Alert variant="warning" data-testid="electricity-rates-notice">
      <AlertTriangle />
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        <span>{message}</span>
        <Button variant="outline" size="sm" onClick={onOpenRates}>
          {t('sites.electricityRatesOpen')}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
