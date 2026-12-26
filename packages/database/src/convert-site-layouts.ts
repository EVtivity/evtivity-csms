// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Post-migrate step of `npm run migrate`, so Docker Compose, the Helm migrate
// job and the CDK database job all run it before the new version serves a
// page: turns the site layouts arranged in v0.1.56 and earlier into saved
// designs (lib/site-layout-conversion.ts). Safe to run again; only sites not
// looked at yet are read. It never fails the update: a site that cannot be
// converted opens with its automatic layout, and the next run tries it again.

import { client, db } from './config.js';
import { convertSiteLayouts } from './lib/site-layout-conversion.js';

const NAME = 'convert-site-layouts';

try {
  const r = await convertSiteLayouts(db);
  const seen = r.converted + r.automatic + r.kept + r.failed.length;
  console.log(
    seen === 0
      ? `${NAME}: nothing to convert`
      : `${NAME}: ${String(r.converted)} converted, ${String(r.automatic)} automatic, ${String(r.kept)} already saved, ${String(r.failed.length)} failed (${String(r.ms)} ms)`,
  );
  for (const f of r.failed) {
    console.error(
      `${NAME}: site ${f.siteId} keeps its automatic layout, its saved places were not converted: ${f.error}`,
    );
  }
} catch (err) {
  // fail-open: the sites open with their automatic layout, and the next run converts them
  console.error(
    `${NAME}: not run, the sites open with their automatic layout until the next run:`,
    err instanceof Error ? err.message : err,
  );
} finally {
  await client.end();
}
