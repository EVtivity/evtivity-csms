// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';

const HOST = 'mailpit';
const PORT = 1025;

export type MailServerChange = 'test-server' | 'moved' | null;

/**
 * Gives a Docker Compose stack without a mail server on the settings page (Settings > Notification
 * > SMTP Email) one:
 * - `moved`: `SMTP_HOST` of `.env` named a real mail server, which earlier versions read directly,
 *   and the page has no host. The page takes the host once, so an update keeps sending.
 * - `test-server`: no mail server was ever set there, neither in `.env` nor on the page (the blank
 *   placeholders of a new database, or the seed default of earlier versions, localhost and port
 *   1025, which names no server inside a container). The page gets Mailpit.
 * A mail server an operator entered stays, as does a host cleared on purpose (null).
 */
export async function enterMailServer(sql: postgres.Sql, envHost = ''): Promise<MailServerChange> {
  const oldHost = envHost.trim();
  return sql.begin(async (tx) => {
    const rows = await tx<{ key: string; value: unknown }[]>`
      SELECT key, value FROM settings WHERE key IN ('smtp.host', 'smtp.port', 'smtp.from')
      FOR UPDATE`;
    const stored = new Map(rows.map((row) => [row.key, row.value]));
    const save = async (key: string, value: string | number): Promise<void> => {
      await tx`
        INSERT INTO settings (key, value) VALUES (${key}, ${JSON.stringify(value)}::text::jsonb)
        ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`;
    };
    const host = stored.get('smtp.host') ?? '';
    const port = stored.get('smtp.port') ?? '';
    const oldDefault = host === 'localhost' && Number(port) === PORT;
    if (oldHost !== '' && oldHost !== HOST && oldHost !== 'localhost') {
      if (host !== '' && !oldDefault) return null;
      await save('smtp.host', oldHost);
      return 'moved';
    }
    if (!(host === '' && port === '') && !oldDefault) return null;
    await save('smtp.host', HOST);
    await save('smtp.port', PORT);
    if ((stored.get('smtp.from') ?? '') === '') await save('smtp.from', 'noreply@evtivity.local');
    return 'test-server';
  });
}
