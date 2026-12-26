// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as Sentry from '@sentry/node';

let initialized = false;

export interface SentryConfig {
  enabled: boolean;
  dsn: string;
  environment: string;
}

/** The token of a link in a path, such as `/guest/status/<token>` (hexadecimal, no UUID). */
const PATH_TOKEN = /\/[0-9a-f]{20,}(?=[/?#\s]|$)/gi;

/** What Drizzle puts behind a failed query: its values, such as email addresses. */
const QUERY_VALUES = '\nparams:';

/** A text without query values and without the query, fragment and path tokens of web addresses. */
function withoutSecrets(text: string): string {
  const values = text.indexOf(QUERY_VALUES);
  return (values === -1 ? text : `${text.slice(0, values)}${QUERY_VALUES} [removed]`)
    .replace(/\S+/g, (word) => {
      // Only what follows a path is a query: a lone `?` of a database query is none.
      const path = word.indexOf('/');
      const cut = path === -1 ? -1 : word.slice(path).search(/[?#]/);
      return cut === -1 ? word : word.slice(0, path + cut);
    })
    .replace(PATH_TOKEN, '/:token');
}

/** Attributes that hold nothing but a query, a fragment or an IP address. */
const DROPPED_ATTRIBUTES = new Set([
  'http.query',
  'url.query',
  'http.fragment',
  'url.fragment',
  'client.address',
  'http.client_ip',
  'net.peer.ip',
  'net.sock.peer.addr',
  'network.peer.address',
  'user.ip_address',
]);

/** Deeper than Sentry keeps values itself (`normalizeDepth`, 3 below each context). */
const MAX_DEPTH = 12;

/** Every text inside a value cleaned, and the dropped attributes left out. */
function clean(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return withoutSecrets(value);
  if (value == null || typeof value !== 'object') return value;
  if (depth > MAX_DEPTH) return '[removed]';
  if (Array.isArray(value)) return value.map((item) => clean(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !DROPPED_ATTRIBUTES.has(key))
      .map(([key, item]) => [key, clean(item, depth + 1)]),
  );
}

/** The parts of an event that hold texts or values of the process. */
const CLEANED_PARTS = [
  'message',
  'logentry',
  'exception',
  'transaction',
  'tags',
  'extra',
  'contexts',
  'breadcrumbs',
  'spans',
  'fingerprint',
] as const;

/**
 * Removes what may carry a credential or personal data from an event before
 * it leaves the process: request cookies, headers, body, query string and
 * environment, the user's address and email (the user id stays for grouping), and in
 * every text the values of a failed database query and the query, fragment and path tokens
 * of web addresses. A second layer behind `dataCollection`.
 */
export function scrubSentryEvent<E extends Sentry.Event>(event: E): E {
  if (event.request != null) {
    const { url, method } = event.request;
    event.request = {
      ...(url != null ? { url: withoutSecrets(url) } : {}),
      ...(method != null ? { method } : {}),
    };
  }
  if (event.user != null) {
    event.user = event.user.id != null ? { id: event.user.id } : {};
  }
  // The values of a formatted log message; the message itself holds its placeholders.
  if (event.logentry != null) delete event.logentry.params;
  for (const part of CLEANED_PARTS) {
    if (event[part] != null) Object.assign(event, { [part]: clean(event[part]) });
  }
  return event;
}

export function initSentry(serviceName: string, config: SentryConfig): void {
  if (initialized) return;

  if (!config.enabled || config.dsn === '') {
    return;
  }

  Sentry.init({
    dsn: config.dsn,
    environment: config.environment,
    serverName: serviceName,
    tracesSampleRate: 0.1,
    // Collect nothing a request or a stack frame can carry: the SDK default
    // sends cookies, headers, bodies, query strings, AI prompts and local
    // variables.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: { request: false, response: false },
      httpBodies: [],
      urlQueryParams: false,
      genAI: { inputs: false, outputs: false },
      stackFrameVariables: false,
    },
    beforeSend: (event) => scrubSentryEvent(event),
    beforeSendTransaction: (event) => scrubSentryEvent(event),
    beforeBreadcrumb: (breadcrumb) => clean(breadcrumb) as Sentry.Breadcrumb,
  });

  initialized = true;
}
