// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, patchMock, postMock, ApiError } = vi.hoisted(() => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  }
  return { getMock: vi.fn(), patchMock: vi.fn(), postMock: vi.fn(), ApiError };
});

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasAllSiteAccess: () => true, useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

vi.mock('@/lib/api', async () => {
  const { apiFieldErrors } = await import('@evtivity/lib/api-field-errors');
  return {
    api: { get: getMock, patch: patchMock, post: postMock, delete: vi.fn() },
    ApiError,
    getApiErrorFieldDetails: (err: unknown) =>
      err instanceof ApiError ? apiFieldErrors(err.body) : {},
  };
});

vi.mock('@/lib/timezone', () => ({
  formatDateTime: (value: string) => `date:${value}`,
  useUserTimezone: () => 'UTC',
}));

import { FirmwareCampaignDetailsTab, type CampaignDetail } from '../firmware-campaign/DetailsTab';

const MASKED = 'ftp://fw:[redacted]@files.example.com/fw.bin';

const CAMPAIGN: CampaignDetail = {
  id: 'fwc_1',
  name: 'Fall rollout',
  firmwareUrl: MASKED,
  version: null,
  signingCertificate: null,
  signature: null,
  retries: null,
  retryInterval: null,
  installDateTime: null,
  status: 'draft',
  targetFilter: null,
  createdAt: '2026-10-27T00:00:00Z',
  updatedAt: '2026-10-27T00:00:00Z',
};

const LIST_KEY = ['firmware-campaigns', 'list'];

function renderTab(campaign: CampaignDetail = CAMPAIGN): QueryClient {
  getMock.mockResolvedValue({ sites: [], vendors: [], models: [], stations: [] });
  patchMock.mockResolvedValue(CAMPAIGN);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(LIST_KEY, { data: [], total: 0 });
  render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <FirmwareCampaignDetailsTab campaign={campaign} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return queryClient;
}

/** Opens the form, types the values and saves. */
function editAndSave(values: Record<string, string>): void {
  fireEvent.click(screen.getByText('common.edit'));
  for (const [label, value] of Object.entries(values)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.submit(screen.getByLabelText('common.name').closest('form') as HTMLFormElement);
}

describe('FirmwareCampaignDetailsTab', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('does not send the shown (masked) firmware URL back when it was not changed', async () => {
    renderTab();
    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.change(screen.getByLabelText('common.name'), { target: { value: 'Renamed' } });
    fireEvent.submit(screen.getByLabelText('common.name').closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledTimes(1);
    });
    const body = patchMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body['name']).toBe('Renamed');
    expect(body).not.toHaveProperty('firmwareUrl');
  });

  it('reads the campaign again when another person has started it', async () => {
    const queryClient = renderTab();
    postMock.mockRejectedValue(new ApiError(409, { code: 'NOT_DRAFT' }));
    fireEvent.click(screen.getByRole('button', { name: 'firmwareCampaigns.startCampaign' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'firmwareCampaigns.startCampaign',
      }),
    );
    await waitFor(() => {
      expect(queryClient.getQueryState(LIST_KEY)?.isInvalidated).toBe(true);
    });
  });

  it('clears a version the operator emptied', async () => {
    renderTab({ ...CAMPAIGN, version: '2.0' });
    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.change(screen.getByLabelText('firmwareCampaigns.version'), { target: { value: '' } });
    fireEvent.submit(screen.getByLabelText('common.name').closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/firmware-campaigns/fwc_1', { version: null });
    });
  });

  it('shows a text over its limit and a URL no station can download from at the field', () => {
    renderTab();
    editAndSave({
      'common.name': 'n'.repeat(201),
      'firmwareCampaigns.version': 'v'.repeat(101),
      'firmwareCampaigns.firmwareUrl': 'file:///fw.bin',
    });
    expect(screen.getAllByText('validation.maxLength')).toHaveLength(2);
    expect(screen.getByText('validation.firmwareUrl')).toBeTruthy();
    expect(patchMock).not.toHaveBeenCalled();
  });

  it('shows what the server refuses at its field until the value changes', async () => {
    renderTab();
    patchMock.mockRejectedValue(
      new ApiError(400, {
        error: 'Enter the firmware URL password again',
        code: 'VALIDATION_ERROR',
        field: 'firmwareUrl',
      }),
    );
    editAndSave({ 'firmwareCampaigns.firmwareUrl': 'ftp://fw:x@files.example.com/fw2.bin' });
    const input = screen.getByLabelText('firmwareCampaigns.firmwareUrl');
    await waitFor(() => {
      expect(input.getAttribute('aria-invalid')).toBe('true');
    });
    fireEvent.change(input, { target: { value: 'ftp://fw:y@files.example.com/fw2.bin' } });
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
  });

  it('refreshes the campaign list after a save and after a start', async () => {
    let queryClient = renderTab();
    editAndSave({ 'common.name': 'Renamed' });
    await waitFor(() => {
      expect(queryClient.getQueryState(LIST_KEY)?.isInvalidated).toBe(true);
    });
    cleanup();
    postMock.mockResolvedValue({ success: true });
    queryClient = renderTab();
    fireEvent.click(screen.getByText('firmwareCampaigns.startCampaign'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'firmwareCampaigns.startCampaign' }),
    );
    await waitFor(() => {
      expect(queryClient.getQueryState(LIST_KEY)?.isInvalidated).toBe(true);
    });
  });

  it('sends the firmware URL the operator typed', async () => {
    renderTab();
    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.change(screen.getByLabelText('firmwareCampaigns.firmwareUrl'), {
      target: { value: 'ftp://fw:NewSecret@files.example.com/fw2.bin' },
    });
    fireEvent.submit(screen.getByLabelText('common.name').closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledTimes(1);
    });
    const body = patchMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body['firmwareUrl']).toBe('ftp://fw:NewSecret@files.example.com/fw2.bin');
  });
});
