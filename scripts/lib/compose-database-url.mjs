// The database URL of the local Docker Compose stack for programs on the host
// (integration tests, E2E tests, scripts) that get no DATABASE_URL.
//
// The stack makes a random database password on its first start and
// scripts/compose-secrets-env.sh writes it into DATABASE_URL of .env. Only that
// password is taken, and only from a URL of the local Compose database: a .env
// that names another server never points a test run at it. Without one, the
// fixed password of databases made before it was generated is used.
//
// CLI: node scripts/lib/compose-database-url.mjs [database, default evtivity]

import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** The .env of the checkout, then of the main checkout (a worktree has none). */
export function envFiles(root = ROOT) {
  const files = [path.join(root, '.env')];
  const dotGit = path.join(root, '.git');
  if (existsSync(dotGit) && statSync(dotGit).isFile()) {
    // A worktree: .git names its own directory, whose commondir file points at
    // the main checkout's repository directory.
    const own = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim();
    const commonFile = own != null ? path.join(own, 'commondir') : null;
    if (own != null && commonFile != null && existsSync(commonFile)) {
      const common = path.resolve(own, readFileSync(commonFile, 'utf8').trim());
      files.push(path.join(path.dirname(common), '.env'));
    }
  }
  return files.filter((file) => existsSync(file));
}

/** The first non-empty value of `name` in the env files, or null. */
export function envFileValue(name, root = ROOT) {
  for (const file of envFiles(root)) {
    const value = parseEnv(readFileSync(file, 'utf8'))[name];
    if (value != null && value !== '') return value;
  }
  return null;
}

/** postgres://evtivity:<password>@localhost:5433/<database> */
export function composeDatabaseUrl(database = 'evtivity', root = ROOT) {
  const url = new URL(`postgres://evtivity:evtivity@localhost:5433/${database}`);
  const configured = envFileValue('DATABASE_URL', root);
  const own = configured != null && URL.canParse(configured) ? new URL(configured) : null;
  if (
    own != null &&
    ['localhost', '127.0.0.1'].includes(own.hostname) &&
    own.port === '5433' &&
    own.username === 'evtivity' &&
    own.password !== ''
  ) {
    url.password = own.password;
  }
  return url.toString();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(composeDatabaseUrl(process.argv[2]));
}
