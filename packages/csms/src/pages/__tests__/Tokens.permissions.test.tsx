// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const perms = vi.hoisted(() => ({ set: new Set<string>(['tokens:read', 'tokens:write']) }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', () => ({
  api: { get: vi.fn(() => Promise.resolve({ tokenTypes: [] })), post: vi.fn() },
}));
vi.mock('@/hooks/use-paginated-query', () => ({
  usePaginatedQuery: () => ({
    data: [],
    isLoading: false,
    page: 1,
    totalPages: 1,
    setPage: vi.fn(),
    search: '',
    setSearch: vi.fn(),
  }),
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: (permission: string) => perms.set.has(permission) };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/timezone', () => ({ useUserTimezone: () => 'UTC' }));
vi.mock('@/components/TokensTable', () => ({
  TokensTable: () => null,
  TOKENS_COLUMNS: [],
  TOKEN_SORT_KEYS: [],
}));

import { Tokens } from '../Tokens';

// jsdom has no matchMedia; the column toggle reads it.
Object.defineProperty(window, 'matchMedia', {
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }),
});

function renderPage(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Tokens />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  perms.set = new Set(['tokens:read', 'tokens:write']);
});

describe('Tokens page actions (D12 of discussion 80)', () => {
  it('offers import and a new card with tokens:write', () => {
    renderPage();
    expect(screen.getByText('tokens.importCsv')).toBeTruthy();
    expect(screen.getByText('tokens.addToken')).toBeTruthy();
    expect(screen.getByText('tokens.authorizeLog')).toBeTruthy();
  });

  it('offers neither with tokens:read alone, and keeps the export and the Authorize log', () => {
    perms.set = new Set(['tokens:read', 'drivers:write']);
    renderPage();
    expect(screen.queryByText('tokens.importCsv')).toBeNull();
    expect(screen.queryByText('tokens.addToken')).toBeNull();
    expect(screen.getByText('tokens.exportCsv')).toBeTruthy();
    expect(screen.getByText('tokens.authorizeLog')).toBeTruthy();
  });
});
