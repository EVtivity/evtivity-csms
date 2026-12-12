// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { SearchCombobox, SearchComboboxSelection } from '@/components/ui/search-combobox';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { api } from '@/lib/api';

/** Results a search shows at once. */
export const ENTITY_COMBOBOX_LIMIT = 10;

export interface EntityComboboxProps<T extends { id: string }> {
  /** The input id, so a `Label htmlFor` names the field. */
  id?: string | undefined;
  /** Draws the field border in the error color (a form error after a submit). */
  invalid?: boolean | undefined;
  disabled?: boolean | undefined;
  /** The picked id, or '' for none. */
  value: string;
  /**
   * The picked item's name when the caller knows it. Without it the name is
   * read by id, so a pick past the first page of results still shows its name.
   */
  valueLabel?: string | null | undefined;
  /** Called with the picked item, or '' and null when the pick is cleared. */
  onChange: (id: string, item: T | null) => void;
  placeholder: string;
  'aria-label'?: string | undefined;
  /** Ids of the help and error lines that describe the field (`FormField` passes them). */
  'aria-describedby'?: string | undefined;
  /** Items left out of the results (those already picked). */
  excludeIds?: readonly string[] | ReadonlySet<string> | undefined;
  className?: string | undefined;
}

interface EntityComboboxConfig<T extends { id: string }> {
  /** The query key prefix of the entity (`'sites'`), shared with its detail page. */
  queryKey: string;
  /** The list route, such as `/v1/sites`; it must accept `search`, `page` and `limit`. */
  listPath: string;
  /** `page` (default): the route answers `{ data, total }`; `array`: a bare list (a search route). */
  listResponse?: 'page' | 'array' | undefined;
  /** Extra list filters (a site scope). */
  listParams?: Record<string, string> | undefined;
  /**
   * The detail route of one id, such as `/v1/sites/<id>`. Without it the picked
   * field shows `valueLabel` (a list with no detail route, such as fleet members).
   */
  itemPath?: ((id: string) => string) | undefined;
  getLabel: (item: T) => string;
  renderItem?: ((item: T) => React.ReactNode) | undefined;
  /**
   * The accessible name of the picked field when it differs from the search
   * field's; null leaves it to the field's `Label`.
   */
  pickedAriaLabel?: string | null | undefined;
}

/**
 * The search picker of one record by id (a site, a user, a roaming partner):
 * the first results show on focus, typing searches the whole list on the
 * server, and the pick shows as a field with an X that clears it. Every record
 * is reachable, not only a first page of options. The typed wrappers
 * (`SiteCombobox`, `UserCombobox`, `PartnerCombobox`) set the routes.
 */
export function EntityCombobox<T extends { id: string }>({
  id,
  invalid,
  disabled,
  value,
  valueLabel,
  onChange,
  placeholder,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  excludeIds,
  className,
  queryKey,
  listPath,
  listParams,
  itemPath,
  getLabel,
  renderItem,
  pickedAriaLabel,
  listResponse = 'page',
}: EntityComboboxProps<T> & EntityComboboxConfig<T>): React.JSX.Element {
  const { t } = useTranslation();
  const [input, setInput] = useState('');
  const search = useDebouncedValue(input.trim(), 300);

  const params = new URLSearchParams({ page: '1', limit: String(ENTITY_COMBOBOX_LIMIT) });
  if (search !== '') params.set('search', search);
  for (const [key, val] of Object.entries(listParams ?? {})) {
    if (val !== '') params.set(key, val);
  }
  const listUrl = `${listPath}?${params.toString()}`;

  const results = useQuery({
    queryKey: [queryKey, 'combobox', listUrl],
    queryFn: async () =>
      listResponse === 'array'
        ? { data: await api.get<T[]>(listUrl) }
        : api.get<{ data: T[] }>(listUrl),
    enabled: value === '' && disabled !== true,
  });

  const needsName = itemPath != null && value !== '' && (valueLabel == null || valueLabel === '');
  const picked = useQuery({
    queryKey: [queryKey, value],
    queryFn: () => api.get<T>(itemPath?.(value) ?? ''),
    enabled: needsName,
  });

  if (value !== '') {
    const label =
      valueLabel != null && valueLabel !== ''
        ? valueLabel
        : picked.data != null
          ? getLabel(picked.data)
          : picked.isError
            ? value
            : (valueLabel ?? '');
    return (
      <SearchComboboxSelection
        id={id}
        value={label}
        invalid={invalid}
        disabled={disabled}
        aria-describedby={describedBy}
        aria-label={pickedAriaLabel === undefined ? ariaLabel : (pickedAriaLabel ?? undefined)}
        className={className}
        clearLabel={t('common.clear')}
        onClear={() => {
          onChange('', null);
        }}
      />
    );
  }

  const excluded = new Set(excludeIds ?? []);
  const items = (results.data?.data ?? []).filter((item) => !excluded.has(item.id));
  return (
    <SearchCombobox
      id={id}
      invalid={invalid}
      disabled={disabled}
      aria-describedby={describedBy}
      query={input}
      onQueryChange={setInput}
      items={items}
      getKey={(item) => item.id}
      placeholder={placeholder}
      aria-label={ariaLabel ?? (id == null ? placeholder : undefined)}
      className={className}
      onSelect={(item) => {
        onChange(item.id, item);
        setInput('');
      }}
      renderItem={renderItem ?? ((item) => <span className="font-medium">{getLabel(item)}</span>)}
    />
  );
}
