// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * The code of a framework-level 4xx (Fastify, its plugins and schema
 * validation, never an AppError) by status. Anything not listed is a request
 * the API could not accept as sent: `VALIDATION_ERROR`.
 */
const FRAMEWORK_CODES: Readonly<Record<number, string>> = {
  401: 'UNAUTHORIZED',
  404: 'NOT_FOUND',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'RATE_LIMITED',
};

function frameworkErrorCode(status: number): string {
  return FRAMEWORK_CODES[status] ?? 'VALIDATION_ERROR';
}

interface FrameworkError {
  statusCode?: number;
  code?: unknown;
  message?: string;
  validation?: Array<{
    instancePath?: string;
    message?: string;
    params?: { missingProperty?: string };
  }>;
}

/** The codes Fastify, its plugins and the JWT library give their errors. */
const FRAMEWORK_ERROR_CODE = /^(FST_|FAST_JWT_)/;

/**
 * The reply of a framework 4xx error, or null for anything else (5xx and
 * errors without a status, which the caller answers with a generic 500).
 * A 401 tells the pages that the session is over, so it goes out only with a
 * code of the framework: the 401 of a payment provider or another service the
 * API called says nothing about the caller's session.
 */
export function frameworkClientError(
  error: unknown,
): { status: number; body: Record<string, unknown> } | null {
  const fastifyError = error as FrameworkError;
  const status = fastifyError.statusCode;
  if (status == null || status >= 500) return null;
  if (status === 401 && !FRAMEWORK_ERROR_CODE.test(String(fastifyError.code))) return null;
  // Fastify's AJV validator hangs the failed field list on .validation.
  // Surface it as `details: { fieldName: message }` so frontend forms can
  // show server-side errors next to the offending input instead of a
  // generic banner.
  const details: Record<string, string> = {};
  for (const entry of fastifyError.validation ?? []) {
    // A missing field is reported on its parent: name the field itself.
    const field = [entry.instancePath?.replace(/^\//, ''), entry.params?.missingProperty]
      .filter((part) => part != null && part !== '')
      .join('/');
    if (field && entry.message != null && !(field in details)) {
      details[field] = entry.message;
    }
  }
  const body: Record<string, unknown> = {
    error: fastifyError.message,
    code: frameworkErrorCode(status),
  };
  if (Object.keys(details).length > 0) {
    body['details'] = details;
  }
  return { status, body };
}

/**
 * Zod issues (`[{ path, message }]`) as the `details` map of a refusal, the
 * first message per field, or null when there is no issue with a path.
 */
export function issueFieldErrors(issues: unknown): Record<string, string> | null {
  if (!Array.isArray(issues)) return null;
  const details: Record<string, string> = {};
  for (const issue of issues as Array<{ path?: unknown; message?: unknown } | null>) {
    if (!Array.isArray(issue?.path) || typeof issue.message !== 'string') continue;
    const field = issue.path.join('/');
    if (field !== '' && !(field in details)) details[field] = issue.message;
  }
  return Object.keys(details).length > 0 ? details : null;
}

/** The reply for a request that matches no route. */
export function sendRouteNotFound(_request: FastifyRequest, reply: FastifyReply): void {
  void reply.status(404).send({ error: 'Not found', code: 'NOT_FOUND' });
}
