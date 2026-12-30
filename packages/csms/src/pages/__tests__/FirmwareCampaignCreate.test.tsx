// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock, postMock, access, ApiError } = vi.hoisted(() => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  }
  return { getMock: vi.fn(), postMock: vi.fn(), access: { allSites: true }, ApiError };
});

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasAllSiteAccess: () => access.allSites,
    useHasPermission: () => true,
    useHasCompanyWidePermission: () => true,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async () => {
  const { apiFieldErrors } = await import('@evtivity/lib/api-field-errors');
  return {
    api: { get: getMock, post: postMock },
    ApiError,
    getApiErrorCode: () => null,
    getApiErrorFieldDetails: (err: unknown) =>
      err instanceof ApiError ? apiFieldErrors(err.body) : {},
  };
});
vi.mock('@/lib/timezone', () => ({
  formatDateTime: (value: string) => value,
  useUserTimezone: () => 'UTC',
}));
vi.mock('@/hooks/use-feature-flags', () => ({
  useFeatureFlags: () => ({ flags: { localControllerEnabled: false } }),
}));
vi.mock('@/components/saved-message', () => ({ useCreatedToast: () => vi.fn() }));
vi.mock('@/components/back-button', () => ({ BackButton: () => null }));

import { FirmwareCampaignCreate } from '../FirmwareCampaignCreate';

const URL_LABEL = 'firmwareCampaigns.firmwareUrl';

function renderForm(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/firmware-campaigns/new']}>
        <Routes>
          <Route path="/firmware-campaigns/new" element={<FirmwareCampaignCreate />} />
          <Route path="/firmware-campaigns/:id" element={<div data-testid="created" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function fill(values: Record<string, string>): void {
  for (const [label, value] of Object.entries(values)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
}

function submit(): void {
  fireEvent.submit(screen.getByLabelText('common.name').closest('form') as HTMLFormElement);
}

describe('FirmwareCampaignCreate', () => {
  beforeEach(() => {
    access.allSites = true;
    getMock.mockResolvedValue({ sites: [], vendors: [], models: [], stations: [] });
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('shows the errors at their fields after the submit and sends nothing', () => {
    renderForm();
    expect(screen.queryByText('validation.required')).toBeNull();
    submit();
    expect(screen.getAllByText('validation.required')).toHaveLength(2);
    fill({
      'common.name': 'n'.repeat(201),
      'firmwareCampaigns.version': 'v'.repeat(101),
      [URL_LABEL]: 'file:///fw.bin',
    });
    expect(screen.getAllByText('validation.maxLength')).toHaveLength(2);
    expect(screen.getByText('validation.firmwareUrl')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('asks a person without access to every site for a site or a station', () => {
    access.allSites = false;
    renderForm();
    fill({ 'common.name': 'Fall', [URL_LABEL]: 'https://example.com/fw.bin' });
    submit();
    expect(screen.getByText('validation.selectRequired')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('shows what the server refuses at its field until the value changes', async () => {
    postMock.mockRejectedValue(
      new ApiError(400, {
        error: 'This address is refused',
        code: 'VALIDATION_ERROR',
        field: 'firmwareUrl',
      }),
    );
    renderForm();
    fill({ 'common.name': 'Fall', [URL_LABEL]: 'https://example.com/fw.bin' });
    submit();
    await waitFor(() => {
      expect(screen.getByLabelText(URL_LABEL).getAttribute('aria-invalid')).toBe('true');
    });
    fill({ [URL_LABEL]: 'https://example.com/fw2.bin' });
    expect(screen.getByLabelText(URL_LABEL).getAttribute('aria-invalid')).not.toBe('true');
  });

  it('asks for a site when the access to every site ended while the form was open', async () => {
    postMock.mockRejectedValue(
      new ApiError(404, { error: 'Campaign not found', code: 'CAMPAIGN_NOT_FOUND' }),
    );
    renderForm();
    fill({ 'common.name': 'Fall', [URL_LABEL]: 'https://example.com/fw.bin' });
    submit();
    expect(await screen.findByText('configTemplates.siteNeeded')).toBeTruthy();
    expect(screen.getByLabelText('configTemplates.site').getAttribute('aria-invalid')).toBe('true');
    expect(document.querySelector('[data-slot=save-error]')).toBeNull();
  });

  it('creates the campaign and opens it', async () => {
    postMock.mockResolvedValue({ id: 'fwc_1' });
    renderForm();
    fill({ 'common.name': 'Fall', [URL_LABEL]: 'https://example.com/fw.bin' });
    submit();
    expect(await screen.findByTestId('created')).toBeTruthy();
    expect(postMock).toHaveBeenCalledWith('/v1/firmware-campaigns', {
      name: 'Fall',
      firmwareUrl: 'https://example.com/fw.bin',
    });
  });
});
