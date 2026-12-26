// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createPageAccount } from '@evtivity/lib/page-account';

/** The operator this tab was loaded for; the auth store keeps it. */
export const pageAccount = createPageAccount('csms_account');
