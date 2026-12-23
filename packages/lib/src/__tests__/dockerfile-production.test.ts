// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Production image rules: the service images run with NODE_ENV=production, so
// an install outside Helm and CDK does not get the development relaxations;
// every base image is pinned by digest; every Node image runs the .nvmrc major
// from one digest; the build context leaves local secrets out; the migrate
// image runs as node; the source label names the CSMS repository.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it, expect } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../../../..');

/** Every package with a production Dockerfile. */
const IMAGES = readdirSync(join(ROOT, 'packages')).filter((pkg) =>
  existsSync(join(ROOT, 'packages', pkg, 'Dockerfile')),
);

function dockerfile(pkg: string): string {
  return readFileSync(join(ROOT, 'packages', pkg, 'Dockerfile'), 'utf8');
}

/**
 * Every Node image reference outside the production Dockerfiles: the dev
 * images and the Compose helper services.
 */
const OTHER_NODE_IMAGE_FILES = [
  'docker/backend.Dockerfile.dev',
  ...readdirSync(join(ROOT, 'packages'))
    .filter((pkg) => existsSync(join(ROOT, 'packages', pkg, 'Dockerfile.dev')))
    .map((pkg) => join('packages', pkg, 'Dockerfile.dev')),
  'docker-compose.yml',
];

/**
 * The Node image references (`node:<tag>[@sha256:<digest>]`) in a file, any
 * tag; `--chown=node:node` is a user, not an image.
 */
function nodeImages(text: string): string[] {
  return [...text.matchAll(/(?<![\w=:-])node:(?!node\b)[\w.-]+(?:@sha256:[0-9a-f]{64})?/g)].map(
    (m) => m[0],
  );
}

/** The lines of the last stage (the runtime image). */
function runtimeStage(text: string): string {
  const stages = text.split(/^FROM /m);
  return stages[stages.length - 1] ?? '';
}

describe('production Dockerfiles', () => {
  it.each(['api', 'ocpp', 'ocpi', 'worker'])(
    '%s runs with NODE_ENV=production in its runtime stage',
    (pkg) => {
      expect(runtimeStage(dockerfile(pkg))).toMatch(/^ENV NODE_ENV=production$/m);
    },
  );

  it.each(IMAGES)('%s pins every external base image by digest', (pkg) => {
    const bases = dockerfile(pkg)
      .split('\n')
      .filter((line) => line.startsWith('FROM '))
      .map((line) => line.replace(/^FROM (--platform=\S+ )?/, '').split(' ')[0] ?? '')
      .filter((image) => !['deps', 'build'].includes(image));
    expect(bases.length).toBeGreaterThan(0);
    for (const image of bases) expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
  });

  it('runs every Node image on the .nvmrc major from one pinned digest', () => {
    const major = readFileSync(join(ROOT, '.nvmrc'), 'utf8').trim();
    expect(major).toMatch(/^[0-9]+$/);
    const files = [
      ...IMAGES.map((pkg) => join('packages', pkg, 'Dockerfile')),
      ...OTHER_NODE_IMAGE_FILES,
    ];
    const digests = new Set<string>();
    for (const file of files) {
      const images = nodeImages(readFileSync(join(ROOT, file), 'utf8'));
      expect(images.length, file).toBeGreaterThan(0);
      for (const image of images) {
        expect(image, file).toMatch(new RegExp(`^node:${major}[.-][\\w.-]*@sha256:[0-9a-f]{64}$`));
        digests.add(image.split('@')[1] ?? '');
      }
    }
    expect(digests.size).toBe(1);
  });

  it.each(IMAGES)('%s names the CSMS repository as its source', (pkg) => {
    expect(dockerfile(pkg)).toContain(
      'LABEL org.opencontainers.image.source="https://github.com/EVtivity/evtivity-csms"\n',
    );
  });

  it('the database image runs migrations as the node user', () => {
    expect(runtimeStage(dockerfile('database'))).toMatch(/^USER node$/m);
  });

  it('copies scripts/ before an image builds lib with tsc, which compiles a test importing scripts/lib', () => {
    for (const pkg of IMAGES) {
      const text = dockerfile(pkg);
      const build = text.indexOf('npm run build --workspace=packages/lib');
      if (build === -1) continue;
      const copy = text.search(/^COPY scripts\/ scripts\/$/m);
      expect(copy, pkg).toBeGreaterThan(-1);
      expect(copy, pkg).toBeLessThan(build);
    }
  });

  // Security review PL-I1 and PL-I3.
  it('keeps the test-only e-invoice validator fetch out of every image', () => {
    const ignored = readFileSync(join(ROOT, '.dockerignore'), 'utf8').split('\n');
    expect(ignored).toContain('scripts/einvoice-validators.*');
  });

  it('removes the frontend PDF preview and its native canvas from the runtime images', () => {
    for (const pkg of IMAGES) {
      const runtime = runtimeStage(dockerfile(pkg));
      if (!/npm ci --omit=dev/.test(runtime)) continue;
      expect(runtime, pkg).toMatch(
        /^RUN npm ci --omit=dev[^\n]* && rm -rf node_modules\/pdfjs-dist node_modules\/@napi-rs$/m,
      );
    }
  });

  it('keeps local env files, seed configs and test certificates out of the build context', () => {
    const ignored = readFileSync(join(ROOT, '.dockerignore'), 'utf8').split('\n');
    // A package-level env file too.
    for (const pattern of [
      '**/.env',
      '**/.env.*',
      '**/seed.config.json',
      'packages/css/test-certs/',
    ]) {
      expect(ignored).toContain(pattern);
    }
  });

  it('gives the shared backend dev image the root rules, test certificates aside', () => {
    const rules = (file: string): string[] =>
      readFileSync(join(ROOT, file), 'utf8')
        .split('\n')
        .filter((line) => line !== '' && !line.startsWith('#'));
    expect(rules('docker/backend.Dockerfile.dev.dockerignore')).toEqual(
      rules('.dockerignore').filter((line) => line !== 'packages/css/test-certs/'),
    );
  });

  it('dockerignore excludes Playwright storage state and reports', () => {
    const ignored = readFileSync(join(ROOT, '.dockerignore'), 'utf8').split('\n');
    for (const pattern of ['**/e2e/.auth', '**/test-results', '**/playwright-report']) {
      expect(ignored).toContain(pattern);
    }
  });
});
