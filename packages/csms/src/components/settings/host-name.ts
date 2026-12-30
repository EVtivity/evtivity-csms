// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';

/** Why a server host cannot be saved: it is a name or an IP address, no web address and no port. */
export function hostNameError(host: string, t: TFunction): string | undefined {
  const value = host.trim();
  // One colon separates a port; an IPv6 address has more.
  const valid = /^[A-Za-z0-9.:[\]-]*$/.test(value) && value.split(':').length !== 2;
  return valid ? undefined : t('validation.hostName');
}
