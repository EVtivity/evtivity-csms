// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { JWT } from 'google-auth-library';
import { createLogger, tryParseJson } from '@evtivity/lib';

const logger = createLogger('device-attestation');

export interface PlayIntegrityConfig {
  packageName: string;
  serviceAccountJson: string;
  cloudProjectNumber: string;
}

export interface PlayIntegrityResult {
  ok: boolean;
}

interface TokenPayloadExternal {
  requestDetails?: {
    requestPackageName?: string;
    nonce?: string;
    timestampMillis?: string;
  };
  appIntegrity?: {
    appRecognitionVerdict?: string;
    packageName?: string;
  };
  deviceIntegrity?: {
    deviceRecognitionVerdict?: string[];
  };
}

// The decode endpoint accepts the integrity token only over a service-account
// credential scoped to playintegrity. The token is single-use and decoded
// server-side; the device never sees the verdict.
const SCOPE = 'https://www.googleapis.com/auth/playintegrity';

// Validates a Google Play Integrity token produced by the Android client for
// the issued challenge. Stateless: no per-device key is stored. Classic request
// flow, so the verdict carries back the nonce we issued.
export async function verifyPlayIntegrity(
  integrityToken: string,
  expectedNonce: string,
  cfg: PlayIntegrityConfig,
): Promise<PlayIntegrityResult> {
  const credentials = tryParseJson(cfg.serviceAccountJson);
  if (credentials == null || typeof credentials !== 'object' || Array.isArray(credentials)) {
    logger.error(
      { key: 'mobile.attestation.android.serviceAccountEnc' },
      'Play Integrity service account is not a JSON object, refusing the request',
    );
    return { ok: false };
  }
  // Only a service account key is taken: a JWT client signs with its email and key, so no
  // other credential type in the stored JSON (an external account, say) is ever loaded.
  const { client_email: email, private_key: key } = credentials as Record<string, unknown>;
  if (typeof email !== 'string' || email === '' || typeof key !== 'string' || key === '') {
    logger.error(
      { key: 'mobile.attestation.android.serviceAccountEnc' },
      'Play Integrity service account has no client_email or private_key, refusing the request',
    );
    return { ok: false };
  }
  try {
    const client = new JWT({ email, key, scopes: [SCOPE] });
    const url = `https://playintegrity.googleapis.com/v1/${encodeURIComponent(
      cfg.packageName,
    )}:decodeIntegrityToken`;
    const res = await client.request<{ tokenPayloadExternal?: TokenPayloadExternal }>({
      url,
      method: 'POST',
      data: { integrity_token: integrityToken },
    });

    const payload = res.data.tokenPayloadExternal;
    if (payload == null) return { ok: false };

    const rd = payload.requestDetails;
    if (rd?.nonce !== expectedNonce) return { ok: false };
    if (rd.requestPackageName !== cfg.packageName) return { ok: false };
    if (payload.appIntegrity?.appRecognitionVerdict !== 'PLAY_RECOGNIZED') return { ok: false };

    const deviceVerdicts = payload.deviceIntegrity?.deviceRecognitionVerdict ?? [];
    if (!deviceVerdicts.includes('MEETS_DEVICE_INTEGRITY')) return { ok: false };

    return { ok: true };
  } catch (err) {
    // Log the message only: a Google client error carries the request config,
    // which holds the access token.
    logger.warn(
      { error: err instanceof Error ? err.message : String(err), packageName: cfg.packageName },
      'Play Integrity verification failed, refusing the request',
    );
    return { ok: false };
  }
}
