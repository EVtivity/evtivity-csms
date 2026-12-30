// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it, vi } from 'vitest';

const google = vi.hoisted(() => ({ setOptions: vi.fn(), importLibrary: vi.fn() }));
vi.mock('@googlemaps/js-api-loader', () => google);

import { importGoogleMapsLibrary } from '../google-maps-loader';

it('gives Google the key once for all maps, and asks for no library the maps do not use', () => {
  void importGoogleMapsLibrary('key-1', 'maps');
  void importGoogleMapsLibrary('key-1', 'marker');
  expect(google.setOptions.mock.calls).toEqual([
    [{ key: 'key-1', v: 'weekly', libraries: ['marker'] }],
  ]);
  expect(google.importLibrary.mock.calls).toEqual([['maps'], ['marker']]);
});

it('no other file of the dashboard loads Google Maps on its own', () => {
  const sources = import.meta.glob<string>('/src/**/*.{ts,tsx}', {
    query: '?raw',
    import: 'default',
    eager: true,
  });
  const users = Object.entries(sources)
    .filter(([path, text]) => !path.includes('__tests__') && text.includes('js-api-loader'))
    .map(([path]) => path);
  expect(users).toEqual(['/src/lib/google-maps-loader.ts']);
});
