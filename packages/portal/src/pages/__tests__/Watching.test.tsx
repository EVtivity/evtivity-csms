// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { remove, toast } = vi.hoisted(() => ({ remove: vi.fn(), toast: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string) => (key === 'errors.OFFLINE' ? 'Nothing was saved' : key),
  }),
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: {
    get: () => Promise.resolve([STATION]),
    delete: remove,
  },
}));

import { ApiError } from '@/lib/api';
import { Watching } from '../Watching';

const STATION = {
  ...{ id: 7, stationId: 'CS-7', siteName: null, siteAddress: null, siteCity: null },
  ...{ siteState: null, isOnline: true, evseCount: 1, availableCount: 1 },
};

afterEach(cleanup);

describe('Watching', () => {
  it('says why a station stays in the list when the remove is refused', async () => {
    remove.mockRejectedValueOnce(new ApiError(0, { code: 'OFFLINE' }));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <Watching />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'common.remove' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'common.remove' }).at(-1) as HTMLElement);
    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith({ variant: 'destructive', title: 'Nothing was saved' });
    });
    expect(remove).toHaveBeenCalledWith('/v1/portal/station-watches/7');
    expect(screen.getByText('CS-7')).toBeTruthy();
  });
});
