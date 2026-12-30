// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A user of some sites opens a case only with a station or a session: a case
// without both belongs to no site, and the user could not open it again.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, postMock, viewer } = vi.hoisted(() => ({
  getMock: vi.fn<(url: string) => Promise<unknown>>(),
  postMock: vi.fn(),
  viewer: { allSites: true, permissions: new Set<string>() },
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (p: string) => viewer.permissions.has(p),
    useHasAllSiteAccess: () => viewer.allSites,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, post: postMock },
}));
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (value: string) => value,
}));

import { ApiError } from '@/lib/api';
import { SupportCaseCreate } from '../SupportCaseCreate';

const SITE_NEEDED = 'errors.SUPPORT_CASE_SITE_REQUIRED';
const STATION = { id: 'sta_1', stationId: 'CS-1', isOnline: true };
const SESSION = { id: 'ses_1', transactionId: 'TX-1', stationName: 'CS-1', startedAt: null };

function renderPage(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <SupportCaseCreate />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function fill(subject = ' Overcharged '): void {
  fireEvent.change(screen.getByLabelText('supportCases.subject'), { target: { value: subject } });
  fireEvent.change(screen.getByLabelText('supportCases.description'), {
    target: { value: 'Twice ' },
  });
}

function submit(): void {
  fireEvent.click(screen.getByRole('button', { name: 'common.create' }));
}

async function pickSession(): Promise<void> {
  fireEvent.change(screen.getByLabelText('supportCases.linkedSessions'), {
    target: { value: 'TX' },
  });
  fireEvent.click(await screen.findByRole('option', { name: /#TX-1/ }));
}

async function pickStation(): Promise<void> {
  const field = screen.getByLabelText('supportCases.station');
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: 'CS' } });
  fireEvent.click(await screen.findByRole('option', { name: /CS-1/ }));
}

beforeEach(() => {
  viewer.allSites = true;
  viewer.permissions = new Set([
    'support:write',
    'drivers:read',
    'users:read',
    'sessions:read',
    'stations:read',
  ]);
  getMock.mockImplementation((url) =>
    Promise.resolve({ data: [url.startsWith('/v1/stations') ? STATION : SESSION], total: 1 }),
  );
  postMock.mockResolvedValue({ id: 'case_1' });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('SupportCaseCreate', () => {
  it('asks a user of some sites for a station or a session, and sends the session', async () => {
    viewer.allSites = false;
    renderPage();
    expect(screen.getByText('supportCases.siteNeeded')).toBeTruthy();
    fill();
    submit();
    expect(await screen.findByText(SITE_NEEDED)).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
    await pickSession();
    expect(screen.queryByText(SITE_NEEDED)).toBeNull();
    submit();
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/support-cases', {
        subject: 'Overcharged',
        description: 'Twice',
        category: 'general_inquiry',
        priority: 'medium',
        sessionIds: ['ses_1'],
      });
    });
  });

  it('takes the station alone, from a user who may not read sessions', async () => {
    viewer.allSites = false;
    viewer.permissions.delete('sessions:read');
    renderPage();
    expect(screen.queryByLabelText('supportCases.linkedSessions')).toBeNull();
    fill();
    submit();
    expect(await screen.findByText(SITE_NEEDED)).toBeTruthy();
    await pickStation();
    submit();
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/support-cases', {
        subject: 'Overcharged',
        description: 'Twice',
        category: 'general_inquiry',
        priority: 'medium',
        stationId: 'sta_1',
      });
    });
  });

  it('asks a user of every site for none', async () => {
    renderPage();
    expect(screen.queryByText('supportCases.siteNeeded')).toBeNull();
    fill();
    submit();
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(1);
    });
  });

  it('shows the refusal of the server at the station', async () => {
    postMock.mockRejectedValue(
      new ApiError(400, {
        code: 'SUPPORT_CASE_SITE_REQUIRED',
        error: 'Choose a station',
        field: 'stationId',
      }),
    );
    renderPage();
    fill();
    submit();
    expect((await screen.findByRole('alert')).textContent).toContain('Choose a station');
    const station = screen.getByLabelText('supportCases.station');
    const described = (station.getAttribute('aria-describedby') ?? '').split(' ');
    expect(described.map((id) => document.getElementById(id)?.textContent)).toContain(
      'Choose a station',
    );
    expect(station.getAttribute('aria-invalid')).toBe('true');
  });

  it('shows a failed session search with its reason and Retry', async () => {
    // Only the sessions fail: the other pickers of the form say so themselves.
    getMock.mockImplementation((url: string) =>
      url.startsWith('/v1/sessions')
        ? Promise.reject(new ApiError(500, { code: 'X', error: 'Search is down' }))
        : Promise.resolve({ data: [], total: 0 }),
    );
    renderPage();
    fireEvent.change(screen.getByLabelText('supportCases.linkedSessions'), {
      target: { value: 'TX' },
    });
    expect(await screen.findByText('Search is down')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'common.retry' })).toBeTruthy();
  });

  it('offers Assigned To only to a viewer that reads users', () => {
    renderPage();
    expect(screen.getByLabelText('supportCases.assignedTo')).toBeTruthy();
    cleanup();
    viewer.permissions.delete('users:read');
    renderPage();
    expect(screen.queryByLabelText('supportCases.assignedTo')).toBeNull();
  });
});
