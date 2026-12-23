// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Docker Compose migrate container only: a new stack sends its email to the bundled Mailpit
// (tools profile), and a stack whose .env still sets SMTP_HOST gets that host on the settings page. Helm and CDK installs never run it, so they start without a mail server.

import postgres from 'postgres';
import { connectionName } from '@evtivity/lib';
import { enterMailServer } from './lib/test-mail-server.js';

const DATABASE_URL = process.env['DATABASE_URL'];
if (!DATABASE_URL) throw new Error('DATABASE_URL is required');

const sql = postgres(DATABASE_URL, { connection: { application_name: connectionName() } });
try {
  const change = await enterMailServer(sql, process.env['SMTP_HOST']);
  if (change === 'moved') {
    console.log(
      'SMTP_HOST of .env moved to Settings > Notification > SMTP Email. Check the page, then remove SMTP_HOST from .env.',
    );
  } else {
    console.log(
      change === 'test-server'
        ? 'Mail server set to the test server Mailpit'
        : 'Mail server settings kept',
    );
  }
} finally {
  await sql.end();
}
