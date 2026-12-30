// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Sustainability and NEVI Compliance tabs show only when the server lists their report
// type for the caller, so a Finance Manager (finance types only) sees neither. Sustainability
// also needs sessions:read, as its API does.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const h = vi.hoisted(() => ({
  types: [] as Array<{ type: string }>,
  permissions: [] as string[],
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/auth', () => ({
  useHasPermission: (permission: string) => h.permissions.includes(permission),
}));
vi.mock('@/hooks/use-report-types', () => ({
  useReportTypes: () => ({ all: h.types, offered: h.types, schedulable: h.types, isError: false }),
}));
vi.mock('@/components/reports/GenerateTab', () => ({
  GenerateTab: () => <div data-testid="generate-tab" />,
}));
vi.mock('@/components/reports/GeneratedReportsTab', () => ({
  GeneratedReportsTab: () => <div data-testid="generated-tab" />,
}));
vi.mock('@/components/reports/SchedulesTab', () => ({ SchedulesTab: () => null }));
vi.mock('@/components/reports/NeviComplianceTab', () => ({
  NeviComplianceTab: () => <div data-testid="nevi-tab" />,
}));
vi.mock('@/components/reports/SustainabilityTab', () => ({
  SustainabilityTab: () => <div data-testid="sustainability-tab" />,
}));
vi.mock('@/components/EntityHistoryTab', () => ({ EntityHistoryTab: () => null }));

import { Reports } from '../Reports';

afterEach(() => {
  cleanup();
});

function tabNames(): string[] {
  return screen.getAllByRole('tab').map((tab) => tab.textContent);
}

describe('Reports page tabs', () => {
  it('shows a Finance Manager no station report tab', () => {
    h.permissions = ['reports:write'];
    h.types = [{ type: 'invoices' }, { type: 'receivedPayments' }, { type: 'invoicePdfs' }];
    render(
      <MemoryRouter initialEntries={['/reports?tab=nevi']}>
        <Reports />
      </MemoryRouter>,
    );
    expect(tabNames()).toEqual([
      'reports.generateTab',
      'reports.schedulesTab',
      'reports.generatedReportsTab',
    ]);
    expect(screen.queryByTestId('nevi-tab')).toBeNull();
    expect(screen.getByText('reports.subtitle')).toBeDefined();
    expect(screen.queryByTestId('sustainability-tab')).toBeNull();
  });

  it.each(['/reports', '/reports?tab=generate'])(
    'opens the reports instead of a form that cannot be sent without reports:write (%s)',
    (address) => {
      h.permissions = [];
      h.types = [];
      render(
        <MemoryRouter initialEntries={[address]}>
          <Reports />
        </MemoryRouter>,
      );
      expect(tabNames()).toEqual(['reports.schedulesTab', 'reports.generatedReportsTab']);
      expect(screen.queryByTestId('generate-tab')).toBeNull();
      expect(screen.getByText('reports.subtitleReadOnly')).toBeDefined();
      expect(screen.getByTestId('generated-tab')).toBeDefined();
    },
  );

  it('hides the Sustainability tab without sessions:read: its figures are session counts', () => {
    h.permissions = [];
    h.types = [{ type: 'sustainability' }, { type: 'nevi' }];
    render(
      <MemoryRouter initialEntries={['/reports?tab=sustainability']}>
        <Reports />
      </MemoryRouter>,
    );
    expect(tabNames()).not.toContain('nav.sustainability');
    expect(screen.queryByTestId('sustainability-tab')).toBeNull();
  });

  it('shows the Sustainability and NEVI tabs to a caller who may run those reports', () => {
    h.permissions = ['sessions:read', 'reports:write'];
    h.types = [{ type: 'sustainability' }, { type: 'nevi' }, { type: 'invoices' }];
    render(
      <MemoryRouter initialEntries={['/reports?tab=nevi']}>
        <Reports />
      </MemoryRouter>,
    );
    expect(tabNames()).toEqual([
      'reports.generateTab',
      'reports.schedulesTab',
      'nav.sustainability',
      'nevi.title',
      'reports.generatedReportsTab',
    ]);
    expect(screen.getByTestId('nevi-tab')).toBeTruthy();
  });
});
