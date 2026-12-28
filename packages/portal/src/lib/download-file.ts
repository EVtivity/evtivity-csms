// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { refusedWrite, sessionFetch } from './api';

/**
 * Downloads a file the API builds and saves it under `fileName`, which can depend on the reply.
 * Every download of the app goes through it: an expired session is renewed first, and an answer
 * that is not the file throws, so nobody saves an error as the file.
 */
export async function downloadApiFile(
  path: string,
  fileName: string | ((headers: Headers) => string),
  init: { method?: 'POST' } = {},
): Promise<void> {
  const res = await sessionFetch(path, init);
  if (!res.ok) throw await refusedWrite(res);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(await res.blob());
  link.download = typeof fileName === 'string' ? fileName : fileName(res.headers);
  link.click();
  URL.revokeObjectURL(link.href);
}
