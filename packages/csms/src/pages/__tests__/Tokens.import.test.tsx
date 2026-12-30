// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The token import reads the columns by their header name, in any order, and
// sends the status word as it is: the importer refuses the row of a wrong one.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { postMock, toastMock } = vi.hoisted(() => ({ postMock: vi.fn(), toastMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key.endsWith('.a_new_code')) return opts?.['defaultValue'];
      return opts != null ? `${key}:${JSON.stringify(opts)}` : key;
    },
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', () => ({
  api: { get: vi.fn(() => Promise.resolve({ tokenTypes: [] })), post: postMock },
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
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/timezone', () => ({ useUserTimezone: () => 'UTC' }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/components/TokensTable', () => ({
  TokensTable: () => null,
  TOKENS_COLUMNS: [],
  TOKEN_SORT_KEYS: [],
}));

import { Tokens } from '../Tokens';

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

function importFile(
  text: string,
  answer: Record<string, unknown> = { imported: 1, errors: [], rowErrors: [] },
): void {
  postMock.mockResolvedValue(answer);
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <Tokens />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const input = container.querySelector('input[type="file"]');
  if (input == null) throw new Error('file input not found');
  fireEvent.change(input, {
    target: { files: [new File([text], 'cards.csv', { type: 'text/csv' })] },
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Tokens import', () => {
  it('reads the columns by name, in another order and in any letter case', async () => {
    importFile(
      'Label,IsActive,TOKENTYPE,idtoken,expiresAt\nPool 1,blocked,ISO14443,CARD-1,2027-12-31\n',
    );
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/tokens/import', {
        rows: [
          {
            idToken: 'CARD-1',
            tokenType: 'ISO14443',
            isActive: 'blocked',
            expiresAt: '2027-12-31',
            label: 'Pool 1',
          },
        ],
      });
    });
  });

  it.each(['active', 'Status', 'expires', 'note'])(
    'refuses a file with the column %s it does not know, and names it',
    async (column) => {
      importFile(`idToken,tokenType,${column}\nCARD-1,ISO14443,false\n`);
      await waitFor(() => {
        expect(toastMock).toHaveBeenCalledWith({
          title: `tokens.importUnknownColumn:{"filename":"cards.csv","column":"${column}"}`,
          variant: 'destructive',
        });
      });
      expect(postMock).not.toHaveBeenCalled();
    },
  );

  it('refuses a column that is there twice', async () => {
    importFile('idToken,tokenType,isActive,ISACTIVE\nCARD-1,ISO14443,false,true\n');
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: 'tokens.importColumnTwice:{"filename":"cards.csv","column":"isActive"}',
        variant: 'destructive',
      });
    });
    expect(postMock).not.toHaveBeenCalled();
  });

  it('shows the reason of a refused row from its code, in the language of the page', async () => {
    importFile('idToken,tokenType\nCARD-1,ISO14443\n', {
      imported: 0,
      errors: ['Row 1: isActive takes true', 'Row 2: a new reason'],
      rowErrors: [
        { row: 1, code: 'invalid_status', details: { value: '"blocked"' } },
        { row: 2, code: 'a_new_code', details: null },
      ],
    });
    expect(await screen.findByText(/^tokens\.importRowError:.*invalid_status/)).toBeTruthy();
    // A code this page does not know shows the text of the API.
    expect(screen.getByText('Row 2: a new reason')).toBeTruthy();
  });

  it('names a missing column and imports nothing', async () => {
    importFile('tokenType,label\nISO14443,Pool 1\n');
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: 'tokens.importNoColumn:{"filename":"cards.csv","column":"idToken"}',
        variant: 'destructive',
      });
    });
    expect(postMock).not.toHaveBeenCalled();
  });
});
