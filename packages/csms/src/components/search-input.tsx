// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useEffect, useRef, forwardRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Search, X } from 'lucide-react';
import { LIST_SEARCH_MAX, listSearchText } from '@evtivity/lib/list-search';
import { FieldLock } from '@/components/ui/field-lock';
import { Input } from '@/components/ui/input';
import { TextSizer } from '@/components/ui/text-sizer';
import { cn } from '@/lib/utils';

/** How long typing pauses before the search runs. */
export const SEARCH_DEBOUNCE_MS = 300;

interface SearchInputProps {
  value: string;
  onDebouncedChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  id?: string;
  /** The accessible name; defaults to the placeholder. */
  ariaLabel?: string;
  /**
   * The number of rows the search found (`resultCount` of `usePaginatedQuery`), null while the
   * list loads or did not load: that is not "0 results". Screen readers hear it once the list
   * answers a search.
   */
  resultCount?: number | null | undefined;
}

/**
 * The shared search field: searches as you type (debounced), a search icon,
 * and a labeled clear button. A list page keeps the term in the URL with
 * `useUrlSearch` and passes it to `usePaginatedQuery`, which starts at page 1
 * on a new term and keys each term's reply by its URL, so a late reply never
 * replaces newer results.
 *
 * `ListFilterBar` draws the field twice (the phone row and the desktop row):
 * both follow `value`, and the field the user types in keeps every character
 * typed after the term it sent.
 */
export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { value, onDebouncedChange, placeholder, className, id, ariaLabel, resultCount },
  ref,
) {
  const { t } = useTranslation();
  const [input, setInput] = useState(value);
  // The last term this field sent: `value` coming back as that term is not a
  // change from outside, so it must not overwrite what was typed since.
  const sent = useRef(value);

  useEffect(() => {
    if (value !== sent.current) setInput(value);
    sent.current = value;
  }, [value]);

  useEffect(() => {
    if (input === value) return;
    const timer = setTimeout(() => {
      sent.current = input;
      onDebouncedChange(input);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [input, value, onDebouncedChange]);

  function handleClear(): void {
    setInput('');
    sent.current = '';
    onDebouncedChange('');
  }

  const placeholderText = placeholder ?? t('common.search');

  return (
    <div className={cn('relative', className ?? 'w-full sm:max-w-sm')}>
      <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
      {/* A search only chooses what is shown: it works in a form the person may not change. */}
      <FieldLock locked={false}>
        <Input
          ref={ref}
          id={id}
          aria-label={ariaLabel ?? placeholderText}
          value={input}
          maxLength={LIST_SEARCH_MAX}
          onChange={(e) => {
            setInput(listSearchText(e.target.value));
          }}
          placeholder={placeholderText}
          className="pl-9 pr-9 text-ellipsis"
        />
      </FieldLock>
      <TextSizer text={placeholderText} />
      {input !== '' && (
        <button
          type="button"
          aria-label={t('common.clearSearch')}
          onClick={handleClear}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      )}
      {resultCount !== undefined && (
        <span role="status" aria-live="polite" className="sr-only">
          {value !== '' && resultCount != null
            ? t('common.searchResultCount', { count: resultCount })
            : ''}
        </span>
      )}
    </div>
  );
});
