// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useFieldDisabled } from './field-lock';
import { Input, type InputProps } from './input';
import { PopoverListbox, popoverOptionClass } from './popover-listbox';

interface ComboboxProps extends Omit<InputProps, 'onChange'> {
  value: string;
  onChange: (value: string) => void;
  /** A changed value is final: picked from the list, or typed and left or sent with Enter. */
  onCommit?: ((value: string) => void) | undefined;
  options: string[];
}

/**
 * Free-text input with a typeahead suggestions popup. The user can either
 * pick from the filtered list or type a value not in the list. Built so the
 * dropdown affordance is visible on Safari (the native HTML datalist element does
 * not show a chevron there). Keyboard: arrow keys navigate, Enter selects,
 * Esc closes.
 */
export const Combobox = React.forwardRef<HTMLInputElement, ComboboxProps>(
  (
    {
      value,
      onChange,
      onCommit,
      options,
      className,
      disabled: ownDisabled,
      onFocus,
      onBlur,
      ...props
    },
    ref,
  ) => {
    const disabled = useFieldDisabled(ownDisabled);
    const { t } = useTranslation();
    const [open, setOpen] = React.useState(false);
    const [highlight, setHighlight] = React.useState(-1);
    const containerRef = React.useRef<HTMLDivElement>(null);
    const listRef = React.useRef<HTMLUListElement>(null);
    const listId = React.useId();
    const committed = React.useRef(value);

    const filtered = React.useMemo(() => {
      const q = value.trim().toLowerCase();
      if (q === '') return options;
      return options.filter((o) => o.toLowerCase().includes(q));
    }, [options, value]);

    const shown = open && filtered.length > 0;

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
      if (!open || highlight < 0 || listRef.current == null) return;
      const el = listRef.current.children[highlight] as HTMLElement | undefined;
      el?.scrollIntoView({ block: 'nearest' });
    }, [highlight, open]);

    function closeList(): void {
      setOpen(false);
      setHighlight(-1);
    }

    function commit(next: string): void {
      if (next === committed.current) return;
      committed.current = next;
      onCommit?.(next);
    }

    function selectOption(opt: string): void {
      onChange(opt);
      commit(opt);
      closeList();
    }

    function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (!open) {
          setOpen(true);
          setHighlight(0);
          return;
        }
        setHighlight((h) => Math.min(h + 1, filtered.length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (!open) return;
        setHighlight((h) => Math.max(h - 1, 0));
      } else if (e.key === 'Enter' && open && highlight >= 0) {
        const opt = filtered[highlight];
        if (opt != null) {
          e.preventDefault();
          selectOption(opt);
        }
      } else if (e.key === 'Enter') {
        commit(value);
        // The form is sent with the typed text: the list would cover an error under the field.
        if (open) closeList();
      } else if (e.key === 'Escape' && shown) {
        e.preventDefault();
        e.stopPropagation();
        closeList();
      }
    }

    return (
      <div ref={containerRef} className="relative">
        <Input
          ref={ref}
          {...props}
          className={cn('pr-9', className)}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
            setHighlight(-1);
          }}
          onFocus={(e) => {
            committed.current = value;
            setOpen(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            closeList();
            commit(value);
            onBlur?.(e);
          }}
          onKeyDown={handleKeyDown}
          disabled={disabled}
          autoComplete="off"
          role="combobox"
          aria-expanded={shown}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            shown && filtered[highlight] != null ? `${listId}-${String(highlight)}` : undefined
          }
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('common.toggleSuggestions')}
          onMouseDown={(e) => {
            // The focus stays in the field, or the press would close the list before the click.
            e.preventDefault();
          }}
          onClick={() => {
            if (disabled === true) return;
            containerRef.current?.querySelector('input')?.focus();
            setOpen(!open);
          }}
          className="absolute inset-y-0 right-0 flex items-center pr-3 text-muted-foreground"
        >
          <ChevronDown className="h-4 w-4" />
        </button>
        {shown && (
          <PopoverListbox ref={listRef} anchorRef={containerRef} id={listId}>
            {filtered.map((opt, i) => (
              <li
                key={opt}
                id={`${listId}-${String(i)}`}
                role="option"
                aria-selected={i === highlight}
                onClick={() => {
                  selectOption(opt);
                }}
                onMouseEnter={() => {
                  setHighlight(i);
                }}
                className={popoverOptionClass(i === highlight)}
              >
                {opt}
              </li>
            ))}
          </PopoverListbox>
        )}
      </div>
    );
  },
);

Combobox.displayName = 'Combobox';
