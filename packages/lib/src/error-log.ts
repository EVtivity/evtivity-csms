// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * What a log line or an error report may say about a failed database query: never the values,
 * such as an email address or a password hash. Drizzle writes them into the message, the stack
 * and `params` of its error, Postgres into `message` and `detail` of its own.
 */

/** What Drizzle puts behind the text of a failed query, before its values. */
const QUERY_VALUES = '\nparams:';

/** The text without the values of a failed query. */
export function withoutQueryValues(text: string): string {
  const values = text.indexOf(QUERY_VALUES);
  return values === -1 ? text : `${text.slice(0, values)}${QUERY_VALUES} [removed]`;
}

/** The same inside a written log line, where a line break is the two characters `\n`. */
const QUERY_VALUES_IN_JSON = /\\nparams:(?:[^"\\]|\\.)*/g;

/** A written log line without the values of a failed query, in whichever text it holds them. */
export function logLineWithoutQueryValues(line: string): string {
  return line.includes('\\nparams:')
    ? line.replace(QUERY_VALUES_IN_JSON, '\\nparams: [removed]')
    : line;
}

type ErrorLike = Record<string, unknown> & { message: string };

function isErrorLike(value: unknown): value is ErrorLike {
  return (
    value != null &&
    typeof value === 'object' &&
    typeof (value as { message?: unknown }).message === 'string'
  );
}

function typeOf(err: ErrorLike): string {
  const name = err['name'];
  const type = (err.constructor as { name?: string } | undefined)?.name ?? '';
  return type !== '' && type !== 'Object' ? type : typeof name === 'string' ? name : 'Error';
}

const isQueryError = (err: ErrorLike): boolean =>
  typeof err['query'] === 'string' && Array.isArray(err['params']);

const isPostgresError = (err: ErrorLike): boolean => err['name'] === 'PostgresError';

/** The parts of a Postgres error that name things of the schema, never a value. */
const POSTGRES_FIELDS = [
  'code',
  'severity',
  'schema_name',
  'table_name',
  'column_name',
  'constraint_name',
] as const;

/** Longer chains are cut: a cause that is its own cause would never end. */
const MAX_CAUSES = 5;

function withCauses(err: ErrorLike): ErrorLike[] {
  const chain: ErrorLike[] = [];
  for (
    let at: unknown = err;
    isErrorLike(at) && chain.length < MAX_CAUSES && !chain.includes(at);
    at = at['cause']
  ) {
    chain.push(at);
  }
  return chain;
}

function ownMessage(err: ErrorLike): string {
  if (isPostgresError(err)) {
    const { code } = err;
    return `Postgres error ${typeof code === 'string' ? code : 'without a code'}`;
  }
  return isQueryError(err)
    ? `Failed query: ${String(err['query'])}`
    : withoutQueryValues(err.message);
}

/** The message of an error and of its causes, without the values of a query. */
export function errorMessageForLog(err: unknown): string {
  return isErrorLike(err)
    ? withCauses(err).map(ownMessage).join(': ')
    : withoutQueryValues(String(err));
}

/** The calls of the stack under the message as `ownMessage` writes it. */
function ownStack(err: ErrorLike): string {
  const stack = typeof err['stack'] === 'string' ? err['stack'] : '';
  const calls = stack.search(/\n\s+at /);
  return `${typeOf(err)}: ${ownMessage(err)}${calls === -1 ? '' : stack.slice(calls)}`;
}

/** Written by `serializeErrorForLog` itself, or left out of a failed query. */
const HANDLED = new Set(['type', 'message', 'stack', 'cause', 'errors', 'name']);

/**
 * The pino serializer of an error, for every service (`logFormatOptions`): the type, the message
 * and stack with those of the causes, and the fields of the error. Of a failed query it keeps the
 * query without its values and the code of the cause. Anything else than an error stays, a text
 * without the values of a query.
 */
export function serializeErrorForLog(err: unknown, depth = 0): unknown {
  if (typeof err === 'string') return withoutQueryValues(err);
  if (!isErrorLike(err)) return err;
  const chain = withCauses(err);
  const out: Record<string, unknown> = {
    type: typeOf(err),
    message: errorMessageForLog(err),
    stack: chain.map(ownStack).join('\ncaused by: '),
  };
  const postgres = chain.find(isPostgresError);
  if (Array.isArray(err['errors']) && depth < MAX_CAUSES) {
    out['aggregateErrors'] = err['errors'].map((one) => serializeErrorForLog(one, depth + 1));
  }
  if (!isPostgresError(err) && !isQueryError(err)) {
    for (const [key, value] of Object.entries(err)) {
      if (HANDLED.has(key)) continue;
      if (isErrorLike(value)) {
        if (depth < MAX_CAUSES) out[key] = serializeErrorForLog(value, depth + 1);
      } else {
        out[key] = typeof value === 'string' ? withoutQueryValues(value) : value;
      }
    }
  }
  if (postgres != null) {
    for (const key of POSTGRES_FIELDS) {
      if (typeof postgres[key] === 'string' && out[key] === undefined) out[key] = postgres[key];
    }
  } else if (isQueryError(err)) {
    const code = chain.map((one) => one['code']).find((one) => typeof one === 'string');
    if (code !== undefined) out['code'] = code;
  }
  return out;
}
