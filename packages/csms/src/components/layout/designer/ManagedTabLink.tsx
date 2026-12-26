// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The way from the drawing to the tab of the site where chargers or power
// equipment are added and deleted. Shows nothing to a viewer who may not open it.

import { useTranslation } from 'react-i18next';
import { SquareArrowOutUpRight } from 'lucide-react';
import { EntityLink } from '@/components/entity-link';
import { buttonVariants } from '@/components/ui/button';

export type ManagedTab = 'stations' | 'load-management';

export function ManagedTabLink({
  siteId,
  tab,
}: {
  siteId: string;
  tab: ManagedTab;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <EntityLink
      to={`/sites/${encodeURIComponent(siteId)}?tab=${tab}`}
      className={buttonVariants({ variant: 'link', size: 'touch' })}
      fallback={null}
    >
      <SquareArrowOutUpRight className="h-4 w-4" aria-hidden="true" />
      {t(tab === 'stations' ? 'nav.stations' : 'sites.loadManagement')}
    </EntityLink>
  );
}
