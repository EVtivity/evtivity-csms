// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A page that is still mounted when its test file ends may draw once more after jsdom is gone:
// "window is not defined", an error of the whole run although every test passed.

import { afterAll } from 'vitest';

// The real one, also in a file that leaves fake timers behind.
const startTimer = globalThis.setTimeout;

afterAll(async () => {
  // A render leaves its container in the body. The library is loaded only where a test used it.
  if (typeof document !== 'undefined' && document.body.childElementCount > 0) {
    const { cleanup } = await import('@testing-library/react');
    cleanup();
  }
  // What React has scheduled already runs before the environment ends: always between two timers.
  await new Promise<void>((resolve) => {
    startTimer(() => startTimer(resolve, 0), 0);
  });
});
