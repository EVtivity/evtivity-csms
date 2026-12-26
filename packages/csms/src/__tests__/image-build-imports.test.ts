// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';

// The images of the dashboard and the portal hold no other app, and their build type checks the
// tests too: a relative import of another package fails the image and nothing before it. Text read
// with ?raw is typed by Vite, so it needs no file there. Other files are read with import.meta.glob.
const SOURCES: Record<string, Record<string, string>> = {
  csms: import.meta.glob<string>('../**/*.{ts,tsx}', {
    eager: true,
    query: '?raw',
    import: 'default',
  }),
  portal: import.meta.glob<string>('../../../portal/src/**/*.{ts,tsx}', {
    eager: true,
    query: '?raw',
    import: 'default',
  }),
};
const IMPORT =
  /^(?:import|export|\} from)\b.*?['"](\.{1,2}\/[^'"]+)['"]|\bimport\(['"](\.{1,2}\/[^'"]+)['"]/gm;
const HERE = '/packages/csms/src/__tests__/';

/** The path of a file as the package root sees it, from the path the glob gave. */
const absolute = (path: string, from = HERE): string => new URL(path, `file://${from}`).pathname;

function outside(app: string): string[] {
  return Object.entries(SOURCES[app] ?? {}).flatMap(([glob, text]) => {
    const file = absolute(glob);
    return [...text.matchAll(IMPORT)]
      .map((match) => match[1] ?? match[2] ?? '')
      .filter((path) => !path.endsWith('?raw'))
      .filter((path) => !absolute(path, file).startsWith(`/packages/${app}/`))
      .map((path) => `${file}: ${path}`);
  });
}

describe('imports an image build cannot find', () => {
  it.each(['csms', 'portal'])('%s imports no file of another package', (app) => {
    expect(Object.keys(SOURCES[app] ?? {}).length).toBeGreaterThan(100);
    expect(outside(app)).toEqual([]);
  });
});
