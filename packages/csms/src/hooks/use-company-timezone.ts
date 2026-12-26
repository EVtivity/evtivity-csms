// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useUserTimezone } from '@/lib/timezone';

/**
 * The company time zone (`system.timezone`): the day of a payment, a refund or an invoice
 * is a day there, whoever records it. The user's own zone only while it loads.
 */
export function useCompanyTimezone(): string {
  const own = useUserTimezone();
  const { data: branding } = useQuery({
    queryKey: ['branding'],
    queryFn: () => api.get<Record<string, string>>('/v1/portal/branding'),
  });
  const zone = branding?.['timezone'];
  return zone != null && zone !== '' ? zone : own;
}
