// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The TLS policy of the OCPP TLS listener (security profiles 2 and 3), set in code so a
// runtime default or a NODE_OPTIONS flag cannot widen it (review OO-L1).

/** OCPP 2.0.1 and 2.1 A00.FR.313 and the 1.6 security whitepaper: TLS 1.2 or above only. */
export const OCPP_TLS_MIN_VERSION = 'TLSv1.2';

/**
 * The cipher suites the listener offers, in order of preference (OpenSSL names).
 *
 * Required: OCPP 2.0.1 and 2.1 A00.FR.318 and the OCPP 1.6 security whitepaper
 * edition 4 A00.FR.317 and A00.FR.421 name the same four suites every CSMS supports:
 * TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256, TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384,
 * TLS_RSA_WITH_AES_128_GCM_SHA256 and TLS_RSA_WITH_AES_256_GCM_SHA384. A station
 * supports one pair of them (A00.FR.319, 1.6 A00.FR.318), so all four stay.
 *
 * Added: the TLS 1.3 suites and the ECDHE AEAD suites for an RSA server certificate and
 * ChaCha20-Poly1305, all with forward secrecy and preferred over the static RSA pair.
 *
 * Left out: every CBC suite with a SHA-1 or SHA-2 MAC (A00.FR.320 forbids primitives
 * unsuitable for legacy use; the 1.6 whitepaper edition 4 removed
 * TLS_RSA_WITH_AES_128_CBC_SHA), CCM, ARIA, Camellia, DHE without parameters, and
 * every anonymous, export, NULL or RC4 suite.
 */
export const OCPP_TLS_CIPHERS = [
  // TLS 1.3
  'TLS_AES_256_GCM_SHA384',
  'TLS_CHACHA20_POLY1305_SHA256',
  'TLS_AES_128_GCM_SHA256',
  // TLS 1.2, ECDHE with an ECDSA certificate (the first two are OCPP required)
  'ECDHE-ECDSA-AES128-GCM-SHA256',
  'ECDHE-ECDSA-AES256-GCM-SHA384',
  'ECDHE-ECDSA-CHACHA20-POLY1305',
  // TLS 1.2, ECDHE with an RSA certificate
  'ECDHE-RSA-AES128-GCM-SHA256',
  'ECDHE-RSA-AES256-GCM-SHA384',
  'ECDHE-RSA-CHACHA20-POLY1305',
  // TLS 1.2, static RSA (OCPP required, no forward secrecy: last)
  'AES128-GCM-SHA256',
  'AES256-GCM-SHA384',
].join(':');
