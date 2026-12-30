// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const h = vi.hoisted(() => ({ permissions: [] as string[] }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/auth', () => ({
  useHasPermission: (permission: string) => h.permissions.includes(permission),
  useAuth: (select: (state: unknown) => unknown) =>
    select({ user: { id: 'usr_me' }, permissions: h.permissions }),
}));
vi.mock('@/lib/api', () => ({
  api: {
    get: (url: string) => {
      if (url === '/v1/roles') return Promise.resolve([]);
      if (url === '/v1/security/public') return Promise.resolve({ ssoEnabled: false });
      return Promise.resolve(
        url.startsWith('/v1/users/')
          ? { id: 'usr_1', email: 'ana@example.com', isActive: true, permissions: ['sites:read'] }
          : { id: 'ivt_1', name: 'Standard', assignedFleets: 0, assignedDrivers: 0 },
      );
    },
  },
}));
vi.mock('@/lib/timezone', () => ({
  formatDateTime: (value: string) => value,
  useUserTimezone: () => 'UTC',
}));
vi.mock('@/components/invoice-template/TemplateEditor', () => ({ TemplateEditor: () => null }));
vi.mock('@/components/invoice-template/TemplateBadges', () => ({ TemplateBadges: () => null }));
vi.mock('@/components/user/UserDetailsTab', () => ({ UserDetailsTab: () => null }));
vi.mock('@/components/user/UserPermissionsTab', () => ({ UserPermissionsTab: () => null }));
vi.mock('@/components/user/UserSecurityTab', () => ({ UserSecurityTab: () => null }));
vi.mock('@/components/user/UserAccessCards', () => ({ UserAccessCards: () => null }));
vi.mock('@/components/user/AccountProofDialog', () => ({ AccountProofDialog: () => null }));
vi.mock('@/components/AccountAvatar', () => ({ AccountAvatar: () => null }));
vi.mock('@/components/EntityHistoryTab', () => ({
  EntityHistoryTab: ({ entityType }: { entityType: string }) => (
    <div data-testid="entity-history">{entityType}</div>
  ),
}));
vi.mock('@/components/entity-nav-buttons', () => ({ EntityNavButtons: () => null }));
vi.mock('@/components/copyable-id', () => ({ CopyableId: () => null }));
vi.mock('@/components/back-button', () => ({ BackButton: () => null }));

import { InvoiceTemplateDetail } from '../InvoiceTemplateDetail';
import { UserDetail } from '../UserDetail';

// jsdom has no ResizeObserver; the Tabs list observes its width for scroll buttons.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

function renderAt(path: string): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/settings/invoice-templates/:id" element={<InvoiceTemplateDetail />} />
          <Route path="/users/:id" element={<UserDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe('History of a detail page', () => {
  it.each([
    {
      path: '/settings/invoice-templates/ivt_1',
      right: 'settings.invoiceTemplates:read',
      first: 'invoiceTemplates.tabs.editor',
      history: 'invoiceTemplates.tabs.history',
      entity: 'invoice_template',
    },
    {
      path: '/users/usr_1',
      right: 'users:read',
      first: 'common.details',
      history: 'audit.history',
      entity: 'user',
    },
  ])('opens on $path only with audit:read', async ({ path, right, first, history, entity }) => {
    h.permissions = [right, 'audit:read'];
    renderAt(`${path}?tab=history`);
    expect(await screen.findByRole('tab', { name: history })).toBeTruthy();
    expect(screen.getByTestId('entity-history').textContent).toBe(entity);
    cleanup();

    h.permissions = [right];
    renderAt(`${path}?tab=history`);
    expect(await screen.findByRole('tab', { name: first })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: history })).toBeNull();
    expect(screen.queryByTestId('entity-history')).toBeNull();
  });
});
