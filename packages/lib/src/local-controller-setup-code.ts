// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createHash, randomBytes } from 'node:crypto';

/**
 * The one-time setup code of a Local Controller installed on a host (plan
 * 2026-12-17-lc-native-installers, section 6). The installer exchanges it once
 * for the controller's settings and a new password. 128 random bits, shown as
 * 26 characters without look-alikes; the CSMS keeps only the SHA-256.
 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const LENGTH = 26;

/** How long a code may be used. */
export const LOCAL_CONTROLLER_SETUP_CODE_TTL_MS = 24 * 60 * 60 * 1000;

/** The setting with the PEM CA certificates a controller checks the CSMS against (public). */
export const LC_CSMS_ROOT_CA_SETTING_KEY = 'localController.csmsRootCa';

/** A new code, in groups for reading aloud: XXXXX-XXXXX-XXXXX-XXXXX-XXXXXX. */
export function newLocalControllerSetupCode(): string {
  let value = BigInt(`0x${randomBytes(16).toString('hex')}`);
  let text = '';
  for (let i = 0; i < LENGTH; i++) {
    text = `${ALPHABET[Number(value & 31n)] ?? ''}${text}`;
    value >>= 5n;
  }
  return text.replace(/^(.{5})(.{5})(.{5})(.{5})(.{6})$/, '$1-$2-$3-$4-$5');
}

/**
 * The stored form of a code as somebody typed it (case, spaces and dashes do
 * not matter, and O, I and L read as the digits they look like), or null when
 * it cannot be a code.
 */
export function localControllerSetupCodeHash(typed: string): string | null {
  const text = typed.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(text)) return null;
  return createHash('sha256').update(text).digest('hex');
}
