// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Fastify checks a request with the JSON Schema of its Zod schema, and Zod never runs: `.trim()`
// then changes nothing and a text of blanks passes `.min(1)`. A route whose request schema trims
// therefore reads the request with parseZodRequest (lib/zod-schema.ts).

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROUTES = join(import.meta.dirname, '../routes');
const SCHEMA = /^( *)(?:export )?const (\w+)(?:: [^=\n]+)? = (z\b[\s\S]*?;)\n(?!\1 )/gm;

/** The trimming request schemas of a route file that no parseZodRequest reads. */
function unparsedSchemas(text: string): string[] {
  const schemas = [...text.matchAll(SCHEMA)].map((m) => ({ name: m[2] ?? '', source: m[3] ?? '' }));
  const trims = new Set<string>();
  for (const { name, source } of schemas) {
    const uses = [...trims].some((field) => new RegExp(`\\b${field}\\b`).test(source));
    if (/\.trim\(\)/.test(source) || uses) trims.add(name);
  }
  return [...trims].filter(
    (name) =>
      new RegExp(`(?:body|querystring|params): zodSchema\\(${name}\\)`).test(text) &&
      !new RegExp(`parseZodRequest\\(\\s*${name}\\b`).test(text),
  );
}

describe('request schemas that trim', () => {
  it('are read with parseZodRequest in every route', () => {
    const files = readdirSync(ROUTES, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ts') && !name.includes('__'))
      .map((name) => join(ROUTES, name));
    const found = files.flatMap((file) =>
      unparsedSchemas(readFileSync(file, 'utf8')).map(
        (name) => `${relative(ROUTES, file)}: ${name}`,
      ),
    );
    expect(found).toEqual([]);
  });

  it('finds one that is read as sent, also through a shared field', () => {
    const text = (read: string): string =>
      [
        'const nameField = z.string().trim().min(1);',
        'const createBody = z.object({',
        '  name: nameField,',
        '});',
        'app.post(url, { schema: { body: zodSchema(createBody) } }, () => {',
        `  const body = ${read};`,
        '});',
        '',
      ].join('\n');
    expect(unparsedSchemas(text('request.body'))).toEqual(['createBody']);
    expect(unparsedSchemas(text('parseZodRequest(createBody, request.body)'))).toEqual([]);
  });
});
