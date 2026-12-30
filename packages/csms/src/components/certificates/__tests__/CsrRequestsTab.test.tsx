// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock, granted } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn() },
  granted: new Set<string>(),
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
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (perm: string) => granted.has(perm),
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: (perm: string) => granted.has(perm),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/navigation/route-access', () => ({ useCanOpenPath: () => () => true }));
vi.mock('@/hooks/use-page-size', () => ({ usePageSize: () => 10 }));

import { CsrRequests } from '../CsrRequestsTab';

const request = (change: Record<string, unknown>) => ({
  id: 1,
  stationId: 'sta_1',
  stationOcppId: 'CS-1',
  subject: 'CN=CS-1',
  csr: 'csr',
  certificateType: 'ChargingStationCertificate',
  status: 'pending',
  stationStatus: null,
  stationStatusReason: null,
  providerReference: null,
  errorMessage: null,
  endsInstallation: false,
  submittedAt: null,
  completedAt: null,
  createdAt: '2026-12-24T12:00:00.000Z',
  ...change,
});

function show(...requests: ReturnType<typeof request>[]): void {
  apiMock.get.mockResolvedValue({ data: requests, total: requests.length });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <CsrRequests />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  granted.clear();
  for (const p of [
    'certificates:read',
    'certificates:write',
    'stations:write',
    'settings.stationConfig:write',
  ]) {
    granted.add(p);
  }
  apiMock.post.mockReset().mockResolvedValue({ success: true });
});
afterEach(cleanup);

describe('Reject of a certificate request', () => {
  const askToReject = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'pnc.reject' }));
    return screen.findByRole('dialog');
  };

  it('asks first, and says when it ends an installation', async () => {
    show(request({ endsInstallation: true }));
    const dialog = await askToReject();
    expect(apiMock.post).not.toHaveBeenCalled();
    within(dialog).getByText('pnc.rejectCharger CS-1');
    within(dialog).getByText('pnc.rejectEndsInstallation');
    fireEvent.click(within(dialog).getByRole('button', { name: 'pnc.reject' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/pnc/csr-requests/1/reject', {});
    });
  });

  it('changes nothing on Cancel, and names no installation when none waits', async () => {
    show(request({ certificateType: 'V2GCertificate' }));
    const dialog = await askToReject();
    within(dialog).getByText('pnc.rejectDescription CS-1');
    expect(within(dialog).queryByText('pnc.rejectEndsInstallation')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(apiMock.post).not.toHaveBeenCalled();
  });
});

describe('Sign of a certificate request', () => {
  it.each(['stations:write', 'settings.stationConfig:write'])(
    'needs %s for what lets a charger in, not for Plug and Charge',
    async (permission) => {
      granted.delete(permission);
      show(request({}), request({ id: 2, certificateType: 'V2GCertificate' }));
      expect(await screen.findAllByRole('button', { name: 'pnc.reject' })).toHaveLength(2);
      expect(screen.getAllByRole('button', { name: 'pnc.sign' })).toHaveLength(1);
    },
  );

  it.each(['stations:write', 'settings.stationConfig:write'])(
    'offers Reject of what an installation waits for only with %s',
    async (permission) => {
      granted.delete(permission);
      show(request({ endsInstallation: true }), request({ id: 2, endsInstallation: false }));
      expect(await screen.findAllByRole('button', { name: 'pnc.reject' })).toHaveLength(1);
    },
  );
});

it('wraps the long texts of a request inside their own column', async () => {
  show(
    request({ status: 'signed', stationStatus: 'sent' }),
    request({
      id: 2,
      status: 'signed',
      stationStatus: 'refused',
      stationStatusReason: 'full',
      errorMessage: 'the provider said no',
    }),
  );
  // A table cell keeps its text on one line, so a long text would run over the next columns.
  for (const text of ['pnc.sentHint', 'pnc.refusedByStation full', 'the provider said no']) {
    expect((await screen.findByText(text)).className).toMatch(/max-w-64.*whitespace-normal/);
  }
});
