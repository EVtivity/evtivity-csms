// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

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

import { EntityLink, plainTextClassName } from '../entity-link';
import { useAuth } from '@/lib/auth';

function renderLink(node: React.ReactNode): void {
  render(<MemoryRouter>{node}</MemoryRouter>);
}

afterEach(() => {
  cleanup();
  useAuth.setState({
    permissions: [],
    hasAllSiteAccess: false,
    accessScope: 'sites',
    fleetIds: [],
  });
});

describe('EntityLink', () => {
  it('renders a link when the viewer holds the page permission', () => {
    useAuth.setState({ permissions: ['stations:read'], hasAllSiteAccess: true });
    renderLink(
      <EntityLink to="/stations/sta_1" className="text-link hover:underline" data-testid="st">
        CP-001
      </EntityLink>,
    );
    const link = screen.getByRole('link', { name: 'CP-001' });
    expect(link.getAttribute('href')).toBe('/stations/sta_1');
    expect(screen.getByTestId('st')).toBe(link);
  });

  it('renders the same text plain, without link classes, when the permission is missing', () => {
    useAuth.setState({ permissions: ['sessions:read'], hasAllSiteAccess: true });
    renderLink(
      <EntityLink
        to="/stations/sta_1"
        className="font-medium text-link hover:underline truncate"
        data-testid="st"
      >
        CP-001
      </EntityLink>,
    );
    expect(screen.queryByRole('link')).toBeNull();
    const plain = screen.getByTestId('st');
    expect(plain.tagName).toBe('SPAN');
    expect(plain.textContent).toBe('CP-001');
    expect(plain.className).toBe('font-medium truncate');
  });

  it('renders the fallback instead, nothing for null', () => {
    useAuth.setState({ permissions: [], hasAllSiteAccess: true });
    renderLink(
      <div data-testid="box">
        <EntityLink to="/stations/sta_1" fallback={null}>
          Open Station
        </EntityLink>
      </div>,
    );
    expect(screen.getByTestId('box').textContent).toBe('');
  });

  it('renders a company-wide page plain for a site-restricted viewer', () => {
    useAuth.setState({ permissions: ['invoices:read'], hasAllSiteAccess: false });
    renderLink(<EntityLink to="/invoices/inv_1">INV-1</EntityLink>);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('INV-1')).toBeTruthy();
  });
});

describe('plainTextClassName', () => {
  it('drops link-only classes and keeps layout and type classes', () => {
    expect(plainTextClassName('text-link hover:underline')).toBeUndefined();
    expect(plainTextClassName('text-xs text-link underline-offset-4 hover:underline')).toBe(
      'text-xs',
    );
    expect(plainTextClassName('font-medium dark:text-link wrap-anywhere')).toBe(
      'font-medium wrap-anywhere',
    );
    expect(plainTextClassName(undefined)).toBeUndefined();
  });
});
