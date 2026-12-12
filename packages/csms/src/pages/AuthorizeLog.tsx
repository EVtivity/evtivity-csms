// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { AuthorizeLogView } from '@/components/AuthorizeLogView';

export function AuthorizeLog(): React.JSX.Element {
  const { t } = useTranslation();

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('tokens.authorizeLog')}
        subtitle={t('tokens.authorizeLogDescription')}
      />

      <AuthorizeLogView />
    </div>
  );
}
