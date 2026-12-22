// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { getMobileAppLinkConfig } from '@evtivity/database';
import type { MobileAppLinkConfig } from '@evtivity/lib';
import { zodSchema } from '../lib/zod-schema.js';
import { sendRouteNotFound } from '../lib/framework-error.js';

/**
 * Portal paths that open the operator's mobile app (owner decision 2026-12-18):
 * the dynamic QR code (`/qr/...`, OCPP 2.1 C25) and the static charger link
 * (`/charge/...`). Every other portal path stays in the browser.
 */
export const APP_LINK_PATHS = ['/qr/*', '/charge/*'] as const;

/** iOS apple-app-site-association body for the listed app ids. */
export function appleAppSiteAssociation(config: MobileAppLinkConfig): Record<string, unknown> {
  return {
    applinks: {
      details: [
        {
          appIDs: config.iosAppIds,
          components: APP_LINK_PATHS.map((path) => ({ '/': path })),
        },
      ],
    },
  };
}

/** Android Digital Asset Links body for the listed packages. */
export function assetLinks(config: MobileAppLinkConfig): Record<string, unknown>[] {
  return config.androidAppLinks.map((link) => ({
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: link.packageName,
      sha256_cert_fingerprints: link.sha256CertFingerprints,
    },
  }));
}

// Short public cache: Apple's CDN and Android verification fetch rarely, and a
// settings change shows within minutes.
const CACHE_CONTROL = 'public, max-age=300';

const notConfigured = z.object({
  error: z.string().describe('Error message'),
  code: z.string().describe('NOT_FOUND while no app build is listed'),
});

const appleAppSiteAssociationResponse = z
  .object({
    applinks: z
      .object({
        details: z
          .array(
            z
              .object({
                appIDs: z
                  .array(z.string())
                  .describe('iOS app ids (<Apple team id>.<bundle id>) from mobile.app.iosAppIds'),
                components: z
                  .array(
                    z
                      .object({ '/': z.string().describe('Path pattern that opens the app') })
                      .loose(),
                  )
                  .describe('Portal paths that open the app: /qr/* and /charge/*'),
              })
              .loose(),
          )
          .describe('One entry for every listed iOS build'),
      })
      .loose()
      .describe('Universal Links section'),
  })
  .loose();

const assetLinksResponse = z.array(
  z
    .object({
      relation: z.array(z.string()).describe('Always delegate_permission/common.handle_all_urls'),
      target: z
        .object({
          namespace: z.string().describe('Always android_app'),
          package_name: z.string().describe('Android application id'),
          sha256_cert_fingerprints: z
            .array(z.string())
            .describe('SHA-256 fingerprints of the signing certificates'),
        })
        .loose()
        .describe('The Android build'),
    })
    .loose(),
);

function sendJson(reply: FastifyReply, body: unknown): FastifyReply {
  return reply
    .header('Cache-Control', CACHE_CONTROL)
    .type('application/json; charset=utf-8')
    .send(body);
}

/**
 * The two association files the phone checks before a portal link opens the
 * app (iOS Universal Links, Android App Links), built from the deployment
 * settings `mobile.app.iosAppIds` and `mobile.app.androidAppLinks`. The portal
 * host forwards `/.well-known/<file>` here. While a list is empty the file
 * answers 404, so the phone opens the portal in the browser.
 */
export function wellKnownRoutes(app: FastifyInstance): void {
  app.get(
    '/.well-known/apple-app-site-association',
    {
      schema: {
        tags: ['Mobile App Links'],
        summary: 'iOS Universal Links association file of the portal domain',
        description:
          'Lists the iOS app builds (mobile.app.iosAppIds) that open portal links under /qr/ and /charge/. 404 while no build is listed.',
        operationId: 'getAppleAppSiteAssociation',
        security: [],
        response: {
          200: zodSchema(appleAppSiteAssociationResponse),
          404: zodSchema(notConfigured),
        },
      },
    },
    async (request, reply) => {
      const config = await getMobileAppLinkConfig();
      if (config.iosAppIds.length === 0) {
        sendRouteNotFound(request, reply);
        return reply;
      }
      return sendJson(reply, appleAppSiteAssociation(config));
    },
  );

  app.get(
    '/.well-known/assetlinks.json',
    {
      schema: {
        tags: ['Mobile App Links'],
        summary: 'Android App Links association file of the portal domain',
        description:
          'Lists the Android app builds and signing certificate fingerprints (mobile.app.androidAppLinks) that open portal links. 404 while no build is listed.',
        operationId: 'getAndroidAssetLinks',
        security: [],
        response: {
          200: zodSchema(assetLinksResponse),
          404: zodSchema(notConfigured),
        },
      },
    },
    async (request, reply) => {
      const config = await getMobileAppLinkConfig();
      if (config.androidAppLinks.length === 0) {
        sendRouteNotFound(request, reply);
        return reply;
      }
      return sendJson(reply, assetLinks(config));
    },
  );
}
