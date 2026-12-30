// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { LIST_SEARCH_MAX } from '@evtivity/lib/list-search';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) =>
      opts?.count != null ? `${key}:${String(opts.count)}` : key,
  }),
}));

import { SEARCH_DEBOUNCE_MS, SearchInput } from '../search-input';

/** A list page in miniature: the term it searched and the result count. */
function Harness({
  onSearch,
  resultCount,
  twice = false,
}: {
  onSearch: (value: string) => void;
  resultCount?: number | null;
  twice?: boolean;
}): React.JSX.Element {
  const [term, setTerm] = useState('');
  const field = (
    <SearchInput
      value={term}
      onDebouncedChange={(value) => {
        onSearch(value);
        setTerm(value);
      }}
      placeholder="Search sites"
      resultCount={resultCount}
    />
  );
  return (
    <div>
      {field}
      {twice && field}
      <span data-testid="term">{term}</span>
    </div>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('SearchInput', () => {
  it('takes no more text than the lists search for', () => {
    const onSearch = vi.fn();
    render(<Harness onSearch={onSearch} />);
    const field = screen.getByRole<HTMLInputElement>('textbox');
    expect(field.maxLength).toBe(LIST_SEARCH_MAX);
    // A script or a paste past the field's own limit.
    fireEvent.change(field, { target: { value: 'x'.repeat(500) } });
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    expect(onSearch).toHaveBeenLastCalledWith('x'.repeat(LIST_SEARCH_MAX));
  });

  it('searches once typing pauses for the debounce time, with the last text typed', () => {
    const onSearch = vi.fn();
    render(<Harness onSearch={onSearch} />);
    const input = screen.getByRole('textbox', { name: 'Search sites' });
    fireEvent.change(input, { target: { value: 'H' } });
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS - 1);
    });
    fireEvent.change(input, { target: { value: 'Hub' } });
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS - 1);
    });
    expect(onSearch).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(onSearch).toHaveBeenCalledWith('Hub');
    expect(SEARCH_DEBOUNCE_MS).toBe(300);
  });

  it('clears the field and the search at once with the labeled clear button', () => {
    const onSearch = vi.fn();
    render(<Harness onSearch={onSearch} />);
    expect(screen.queryByRole('button', { name: 'common.clearSearch' })).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hub' } });
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    fireEvent.click(screen.getByRole('button', { name: 'common.clearSearch' }));
    expect(onSearch).toHaveBeenLastCalledWith('');
    expect(screen.getByRole('textbox')).toHaveProperty('value', '');
    expect(screen.getByTestId('term').textContent).toBe('');
  });

  it('keeps what was typed after the term it sent when that term comes back', () => {
    const sent: string[] = [];
    function Delayed(): React.JSX.Element {
      const [term, setTerm] = useState('');
      return (
        <SearchInput
          value={term}
          onDebouncedChange={(value) => {
            sent.push(value);
            // The page takes the term later (a URL update), after more typing.
            setTimeout(() => {
              setTerm(value);
            }, 50);
          }}
          placeholder="Search"
        />
      );
    }
    render(<Delayed />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Hu' } });
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    fireEvent.change(input, { target: { value: 'Hub' } });
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(input).toHaveProperty('value', 'Hub');
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    expect(sent).toEqual(['Hu', 'Hub']);
  });

  it('follows a term set from outside in every copy of the field (phone and desktop rows)', () => {
    const onSearch = vi.fn();
    render(<Harness onSearch={onSearch} twice />);
    const [phone, desktop] = screen.getAllByRole('textbox');
    fireEvent.change(desktop as HTMLElement, { target: { value: 'Hub' } });
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    expect(phone).toHaveProperty('value', 'Hub');
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS * 2);
    });
    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('term').textContent).toBe('Hub');
  });

  it('announces the result count of a search to screen readers', () => {
    const { rerender } = render(<Harness onSearch={vi.fn()} resultCount={12} />);
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hub' } });
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    rerender(<Harness onSearch={vi.fn()} resultCount={2} />);
    expect(screen.getByRole('status').textContent).toBe('common.searchResultCount:2');
    expect(screen.getByRole('status').getAttribute('aria-live')).toBe('polite');
    // A list that loads or did not load has no count, which is not "0 results".
    rerender(<Harness onSearch={vi.fn()} resultCount={null} />);
    expect(screen.getByRole('status').textContent).toBe('');
    rerender(<Harness onSearch={vi.fn()} resultCount={0} />);
    expect(screen.getByRole('status').textContent).toBe('common.searchResultCount:0');
  });

  it('takes the width of its placeholder, without a second text on the page', () => {
    render(<SearchInput value="" onDebouncedChange={vi.fn()} placeholder="Stationen suchen" />);
    const sizer = document.querySelector('[data-text="Stationen suchen"]');
    expect(sizer?.getAttribute('aria-hidden')).toBe('true');
    expect(sizer?.textContent).toBe('');
  });
});
