// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Whether a password reset link may go to the driver's address: a verified
 * address, or an unverified one the driver registered with in the portal and
 * no operator set (`drivers.email_set_by_operator`, written with every
 * operator email write and cleared when the driver proves the mailbox). The
 * second lets the owner of an address take back an account someone registered
 * with it (security review AU-M1): the link proves the mailbox, and the reset
 * verifies the address and ends every session. Fail closed: a missing origin
 * counts as set by an operator.
 */
export function resetLinkAllowed(driver: {
  emailVerified: boolean;
  registrationSource: string;
  emailSetByOperator: boolean | null | undefined;
}): boolean {
  if (driver.emailVerified) return true;
  return driver.registrationSource === 'portal' && driver.emailSetByOperator === false;
}
