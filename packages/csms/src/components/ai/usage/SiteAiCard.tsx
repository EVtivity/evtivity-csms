// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { SaveButton } from '@/components/save-button';
import { TabPanel } from '@/components/ui/tab-panel';
import { ErrorState } from '@/components/ui/content-state';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/form-field';
import { api } from '@/lib/api';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import { formatNumber } from '@/lib/formatting';
import { UsageBar } from './UsageBar';
import { SavedMessage } from '@/components/saved-message';
import { AI_USAGE_KEY, useAiCostFormatter, useSiteAiUsage } from './usage-api';
import { SaveError } from '@/components/ui/field-error';

/** The site PATCH bound (`routes/sites.ts`). */
const MAX_SITE_BUDGET = 1_000_000_000_000;

export interface SiteAiFields {
  aiMonthlyTokenBudget?: number | null;
}

/** '' is "follow the setting" (null); else a whole number in range, or undefined when invalid. */
export function parseSiteBudget(value: string): number | null | undefined {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (!/^\d+$/.test(trimmed)) return undefined;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n <= MAX_SITE_BUDGET ? n : undefined;
}

/**
 * Site Detail AI card: this month's usage against
 * the site budget for users with `aiUsage:read`, and the budget override for
 * users with access to every site, `sites:write` and `settings.ai:write` (the API
 * answers 404 to a site-restricted user and 403 without `settings.ai:write`). Whether insights run for the site is the AI
 * insights scope (Settings > AI > Automatic Insights), shown in the AI
 * Insights row of the Details tab.
 */
export function SiteAiCard({
  siteId,
  site,
}: {
  siteId: string;
  site: SiteAiFields;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const canReadUsage = useHasPermission('aiUsage:read');
  const allSites = useHasAllSiteAccess();
  const canWriteSites = useHasPermission('sites:write');
  // The budget overrides the company AI budget setting, so it also needs settings.ai:write.
  const canWriteAi = useHasPermission('settings.ai:write');
  const canEdit = allSites && canWriteSites && canWriteAi;
  const missingAreas = [
    ...(canWriteSites ? [] : [t('users.permissionGroups.sites')]),
    ...(canWriteAi ? [] : [t('users.permissionGroups.settings.ai')]),
  ];
  const { data: usage, isError: usageError } = useSiteAiUsage(siteId, canReadUsage);
  const formatCost = useAiCostFormatter();

  const stored = site.aiMonthlyTokenBudget;
  const storedText = stored == null ? '' : String(stored);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [{ budget }, setValues, takeNextLoad] = useLoadedValues(
    { budget: storedText },
    () => {
      setHasSubmitted(false);
    },
    { recordId: siteId },
  );

  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch(`/v1/sites/${siteId}`, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sites'] });
      void queryClient.invalidateQueries({ queryKey: AI_USAGE_KEY });
    },
  });

  if (!canReadUsage && !canEdit) return null;

  const parsed = parseSiteBudget(budget);
  const invalid = parsed === undefined;
  const dirty = budget !== storedText;
  const row = usage?.site;

  return (
    <TabPanel
      data-testid="ai-site-card"
      title={t('sites.tabs.ai')}
      description={
        !allSites
          ? t('aiUsage.allSitesOnly')
          : missingAreas.length > 0
            ? t('aiUsage.needsWritePermission', { areas: missingAreas.join(', ') })
            : undefined
      }
      bodyClassName="space-y-6"
    >
      {usageError && <ErrorState />}
      {row != null && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <span>
              {t('aiUsage.used')}:{' '}
              <span className="font-medium">{formatNumber(row.budget.usedTokens, 0)}</span>
            </span>
            <span className="text-muted-foreground">
              {t('aiUsage.budget')}:{' '}
              {row.budget.limitTokens != null
                ? formatNumber(row.budget.limitTokens, 0)
                : t('aiUsage.noLimit')}
            </span>
          </div>
          <UsageBar percent={row.budget.percent} label={t('aiUsage.budget')} />
          {row.budget.percent != null && (
            <p className="text-xs text-muted-foreground">
              {t('aiUsage.percentUsed', { percent: formatNumber(row.budget.percent, 0) })}
            </p>
          )}
          {formatCost != null && (
            <p className="text-xs text-muted-foreground">
              {t('aiUsage.cost')}: {formatCost(row.totals.costMicros)}
            </p>
          )}
        </div>
      )}

      <FormField
        id="site-ai-budget"
        label={t('aiUsage.siteBudget')}
        help={t('aiUsage.siteBudgetHelp')}
        error={
          hasSubmitted && invalid
            ? t('validation.wholeNumberRange', {
                min: 0,
                max: formatNumber(MAX_SITE_BUDGET, 0),
              })
            : undefined
        }
      >
        <Input
          id="site-ai-budget"
          type="number"
          inputMode="numeric"
          min={0}
          step={1}
          className="max-w-sm"
          invalid={hasSubmitted && invalid}
          disabled={!canEdit}
          value={budget}
          onChange={(e) => {
            setValues({ budget: e.target.value });
            patch.reset();
          }}
        />
      </FormField>

      {patch.isError && <SaveError error={patch.error} />}
      {canEdit && (
        <div className="flex items-center justify-end gap-4">
          {patch.isSuccess && !dirty && <SavedMessage>{t('settings.aiSaved')}</SavedMessage>}
          {dirty && <p className="text-sm text-muted-foreground">{t('settings.unsavedChanges')}</p>}
          <SaveButton
            access={canEdit}
            isPending={patch.isPending}
            disabled={!dirty}
            onClick={() => {
              setHasSubmitted(true);
              if (invalid) return;
              patch.mutate(
                { aiMonthlyTokenBudget: parsed },
                {
                  onSuccess: () => {
                    takeNextLoad({ budget });
                  },
                },
              );
            }}
          />
        </div>
      )}
    </TabPanel>
  );
}
