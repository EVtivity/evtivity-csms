// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock, toastMock } = vi.hoisted(() => ({
  apiMock: { post: vi.fn() },
  toastMock: vi.fn(),
}));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: apiMock,
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: () => true,
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: () => true,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { ApiError } from '@/lib/api';
import { LocalControllerPasswordPanel } from '../LocalControllerPasswordPanel';
import type { LocalControllerDetail } from '../local-controller-types';

function setup(isOnline: boolean): HTMLButtonElement {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LocalControllerPasswordPanel
        controller={{ id: 'sta_lc1', stationId: 'LC01', isOnline } as LocalControllerDetail}
      />
    </QueryClientProvider>,
  );
  return screen.getByRole('button', { name: 'stations.rotateCredentials' });
}

function confirm(): void {
  const buttons = screen.getAllByRole('button', { name: 'stations.rotateCredentials' });
  fireEvent.click(buttons[buttons.length - 1] as HTMLElement);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('LocalControllerPasswordPanel', () => {
  it('rotates only after the confirmation', async () => {
    apiMock.post.mockResolvedValue({ success: true });
    fireEvent.click(setup(true));
    expect(apiMock.post).not.toHaveBeenCalled();
    expect(screen.getByText('localControllers.password.confirm')).toBeTruthy();
    confirm();
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ variant: 'success' }));
    });
    expect(apiMock.post).toHaveBeenCalledExactlyOnceWith(
      '/v1/stations/sta_lc1/rotate-credentials',
      {},
    );
  });

  it.each([
    [502, 'STATION_SECURITY_CHANGE_REJECTED', 'localControllers.password.refused'],
    [409, 'STATION_OFFLINE', 'localControllers.password.wentOffline'],
  ])('keeps the dialog open and speaks of the controller on %i %s', async (status, code, text) => {
    apiMock.post.mockRejectedValue(new ApiError(status, { error: 'refused', code }));
    fireEvent.click(setup(true));
    confirm();
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(text);
    });
    expect(screen.getByText('localControllers.password.confirm')).toBeTruthy();
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('is off while the controller is offline', () => {
    expect(setup(false).disabled).toBe(true);
    expect(screen.getByText('localControllers.password.offline')).toBeTruthy();
  });
});
