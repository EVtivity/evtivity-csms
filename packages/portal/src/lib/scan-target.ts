// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The page of this portal a scanned code leads to, null for a code that names no charger.
 * A printed code holds the link of a charger (https://host/charge/CS-0439/1, or without the
 * port), the code on a screen one with a password that is good once
 * (https://host/qr/CS-0439/1/<password>/v1?maxcost=5), which its own page checks first.
 */
export function scanTarget(raw: string): string | null {
  const url = URL.parse(raw.trim());
  // Not a full URL: the decoded text is a path.
  const [path = '', query] =
    url != null ? [url.pathname, url.search.slice(1)] : raw.trim().split('?');
  const segments = path.split('/').filter(Boolean);
  const start = segments[0] === 'web' ? 1 : 0;
  if (segments[start] === 'qr') {
    if (segments.length < start + 2) return null;
    return `/${segments.slice(start).join('/')}${query != null && query !== '' ? `?${query}` : ''}`;
  }
  const chargeIndex = segments.indexOf('charge');
  // Only a bare station ID leads to a charger without `charge`: any other link is not ours.
  if (chargeIndex === -1 && (url != null || segments.length !== 1)) return null;
  const [stationId, evseId] = segments.slice(chargeIndex + 1);
  if (stationId == null) return null;
  return `/start/${stationId}${evseId != null ? `?evse=${evseId}` : ''}`;
}
