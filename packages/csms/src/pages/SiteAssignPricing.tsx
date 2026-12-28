// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AssignPricingGroupPage } from '@/components/pricing/AssignPricingGroupPage';
import { useHasPermission } from '@/lib/auth';

export function SiteAssignPricing(): React.JSX.Element {
  return <AssignPricingGroupPage resource="sites" canAssign={useHasPermission('sites:write')} />;
}
