// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** The longest email address a mail server takes (RFC 5321). Every form and route uses it. */
export const EMAIL_ADDRESS_MAX = 254;

/**
 * A shape check, `local@domain.tld`, exactly as the text is. Read by scanning: as a regular
 * expression the two dotted parts after the `@` backtrack on a long hostile value.
 */
export function hasEmailShape(value: string): boolean {
  if (value.length > EMAIL_ADDRESS_MAX || /\s/.test(value)) return false;
  const at = value.indexOf('@');
  if (at < 1 || value.includes('@', at + 1)) return false;
  const domain = value.slice(at + 1);
  // A dot with at least one character on each side.
  const dot = domain.indexOf('.', 1);
  return dot > 0 && dot < domain.length - 1;
}

/** Whether what somebody typed in a form reads as an email address. The API decides. */
export function isEmailAddress(typed: string): boolean {
  return hasEmailShape(typed.trim());
}
