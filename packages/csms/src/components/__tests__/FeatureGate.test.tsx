// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// While a feature is off, a page opened by its address says so and asks the API nothing.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const state = vi.hoisted(() => ({
  enabled: false,
  loaded: true,
  get: vi.fn(() => new Promise(() => undefined)),
}));
vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/components/site-combobox', () => ({ SiteCombobox: () => null }));
vi.mock('@/components/saved-message', () => ({ useCreatedToast: () => vi.fn() }));
vi.mock('@/hooks/use-feature-flags', () => ({
  useFeatureFlags: () => ({
    flags: {
      localControllerEnabled: state.enabled,
      fleetEnabled: state.enabled,
      supportEnabled: state.enabled,
      roamingEnabled: state.enabled,
    },
    isLoading: false,
    isLoaded: state.loaded,
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: state.get, post: vi.fn() } };
});

import { FeatureGate } from '@/components/FeatureGate';
import { LocalControllers } from '@/pages/LocalControllers';
import { LocalControllerNew } from '@/pages/LocalControllerNew';
import { LocalControllerDetail } from '@/pages/LocalControllerDetail';

afterEach(() => {
  cleanup();
  state.enabled = false;
  state.loaded = true;
  state.get.mockClear();
});

const PAGES = [
  ['the list', LocalControllers],
  ['the register form', LocalControllerNew],
  ['a controller', LocalControllerDetail],
] as const;

function show(Page: () => React.JSX.Element): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <Page />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Local Controllers pages while the feature is off', () => {
  it.each(PAGES)('%s says the feature is off', (_name, Page) => {
    show(Page);
    expect(screen.getByText('localControllers.featureOff')).toBeTruthy();
    expect(state.get).not.toHaveBeenCalled();
  });

  it.each(PAGES)('%s shows its content while the feature is on', (_name, Page) => {
    state.enabled = true;
    show(Page);
    expect(screen.queryByText('localControllers.featureOff')).toBeNull();
  });
});

describe('the routes of a feature', () => {
  const FEATURES = [
    ['fleets', '/fleets', 'fleets.featureOff'],
    ['supportCases', '/support-cases', 'supportCases.featureOff'],
    ['roaming', '/roaming', 'roaming.disabled.description'],
  ] as const;

  function open(feature: (typeof FEATURES)[number][0], address: string): void {
    render(
      <MemoryRouter initialEntries={[address]}>
        <Routes>
          <Route element={<FeatureGate feature={feature} />}>
            <Route path="*" element={<p>the page</p>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
  }

  it.each(FEATURES)('say that %s is off, on the list and on a record', (feature, path, text) => {
    open(feature, path);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText('the page')).toBeNull();
    expect(screen.queryByRole('button', { name: 'nav.back' })).toBeNull();
    cleanup();
    open(feature, `${path}/some_id`);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'nav.back' })).toBeTruthy();
  });

  it.each(FEATURES)('show %s while it is on, and when nobody can say', (feature, path) => {
    state.enabled = true;
    open(feature, path);
    expect(screen.getByText('the page')).toBeTruthy();
    cleanup();
    state.enabled = false;
    state.loaded = false;
    open(feature, path);
    expect(screen.getByText('the page')).toBeTruthy();
  });
});
