// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock },
}));

import { ApiError } from '@/lib/api';
import { LegalDocumentsSettings } from '../LegalDocumentsSettings';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the list of legal documents', () => {
  it.each([
    [403, 'common.noAccessDescription'],
    [404, 'common.allSiteAccessRequiredDescription'],
    [500, 'common.loadError'],
  ])('says for a %i why it does not show', async (status, text) => {
    getMock.mockRejectedValue(new ApiError(status, { error: 'refused' }));
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <LegalDocumentsSettings />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(text)).toBeTruthy();
  });
});
