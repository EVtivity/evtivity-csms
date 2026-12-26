// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** `btoa` alone throws for a character outside Latin-1, such as 充 in a title. */
function base64Utf8(text: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * The SVG drawn in the center of station QR codes (`company.qrCodeIcon`). Read from
 * the public branding endpoint, so it works without settings permissions.
 */
export function useQrIcon(): { svgDataUri: string | null } {
  const { data: branding } = useQuery({
    queryKey: ['branding'],
    queryFn: () => api.get<Record<string, string>>('/v1/portal/branding'),
  });

  const svg = branding?.['qrCodeIcon'];
  if (typeof svg !== 'string' || svg === '') {
    return { svgDataUri: null };
  }

  return { svgDataUri: `data:image/svg+xml;base64,${base64Utf8(svg)}` };
}
