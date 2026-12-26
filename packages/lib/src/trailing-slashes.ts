// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * `value` without the slashes at its end. A backwards scan, linear in the
 * length: the regex /\/+$/ is quadratic on many slashes that do not end the
 * value, and some callers pass a web address another party chose.
 */
export function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end--;
  return value.slice(0, end);
}
