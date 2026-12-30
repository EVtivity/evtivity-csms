// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { patchMock, postMock, toastMock, access } = vi.hoisted(() => ({
  patchMock: vi.fn(),
  postMock: vi.fn(),
  toastMock: vi.fn(),
  access: { allSites: true },
}));

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasAllSiteAccess: () => access.allSites, useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: {
    // The filter options and the count of the online stations.
    get: (url: string) =>
      Promise.resolve({
        sites: [],
        vendors: [],
        models: [],
        // The list is limited: only the request for a station is sure to hold it.
        stations: url.includes('stationId=sta_900') ? [{ id: 'sta_900', stationId: 'CS-900' }] : [],
        total: 1,
      }),
    patch: patchMock,
    post: postMock,
    delete: vi.fn(),
  },
}));

import { ConfigTemplateDetailsTab, type TemplateDetail } from '../DetailsTab';

beforeEach(() => {
  vi.clearAllMocks();
  access.allSites = true;
  patchMock.mockResolvedValue({});
});
afterEach(cleanup);

function renderTab(template: Partial<TemplateDetail> = {}): void {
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
            ...template,
          }}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

function saveEdit(): void {
  fireEvent.submit(screen.getByLabelText('common.description').closest('form') as HTMLFormElement);
}

it('clears a description the operator emptied', async () => {
  renderTab();
  fireEvent.click(screen.getByText('common.edit'));
  fireEvent.change(screen.getByLabelText('common.description'), { target: { value: '' } });
  saveEdit();
  await waitFor(() => {
    expect(patchMock).toHaveBeenCalledWith('/v1/config-templates/cft_1', { description: null });
  });
});

it('refuses a name that does not fit and an unfinished variable row', () => {
  renderTab();
  fireEvent.click(screen.getByText('common.edit'));
  fireEvent.change(screen.getByLabelText('common.name'), { target: { value: 'x'.repeat(201) } });
  fireEvent.click(screen.getByText('configTemplates.addVariable'));
  saveEdit();
  expect(screen.getByText('validation.maxLength')).toBeTruthy();
  expect(screen.getByText('configTemplates.unfinishedVariable')).toBeTruthy();
  expect(patchMock).not.toHaveBeenCalled();
});

it('asks a person of one site for a site or a station, like the create form', () => {
  access.allSites = false;
  renderTab({ targetFilter: { siteId: 'sit_1' } });
  fireEvent.click(screen.getByText('common.edit'));
  fireEvent.change(screen.getByLabelText('configTemplates.site'), { target: { value: '' } });
  saveEdit();
  expect(screen.getByText('validation.selectRequired')).toBeTruthy();
  expect(patchMock).not.toHaveBeenCalled();
});

it('says that nothing was sent when no station is online any more', async () => {
  postMock.mockResolvedValue({ success: true, pushId: '' });
  renderTab();
  const push = screen.getByRole<HTMLButtonElement>('button', {
    name: 'configTemplates.pushConfig',
  });
  await waitFor(() => {
    expect(push.disabled).toBe(false);
  });
  fireEvent.click(push);
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'configTemplates.pushConfig' }),
  );
  await waitFor(() => {
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'smartCharging.nothingSent' }),
    );
  });
});

it('names the station of the target, and says when a part of it was deleted', async () => {
  renderTab({ targetFilter: { stationId: 'sta_900', siteId: 'sit_gone' } });
  expect(await screen.findByText('CS-900')).toBeTruthy();
  expect(screen.getByText('common.deletedRecord')).toBeTruthy();
  expect(screen.queryByText(/sta_|sit_/)).toBeNull();
  // The edit form offers it too.
  fireEvent.click(screen.getByText('common.edit'));
  expect(await screen.findByRole('option', { name: 'CS-900' })).toBeTruthy();
});

it('names a too long value in its row and sends nothing', async () => {
  renderTab({
    variables: [{ component: 'OCPPCommCtrlr', variable: 'X', value: 'v'.repeat(2501) }],
  });
  fireEvent.click(screen.getByText('common.edit'));
  saveEdit();
  expect(screen.getByText('common.value: validation.maxLength')).toBeTruthy();
  // A request starts a moment after the press.
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(patchMock).not.toHaveBeenCalled();
});
