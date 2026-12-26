// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeploymentSetting } from '../../../../scripts/lib/setting-ownership.mjs';
import { REMOVED_UNUSED_SEED_SETTING_KEYS } from '../seed-settings.js';

const root = resolve(import.meta.dirname, '../..');
const migrationsDir = resolve(root, 'src/migrations');
// The database keys the Helm chart rendered into its settings job input (chart branch v0153).
const helmKeys = JSON.parse(
  readFileSync(resolve(import.meta.dirname, 'fixtures/helm-v0153-app-setting-keys.json'), 'utf-8'),
) as string[];

// Every settings row a migration inserts: in each statement that inserts into settings,
// the key of each `('<key>', ...)` tuple or `SELECT '<key>', ...` row.
function migrationSettingKeys(): Set<string> {
  const keys = new Set<string>();
  for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql'))) {
    const text = readFileSync(resolve(migrationsDir, file), 'utf-8');
    for (const statement of text.split('--> statement-breakpoint')) {
      if (!/INSERT INTO "?settings"?\s*\(/i.test(statement)) continue;
      for (const row of statement.matchAll(/(?:\(|SELECT)\s*'([A-Za-z0-9.]+)'\s*,/g)) {
        if (row[1] != null) keys.add(row[1]);
      }
    }
  }
  return keys;
}

// Settings removed since that chart have no default any more.
const movedKeys = helmKeys.filter(
  (key) => !isDeploymentSetting(key) && !REMOVED_UNUSED_SEED_SETTING_KEYS.has(key),
);

describe('settings the dashboard owns', () => {
  it('the Helm key list holds the moved groups', () => {
    expect(movedKeys.length).toBeGreaterThan(150);
    expect(movedKeys).toContain('company.name');
    expect(movedKeys).toContain('security.mfa.required');
    expect(movedKeys).not.toContain('s3.bucket');
  });

  it('a migration inserts a default for every setting the dashboard owns', () => {
    const seeded = migrationSettingKeys();
    expect(seeded.has('company.name')).toBe(true);
    expect(seeded.has('company.notASetting')).toBe(false);
    expect(movedKeys.filter((key) => !seeded.has(key))).toEqual([]);
  });

  it('the seed defaults hold every setting the dashboard owns', () => {
    const { settings } = JSON.parse(
      readFileSync(resolve(root, 'seed.config.default.json'), 'utf-8'),
    ) as { settings: Record<string, unknown> };
    const seed = readFileSync(resolve(root, 'src/seed.ts'), 'utf-8');
    expect(movedKeys.filter((key) => !(key in settings))).toEqual([]);
    expect(movedKeys.filter((key) => !seed.includes(`'${key}'`))).toEqual([]);
  });

  it('the seed defaults hold no removed setting', () => {
    const { settings } = JSON.parse(
      readFileSync(resolve(root, 'seed.config.default.json'), 'utf-8'),
    ) as { settings: Record<string, unknown> };
    const seed = readFileSync(resolve(root, 'src/seed.ts'), 'utf-8');
    const removed = [...REMOVED_UNUSED_SEED_SETTING_KEYS.keys()];
    expect(removed.filter((key) => key in settings || seed.includes(`'${key}'`))).toEqual([]);
  });
});
