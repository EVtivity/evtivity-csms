// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { get, may } = vi.hoisted(() => ({ get: vi.fn(), may: { read: true } }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values == null ? key : `${key} ${Object.values(values).join(' ')}`,
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get },
}));
vi.mock('@/lib/auth', () => ({ useHasPermission: () => may.read }));
vi.mock('@/lib/timezone', () => ({ useUserTimezone: () => 'UTC', formatDate: (d: string) => d }));

import { NotRenewedNotice } from '../NotRenewedNotice';

const show = (data: object) => {
  get.mockReset().mockResolvedValue(data);
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <NotRenewedNotice />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};
afterEach(cleanup);

describe('NotRenewedNotice', () => {
  it('says how many chargers have no new certificate, and leads to them', async () => {
    const { container } = show({ count: 3, ended: 1, firstEnd: '2027-01-19' });
    await screen.findByText('chargerCertificates.notRenewed.title 3');
    expect(container.textContent).toContain('chargerCertificates.notRenewed.ended 1');
    expect(container.textContent).toContain('chargerCertificates.notRenewed.next 2027-01-19');
    expect(screen.getByRole('link').getAttribute('href')).toBe('/certificates');
  });

  it('says nothing without one, and asks nothing without the permission', async () => {
    const { container } = show({ count: 0, ended: 0, firstEnd: null });
    await waitFor(() => {
      expect(get).toHaveBeenCalled();
    });
    expect(container.textContent).toBe('');
    cleanup();
    may.read = false;
    show({ count: 3, ended: 0, firstEnd: null });
    expect(get).not.toHaveBeenCalled();
    may.read = true;
  });
});
