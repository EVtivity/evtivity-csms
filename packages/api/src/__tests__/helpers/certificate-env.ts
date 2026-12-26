// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The OCPP package reads its configuration when it loads. The certificate work needs no
// database: the client connects at its first query.
process.env['OCPP_PORT'] = '3003';
process.env['DATABASE_URL'] ??= 'postgres://none:none@127.0.0.1:1/none';
