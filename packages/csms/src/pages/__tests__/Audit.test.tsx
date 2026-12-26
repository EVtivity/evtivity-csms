// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, useLocation } from 'react-router';

const { apiMock } = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return { apiMock: { get: vi.fn() } };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/lib/timezone', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/timezone')>();
  return { ...actual, useUserTimezone: () => 'UTC' };
});
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { Audit } from '@/pages/Audit';

const ROW = {
  id: 7,
  entityType: 'site',
  entityId: 'sit_1',
  entityIdSnapshot: 'sit_1',
  action: 'updated',
  actor: 'operator',
  actorUserId: 'usr_1',
  actorDriverId: null,
  actorApiKeyId: null,
  actorLabel: null,
  actorName: 'Ada Admin',
  entityName: 'Downtown Garage',
  before: { name: 'Old', city: 'Berlin' },
  after: { name: 'New', city: 'Berlin' },
  notes: null,
  viaAi: null,
  createdAt: '2026-10-14T10:00:00.000Z',
};

let lastSearch = '';
function LocationProbe(): null {
  lastSearch = useLocation().search;
  return null;
}

function renderPage(url: string): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  window.history.replaceState(null, '', url);
  render(
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <Audit />
        <LocationProbe />
      </BrowserRouter>
    </QueryClientProvider>,
  );
}

function lastQuery(): URLSearchParams {
  const calls = apiMock.get.mock.calls;
  const url = String(calls[calls.length - 1]?.[0] ?? '');
  return new URLSearchParams(url.split('?')[1] ?? '');
}

beforeEach(() => {
  apiMock.get.mockReset();
  apiMock.get.mockResolvedValue({ data: [ROW], total: 1 });
});

afterEach(() => {
  cleanup();
});

describe('Audit page', () => {
  it('reads every filter from the URL and sends the day bounds', async () => {
    renderPage(
      '/audit?entityType=site&actor=operator&action=updated&from=2026-10-01&to=2026-10-02',
    );
    await screen.findByTestId('audit-row-site-7');
    const q = lastQuery();
    expect(q.get('entityType')).toBe('site');
    expect(q.get('actor')).toBe('operator');
    expect(q.get('action')).toBe('updated');
    expect(q.get('from')).toBe('2026-10-01T00:00:00.000Z');
    expect(q.get('to')).toBe('2026-10-02T23:59:59.999Z');
  });

  it('writes a picked day to the URL', async () => {
    renderPage('/audit');
    await screen.findByTestId('audit-row-site-7');
    fireEvent.change(screen.getAllByLabelText('common.from')[0] as HTMLElement, {
      target: { value: '2026-10-05' },
    });
    await waitFor(() => {
      expect(new URLSearchParams(lastSearch).get('from')).toBe('2026-10-05');
    });
    await waitFor(() => {
      expect(lastQuery().get('from')).toBe('2026-10-05T00:00:00.000Z');
    });
  });

  it('sorts by a column header click and starts again at page 1', async () => {
    renderPage('/audit');
    await screen.findByTestId('audit-row-site-7');
    fireEvent.click(screen.getByTestId('sort-action'));
    await waitFor(() => {
      expect(lastQuery().get('sort')).toBe('action');
    });
    expect(lastQuery().get('order')).toBe('asc');
    expect(lastQuery().get('page')).toBe('1');
    expect(new URLSearchParams(lastSearch).get('sort')).toBe('action');
  });

  it('opens the entry with its changes on a row click', async () => {
    renderPage('/audit');
    const row = await screen.findByTestId('audit-row-site-7');
    fireEvent.click(row.querySelector('[data-testid="row-click-target"]') as HTMLElement);
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.getByTestId('audit-field-name')).toBeTruthy();
    expect(screen.queryByTestId('audit-field-city')).toBeNull();
  });

  it('shows the note in the language of the user and no stored code beside the action', async () => {
    apiMock.get.mockResolvedValue({
      data: [{ ...ROW, action: 'onboarding_status_changed', notes: 'Station approved' }],
      total: 1,
    });
    renderPage('/audit');
    const row = await screen.findByTestId('audit-row-site-7');
    expect(row.textContent).toContain('audit.stationNotes.stationApproved');
    expect(row.textContent).not.toContain('onboarding_status_changedonboarding');
    expect(row.textContent).not.toContain('Station approved');
  });

  it('shows the entity name, never its id, and an actor kind without a name', async () => {
    apiMock.get.mockResolvedValue({
      data: [ROW, { ...ROW, id: 8, entityName: null, actorName: null }],
      total: 2,
    });
    renderPage('/audit');
    const row = await screen.findByTestId('audit-row-site-7');
    expect(row.textContent).toContain('Downtown Garage');
    expect(row.textContent).not.toContain('sit_1');
    const unnamed = await screen.findByTestId('audit-row-site-8');
    expect(unnamed.querySelector('[data-testid="audit-entity-name"]')?.textContent).toBe('--');
    expect(unnamed.textContent).toContain('audit.actorKindUser');
    expect(unnamed.textContent).not.toContain('usr_1');
  });

  it('keeps the copyable id in the entry dialog', async () => {
    renderPage('/audit');
    const row = await screen.findByTestId('audit-row-site-7');
    fireEvent.click(row.querySelector('[data-testid="row-click-target"]') as HTMLElement);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('sit_1');
  });
});
