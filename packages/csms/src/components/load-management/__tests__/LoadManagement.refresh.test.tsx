// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock } = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return {
    apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { useAuth } from '@/lib/auth';
import { LoadManagement } from '../LoadManagement';

function answer(url: string): Promise<unknown> {
  if (url.endsWith('/transformers') || url.endsWith('/energy-assets')) return Promise.resolve([]);
  return Promise.resolve({
    config: { strategy: 'equal_share', isEnabled: true },
    hierarchy: [],
    stations: [],
    simulatedEnergyAssetsAllowed: true,
  });
}
const noConnection = (): Promise<never> => Promise.reject(new TypeError('Failed to fetch'));

function renderTab(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <LoadManagement siteId="site1" />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return client;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useAuth.setState({ permissions: [] });
});

describe('Load Management while a refresh fails', () => {
  it('keeps the page, the open dialog and the typed text, and reads again', async () => {
    useAuth.setState({ permissions: ['loadManagement:write'] });
    apiMock.get.mockImplementation(answer);
    const client = renderTab();
    fireEvent.click(await screen.findByRole('tab', { name: 'loadManagement.energyAssets' }));
    fireEvent.click(await screen.findByRole('button', { name: 'loadManagement.addEnergyAsset' }));
    fireEvent.change(document.getElementById('asset-name') as HTMLInputElement, {
      target: { value: 'Roof battery' },
    });

    apiMock.get.mockImplementation(noConnection);
    await act(async () => {
      await client.invalidateQueries();
      // The queries tell the page in a timer of their own, set before this one.
      await new Promise((done) => setTimeout(done, 0));
    });
    const failed = client.getQueryCache().findAll({ predicate: (q) => q.state.status === 'error' });
    expect(failed.length).toBeGreaterThan(0);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect((document.getElementById('asset-name') as HTMLInputElement).value).toBe('Roof battery');
    expect(screen.queryByTestId('error-state')).toBeNull();

    // The failed queries count as old: the reconnect, the next poll and the next visit read them.
    expect(failed.every((q) => q.isStale())).toBe(true);
    apiMock.get.mockImplementation(answer);
    await act(() => client.refetchQueries({ stale: true }));
    expect(failed.map((q) => q.state.status)).toEqual(failed.map(() => 'success'));
    expect((document.getElementById('asset-name') as HTMLInputElement).value).toBe('Roof battery');
  });

  it('shows the error with Retry when the first load fails', async () => {
    apiMock.get.mockImplementation(noConnection);
    renderTab();
    expect(await screen.findByTestId('error-state')).toBeTruthy();
    apiMock.get.mockImplementation(answer);
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    await waitFor(() => {
      expect(screen.queryByTestId('error-state')).toBeNull();
    });
    expect(await screen.findByText('loadManagement.noPanelsView')).toBeTruthy();
  });
});

describe('the Load Management settings while they are read again', () => {
  it('keep what the user picked when another user saved another field, and save it', async () => {
    useAuth.setState({ permissions: ['loadManagement:write'] });
    apiMock.put.mockResolvedValue({});
    const config = { strategy: 'equal_share', isEnabled: true, departureBufferMinutes: 15 };
    const withConfig =
      (next: typeof config) =>
      (url: string): Promise<unknown> =>
        answer(url).then((reply) =>
          Array.isArray(reply) ? reply : { ...(reply as object), config: next },
        );
    apiMock.get.mockImplementation(withConfig(config));
    const client = renderTab();
    await screen.findByText('loadManagement.noPanels');
    const strategy = document.getElementById('strategy') as HTMLSelectElement;
    const read = (next: typeof config): Promise<void> => {
      apiMock.get.mockImplementation(withConfig(next));
      return act(async () => {
        await client.invalidateQueries();
        await new Promise((done) => setTimeout(done, 0));
      });
    };
    // Nothing is picked: the form follows the stored settings.
    await read({ ...config, strategy: 'priority_based' });
    expect(strategy.value).toBe('priority_based');
    fireEvent.change(strategy, { target: { value: 'equal_share' } });
    await read({ ...config, strategy: 'priority_based', departureBufferMinutes: 30 });
    expect(strategy.value).toBe('equal_share');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/v1/sites/site1/load-management', {
        strategy: 'equal_share',
      });
    });
  });

  it('never send a field the user did not touch', async () => {
    useAuth.setState({ permissions: ['loadManagement:write'] });
    apiMock.put.mockResolvedValue({});
    let config = { strategy: 'equal_share', isEnabled: false };
    apiMock.get.mockImplementation((url: string) =>
      answer(url).then((reply) =>
        Array.isArray(reply) ? reply : { ...(reply as object), config },
      ),
    );
    const client = renderTab();
    await screen.findByText('loadManagement.noPanels');
    fireEvent.change(document.getElementById('strategy') as HTMLSelectElement, {
      target: { value: 'priority_based' },
    });
    // Another user turns load management on.
    config = { ...config, isEnabled: true };
    await act(async () => {
      await client.invalidateQueries();
      await new Promise((done) => setTimeout(done, 0));
    });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/v1/sites/site1/load-management', {
        strategy: 'priority_based',
      });
    });
    // Another person switches it off before the page reads again: nothing puts it back on.
    expect(apiMock.put.mock.calls[0]?.[1]).not.toHaveProperty('isEnabled');
  });

  it('send the switch alone when only the switch was moved', async () => {
    useAuth.setState({ permissions: ['loadManagement:write'] });
    apiMock.put.mockResolvedValue({});
    const config = { strategy: 'departure_aware', isEnabled: true, departureBufferMinutes: 45 };
    apiMock.get.mockImplementation((url: string) =>
      answer(url).then((reply) =>
        Array.isArray(reply) ? reply : { ...(reply as object), config },
      ),
    );
    renderTab();
    await screen.findByText('loadManagement.noPanels');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/v1/sites/site1/load-management', {
        isEnabled: false,
      });
    });
  });

  it('never take what was picked for one site to the next', async () => {
    useAuth.setState({ permissions: ['loadManagement:write'] });
    apiMock.get.mockImplementation(answer);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tab = (siteId: string): React.JSX.Element => (
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <LoadManagement siteId={siteId} />
        </QueryClientProvider>
      </MemoryRouter>
    );
    // Both sites were open before: nothing unmounts the tab while it loads.
    const view = render(tab('site2'));
    await screen.findByText('loadManagement.noPanels');
    view.rerender(tab('site1'));
    await screen.findByText('loadManagement.noPanels');
    const strategy = (): HTMLSelectElement =>
      document.getElementById('strategy') as HTMLSelectElement;
    fireEvent.change(strategy(), { target: { value: 'priority_based' } });
    view.rerender(tab('site2'));
    expect(strategy().value).toBe('equal_share');
  });
});
