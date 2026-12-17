// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { buttonVariants } from '@/components/ui/button';
import { CardFooter } from '@/components/ui/card';
import { EntityLink } from '@/components/entity-link';

/** The View Worker Logs link under a Dashboard worker item. */
export function WorkerLogsFooter({ to }: { to: string }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <CardFooter variant="divided">
      <EntityLink to={to} className={buttonVariants({ variant: 'link', size: 'xs' })}>
        {t('dashboard.worker.viewWorkerLogs')}
      </EntityLink>
    </CardFooter>
  );
}
