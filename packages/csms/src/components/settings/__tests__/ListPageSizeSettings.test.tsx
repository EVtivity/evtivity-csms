// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => ({ apiMock: { get: vi.fn(), put: vi.fn() } }));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  return { useAuth: mockUseAuth({}) };
});

import { ListPageSizeSettings } from '../ListPageSizeSettings';

function setup(settings: Record<string, unknown> | undefined, canWrite = true): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ListPageSizeSettings settings={settings} canWrite={canWrite} />
    </QueryClientProvider>,
  );
}

function field(device: 'desktop' | 'tablet' | 'mobile'): HTMLInputElement {
  return screen.getByLabelText(`settings.listPageSize.${device}`);
}

function save(): void {
  fireEvent.click(screen.getByRole('button', { name: /common.save/ }));
}

beforeEach(() => {
  apiMock.put.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('List Page Size settings', () => {
  it('reads missing settings as 10 for every device class', () => {
    setup({});
    expect(field('desktop').value).toBe('10');
    expect(field('tablet').value).toBe('10');
    expect(field('mobile').value).toBe('10');
  });

  it('shows the stored values', () => {
    setup({
      'system.listPageSize.desktop': 50,
      'system.listPageSize.tablet': 25,
      'system.listPageSize.mobile': 5,
    });
    expect(field('desktop').value).toBe('50');
    expect(field('tablet').value).toBe('25');
    expect(field('mobile').value).toBe('5');
  });

  it('saves only the changed values with one Save', async () => {
    setup({ 'system.listPageSize.desktop': 10 });
    fireEvent.change(field('desktop'), { target: { value: '25' } });
    fireEvent.change(field('mobile'), { target: { value: '5' } });
    expect(screen.getByText('settings.unsavedChanges')).toBeTruthy();
    save();
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledTimes(2);
    });
    expect(apiMock.put).toHaveBeenCalledWith('/v1/settings/system.listPageSize.desktop', {
      value: 25,
    });
    expect(apiMock.put).toHaveBeenCalledWith('/v1/settings/system.listPageSize.mobile', {
      value: 5,
    });
    expect(await screen.findByText('common.saved')).toBeTruthy();
  });

  it.each([['4'], ['101'], ['12.5'], ['']])(
    'shows the error only after Save and sends nothing for %j',
    async (value) => {
      setup({});
      fireEvent.change(field('tablet'), { target: { value } });
      expect(screen.queryByText('settings.listPageSize.invalid')).toBeNull();
      save();
      expect(await screen.findByText('settings.listPageSize.invalid')).toBeTruthy();
      expect(apiMock.put).not.toHaveBeenCalled();
    },
  );

  it('shows the save error', async () => {
    apiMock.put.mockRejectedValue(new Error('boom'));
    setup({});
    fireEvent.change(field('desktop'), { target: { value: '20' } });
    save();
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('is read-only without settings.system:write', () => {
    setup({}, false);
    expect(field('desktop').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: /common.save/ })).toBeNull();
  });
});
