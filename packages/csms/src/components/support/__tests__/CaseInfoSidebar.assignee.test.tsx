// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The assignee is picked from a user search, so every operator user can be
// assigned, not only a first page of them.

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
});
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock, patchMock } = vi.hoisted(() => ({ getMock: vi.fn(), patchMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: getMock, patch: patchMock, delete: vi.fn() } };
});

import { CaseInfoSidebar } from '../CaseInfoSidebar';
import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';

// Every list permission, so the shared pickers render (they check the source list).
useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

const CASE = {
  id: 'cas_1',
  status: 'open',
  priority: 'medium',
  category: 'general_inquiry',
  assignedTo: 'usr_far',
  assignedToName: 'Far Agent',
  messages: [],
  attachments: [],
};

function renderSidebar(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CaseInfoSidebar caseDetail={CASE} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  getMock.mockReset();
  patchMock.mockReset();
});

describe('CaseInfoSidebar assignee', () => {
  it('shows the assignee by the name the case carries, without reading the user', () => {
    getMock.mockResolvedValue({ data: [], total: 0 });
    renderSidebar();
    expect(screen.getByLabelText<HTMLInputElement>('supportCases.assignedTo').value).toBe(
      'Far Agent',
    );
    expect(getMock).not.toHaveBeenCalledWith('/v1/users/usr_far');
  });

  it('searches the users and saves the one picked', async () => {
    getMock.mockResolvedValue({
      data: [{ id: 'usr_2', email: 'b@x.y', firstName: 'Bea', lastName: 'Ray' }],
      total: 1,
    });
    patchMock.mockResolvedValue({});
    renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: 'common.clear' }));
    const search = screen.getByLabelText('supportCases.assignedTo');
    fireEvent.change(search, { target: { value: 'Bea' } });
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/users?page=1&limit=10&search=Bea');
    });
    fireEvent.click(await screen.findByRole('option', { name: /^Bea Ray/ }));
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/support-cases/cas_1',
        expect.objectContaining({ assignedTo: 'usr_2' }),
      );
    });
  });
});
