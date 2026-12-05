// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Card, CardContent } from '@/components/ui/card';
import { PageHeader } from '@/components/PageHeader';
import { AccountDataActions } from '@/components/account/AccountDataActions';

/** Account > Your Data: download a copy of the own data, or delete the account. */
export function AccountData(): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="space-y-4">
      <PageHeader title={t('accountData.title')} backTo="/account" />
      <Card>
        <CardContent className="pt-6">
          <AccountDataActions />
        </CardContent>
      </Card>
    </div>
  );
}
