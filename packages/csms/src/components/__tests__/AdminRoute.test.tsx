// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const h = vi.hoisted(() => ({
  permissions: [] as string[],
  hasAllSiteAccess: true,
  accessScope: 'sites',
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: typeof h) => unknown) => select(h),
}));

import { AdminRoute } from '../AdminRoute';

function renderRoute(requiredPermission?: string): void {
  render(
    <MemoryRouter>
      <AdminRoute {...(requiredPermission != null ? { requiredPermission } : {})}>
        <p>page</p>
      </AdminRoute>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  h.hasAllSiteAccess = true;
  h.accessScope = 'sites';
});

describe('AdminRoute', () => {
  it('says No Access instead of jumping to the Dashboard (E12)', () => {
    h.permissions = ['invoices:read'];
    renderRoute();
    expect(screen.getByTestId('access-refused')).toBeTruthy();
    cleanup();
    renderRoute('sims:read');
    expect(screen.getByTestId('access-refused')).toBeTruthy();
    expect(screen.queryByText('page')).toBeNull();
  });

  it('opens the page with the permission', () => {
    h.permissions = ['settings.system:read'];
    renderRoute();
    expect(screen.getByText('page')).toBeTruthy();
  });

  it.each(['legalDocuments:read', 'conformance:read', 'settings.invoiceTemplates:read'])(
    'opens Settings with %s alone',
    (permission) => {
      h.permissions = [permission];
      renderRoute();
      expect(screen.getByText('page')).toBeTruthy();
    },
  );

  it('refuses Settings with audit:read alone, whose history would be empty', () => {
    h.permissions = ['audit:read'];
    renderRoute();
    expect(screen.getByTestId('access-refused')).toBeTruthy();
  });

  it('says that a company-wide tab needs access to all sites', () => {
    h.permissions = ['legalDocuments:read', 'settings.invoiceTemplates:read'];
    h.hasAllSiteAccess = false;
    renderRoute();
    expect(screen.getByTestId('access-refused')).toBeTruthy();
    expect(screen.queryByText('page')).toBeNull();
  });

  it('opens Settings to a fleet user only for its API keys', () => {
    h.accessScope = 'fleets';
    h.permissions = ['settings.system:read', 'conformance:read'];
    renderRoute();
    expect(screen.getByTestId('access-refused')).toBeTruthy();
    cleanup();
    h.permissions = ['settings.apiKeys:read'];
    renderRoute();
    expect(screen.getByText('page')).toBeTruthy();
  });
});
