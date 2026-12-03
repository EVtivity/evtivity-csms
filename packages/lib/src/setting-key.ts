// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The form of every settings key: `domain.preference` or `domain.group.preference`
 * (two to four dot-separated parts), each part camelCase and starting with a
 * lowercase letter or a digit (`sim.1nce.clientId`), and the first part with a
 * lowercase letter. A secret ends in `Enc`, which the pattern allows as camelCase.
 */
export const SETTING_KEY_PATTERN = /^[a-z][a-zA-Z0-9]*(?:\.[a-z0-9][a-zA-Z0-9]*){1,3}$/;

export function isWellFormedSettingKey(key: string): boolean {
  return SETTING_KEY_PATTERN.test(key);
}
