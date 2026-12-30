// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const maps = vi.hoisted(() => ({ settings: undefined as { apiKey: string } | undefined }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@googlemaps/js-api-loader', () => ({ setOptions: vi.fn(), importLibrary: vi.fn() }));
vi.mock('@/hooks/use-google-maps-settings', () => ({
  useGoogleMapsSettings: () => ({ data: maps.settings }),
}));

import { GoogleMapPicker } from '../GoogleMapPicker';

afterEach(cleanup);

it.each([
  ['before the settings are read', undefined],
  ['while no key is stored', { apiKey: '' }],
])('says where to add the key %s, and loads nothing from Google', async (_when, settings) => {
  const { importLibrary } = await import('@googlemaps/js-api-loader');
  maps.settings = settings;
  render(<GoogleMapPicker latitude="" longitude="" onLocationChange={vi.fn()} />);
  expect(screen.getByText('settings.googleMapsPickerNeedsKey')).toBeTruthy();
  expect(importLibrary).not.toHaveBeenCalled();
});
