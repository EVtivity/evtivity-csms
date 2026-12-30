// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Changes of sign-in and account security. The path of the request says which one it is: the action
 * alone (`user.create`) would read as a new user. The name is `logs.account.<key>`.
 */
const ACCOUNT_ACTIONS: readonly [method: string, path: RegExp, key: string][] = [
  ['POST', /\/users\/me\/webauthn\/registration$/, 'passkeyAdded'],
  ['DELETE', /\/users\/me\/webauthn\/[^/]+$/, 'passkeyRemoved'],
  ['POST', /\/users\/me\/change-password$/, 'passwordChanged'],
  ['POST', /\/users\/me\/mfa\/confirm$/, 'twoFactorOn'],
  ['DELETE', /\/users\/me\/mfa$/, 'twoFactorOff'],
  ['POST', /\/users\/[^/]+\/unlock$/, 'signInUnlocked'],
  ['POST', /\/(users|drivers)\/[^/]+\/mfa\/reset$/, 'twoFactorReset'],
];

/** The resource of the log action of such a change: `account.passkeyAdded`. */
export const ACCOUNT_RESOURCE = 'account';

/** Which change of the account a request makes, or null. */
export function accountAction(method: string, path: string): string | null {
  const pathOnly = path.split('?')[0] ?? path;
  return ACCOUNT_ACTIONS.find(([m, at]) => m === method && at.test(pathOnly))?.[2] ?? null;
}
