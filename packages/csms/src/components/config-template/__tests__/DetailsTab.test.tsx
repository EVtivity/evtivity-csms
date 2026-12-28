// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { patchMock } = vi.hoisted(() => ({ patchMock: vi.fn() }));

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasAllSiteAccess: () => true, useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: {
    get: () => Promise.resolve({ sites: [], vendors: [], models: [], stations: [] }),
    patch: patchMock,
    post: vi.fn(),
    delete: vi.fn(),
  },
}));

import { ConfigTemplateDetailsTab } from '../DetailsTab';

afterEach(cleanup);

it('clears a description the operator emptied', async () => {
  patchMock.mockResolvedValue({});
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <ConfigTemplateDetailsTab
          template={{
            id: 'cft_1',
            name: 'Heartbeat',
            description: 'Old text',
            ocppVersion: '2.1',
            variables: [{ component: 'OCPPCommCtrlr', variable: 'HeartbeatInterval', value: '60' }],
            targetFilter: null,
            stationId: null,
            createdAt: '2026-10-27T00:00:00Z',
            updatedAt: '2026-10-27T00:00:00Z',
          }}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText('common.edit'));
  const description = screen.getByLabelText('common.description');
  fireEvent.change(description, { target: { value: '' } });
  fireEvent.submit(description.closest('form') as HTMLFormElement);
  await waitFor(() => {
    expect(patchMock).toHaveBeenCalledWith('/v1/config-templates/cft_1', { description: null });
  });
});
