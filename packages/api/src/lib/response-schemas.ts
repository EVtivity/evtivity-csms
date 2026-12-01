// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import type { ZodRawShape } from 'zod';
import { looseDescribed, zodSchema } from './zod-schema.js';
import { ERROR_MESSAGES, type ErrorCode } from './error-codes.generated.js';

const errorSchema = z
  .object({
    error: z
      .string()
      .describe('Human-readable error message suitable for logging or fallback display'),
    code: z
      .string()
      .describe(
        'Stable machine-readable error code (UPPER_SNAKE_CASE). Catalog: https://evtivity.com/api-reference/error-codes',
      ),
  })
  .loose();

const successSchema = z
  .object({
    success: z.literal(true),
  })
  .loose();

/**
 * The `details` of a 400 VALIDATION_ERROR for a request that failed its
 * schema: each failed field name with its message. A route whose 400 also
 * carries its own `details` lists both shapes, or that reply cannot be sent.
 */
export const validationErrorDetails = z
  .record(z.string(), z.string())
  .describe('VALIDATION_ERROR only: each field that failed validation, with its message');

/**
 * Generic error response. Prefer `errorWith()` so docs show a specific
 * status description and the exact set of codes the endpoint can return.
 */
export const errorResponse = zodSchema(errorSchema);

export const successResponse = zodSchema(successSchema);

/**
 * Per-status error response with a description and an enumerated list of
 * codes the endpoint actually returns at that status. Renders in OpenAPI
 * as a labeled response (e.g. "Station not found") with `code` shown as
 * an enum so consumers can see exactly which codes to expect and look them
 * up in the public catalog at https://evtivity.com/api-reference/error-codes.
 */
export function errorWith(
  description: string,
  codes: readonly [ErrorCode, ...ErrorCode[]],
  extraFields: ZodRawShape = {},
): Record<string, unknown> {
  const codeEnum =
    codes.length === 1
      ? z.literal(codes[0]).describe('Error code returned at this status')
      : z
          .enum(codes as unknown as [ErrorCode, ...ErrorCode[]])
          .describe('Error code returned at this status');

  // Surface the actual default English message(s) so docs readers see a
  // realistic example instead of a generic placeholder. For a single code
  // this is the canonical message; for multiple codes we list each
  // code -> message so consumers know what string to expect per branch.
  const errorDesc =
    codes.length === 1
      ? `Default: "${ERROR_MESSAGES[codes[0]]}"`
      : `Default depends on code:\n${codes.map((c) => `  - ${c}: "${ERROR_MESSAGES[c]}"`).join('\n')}`;

  return zodSchema(
    z
      .object({
        error: z.string().describe(errorDesc),
        code: codeEnum,
        ...extraFields,
      })
      .loose()
      .describe(description),
  );
}

/**
 * The 400 response of a route whose own 400 carries extra fields. Any 400 can
 * also be the API's VALIDATION_ERROR reply for a refused request (details by
 * field, or none), so this lists that code and accepts both `details` shapes,
 * and every extra field is optional: a reply the schema refuses is a 500.
 */
export function badRequestWith(
  description: string,
  codes: readonly [ErrorCode, ...ErrorCode[]],
  extraFields: ZodRawShape,
): Record<string, unknown> {
  const fields: Record<string, z.ZodType> = {};
  for (const [name, field] of Object.entries(extraFields)) {
    const schema = field as z.ZodType;
    if (name === 'details') {
      const own = schema instanceof z.ZodOptional ? (schema.unwrap() as z.ZodType) : schema;
      const details = z.union([own, validationErrorDetails]).optional();
      const description = schema.description ?? own.description;
      fields[name] = description == null ? details : details.describe(description);
    } else {
      fields[name] = schema instanceof z.ZodOptional ? schema : schema.optional();
    }
  }
  const allCodes = codes.includes('VALIDATION_ERROR')
    ? codes
    : ([...codes, 'VALIDATION_ERROR'] as const);
  return errorWith(description, allCodes, fields);
}

export function paginatedResponse(itemSchema: z.ZodType): Record<string, unknown> {
  return zodSchema(
    z
      .object({
        data: z.array(itemSchema),
        total: z.number(),
      })
      .loose(),
  );
}

/**
 * A response item: an object in its loose form (unnamed keys pass through).
 * In Zod 4 a refined object is still a ZodObject, so it is loosened too.
 */
export function itemResponse(schema: z.ZodType): Record<string, unknown> {
  if (schema instanceof z.ZodObject) return zodSchema(looseDescribed(schema));
  return zodSchema(schema);
}

export function arrayResponse(schema: z.ZodType): Record<string, unknown> {
  return zodSchema(z.array(schema));
}
