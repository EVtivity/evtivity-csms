// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyRequest } from 'fastify';

/**
 * A route rate limit counted per signed-in operator or driver (else per IP)
 * over one minute (or `timeWindow`), for routes that render or build a file
 * on request. The limiter runs after the route's authentication, so the
 * caller is known.
 */
export function perUserRateLimit(scope: string, max: number, timeWindow = '1 minute') {
  return {
    max,
    timeWindow,
    keyGenerator: (request: FastifyRequest): string => {
      const user = request.user as { userId?: string; driverId?: string } | undefined;
      const caller =
        user?.userId != null
          ? `user:${user.userId}`
          : user?.driverId != null
            ? `driver:${user.driverId}`
            : `ip:${request.ip}`;
      return `${scope}:${caller}`;
    },
  };
}

/** The per-user limit of the invoice PDF and e-invoice downloads (security review OO-L1, PP-I2). */
export const INVOICE_DOWNLOADS_PER_MINUTE = 30;
