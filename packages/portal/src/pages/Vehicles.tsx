// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { PageHeader } from '@/components/PageHeader';
import { AccountVehicles } from '@/components/account/AccountVehicles';

export function Vehicles(): React.JSX.Element {
  const { t } = useTranslation();

  return (
    <div className="space-y-4">
      <PageHeader title={t('account.vehicles')} fallbackTo="/account" />
      <AccountVehicles />
    </div>
  );
}
