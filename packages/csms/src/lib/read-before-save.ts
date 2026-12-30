// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { api, ApiError, OFFLINE } from '@/lib/api';

/**
 * Reads what is stored as the first step of a save. Without a network the save fails as a write
 * does: the page says that you are offline and that nothing was saved.
 */
export async function readBeforeSave<T>(path: string): Promise<T> {
  const offline = !navigator.onLine;
  try {
    return await api.get<T>(path);
  } catch (err) {
    if (offline && !(err instanceof ApiError)) throw new ApiError(0, { code: OFFLINE });
    throw err;
  }
}
