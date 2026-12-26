// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const h = vi.hoisted(() => ({ permissions: [] as string[] }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: { permissions: string[] }) => unknown) =>
    select({ permissions: h.permissions }),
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

afterEach(cleanup);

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
});
