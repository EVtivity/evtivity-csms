// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: {
    // Without a network the library would keep a write and send it later, unseen: it fails at
    // once instead (query-client-guard.test.ts).
    mutations: { networkMode: 'always', retry: false },
    queries: {
      staleTime: 30_000,
      retry: 1,
    },
  },
});
