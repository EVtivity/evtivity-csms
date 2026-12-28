// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Post-migrate step of `npm run migrate`, which Docker Compose, the Helm chart and the CDK all
// run, on a new install and with each update: stores the carbon regions a site can be assigned
// (`seed-carbon.ts`), which no page can add. It never fails the update.

import { client } from './config.js';
import { seedCarbonIntensityFactors } from './seed-carbon.js';

const NAME = 'sync-carbon-regions';

try {
  console.log(`${NAME}: ${String(await seedCarbonIntensityFactors())} regions stored`);
} catch (err) {
  // fail-open: no site needs a region to charge, and the next run stores them
  console.error(`${NAME}: not run:`, err instanceof Error ? err.message : err);
} finally {
  await client.end();
}
