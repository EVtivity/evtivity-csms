// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The station picker takes an id for its Label and marks a form error.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
});
import { cleanup, fireEvent, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
const get = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ api: { get } }));

import { StationCombobox } from '@/components/station-combobox';
import { Label } from '@/components/ui/label';
import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';

// Every list permission, so the shared pickers render (they check the source list).
useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

// jsdom has no layout: the highlighted result scrolls into view through this stub.
Element.prototype.scrollIntoView = vi.fn();

// The pickers read through TanStack Query, so each render gets its own client.
function render(node: React.ReactElement): ReturnType<typeof rtlRender> {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  get.mockResolvedValue({ data: [], total: 0 });
});

afterEach(() => {
  cleanup();
  get.mockReset();
});

describe('StationCombobox', () => {
  it('is named by a Label through its id', () => {
    render(
      <>
        <Label htmlFor="pick">Station</Label>
        <StationCombobox id="pick" value={null} onSelect={() => undefined} />
      </>,
    );
    expect(screen.getByLabelText('Station').tagName).toBe('INPUT');
  });

  it('keeps the id on the picked station', () => {
    render(
      <>
        <Label htmlFor="pick">Station</Label>
        <StationCombobox
          id="pick"
          value={{ id: 'sta_1', stationId: 'CS-001' }}
          onSelect={() => undefined}
        />
      </>,
    );
    expect(screen.getByLabelText<HTMLInputElement>('Station').value).toBe('CS-001');
  });

  it('marks a form error with the error border and aria-invalid', () => {
    render(<StationCombobox id="pick" invalid value={null} onSelect={() => undefined} />);
    const input = screen.getByRole('combobox');
    expect(input.className).toContain('border-destructive');
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('names the site of each station, but not within one site', async () => {
    get.mockResolvedValue({
      data: [{ id: 'sta_1', stationId: 'CS-001', isOnline: true, siteName: 'Harbor' }],
      total: 1,
    });
    for (const siteId of [undefined, 'sit_1']) {
      render(<StationCombobox id="pick" siteId={siteId} value={null} onSelect={() => undefined} />);
      fireEvent.focus(screen.getByRole('combobox'));
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'CS' } });
      await screen.findByText('CS-001');
      expect(screen.queryByText('Harbor') != null).toBe(siteId == null);
      cleanup();
    }
  });

  it('searches, then picks a result with the keyboard and skips excluded stations', async () => {
    get.mockResolvedValue({
      data: [
        { id: 'sta_1', stationId: 'CS-001', isOnline: true },
        { id: 'sta_2', stationId: 'CS-002', isOnline: false },
      ],
      total: 2,
    });
    const onSelect = vi.fn();
    render(
      <StationCombobox
        value={null}
        siteId="site_1"
        excludeIds={new Set(['sta_1'])}
        onSelect={onSelect}
      />,
    );
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'CS' } });
    await waitFor(() => {
      expect(get).toHaveBeenCalledWith('/v1/stations?page=1&limit=10&search=CS&siteId=site_1');
    });
    await waitFor(() => {
      expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['CS-002']);
    });
    const options = screen.getAllByRole('option');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0]?.id);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith({
      id: 'sta_2',
      stationId: 'CS-002',
      siteTimezone: null,
    });
  });
});
