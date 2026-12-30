// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

const WEB_ADDRESS = /^\s*[A-Za-z][A-Za-z0-9+.-]*:\/\//;

/**
 * The host of a web address, or '' for a text that is none. The sign-in part, port, path, query
 * and fragment are left out. The API reads the same with SQL (`shownRecipient`,
 * `notification-list-sort.ts`), so change both together.
 */
export function webAddressHost(address: string): string {
  return /^[A-Za-z]+:\/\/(?:[^/?#\\]*@)?(\[[^\]]*\]|[^/?#:\\@]+)/.exec(address.trim())?.[1] ?? '';
}

/** Whether a web address carries a user name or a password, which no web call can be sent with. */
export function webAddressHasSignIn(address: string): boolean {
  const url = URL.parse(address);
  return url != null && (url.username !== '' || url.password !== '');
}

/** What a log line may hold of a failed web call: names and codes, never a message with an address. */
export function webCallErrorOf(err: unknown): { error: string; code: string | null } {
  const { name, code, cause } = Object(err) as { name?: unknown; code?: unknown; cause?: unknown };
  const inner = (Object(cause) as { code?: unknown }).code ?? code;
  return {
    error: typeof name === 'string' ? name : 'Error',
    code: typeof inner === 'string' ? inner : null,
  };
}

/**
 * The recipient of a notification as it may be shown, logged and audited. The address of a web
 * call can hold a secret in its path, query or sign-in part, so only its host stays. Every other
 * recipient is unchanged.
 */
export function shownRecipientOf(channel: string | null | undefined, recipient: string): string {
  return channel === 'webhook' || WEB_ADDRESS.test(recipient)
    ? webAddressHost(recipient)
    : recipient;
}

/** A host, a telephone number or a name: without the signs a web address needs to say more. */
const HOLDS_NO_ADDRESS = /^(?:[^/\\?#:@]*|\[[0-9a-f:.]+\])$/i;
const HOLDS_NO_SIGN = /^[^/\\?#:\s]+$/;

/** A text on each side of one `@`, neither with a sign a web address needs. */
function cannotBeWebAddress(recipient: string): boolean {
  const sides = recipient.split('@');
  return sides.length === 2 && sides.every((side) => HOLDS_NO_SIGN.test(side));
}

/**
 * A recipient of a stored entry (history, access log) as it may be shown. The entry may hold the
 * whole address, one shortened before, which stays, or no channel: then only what cannot be a web
 * address stays as it is.
 */
export function storedRecipientOf(channel: string | null | undefined, recipient: string): string {
  if (HOLDS_NO_ADDRESS.test(recipient)) return recipient;
  if (channel == null && !cannotBeWebAddress(recipient)) return webAddressHost(recipient);
  return shownRecipientOf(channel, recipient);
}
