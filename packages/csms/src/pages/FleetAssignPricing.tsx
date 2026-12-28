// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AssignPricingGroupPage } from '@/components/pricing/AssignPricingGroupPage';
import { useHasCompanyWidePermission } from '@/lib/auth';

export function FleetAssignPricing(): React.JSX.Element {
  return (
    <AssignPricingGroupPage
      resource="fleets"
      canAssign={useHasCompanyWidePermission('fleets:write')}
    />
  );
}
