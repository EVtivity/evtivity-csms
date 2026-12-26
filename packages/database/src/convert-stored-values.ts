// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Post-migrate step of `npm run migrate`, so every install runs it before the
// new version serves a page, and again with each update: stores settings and
// role permissions in the type their readers accept
// (lib/stored-value-conversion.ts). It never fails the update.

import { client } from './config.js';
import { convertStoredValues } from './lib/stored-value-conversion.js';

const NAME = 'convert-stored-values';

try {
  const { converted, skipped } = await convertStoredValues(client);
  console.log(
    converted + skipped.length === 0
      ? `${NAME}: nothing to convert`
      : `${NAME}: ${String(converted)} converted, ${String(skipped.length)} left as they are`,
  );
  // Names only: a setting value can be a secret.
  for (const name of skipped) console.error(`${NAME}: ${name} cannot be converted and stays`);
} catch (err) {
  // fail-open: the values stay as they are, and the next run converts them
  console.error(`${NAME}: not run:`, err instanceof Error ? err.message : err);
} finally {
  await client.end();
}
