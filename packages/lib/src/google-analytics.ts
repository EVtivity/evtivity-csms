// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Browser-safe: imported by the CSMS and the portal through `@evtivity/lib/google-analytics`.

/** The page view Google gets: route patterns only. */
interface PageView {
  page_location: string;
  page_referrer: string;
  page_title: string;
}

interface AnalyticsFrame {
  id: string;
  element: HTMLIFrameElement;
  /** Page views from before the frame listens; null once it does. */
  waiting: PageView[] | null;
  end: () => void;
}

/** Where this browser keeps Google's visitor and session numbers, which no cookie holds. */
const VISITOR_KEY = 'evtivity_analytics_visitor';
const VISITOR = /^(?:_ga(?:_[A-Z0-9]+)?=[\w.$-]{1,200}(?:; |$)){1,4}$/;

let frame: AnalyticsFrame | null = null;
let previousPage = '';

function readVisitor(): string {
  try {
    const stored = localStorage.getItem(VISITOR_KEY) ?? '';
    return VISITOR.test(stored) ? stored : '';
  } catch {
    // fail-open: storage is blocked, so every visit counts as a new visitor
    return '';
  }
}

function keepVisitor(cookies: unknown): void {
  if (typeof cookies !== 'string' || !VISITOR.test(cookies)) return;
  try {
    localStorage.setItem(VISITOR_KEY, cookies);
  } catch (err) {
    console.warn('The visitor numbers of Google Analytics are kept for this page only', err);
  }
}

/** Forgets the visitor numbers, and the cookies an earlier version let Google set. */
export function forgetAnalyticsVisitor(): void {
  try {
    localStorage.removeItem(VISITOR_KEY);
  } catch (err) {
    console.warn('Local storage unavailable, nothing was kept there', err);
  }
  const labels = window.location.hostname.split('.');
  const domains = ['', ...labels.map((_, i) => labels.slice(i).join('.'))];
  for (const part of document.cookie.split(';')) {
    const name = part.split('=')[0]?.trim() ?? '';
    if (!/^_(ga|gcl)/.test(name)) continue;
    for (const domain of domains) {
      document.cookie = `${name}=; Max-Age=0; path=/${domain !== '' ? `; domain=${domain}` : ''}`;
    }
  }
}

/**
 * The route pattern of a path (`/sessions/:id`), null for a page that is not on the list.
 * A fixed word goes before a parameter (`/sites/new` before `/sites/:id`).
 */
export function analyticsPage(pathname: string, patterns: readonly string[]): string | null {
  const segments = pathname.split('/').filter((s) => s !== '');
  let best: string | null = null;
  let fewest = Number.POSITIVE_INFINITY;
  for (const pattern of patterns) {
    const parts = pattern.split('/').filter((s) => s !== '');
    if (parts.length !== segments.length) continue;
    if (!parts.every((part, i) => part.startsWith(':') || part === segments[i])) continue;
    const parameters = parts.filter((part) => part.startsWith(':')).length;
    if (parameters < fewest) {
      best = pattern;
      fewest = parameters;
    }
  }
  return best;
}

function send(target: AnalyticsFrame, page: PageView): void {
  // The frame has no origin that could be named; the message holds nothing about the visitor.
  target.element.contentWindow?.postMessage(
    { type: 'analytics-page', id: target.id, cookies: readVisitor(), page },
    '*',
  );
}

/**
 * Google's script runs in a sandboxed frame with an origin of its own
 * (`public/analytics-frame.js`). In the page itself, and in a frame of the page's origin, it
 * reads the full web address by itself: enhanced measurement and linked Google Ads accounts,
 * switched at Google, send it on every history change, with search words, clicked links and
 * forms, and no option of the page turns that off. From the sandbox the browser refuses every
 * look at the page, so Google gets only what `showAnalyticsPage` hands over.
 */
function openFrame(id: string): AnalyticsFrame {
  const element = document.createElement('iframe');
  element.title = 'Google Analytics';
  element.tabIndex = -1;
  element.setAttribute('aria-hidden', 'true');
  element.setAttribute('sandbox', 'allow-scripts');
  // Else the frame's `document.referrer` is the full web address of the page.
  element.referrerPolicy = 'no-referrer';
  element.style.cssText = 'position:fixed;width:1px;height:1px;border:0;visibility:hidden';
  element.src = '/analytics-frame.html';
  const opened: AnalyticsFrame = {
    id,
    element,
    waiting: [],
    end: () => {
      window.removeEventListener('message', listen);
      element.remove();
    },
  };
  function listen(event: MessageEvent<unknown>): void {
    if (event.source == null || event.source !== element.contentWindow) return;
    const message = event.data as { type?: unknown; cookies?: unknown } | null;
    if (message?.type === 'analytics-visitor') keepVisitor(message.cookies);
    if (message?.type === 'analytics-ready' && opened.waiting != null) {
      const pages = opened.waiting;
      opened.waiting = null;
      for (const page of pages) send(opened, page);
    }
  }
  window.addEventListener('message', listen);
  document.body.appendChild(element);
  return opened;
}

/** Ends Google Analytics: the script goes with its frame. */
export function stopAnalytics(): void {
  previousPage = '';
  frame?.end();
  frame = null;
}

/**
 * Reports a page view by its route pattern. Null is a page Google must not learn of, such as
 * one opened by a secret link: there the script does not run at all.
 */
export function showAnalyticsPage(id: string, page: string | null): void {
  if (page == null || (frame != null && frame.id !== id)) stopAnalytics();
  if (page == null) return;
  const view: PageView = {
    page_location: `${window.location.origin}${page}`,
    page_referrer: previousPage,
    page_title: page,
  };
  previousPage = view.page_location;
  frame ??= openFrame(id);
  if (frame.waiting != null) frame.waiting.push(view);
  else send(frame, view);
}
