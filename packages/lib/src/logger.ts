// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import pino from 'pino';
import {
  errorMessageForLog,
  logLineWithoutQueryValues,
  serializeErrorForLog,
} from './error-log.js';

export type Logger = pino.Logger;

/**
 * The line shape of every EVtivity log: the level as a label ("warn", not
 * 40) and an ISO time. The Fastify request loggers of the API and OCPI
 * servers use it too, so one query or alert pattern matches every line.
 *
 * No line holds the values of a failed database query (`error-log.ts`). A logger with
 * serializers of its own spreads `logFormatOptions.serializers` into them.
 */
export const logFormatOptions = {
  formatters: {
    level(label: string) {
      return { level: label };
    },
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  serializers: {
    err: serializeErrorForLog as (err: unknown) => pino.SerializedError,
    error: serializeErrorForLog,
  },
  hooks: {
    // Without a text, pino writes the message of the error as it is.
    logMethod(args, method) {
      const [first, text] = args as unknown[];
      const line = first as { err?: unknown; msg?: unknown } | null | undefined;
      const err = first instanceof Error ? first : line?.msg === undefined ? line?.err : undefined;
      if (text === undefined && err instanceof Error) {
        method.apply(this, [first as object, errorMessageForLog(err)]);
      } else {
        method.apply(this, args);
      }
    },
    streamWrite: logLineWithoutQueryValues,
  },
} satisfies pino.LoggerOptions;

/**
 * The logging methods shared server code writes to. Pino loggers and Fastify's
 * app and request loggers all fit, so a service can take either.
 */
export interface ServiceLogger {
  debug(obj: unknown, msg?: string, ...args: unknown[]): void;
  info(obj: unknown, msg?: string, ...args: unknown[]): void;
  warn(obj: unknown, msg?: string, ...args: unknown[]): void;
  error(obj: unknown, msg?: string, ...args: unknown[]): void;
}

export function createLogger(name: string): Logger {
  return pino({
    name,
    level: process.env['LOG_LEVEL'] ?? 'info',
    ...logFormatOptions,
    redact: {
      paths: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["stripe-signature"]'],
      censor: '[REDACTED]',
    },
  });
}
