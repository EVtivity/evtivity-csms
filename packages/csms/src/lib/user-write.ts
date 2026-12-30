// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { api, ApiError, getApiErrorCode } from './api';

/** The user is on the page, but holds permissions the signed-in person does not have. */
export const USER_NOT_CHANGEABLE = 'USER_NOT_CHANGEABLE';

const USER_PATH = /^\/v1\/users\/([^/]+)\//;

/**
 * Passed to `.catch` of a write to another user. The API answers it with 404 USER_NOT_FOUND also when
 * the person may read the user and not change it, on purpose. "User not found" above a page that shows
 * the user contradicts itself, so the page asks whether it can still read the user and says which it is.
 * The status stays 404: the page reads the user again (`lib/query.ts`).
 */
export function explainUserRefusal(path: string): (err: unknown) => Promise<never> {
  return async (err) => {
    const id = USER_PATH.exec(`${path}/`)?.[1];
    if (id == null || getApiErrorCode(err) !== 'USER_NOT_FOUND') throw err;
    const readable = await api.get(`/v1/users/${id}`).then(
      () => true,
      () => false,
    );
    throw readable ? new ApiError(404, { code: USER_NOT_CHANGEABLE }) : err;
  };
}
