// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { SegmentedControlOption } from '@/components/ui/segmented-control';

/** The OCPP versions a configuration or smart charging template targets. */
export type TemplateOcppVersionChoice = '2.1' | '1.6';

/** The options of the OCPP version picker of the template forms (a segmented control). */
export const OCPP_VERSION_OPTIONS: readonly SegmentedControlOption<TemplateOcppVersionChoice>[] = [
  { value: '2.1', label: 'OCPP 2.1' },
  { value: '1.6', label: 'OCPP 1.6' },
];
