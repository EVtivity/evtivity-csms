// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ErrorState } from './content-state';
import { FieldError } from './field-error';
import { useFieldDisabled } from './field-lock';
import { Input } from './input';
import { PopoverListbox, popoverOptionClass } from './popover-listbox';
import { TextSizer } from './text-sizer';

/** The picked item of a single-pick `SearchCombobox`. */
export interface SearchComboboxSelection {
  /** The picked item as text (a station id, a driver name). */
  value: string;
  /** Clears the pick, so the field searches again. */
  onClear: () => void;
  /** Accessible name of the X button. */
  clearLabel: string;
}

export interface SearchComboboxProps<T> {
  /** Id of the search field, so a `Label htmlFor` names it. */
  id?: string | undefined;
  /** The search text. */
  query: string;
  onQueryChange: (query: string) => void;
  /** The results for `query`; the caller searches (usually an API call). */
  items: readonly T[];
  /**
   * False while `items` is no answer to `query` (loading, failed, too few letters): only an
   * answered search without a result says so in the list.
   */
  searched?: boolean | undefined;
  /** Why the search failed, shown under the field; `onRetry` searches again. */
  loadError?: { message: string; onRetry: () => void } | null | undefined;
  /** How many records match in all: the list says so when it shows only the first of them. */
  total?: number | undefined;
  getKey: (item: T) => string;
  renderItem: (item: T) => React.ReactNode;
  onSelect: (item: T) => void;
  /**
   * The pick of a single-pick picker, null while nothing is picked: the field then shows it
   * read-only with an X that clears it. Always pass it here and never draw the pick with another
   * element, which would take the focus away with the field.
   */
  selection?: SearchComboboxSelection | null | undefined;
  placeholder?: string | undefined;
  'aria-label'?: string | undefined;
  /** Ids of the help and error lines that describe the field (`FormField` passes them). */
  'aria-describedby'?: string | undefined;
  /** Draws the border in the error color (a form error after a submit). */
  invalid?: boolean | undefined;
  autoFocus?: boolean | undefined;
  /** Turns the field off (a form part that waits for another choice). */
  disabled?: boolean | undefined;
  /** Shows an X button that calls this (closing an inline search). */
  onClose?: (() => void) | undefined;
  /** Accessible name of the X button. */
  closeLabel?: string | undefined;
  className?: string | undefined;
}

/**
 * The shared search picker: a search field whose results open in a floating
 * listbox under it (`PopoverListbox`, never clipped by a dialog or card). Pick with the mouse or the keyboard (arrow keys move, Enter picks,
 * Escape closes); the field is a `combobox` with `aria-activedescendant`, so a
 * screen reader follows the highlighted result. The focus stays in the field
 * after a pick and returns to it after a clear; the list closes when it leaves. The caller owns the search
 * (`query`, `items`), so it works for any API list. Use it for a pick from
 * a list too long for a `Select` (drivers, stations, sessions).
 */
export function SearchCombobox<T>({
  id,
  query,
  onQueryChange,
  items,
  searched = true,
  loadError,
  total,
  getKey,
  renderItem,
  onSelect,
  selection,
  placeholder,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  invalid,
  autoFocus,
  disabled: ownDisabled,
  onClose,
  closeLabel,
  className,
}: SearchComboboxProps<T>): React.JSX.Element {
  const disabled = useFieldDisabled(ownDisabled);
  const [open, setOpen] = React.useState(false);
  const [highlight, setHighlight] = React.useState(-1);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const listRef = React.useRef<HTMLUListElement>(null);
  const listId = React.useId();
  const noResults = searched && items.length === 0 && query.trim() !== '';
  const hasMore = total != null && total > items.length && items.length > 0;
  const shown = selection == null && open && (items.length > 0 || noResults);
  const { t } = useTranslation();
  const [refused, setRefused] = React.useState(false);
  // A pick clears the text, so text that is still there was never picked. A form that went on
  // would leave it out without a word: a filter for one station then means every station.
  const unpicked = selection == null && query.trim() !== '';
  const showUnpicked = refused && unpicked;

  React.useEffect(() => {
    const form = containerRef.current?.closest('form');
    if (form == null || !unpicked) return;
    function refuse(e: SubmitEvent): void {
      if (e.target !== form) return;
      e.preventDefault();
      e.stopPropagation();
      setRefused(true);
    }
    form.addEventListener('submit', refuse, true);
    return () => {
      form.removeEventListener('submit', refuse, true);
    };
  }, [unpicked]);

  React.useEffect(() => {
    if (!open) return;
    function handleDown(e: MouseEvent): void {
      const target = e.target as Node;
      if (containerRef.current?.contains(target) === true) return;
      if (listRef.current?.contains(target) === true) return;
      setOpen(false);
    }
    document.addEventListener('mousedown', handleDown);
    return () => {
      document.removeEventListener('mousedown', handleDown);
    };
  }, [open]);

  // Enter in the empty field sends the form: the list would cover the error under the field.
  // Typed text that was not picked keeps its list, to pick from.
  React.useEffect(() => {
    const form = containerRef.current?.closest('form');
    if (!open || unpicked || form == null) return;
    form.addEventListener('submit', closeList, true);
    return () => {
      form.removeEventListener('submit', closeList, true);
    };
  }, [open, unpicked]);

  React.useEffect(() => {
    if (!shown || highlight < 0 || listRef.current == null) return;
    const el = listRef.current.children[highlight] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest' });
  }, [highlight, shown]);

  function closeList(): void {
    setOpen(false);
    setHighlight(-1);
  }

  function pick(item: T): void {
    onSelect(item);
    setRefused(false);
    closeList();
  }

  function clear(): void {
    selection?.onClear();
    // The X goes with the pick, and the focus with it.
    inputRef.current?.focus();
    // The focus alone would open the list, over what the person looks at next.
    closeList();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void {
    if (selection != null) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setHighlight((h) => Math.min(h + 1, items.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) => Math.max(h - 1, 0));
    } else if (e.key === 'Enter' && shown && highlight >= 0) {
      const item = items[highlight];
      if (item != null) {
        e.preventDefault();
        pick(item);
      }
    } else if (e.key === 'Escape' && shown) {
      e.preventDefault();
      e.stopPropagation();
      closeList();
    }
  }

  const activeId = shown && items[highlight] != null ? `${listId}-${String(highlight)}` : undefined;

  return (
    <div ref={containerRef} className={cn('relative', className)}>
      {selection == null && (
        <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
      )}
      {/* One input for the search and the pick: a second one would drop the focus on a pick. */}
      <Input
        ref={inputRef}
        id={id}
        value={selection == null ? query : selection.value}
        readOnly={selection != null}
        placeholder={selection == null ? placeholder : undefined}
        aria-label={ariaLabel}
        aria-describedby={showUnpicked ? `${listId}-unpicked` : describedBy}
        aria-invalid={invalid === true || showUnpicked ? true : undefined}
        autoFocus={autoFocus}
        disabled={disabled}
        {...(selection == null && {
          role: 'combobox',
          'aria-expanded': shown,
          'aria-controls': listId,
          'aria-autocomplete': 'list',
          'aria-activedescendant': activeId,
        })}
        onChange={(e) => {
          onQueryChange(e.target.value);
          setOpen(true);
          // A new search starts without a highlighted result.
          setHighlight(-1);
        }}
        onFocus={() => {
          setOpen(true);
        }}
        // A click in the focused field opens the list again after a pick or Escape.
        onClick={() => {
          setOpen(true);
        }}
        onBlur={closeList}
        onKeyDown={handleKeyDown}
        className={cn(
          selection == null ? 'pl-9' : 'cursor-default pr-9',
          onClose != null && 'pr-9',
          (invalid === true || showUnpicked) && 'border-destructive',
        )}
      />
      <TextSizer text={selection == null ? placeholder : selection.value} />
      {selection != null && (
        <button
          type="button"
          aria-label={selection.clearLabel}
          disabled={disabled}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
          onClick={clear}
        >
          <X className="h-4 w-4" />
        </button>
      )}
      {selection == null && onClose != null && (
        <button
          type="button"
          aria-label={closeLabel}
          onClick={onClose}
          className="absolute right-3 top-0 flex h-10 items-center text-muted-foreground hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      )}
      {loadError != null && (
        <ErrorState
          message={loadError.message}
          onRetry={() => {
            loadError.onRetry();
            // Back into the field, which lists the choices as soon as they are there.
            inputRef.current?.focus();
            setOpen(true);
          }}
        />
      )}
      {showUnpicked && (
        <FieldError id={`${listId}-unpicked`} className="mt-2">
          {t('validation.pickFromList')}
        </FieldError>
      )}
      {shown && (
        <PopoverListbox
          ref={listRef}
          anchorRef={containerRef}
          id={listId}
          // The highlighted result stays above the line at the bottom.
          className={hasMore ? 'scroll-pb-9' : undefined}
        >
          {noResults && (
            <li
              role="option"
              aria-disabled="true"
              aria-selected={false}
              className="px-3 py-2 text-sm text-muted-foreground"
            >
              {t('common.noResults')}
            </li>
          )}
          {items.map((item, i) => (
            <li
              key={getKey(item)}
              id={`${listId}-${String(i)}`}
              role="option"
              aria-selected={i === highlight}
              onClick={() => {
                pick(item);
              }}
              onMouseEnter={() => {
                setHighlight(i);
              }}
              className={popoverOptionClass(i === highlight)}
            >
              {renderItem(item)}
            </li>
          ))}
          {hasMore && (
            <li
              role="option"
              aria-disabled="true"
              aria-selected={false}
              className="sticky -bottom-1 bg-popover px-3 py-2 text-xs text-muted-foreground"
            >
              {t('common.moreResults', { shown: items.length, total })}
            </li>
          )}
        </PopoverListbox>
      )}
    </div>
  );
}
