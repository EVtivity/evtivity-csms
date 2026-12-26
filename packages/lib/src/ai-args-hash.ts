// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createHash } from 'node:crypto';
import { canonicalJson } from './canonical-json.js';

/**
 * SHA-256 (hex) of the canonical JSON of a tool call's arguments. The chat's
 * pending actions and the AI proposals store it, and a confirm checks it.
 */
export function aiArgsHash(args: unknown): string {
  return createHash('sha256').update(canonicalJson(args)).digest('hex');
}
