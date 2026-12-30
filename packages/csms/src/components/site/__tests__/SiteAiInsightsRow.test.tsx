// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock, perms, toastMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn() },
  perms: new Set<string>(),
  toastMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, o?: Record<string, unknown>) =>
      o == null ? key : `${key}(${Object.values(o).map(String).join(',')})`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/auth', () => ({ useHasPermission: (p: string) => perms.has(p) }));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (v: string) => v,
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { SiteAiInsightsRow } from '../SiteAiInsightsRow';
import type { SiteAiInsightsState } from '../SiteAiInsightsRow';

function renderRow(site: SiteAiInsightsState): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <dl>
          <SiteAiInsightsRow siteId="sit_1" site={site} timezone="UTC" />
        </dl>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.clear();
  apiMock.post.mockReset();
  toastMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('SiteAiInsightsRow', () => {
  it('says Off and why and offers no Suppress for a site outside the scope', () => {
    perms.add('sites:write');
    perms.add('settings.system:read');
    renderRow({
      aiInsightsSuppressed: false,
      aiInsightsSuppressedAt: null,
      aiInsightsScope: { enabled: false, reason: 'site_not_selected' },
    });
    expect(screen.getByTestId('site-ai-insights-badge').textContent).toBe(
      'aiInsights.scopeStatus.off',
    );
    expect(screen.getByTestId('site-ai-insights-scope').textContent).toContain(
      'aiInsights.scopeStatus.reason.site_not_selected',
    );
    expect(
      screen
        .getByRole('link', { name: 'aiInsights.scopeStatus.settingsLink' })
        .getAttribute('href'),
    ).toBe('/settings?tab=ai&sub=insights');
    expect(screen.queryByRole('button', { name: 'sites.aiInsights.suppress' })).toBeNull();
  });

  it('says system-initiated AI is off as the reason', () => {
    perms.add('sites:write');
    renderRow({
      aiInsightsSuppressed: false,
      aiInsightsSuppressedAt: null,
      aiInsightsScope: { enabled: false, reason: 'feature_off' },
    });
    expect(screen.getByTestId('site-ai-insights-scope').textContent).toBe(
      'aiInsights.scopeStatus.reason.feature_off',
    );
    expect(screen.queryByRole('button', { name: 'sites.aiInsights.suppress' })).toBeNull();
  });

  it('shows In Scope and no buttons without sites:write', () => {
    renderRow({ aiInsightsSuppressed: false, aiInsightsSuppressedAt: null });
    expect(screen.getByTestId('site-ai-insights-badge').textContent).toBe(
      'sites.aiInsights.inScope',
    );
    expect(screen.queryByRole('button', { name: 'sites.aiInsights.suppress' })).toBeNull();
  });

  it('suppresses the site through the shared dialog with a required reason', async () => {
    perms.add('sites:write');
    apiMock.post.mockResolvedValue({});
    renderRow({ aiInsightsSuppressed: false, aiInsightsSuppressedAt: null });
    fireEvent.click(screen.getByRole('button', { name: 'sites.aiInsights.suppress' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('sites.aiInsights.suppressTitle')).toBeDefined();
    const confirm = within(dialog).getByRole('button', { name: 'sites.aiInsights.suppress' });
    fireEvent.click(confirm);
    expect(within(dialog).getByText('stations.aiInsights.reasonRequired')).toBeDefined();
    expect(apiMock.post).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText('stations.aiInsights.reason'), {
      target: { value: 'Rebuild' },
    });
    // The end is the shared date and time picker: the date field, then the hour and minute.
    fireEvent.change(within(dialog).getByLabelText('stations.aiInsights.endDate'), {
      target: { value: '2030-01-02' },
    });
    fireEvent.change(within(dialog).getByLabelText(/common\.hour$/), { target: { value: '03' } });
    fireEvent.change(within(dialog).getByLabelText(/common\.minute$/), {
      target: { value: '04' },
    });
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/sites/sit_1/ai-insights/suppress', {
        reason: 'Rebuild',
        until: '2030-01-02T03:04:00.000Z',
      });
    });
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        variant: 'success',
        title: 'sites.aiInsights.suppressedToast',
      });
    });
  });

  it('refuses an end date in the past at its field and sends nothing', async () => {
    perms.add('sites:write');
    apiMock.post.mockClear();
    renderRow({ aiInsightsSuppressed: false, aiInsightsSuppressedAt: null });
    fireEvent.click(screen.getByRole('button', { name: 'sites.aiInsights.suppress' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('stations.aiInsights.reason'), {
      target: { value: 'Rebuild' },
    });
    fireEvent.change(within(dialog).getByLabelText('stations.aiInsights.endDate'), {
      target: { value: '2020-01-02' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'sites.aiInsights.suppress' }));
    expect(within(dialog).getByText('validation.timeInFuture')).toBeDefined();
    expect(apiMock.post).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText('stations.aiInsights.endDate'), {
      target: { value: '2030-01-02' },
    });
    expect(within(dialog).queryByText('validation.timeInFuture')).toBeNull();
  });

  it('shows who suppressed, until when and why, and resumes', async () => {
    perms.add('sites:write');
    apiMock.post.mockResolvedValue({});
    renderRow({
      aiInsightsSuppressed: true,
      aiInsightsSuppressedSources: ['site'],
      aiInsightsSuppressedAt: '2026-10-15T10:00:00Z',
      aiInsightsSuppressedUntil: '2026-10-20T10:00:00Z',
      aiInsightsSuppressedByName: 'Ada Lovelace',
      aiInsightsSuppressedReason: 'Rebuild',
    });
    expect(screen.getByTestId('site-ai-insights-detail').textContent).toBe(
      'sites.aiInsights.until(2026-10-20T10:00:00Z) · sites.aiInsights.by(Ada Lovelace,Rebuild)',
    );
    fireEvent.click(screen.getByRole('button', { name: 'sites.aiInsights.resume' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'sites.aiInsights.resume' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/sites/sit_1/ai-insights/resume', {});
    });
  });

  it('shows "-" for a person whose account is gone, and no end as until resumed', () => {
    renderRow({
      aiInsightsSuppressed: true,
      aiInsightsSuppressedSources: ['site'],
      aiInsightsSuppressedAt: '2026-10-15T10:00:00Z',
      aiInsightsSuppressedUntil: null,
      aiInsightsSuppressedByName: null,
      aiInsightsSuppressedReason: 'Rebuild',
    });
    expect(screen.getByTestId('site-ai-insights-detail').textContent).toBe(
      'sites.aiInsights.untilResumed · sites.aiInsights.by(common.na,Rebuild)',
    );
  });

  it('shows a whole-site maintenance suppression with Suppress still offered', () => {
    perms.add('sites:write');
    renderRow({
      aiInsightsSuppressed: true,
      aiInsightsSuppressedSources: ['maintenance'],
      aiInsightsSuppressedAt: null,
    });
    expect(screen.getByText('sites.aiInsights.maintenance')).toBeDefined();
    expect(screen.getByText('sites.aiInsights.suppressOutlasts')).toBeDefined();
    expect(screen.getByRole('button', { name: 'sites.aiInsights.suppress' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'sites.aiInsights.resume' })).toBeNull();
  });
});
