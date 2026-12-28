// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { OPERATOR_STATUS_LABELS } from '@evtivity/lib/charger-status';
import type en from './locales/en.json';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: {
      translation: typeof en & { status: (typeof OPERATOR_STATUS_LABELS)['en'] };
    };
  }
}
