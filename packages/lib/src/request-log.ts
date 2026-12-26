// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** The request fields the log serializer reads (a Fastify request has them). */
export interface LoggableRequest {
  method: string;
  url: string;
  hostname: string;
  ip: string;
  /** Undefined on the raw request pino sees before routing. */
  routeOptions?: { url?: string | undefined } | undefined;
}

// A type alias, not an interface: pino's serializer result needs an index signature.
export type LoggedRequest = {
  method: string;
  url: string;
  route?: string;
  hostname: string;
  remoteAddress: string;
};

/**
 * A path parameter whose value opens something by itself (a guest session token, an
 * invitation or reset link). Matched by name, so a new route is covered by its name; the
 * API test `secret-path-params` makes every token-like parameter take a side.
 */
const SECRET_PARAM = /:[A-Za-z]*(?:token|secret|password|signature|otp)(?=[/.(-]|$)/i;

/** A long random value in the path of a request that matched no route. */
const RANDOM_SEGMENT = /\/[0-9a-f]{16,}(?=\/|$)/gi;

/**
 * The path of a request as any log may keep it, the one place that decides it: the route
 * pattern (`/v1/portal/guest/status/:sessionToken`) when a parameter is a secret, else
 * the path without its query string.
 */
export function loggablePath(url: string, route: string | undefined): string {
  const path = url.split('?')[0] ?? url;
  if (route == null) return path.replace(RANDOM_SEGMENT, '/[REDACTED]');
  return SECRET_PARAM.test(route) ? route : path;
}

/**
 * The request fields of a process log line, for the API and OCPI processes.
 * The query string is dropped whole: tokens, codes, values a partner sends and
 * any secret parameter added later stay out of the process logs and Loki.
 * `route` is the matched route pattern when known.
 */
export function serializeRequestForLog(request: LoggableRequest): LoggedRequest {
  const route = (request.routeOptions as { url?: string } | undefined)?.url;
  return {
    method: request.method,
    url: loggablePath(request.url, route),
    ...(route != null ? { route } : {}),
    hostname: request.hostname,
    remoteAddress: request.ip,
  };
}
