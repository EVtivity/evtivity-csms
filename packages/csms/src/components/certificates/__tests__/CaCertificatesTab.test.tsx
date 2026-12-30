// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { Tabs } from '@/components/ui/tabs';

const { apiMock, toast, may } = vi.hoisted(() => ({
  may: { write: true },
  apiMock: { get: vi.fn(), post: vi.fn() },
  toast: vi.fn(),
}));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values == null ? key : `${key} ${Object.values(values).join(' ')}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: apiMock,
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: () => may.write,
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: () => may.write,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/hooks/use-page-size', () => ({ usePageSize: () => 10 }));

import { CaCertificatesTab } from '../CaCertificatesTab';

beforeEach(() => {
  may.write = true;
  vi.clearAllMocks();
  apiMock.get.mockResolvedValue({ data: [], total: 0 });
});
afterEach(cleanup);

describe('Refresh from Provider', () => {
  it.each([
    ['how many it added', { fetched: 5, added: 3 }, 'pnc.rootsAdded 3', 'success'],
    ['that nothing was new', { fetched: 5, added: 0 }, 'pnc.noNewRoots', 'info'],
    ['that the provider has none', { fetched: 0, added: 0 }, 'pnc.noRootsToFetch', 'info'],
  ])('says %s', async (_name, counts, title, variant) => {
    apiMock.post.mockResolvedValue({ success: true, ...counts });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <Tabs value="ca" onValueChange={() => {}}>
            <CaCertificatesTab />
          </Tabs>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'pnc.refreshRootCerts' }));
    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith({ title, variant });
    });
    expect(toast).toHaveBeenCalledTimes(1);
  });
});

function show(url = '/'): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[url]}>
        <Tabs value="ca" onValueChange={() => {}}>
          <CaCertificatesTab />
        </Tabs>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it('explains the two buttons only to a person who has them', async () => {
  show();
  screen.getByText('pnc.caCertificatesHelp');
  cleanup();
  may.write = false;
  show();
  await waitFor(() => {
    expect(apiMock.get).toHaveBeenCalled();
  });
  expect(screen.queryByRole('button', { name: 'pnc.refreshRootCerts' })).toBeNull();
  expect(screen.queryByText('pnc.caCertificatesHelp')).toBeNull();
});

it('opens Upload CA Certificate fresh each time', () => {
  show();
  const openWindow = (): HTMLSelectElement => {
    fireEvent.click(screen.getByRole('button', { name: 'pnc.uploadCaCert' }));
    const select = screen.getByRole('dialog').querySelector('select');
    if (select == null) throw new Error('no type');
    return select;
  };
  const select = openWindow();
  fireEvent.change(select, { target: { value: 'OEMRootCertificate' } });
  expect(select.value).toBe('OEMRootCertificate');
  fireEvent.click(screen.getByRole('button', { name: 'common.close' }));
  expect(openWindow().value).toBe('V2GRootCertificate');
});

it('drops the answer to the last upload once the text or the type changes', async () => {
  apiMock.post.mockRejectedValue(new Error('the answer to the last text'));
  show();
  fireEvent.click(screen.getByRole('button', { name: 'pnc.uploadCaCert' }));
  const dialog = within(screen.getByRole('dialog'));
  const text = dialog.getByLabelText('PEM');
  const upload = async (): Promise<void> => {
    fireEvent.click(dialog.getByRole('button', { name: 'pnc.uploadCaCert' }));
    await dialog.findByRole('alert');
  };
  fireEvent.change(text, { target: { value: 'one' } });
  await upload();
  fireEvent.change(text, { target: { value: 'two' } });
  await waitFor(() => {
    expect(dialog.queryByRole('alert')).toBeNull();
  });
  await upload();
  fireEvent.change(dialog.getByRole('combobox'), { target: { value: 'OEMRootCertificate' } });
  await waitFor(() => {
    expect(dialog.queryByRole('alert')).toBeNull();
  });
});

it('sorts by the shown texts of the source', async () => {
  show('/?sort=source&order=asc');
  await waitFor(() => {
    expect(decodeURIComponent(String(apiMock.get.mock.calls[0]?.[0]))).toMatch(
      /valueOrder=.*manual_upload.*seed/,
    );
  });
});
