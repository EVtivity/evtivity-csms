// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { permissionCatalog } from '@evtivity/lib/permissions';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ConfigTemplateCreate } from '../ConfigTemplateCreate';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('new configuration template', () => {
  it('asks for a site when the access to every site ended while the form was open', async () => {
    useAuth.setState({
      permissions: permissionCatalog.defaultsFor('admin'),
      hasAllSiteAccess: true,
    });
    apiMock.get.mockResolvedValue({ sites: [], vendors: [], models: [], stations: [] });
    apiMock.post.mockRejectedValue(
      new ApiError(404, { error: 'Template not found', code: 'TEMPLATE_NOT_FOUND' }),
    );
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <ConfigTemplateCreate />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByLabelText('common.name'), { target: { value: 'Night' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.create' }));
    expect(await screen.findByText('configTemplates.siteNeeded')).toBeTruthy();
    expect(screen.getByLabelText('configTemplates.site').getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByText('errors.TEMPLATE_NOT_FOUND')).toBeNull();
  });
});
