// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EntityCombobox, type EntityComboboxProps } from '@/components/entity-combobox';
import { SITE_LOOKUP } from '@/components/picker-lookups';

export interface SiteComboboxItem {
  id: string;
  name: string;
  city?: string | null;
  timezone?: string | null;
}

type SiteComboboxProps = Omit<EntityComboboxProps<SiteComboboxItem>, 'placeholder'> & {
  /** The search field text; a filter passes its "All Sites" label. */
  placeholder?: string | undefined;
};

/**
 * Search the sites the user may see by name, city or state and pick one by id. A viewer
 * with `sites:search` but without `sites:read` searches the basic-info lookup (`SITE_LOOKUP`).
 */
export function SiteCombobox({ placeholder, ...props }: SiteComboboxProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <EntityCombobox<SiteComboboxItem>
      {...props}
      placeholder={placeholder ?? t('sites.searchPlaceholder')}
      queryKey="sites"
      source="/sites"
      lookup={SITE_LOOKUP}
      listPath="/v1/sites"
      itemPath={(id) => `/v1/sites/${encodeURIComponent(id)}`}
      getLabel={(site) => site.name}
      renderItem={(site) => (
        <>
          <span className="font-medium">{site.name}</span>
          {site.city != null && site.city !== '' && (
            <>
              {' '}
              <span className="ml-2 text-muted-foreground">{site.city}</span>
            </>
          )}
        </>
      )}
    />
  );
}
