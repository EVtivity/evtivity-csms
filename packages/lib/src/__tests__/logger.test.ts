// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { Writable } from 'node:stream';
import pino from 'pino';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { createLogger, logFormatOptions } from '../logger.js';

describe('createLogger', () => {
  const originalLevel = process.env['LOG_LEVEL'];

  afterEach(() => {
    if (originalLevel === undefined) {
      delete process.env['LOG_LEVEL'];
    } else {
      process.env['LOG_LEVEL'] = originalLevel;
    }
  });

  it('returns a logger carrying the configured name as a binding', () => {
    const logger = createLogger('payment-service');
    expect(logger.bindings().name).toBe('payment-service');
  });

  it('exposes the standard pino log methods', () => {
    const logger = createLogger('component-a');
    expect(typeof logger.info).toBe('function');
    expect(typeof logger.warn).toBe('function');
    expect(typeof logger.error).toBe('function');
    expect(typeof logger.debug).toBe('function');
  });

  it('defaults the level to info when LOG_LEVEL is unset', () => {
    delete process.env['LOG_LEVEL'];
    const logger = createLogger('component-b');
    expect(logger.level).toBe('info');
  });

  it('honors the LOG_LEVEL environment variable', () => {
    process.env['LOG_LEVEL'] = 'debug';
    const logger = createLogger('component-c');
    expect(logger.level).toBe('debug');
  });

  it('serializes the level as a string label and includes name + isoTime', () => {
    const lines: Record<string, unknown>[] = [];
    const logger = createLogger('component-d');
    // pino's first transport is a Symbol-keyed write stream. Replacing it lets
    // us inspect the serialized record and confirm the level formatter ran.
    const streamSym = Object.getOwnPropertySymbols(logger).find(
      (s) => s.description === 'pino.stream',
    );
    expect(streamSym).toBeDefined();
    (logger as unknown as Record<symbol, unknown>)[streamSym as symbol] = {
      write: (chunk: string) => lines.push(JSON.parse(chunk) as Record<string, unknown>),
    };

    logger.info('hello world');

    expect(lines).toHaveLength(1);
    const record = lines[0]!;
    // Custom formatter: level becomes the symbolic label, not the numeric 30.
    expect(record['level']).toBe('info');
    expect(record['name']).toBe('component-d');
    expect(record['msg']).toBe('hello world');
    // isoTime puts an ISO-8601 string in `time`.
    expect(typeof record['time']).toBe('string');
    expect(record['time']).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('redacts authorization, cookie, and stripe-signature headers', () => {
    const lines: Record<string, unknown>[] = [];
    const logger = createLogger('redact-service');
    const streamSym = Object.getOwnPropertySymbols(logger).find(
      (s) => s.description === 'pino.stream',
    );
    (logger as unknown as Record<symbol, unknown>)[streamSym as symbol] = {
      write: (chunk: string) => lines.push(JSON.parse(chunk) as Record<string, unknown>),
    };

    logger.info({
      req: {
        headers: {
          authorization: 'Bearer secret-token',
          cookie: 'session=abc',
          'stripe-signature': 'whsec_live',
          'content-type': 'application/json',
        },
      },
    });

    const headers = (lines[0]!['req'] as { headers: Record<string, unknown> }).headers;
    expect(headers['authorization']).toBe('[REDACTED]');
    expect(headers['cookie']).toBe('[REDACTED]');
    expect(headers['stripe-signature']).toBe('[REDACTED]');
    expect(headers['content-type']).toBe('application/json');
  });

  it('produces independent loggers per name', () => {
    const a = createLogger('alpha');
    const b = createLogger('beta');
    expect(a.bindings().name).toBe('alpha');
    expect(b.bindings().name).toBe('beta');
  });
});

describe('logFormatOptions', () => {
  it('writes the level as a label and the time as an ISO string', () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    // The shape the Fastify request loggers of the API and OCPI servers get.
    pino({ level: 'info', ...logFormatOptions }, sink).warn('request failed');
    const line = JSON.parse(lines[0] ?? '{}') as { level: unknown; time: unknown };
    expect(line.level).toBe('warn');
    expect(typeof line.time).toBe('string');
    expect(new Date(line.time as string).toISOString()).toBe(line.time);
  });

  describe('a failed database query', () => {
    function lineOf(write: (log: pino.Logger) => void): { text: string; line: LoggedError } {
      const lines: string[] = [];
      const sink = new Writable({
        write(chunk: Buffer, _encoding, callback) {
          lines.push(chunk.toString());
          callback();
        },
      });
      write(pino({ level: 'info', ...logFormatOptions }, sink));
      expect(lines).toHaveLength(1);
      const text = lines[0] ?? '{}';
      return { text, line: JSON.parse(text) as LoggedError };
    }
    interface LoggedError {
      msg: string;
      err: Record<string, unknown>;
      error: unknown;
    }
    const postgres = Object.assign(new Error('invalid input syntax for type uuid: "SECRET"'), {
      name: 'PostgresError',
      code: '23505',
      detail: 'Key (email)=(SECRET@example.com) already exists.',
      constraint_name: 'users_email_unique',
    });
    const query = 'insert into "users" ("email") values ($1)';
    const failed = new DrizzleQueryError(query, ['SECRET@example.com', 'a "SECRET"\nb'], postgres);

    it.each<[string, (log: pino.Logger) => void]>([
      ['as the error alone', (log) => log.error(failed)],
      ['as err', (log) => log.error({ err: failed }, 'Save failed')],
      ['as err without a text', (log) => log.error({ err: failed })],
      ['as error', (log) => log.error({ error: failed }, 'Save failed')],
      ['as the message in error', (log) => log.error({ error: failed.message }, 'Save failed')],
      ['as the message in the text', (log) => log.error(`Save failed: ${failed.message}`)],
      ['as the message in another field', (log) => log.error({ reason: failed.message }, 'x')],
      ['as a cause', (log) => log.error({ err: new Error('Save', { cause: failed }) }, 'x')],
      ['in several errors', (log) => log.error({ err: new AggregateError([failed], 'x') }, 'x')],
      ['of Postgres itself', (log) => log.error(postgres)],
    ])('is logged without its values %s', (_name, write) => {
      expect(lineOf(write).text).not.toContain('SECRET');
    });

    it('keeps the query, the code and the calls of the stack', () => {
      const { line } = lineOf((log) => {
        log.error(failed);
      });
      expect(line.msg).toBe(`Failed query: ${query}: Postgres error 23505`);
      expect(line.err).toMatchObject({
        type: 'DrizzleQueryError',
        message: line.msg,
        code: '23505',
        constraint_name: 'users_email_unique',
      });
      expect(line.err['stack']).toMatch(/\n\s+at .*logger\.test/);
    });

    it('leaves another error as it is', () => {
      const err = Object.assign(new Error('refused'), { statusCode: 503, detail: 'try later' });
      const { line } = lineOf((log) => {
        log.error({ err }, 'Call failed');
      });
      expect(line.msg).toBe('Call failed');
      expect(line.err).toMatchObject({
        type: 'Error',
        message: 'refused',
        statusCode: 503,
        detail: 'try later',
      });
    });
  });

  it('is what the API and OCPI request loggers use, their own serializers beside it', () => {
    for (const service of ['api', 'ocpi']) {
      const source = readFileSync(
        new URL(`../../../${service}/src/index.ts`, import.meta.url),
        'utf8',
      );
      expect(source).toMatch(
        /\.\.\.logFormatOptions,\s+serializers: \{\s+\.\.\.logFormatOptions\.serializers,/,
      );
    }
  });
});
