// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * A stored secret as a settings GET returns it: never the value (owner
 * decision 2026-12-14, security case 759), only whether one is stored. The
 * dedicated routes return `<field>: null` with `<field>Configured`, the generic
 * `GET /v1/settings` returns `<key>Enc: null` with `<key>Configured`.
 */
export interface StoredSecret {
  /** Always null from the API: no GET returns a stored secret. */
  value: string | null;
  /** A value is stored. */
  configured: boolean;
}

/**
 * The stored secret of an `*Enc` key of `GET /v1/settings` (or another reply
 * of the same shape, such as `GET /v1/pnc/settings`): its
 * `<key without Enc>Configured` flag.
 */
export function settingSecret(
  settings: Record<string, unknown> | undefined,
  key: string,
): StoredSecret {
  const flag = `${key.endsWith('Enc') ? key.slice(0, -3) : key}Configured`;
  return { value: null, configured: settings?.[flag] === true };
}

/** A value is stored but the GET did not return it (always, since case 759). */
export function isHiddenSecret(secret: StoredSecret): boolean {
  return secret.configured && secret.value == null;
}

/**
 * The body value to send for a secret field on save, or undefined to leave the
 * stored value as it is. `taken` is the value the form loaded for the field
 * (`base` of `useLoadedValues`): a field the user did not edit in this session
 * of the form is never sent, so a dirty form cannot put back a secret another
 * user rotated after it loaded.
 *
 * - Value hidden (a value is stored): send what the user typed. An empty
 *   field keeps the stored value; only an explicit remove sends '' and clears it.
 * - Nothing stored: send the field when the user changed it.
 */
export function secretChange(
  input: string,
  secret: StoredSecret,
  removing: boolean,
  taken: string,
): string | undefined {
  const value = input.trim();
  if (isHiddenSecret(secret)) {
    if (value !== '') return value;
    return removing ? '' : undefined;
  }
  return value !== taken.trim() ? value : undefined;
}

/**
 * The body part of one secret field: `{ [name]: value }` when `secretChange`
 * gave a value to send, else nothing (the stored value stays).
 */
export function secretField<K extends string>(
  name: K,
  change: string | undefined,
): Partial<Record<K, string>> {
  return change !== undefined ? ({ [name]: change } as Partial<Record<K, string>>) : {};
}
