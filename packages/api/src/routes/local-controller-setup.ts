// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { zodSchema } from '../lib/zod-schema.js';
import { errorWith, itemResponse } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { redeemSetupCode } from '../services/local-controller.service.js';

const setupBody = z.object({
  code: z.string().min(1).max(64).describe('The setup code of the controller page'),
});

const setupBundle = z
  .object({
    identity: z.string().describe('The OCPP identity of the controller'),
    csmsUrl: z.string().describe('The OCPP address of the CSMS (wss)'),
    csmsRootCaPem: z
      .string()
      .describe('The CA certificates the controller checks the CSMS against'),
    securityProfile: z.literal(2).describe('OCPP security profile'),
    password: z.string().describe('The new password of the controller, given out once'),
    dnsName: z.string().describe('The DNS name stations reach the controller under'),
    stationPort: z.number().int().describe('The port stations connect to'),
  })
  .loose();

/**
 * The public route the Local Controller installer calls with a setup code
 * (plan 2026-12-17-lc-native-installers, section 6). The code is the only
 * credential: 128 random bits, used once, 24 hours. No cookie is read, so there
 * is no CSRF surface; the access log redacts `code` and `password` by name.
 */
export function localControllerSetupRoutes(app: FastifyInstance): void {
  app.post(
    '/local-controller-setup',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['Stations'],
        summary: 'Exchange a local controller setup code for its settings',
        description:
          'Called by the Local Controller installer. Works once per code: the controller gets a new password and the old one stops working. Unknown, used, revoked and expired codes answer the same 404 SETUP_CODE_INVALID. 409 LOCAL_CONTROLLER_SETUP_UNAVAILABLE when the public OCPP address or the CSMS root CA is not set; the code then stays usable.',
        operationId: 'redeemLocalControllerSetupCode',
        security: [],
        body: zodSchema(setupBody),
        response: {
          200: itemResponse(setupBundle),
          400: errorWith('Local Controllers turned off', [ERROR_CODES.LOCAL_CONTROLLER_DISABLED]),
          404: errorWith('The code cannot be used', [ERROR_CODES.SETUP_CODE_INVALID]),
          409: errorWith('Setup codes are not available', [
            ERROR_CODES.LOCAL_CONTROLLER_SETUP_UNAVAILABLE,
          ]),
          429: errorWith('Too many attempts', [ERROR_CODES.RATE_LIMITED]),
        },
      },
    },
    async (request, reply) => {
      const { code } = request.body as z.infer<typeof setupBody>;
      const bundle = await redeemSetupCode(code, request.ip, request.log);
      await reply.header('cache-control', 'no-store').send(bundle);
    },
  );
}
