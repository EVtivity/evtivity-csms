// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A css_commands action the API sends to ask whether the simulator deployment
// holds a security profile 3 client certificate and key of its own (from env),
// which the API cannot see. The result data is { available: boolean }.
export const SIMULATOR_CLIENT_CERTIFICATE_PROBE = 'clientCertificateStatus';
