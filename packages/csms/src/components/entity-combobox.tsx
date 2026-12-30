// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { listSearchText } from '@evtivity/lib/list-search';
import { useEffect, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { FieldError } from '@/components/ui/field-error';
import { SearchCombobox } from '@/components/ui/search-combobox';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { api, ApiError } from '@/lib/api';
import type { Permission } from '@evtivity/lib/permissions';
import { useCanReadSource, useCanUseLookup } from '@/navigation/route-access';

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

/** A basic-info lookup route pair (`/v1/lookups/sites`) and the permissions that open it. */
export interface EntityLookup {
  /** Any one of these opens the lookup (`sites:search`). */
  permissions: readonly Permission[];
  /** The lookup list route; it accepts `search`, `page`, `limit` and the list params. */
  listPath: string;
  /** The lookup route of one id. */
  itemPath: (id: string) => string;
}

interface EntityComboboxConfig<T extends { id: string }> {
  /**
   * The page of the listed records (a `ROUTE_ACCESS` prefix, `'/sites'`): a viewer who
   * may not read it (`useCanReadSource`) gets no picker and no request.
   */
  source: string;
  /** Permissions the list route needs beyond the page's (`fleetCards:read`). */
  sourceAlso?: readonly Permission[] | undefined;
  /**
   * The basic-info lookup a viewer who may not read the source list searches instead
   * (sites and stations): opened by any one of `permissions`, fleet users never.
   */
  lookup?: EntityLookup | undefined;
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
 * (`SiteCombobox`, `UserCombobox`, `PartnerCombobox`) set the routes. A viewer
 * who cannot read the source list searches the picker's basic-info `lookup`
 * when it may; otherwise it gets nothing rendered and no request, so the
 * filter it feeds stays unset (all, as the server scopes it). A pick that is gone (404) stays
 * as an error and holds back the submit of its form; it is never cleared by itself.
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
  source,
  sourceAlso,
  lookup,
  queryKey: fullQueryKey,
  listPath: fullListPath,
  listParams,
  itemPath: fullItemPath,
  getLabel,
  renderItem,
  pickedAriaLabel,
  listResponse = 'page',
}: EntityComboboxProps<T> & EntityComboboxConfig<T>): React.JSX.Element | null {
  const { t } = useTranslation();
  const canReadFull = useCanReadSource(source, sourceAlso);
  const canLookup = useCanUseLookup(lookup?.permissions);
  const useLookup = !canReadFull && canLookup && lookup != null;
  const canRead = canReadFull || useLookup;
  const queryKey = useLookup ? `${fullQueryKey}-lookup` : fullQueryKey;
  const listPath = useLookup ? lookup.listPath : fullListPath;
  const itemPath = useLookup ? lookup.itemPath : fullItemPath;
  const [input, setInput] = useState('');
  // The name of the last pick, for a record that is gone before its name was read by id.
  const [lastPick, setLastPick] = useState<{ id: string; label: string } | null>(null);
  const goneId = useId();
  const search = useDebouncedValue(listSearchText(input.trim()), 300);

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
        ? { data: await api.get<T[]>(listUrl), total: undefined }
        : api.get<{ data: T[]; total?: number }>(listUrl),
    enabled: canRead && value === '' && disabled !== true,
  });

  const needsName = itemPath != null && value !== '' && (valueLabel == null || valueLabel === '');
  const picked = useQuery({
    queryKey: [queryKey, value],
    queryFn: () => api.get<T>(itemPath?.(value) ?? ''),
    enabled: canRead && needsName,
  });

  // The picked record was deleted, or this person may not see it any more. The pick stays, with a
  // message: an emptied field would be saved as "none". Until the person picks again or clears it
  // on purpose, the form around the field cannot be submitted. The choices are read again.
  const gone =
    value !== '' &&
    // Also when it goes while the page is open.
    (picked.isLoadingError || picked.isRefetchError) &&
    picked.error instanceof ApiError &&
    picked.error.status === 404;
  const queryClient = useQueryClient();
  const fieldRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!gone) return;
    void queryClient.invalidateQueries({ queryKey: [queryKey, 'combobox'] });
  }, [gone, queryClient, queryKey]);
  const blocksSubmit = gone && disabled !== true;
  useEffect(() => {
    const field = fieldRef.current;
    const form = field?.closest('form');
    if (!blocksSubmit || field == null || form == null) return;
    const refuse = (event: Event): void => {
      event.preventDefault();
      event.stopPropagation();
      field.querySelector('input')?.focus();
    };
    form.addEventListener('submit', refuse);
    return () => {
      form.removeEventListener('submit', refuse);
    };
  }, [blocksSubmit]);

  if (!canRead) return null;

  const label =
    valueLabel != null && valueLabel !== ''
      ? valueLabel
      : picked.data != null
        ? getLabel(picked.data)
        : lastPick?.id === value
          ? lastPick.label
          : picked.isLoadingError
            ? t('common.na')
            : (valueLabel ?? '');
  // The form may say it already, in the words of its refused save.
  const showGone = gone && invalid !== true;
  const searchAriaLabel = ariaLabel ?? (id == null ? placeholder : undefined);
  const selectionAriaLabel =
    pickedAriaLabel === undefined ? ariaLabel : (pickedAriaLabel ?? undefined);

  const excluded = new Set(excludeIds ?? []);
  const found = results.data?.data ?? [];
  const items = found.filter((item) => !excluded.has(item.id));
  const total = results.data?.total;
  return (
    <div ref={fieldRef} className={className}>
      <SearchCombobox
        id={id}
        invalid={invalid === true || gone}
        disabled={disabled}
        aria-describedby={
          [describedBy, showGone ? goneId : undefined].filter(Boolean).join(' ') || undefined
        }
        query={input}
        onQueryChange={setInput}
        items={items}
        total={total == null ? undefined : total - (found.length - items.length)}
        searched={results.data != null && search === input.trim()}
        loadError={
          value === '' && results.isLoadingError
            ? {
                message: t('common.searchFailed'),
                onRetry: () => {
                  void results.refetch();
                },
              }
            : null
        }
        getKey={(item) => item.id}
        placeholder={placeholder}
        aria-label={value === '' ? searchAriaLabel : selectionAriaLabel}
        selection={
          value === ''
            ? null
            : {
                value: label,
                clearLabel: t('common.clear'),
                onClear: () => {
                  onChange('', null);
                },
              }
        }
        onSelect={(item) => {
          setLastPick({ id: item.id, label: getLabel(item) });
          onChange(item.id, item);
          setInput('');
        }}
        renderItem={renderItem ?? ((item) => <span className="font-medium">{getLabel(item)}</span>)}
      />
      {showGone && (
        <FieldError id={goneId} className="mt-2">
          {t('common.choiceGone')}
        </FieldError>
      )}
    </div>
  );
}
