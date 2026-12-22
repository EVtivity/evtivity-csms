// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Load Management tab says when a controller cannot take a delegated panel
// (owner decision D1 of plan 2026-12-19-lc-standard-members) and shows the
// refusal the API sends.

import { afterEach, describe, expect, it, vi } from 'vitest';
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
  const mocked = {
    useHasPermission: () => true,
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: () => true,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { ApiError } from '@/lib/api';
import { LocalControllerDelegationTab } from '../LocalControllerDelegationTab';
import type { LocalControllerDetail } from '../local-controller-types';

function setup(
  extension: LocalControllerDetail['extension'],
  delegatedPanelId: string | null = null,
): void {
  const controller = {
    id: 'sta_lc0000000001',
    siteId: 'sit_000000000001',
    delegatedPanelId,
    extension,
  } as LocalControllerDetail;
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <LocalControllerDelegationTab controller={controller} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('LocalControllerDelegationTab', () => {
  it('says only an EVtivity controller can take a panel when the extension is missing or unknown', async () => {
    apiMock.get.mockResolvedValue([]);
    for (const extension of ['standard', null] as const) {
      setup(extension);
      expect(await screen.findByText('localControllers.delegation.extensionRequired')).toBeTruthy();
      cleanup();
    }
  });

  it('warns that a delegated panel counts at full capacity once the controller drops the extension', async () => {
    apiMock.get.mockResolvedValue([{ id: 'pnl_1', name: 'Main' }]);
    for (const extension of ['standard', null] as const) {
      setup(extension, 'pnl_1');
      expect(await screen.findByText('localControllers.delegation.extensionLost')).toBeTruthy();
      expect(screen.queryByText('localControllers.delegation.extensionRequired')).toBeNull();
      cleanup();
    }
    setup('evtivity', 'pnl_1');
    await screen.findByText('localControllers.delegation.none');
    expect(screen.queryByText('localControllers.delegation.extensionLost')).toBeNull();
  });

  it('shows no note for an EVtivity controller', async () => {
    apiMock.get.mockResolvedValue([]);
    setup('evtivity');
    await screen.findByText('localControllers.delegation.none');
    expect(screen.queryByText('localControllers.delegation.extensionRequired')).toBeNull();
  });

  it('shows the refusal of the API', async () => {
    apiMock.get.mockResolvedValue([{ id: 'pnl_1', name: 'Main' }]);
    apiMock.put.mockRejectedValue(
      new ApiError(409, {
        error: 'Power sharing needs the EVtivity Local Controller in EVtivity mode',
        code: 'LOCAL_CONTROLLER_EXTENSION_UNSUPPORTED',
      }),
    );
    setup('standard');
    fireEvent.change(await screen.findByLabelText('localControllers.delegation.panel'), {
      target: { value: 'pnl_1' },
    });
    const form = screen.getByLabelText('localControllers.delegation.panel').closest('form');
    if (form == null) throw new Error('no form');
    fireEvent.submit(form);
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toMatch(
        /LOCAL_CONTROLLER_EXTENSION_UNSUPPORTED|Power sharing/,
      );
    });
  });
});
