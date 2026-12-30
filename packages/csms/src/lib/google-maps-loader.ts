// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { importLibrary, setOptions } from '@googlemaps/js-api-loader';

let optionsSet = false;

/**
 * Loads one library of Google Maps. Every map of the dashboard loads through here: Google takes the key
 * once per page load, so a second map must not set the options again.
 */
export function importGoogleMapsLibrary(
  apiKey: string,
  name: 'maps',
): Promise<google.maps.MapsLibrary>;
export function importGoogleMapsLibrary(
  apiKey: string,
  name: 'marker',
): Promise<google.maps.MarkerLibrary>;
export function importGoogleMapsLibrary(
  apiKey: string,
  name: 'maps' | 'marker',
): Promise<google.maps.MapsLibrary | google.maps.MarkerLibrary> {
  if (!optionsSet) {
    setOptions({ key: apiKey, v: 'weekly', libraries: ['marker'] });
    optionsSet = true;
  }
  return importLibrary(name);
}
