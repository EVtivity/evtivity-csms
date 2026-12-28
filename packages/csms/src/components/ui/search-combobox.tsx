// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { FieldError } from './field-error';
import { Input } from './input';
import { PopoverListbox, popoverOptionClass } from './popover-listbox';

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
  getKey: (item: T) => string;
  renderItem: (item: T) => React.ReactNode;
  onSelect: (item: T) => void;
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
 * screen reader follows the highlighted result. The caller owns the search
 * (`query`, `items`), so it works for any API list. Use it for a pick from
 * a list too long for a `Select` (drivers, stations, sessions).
 */
export function SearchCombobox<T>({
  id,
  query,
  onQueryChange,
  items,
  searched = true,
  getKey,
  renderItem,
  onSelect,
  placeholder,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  invalid,
  autoFocus,
  disabled,
  onClose,
  closeLabel,
  className,
}: SearchComboboxProps<T>): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  const [highlight, setHighlight] = React.useState(-1);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const listRef = React.useRef<HTMLUListElement>(null);
  const listId = React.useId();
  const noResults = searched && items.length === 0 && query.trim() !== '';
  const shown = open && (items.length > 0 || noResults);
  const { t } = useTranslation();
  const [refused, setRefused] = React.useState(false);
  // A pick clears the text, so text that is still there was never picked. A form that went on
  // would leave it out without a word: a filter for one station then means every station.
  const unpicked = query.trim() !== '';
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

  React.useEffect(() => {
    if (!shown || highlight < 0 || listRef.current == null) return;
    const el = listRef.current.children[highlight] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest' });
  }, [highlight, shown]);

  function pick(item: T): void {
    onSelect(item);
    setOpen(false);
    setHighlight(-1);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void {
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
      setOpen(false);
      setHighlight(-1);
    }
  }

  const activeId = shown && highlight >= 0 ? `${listId}-${String(highlight)}` : undefined;

  return (
    <div ref={containerRef} className={cn('relative', className)}>
      <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
      <Input
        id={id}
        value={query}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-describedby={showUnpicked ? `${listId}-unpicked` : describedBy}
        aria-invalid={invalid === true || showUnpicked ? true : undefined}
        autoFocus={autoFocus}
        disabled={disabled}
        role="combobox"
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        onChange={(e) => {
          onQueryChange(e.target.value);
          setOpen(true);
          // A new search starts without a highlighted result.
          setHighlight(-1);
        }}
        onFocus={() => {
          setOpen(true);
        }}
        onKeyDown={handleKeyDown}
        className={cn(
          'pl-9',
          onClose != null && 'pr-9',
          (invalid === true || showUnpicked) && 'border-destructive',
        )}
      />
      {onClose != null && (
        <button
          type="button"
          aria-label={closeLabel}
          onClick={onClose}
          className="absolute inset-y-0 right-3 flex items-center text-muted-foreground hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      )}
      {showUnpicked && (
        <FieldError id={`${listId}-unpicked`} className="mt-2">
          {t('validation.pickFromList')}
        </FieldError>
      )}
      {shown && (
        <PopoverListbox ref={listRef} anchorRef={containerRef} id={listId}>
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
              onMouseDown={(e) => {
                e.preventDefault();
              }}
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
        </PopoverListbox>
      )}
    </div>
  );
}

export interface SearchComboboxSelectionProps {
  /** Id of the field, so a `Label htmlFor` names it. */
  id?: string | undefined;
  /** The picked item as text (a station id, a driver name). */
  value: string;
  /** Clears the pick, so the search field shows again. */
  onClear: () => void;
  /** Accessible name of the X button. */
  clearLabel: string;
  'aria-label'?: string | undefined;
  /** Ids of the help and error lines that describe the field (`FormField` passes them). */
  'aria-describedby'?: string | undefined;
  /** Draws the border in the error color (a form error after a submit). */
  invalid?: boolean | undefined;
  /** Turns the field and its X off. */
  disabled?: boolean | undefined;
  className?: string | undefined;
}

/**
 * The picked item of a single-pick `SearchCombobox`: a read-only field with an
 * X that clears it. Every single-pick search picker (`StationCombobox`,
 * `DriverCombobox`) shows its pick with this, so they look the same.
 */
export function SearchComboboxSelection({
  id,
  value,
  onClear,
  clearLabel,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  invalid,
  disabled,
  className,
}: SearchComboboxSelectionProps): React.JSX.Element {
  return (
    <div className={cn('relative', className)}>
      <Input
        id={id}
        value={value}
        readOnly
        disabled={disabled}
        aria-label={ariaLabel}
        aria-describedby={describedBy}
        aria-invalid={invalid === true ? true : undefined}
        className={cn('pr-9 cursor-default', invalid === true && 'border-destructive')}
      />
      <button
        type="button"
        aria-label={clearLabel}
        disabled={disabled}
        className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
        onClick={onClear}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
