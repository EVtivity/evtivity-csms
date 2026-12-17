// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PORTAL_BASE_URL } from '@/lib/config';

/**
 * The driver portal address links are built from: the `portalUrl` of the
 * public branding (Settings > Company > Portal URL, else the PORTAL_URL the
 * API runs with), and the runtime config until branding loads or when it fails.
 */
export function usePortalBaseUrl(): string {
  const { data: branding } = useQuery({
    queryKey: ['branding'],
    queryFn: () => api.get<Record<string, string>>('/v1/portal/branding'),
  });
  const portalUrl = branding?.['portalUrl'];
  return typeof portalUrl === 'string' && portalUrl.trim() !== ''
    ? portalUrl.trim().replace(/\/+$/, '')
    : PORTAL_BASE_URL;
}
