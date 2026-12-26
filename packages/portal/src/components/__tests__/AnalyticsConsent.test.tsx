// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useNavigate } from 'react-router';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const { branding } = vi.hoisted(() => ({ branding: { gtagPortal: '' } }));
vi.mock('@/lib/api', () => ({ api: { get: () => Promise.resolve(branding) } }));

import { AnalyticsChoiceLink, AnalyticsConsent } from '../AnalyticsConsent';
import { useGtag } from '@/hooks/use-gtag';
import { setAnalyticsChoice } from '@/lib/analytics-consent';
import { stopAnalytics } from '@evtivity/lib/google-analytics';

const ID = 'G-TEST1234';
/** The sandboxed frame Google's script runs in. */
const googleFrame = (): HTMLIFrameElement | null =>
  document.querySelector('iframe[title="Google Analytics"]');

/** What the page hands to the frame, from the moment the frame says that it listens. */
function framePages(): () => unknown[] {
  const view = googleFrame()?.contentWindow as Window;
  const post = vi.spyOn(view, 'postMessage').mockImplementation(() => undefined);
  fromFrame({ type: 'analytics-ready' });
  return () => post.mock.calls.map(([message]) => message as unknown);
}

function fromFrame(data: unknown): void {
  window.dispatchEvent(
    new MessageEvent('message', { data, source: googleFrame()?.contentWindow ?? null }),
  );
}

function Loader(): null {
  useGtag();
  return null;
}

let goTo: (path: string) => void;
function Navigator(): null {
  const navigate = useNavigate();
  goTo = (path) => void navigate(path);
  return null;
}

async function renderPortal(path = '/start/CS-0001?token=SECRET'): Promise<void> {
  const client = new QueryClient();
  client.setQueryData(['branding'], { ...branding });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Navigator />
        <Loader />
        <AnalyticsConsent />
        <AnalyticsChoiceLink />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await Promise.resolve();
}

beforeEach(() => {
  branding.gtagPortal = ID;
  setAnalyticsChoice(null);
});
afterEach(() => {
  cleanup();
  stopAnalytics();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('the Google Analytics question', () => {
  it('asks nothing and loads nothing without an ID', async () => {
    branding.gtagPortal = '';
    await renderPortal();
    expect(screen.queryByTestId('analytics-consent')).toBeNull();
    expect(googleFrame()).toBeNull();
  });

  it('loads nothing from Google before an answer or after Decline', async () => {
    await renderPortal();
    expect(screen.getByTestId('analytics-consent')).toBeTruthy();
    expect(googleFrame()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'analytics.decline' }));
    expect(screen.queryByTestId('analytics-consent')).toBeNull();
    expect(googleFrame()).toBeNull();
    expect(localStorage.getItem('portal_analytics_choice')).toBe('declined');
  });

  it('gives both answers the same weight', async () => {
    await renderPortal();
    const accept = screen.getByRole('button', { name: 'analytics.accept' });
    const decline = screen.getByRole('button', { name: 'analytics.decline' });
    expect(accept.className).toBe(decline.className);
  });

  it('loads Google after Accept, and forgets the visitor when they change to Decline', async () => {
    await renderPortal();
    fireEvent.click(screen.getByRole('button', { name: 'analytics.accept' }));
    const frame = googleFrame();
    // Without allow-same-origin: the frame has an origin of its own.
    expect(frame?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame?.referrerPolicy).toBe('no-referrer');
    expect(frame?.getAttribute('src')).toBe('/analytics-frame.html');
    expect(document.querySelector('script[src*="googletagmanager"]')).toBeNull();
    fromFrame({ type: 'analytics-visitor', cookies: '_ga=GA1.1.1.2; _ga_ABC=GS2.1.s1$o1' });
    expect(localStorage.getItem('evtivity_analytics_visitor')).toBe(
      '_ga=GA1.1.1.2; _ga_ABC=GS2.1.s1$o1',
    );
    // Cookies an earlier version let Google set.
    document.cookie = '_ga=GA1.1.1; path=/';
    document.cookie = '_gcl_au=1.1.1; path=/';
    fireEvent.click(screen.getByRole('button', { name: 'analytics.change' }));
    expect(googleFrame()).toBeNull();
    expect(document.cookie).not.toMatch(/_ga|_gcl/);
    expect(localStorage.getItem('evtivity_analytics_visitor')).toBeNull();
  });

  it('keeps nothing but the numbers of Google Analytics, and only from its own frame', async () => {
    setAnalyticsChoice('accepted');
    await renderPortal();
    fromFrame({ type: 'analytics-visitor', cookies: '_ga=<script>' });
    fromFrame({ type: 'analytics-visitor', cookies: 'session=1' });
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'analytics-visitor', cookies: '_ga=GA1.1.1.2' },
        source: window,
      }),
    );
    expect(localStorage.getItem('evtivity_analytics_visitor')).toBeNull();
  });

  it('hands Google route patterns only', async () => {
    setAnalyticsChoice('accepted');
    await renderPortal();
    const pages = framePages();
    act(() => {
      goTo('/sessions/ses_123');
    });
    const view = (route: string, from: string): Record<string, unknown> => ({
      type: 'analytics-page',
      id: ID,
      cookies: '',
      page: {
        page_location: `${window.location.origin}${route}`,
        page_referrer: from === '' ? '' : `${window.location.origin}${from}`,
        page_title: route,
      },
    });
    expect(pages()).toEqual([
      view('/start/:stationId', ''),
      view('/sessions/:id', '/start/:stationId'),
    ]);
  });

  it.each(['AW-1234567890', 'GTM-ABC1234', 'UA-12345678-1'])(
    'uses no ID of another Google product (%s)',
    async (id) => {
      branding.gtagPortal = id;
      setAnalyticsChoice('accepted');
      await renderPortal();
      expect(googleFrame()).toBeNull();
      cleanup();
      setAnalyticsChoice(null);
      await renderPortal();
      expect(screen.queryByTestId('analytics-consent')).toBeNull();
    },
  );

  it('follows an answer given in another tab', async () => {
    setAnalyticsChoice('accepted');
    await renderPortal();
    expect(googleFrame()).not.toBeNull();
    localStorage.setItem('portal_analytics_choice', 'declined');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'portal_analytics_choice' }));
    });
    expect(googleFrame()).toBeNull();
  });

  it('runs no Google script on a page opened by a secret link', async () => {
    setAnalyticsChoice('accepted');
    await renderPortal('/reset-password?token=SECRET');
    expect(googleFrame()).toBeNull();
    act(() => {
      goTo('/login');
    });
    expect(googleFrame()).not.toBeNull();
    act(() => {
      goTo('/guest-session/SECRET');
    });
    expect(googleFrame()).toBeNull();
  });

  it('asks again on the next visit when the browser keeps nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    await renderPortal();
    fireEvent.click(screen.getByRole('button', { name: 'analytics.decline' }));
    expect(screen.queryByTestId('analytics-consent')).toBeNull();
    write.mockRestore();
    warn.mockRestore();
  });
});
