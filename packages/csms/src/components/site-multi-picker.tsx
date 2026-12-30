// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { InfoNote } from '@/components/ui/info-note';
import { SiteCombobox } from '@/components/site-combobox';
import { api } from '@/lib/api';
import { focusAfterRemove } from '@/lib/focus-after-remove';
import { cn } from '@/lib/utils';
import { SITE_LOOKUP, useCanPickSites } from '@/components/picker-lookups';
import { useCanReadSource } from '@/navigation/route-access';

/** `GET /v1/sites` and the site lookup take at most this many ids in `ids`. */
const IDS_PER_REQUEST = 100;

interface NamedSite {
  id: string;
  name: string;
}

interface SiteMultiPickerProps {
  idPrefix: string;
  siteIds: readonly string[];
  onSiteIdsChange: (ids: string[]) => void;
  invalid?: boolean | undefined;
  disabled?: boolean | undefined;
}

/**
 * Several sites picked by search: the picked sites, each with a remove button,
 * and a search to add another. Every site can be picked, not only a first page
 * of options; the names of sites picked before load by id. A viewer with
 * `sites:search` but without `sites:read` reads them through the site lookup; a
 * viewer with neither reads why it cannot pick a site, and no request is made.
 */
export function SiteMultiPicker({
  idPrefix,
  siteIds,
  onSiteIdsChange,
  invalid,
  disabled,
}: SiteMultiPickerProps): React.JSX.Element {
  const { t } = useTranslation();
  const canReadSites = useCanReadSource('/sites');
  const canPickSites = useCanPickSites();
  const namesPath = canReadSites ? '/v1/sites' : SITE_LOOKUP.listPath;
  const [pickedNames, setPickedNames] = useState<Record<string, string>>({});
  const unknown = siteIds.filter((id) => pickedNames[id] == null);
  const chunks: string[][] = [];
  for (let i = 0; canPickSites && i < unknown.length; i += IDS_PER_REQUEST) {
    chunks.push(unknown.slice(i, i + IDS_PER_REQUEST));
  }
  const lookups = useQueries({
    queries: chunks.map((chunk) => {
      const url = `${namesPath}?${new URLSearchParams({ ids: chunk.join(','), limit: String(IDS_PER_REQUEST) }).toString()}`;
      return {
        queryKey: ['sites', 'by-ids', url],
        queryFn: () => api.get<{ data: NamedSite[]; total: number }>(url),
      };
    }),
  });
  const loadedNames = new Map<string, string>();
  for (const lookup of lookups) {
    for (const site of lookup.data?.data ?? []) loadedNames.set(site.id, site.name);
  }
  const nameOf = (id: string): string =>
    pickedNames[id] ??
    loadedNames.get(id) ??
    t(lookups.some((lookup) => lookup.isLoading) ? 'common.loading' : 'common.unnamedSite');

  if (!canPickSites) return <InfoNote tone="warning">{t('sites.picker.noAccess')}</InfoNote>;

  return (
    <div
      className={cn(
        'space-y-2 rounded-md border p-3',
        invalid === true ? 'border-destructive' : 'border-border',
      )}
      data-testid={`${idPrefix}-sites-list`}
    >
      {siteIds.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('sites.picker.noSitesPicked')}</p>
      ) : (
        <ul className="max-h-48 space-y-1 overflow-y-auto">
          {siteIds.map((id) => (
            <li key={id} className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate text-sm">{nameOf(id)}</span>
              <RemoveIconButton
                access="local"
                title={t('sites.picker.removeSite', { name: nameOf(id) })}
                disabled={disabled === true}
                onClick={(e) => {
                  focusAfterRemove(e.currentTarget.closest('li'), `${idPrefix}-site-search`);
                  onSiteIdsChange(siteIds.filter((s) => s !== id));
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <SiteCombobox
        id={`${idPrefix}-site-search`}
        aria-label={t('sites.searchPlaceholder')}
        value=""
        disabled={disabled}
        excludeIds={siteIds}
        onChange={(id, site) => {
          if (id === '' || siteIds.includes(id)) return;
          if (site != null) setPickedNames((names) => ({ ...names, [id]: site.name }));
          onSiteIdsChange([...siteIds, id]);
        }}
      />
    </div>
  );
}
