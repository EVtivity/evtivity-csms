// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useEntityNeighbors } from '@/hooks/use-entity-neighbors';
import { PrevNextButtons } from '@/components/ui/prev-next-buttons';

interface EntityNavButtonsProps {
  /** API resource segment for the neighbors endpoint, e.g. 'sites' or 'ocpi/partners'. */
  resource: string;
  /** Frontend detail route prefix, e.g. '/sites' or '/roaming/partners'. */
  basePath: string;
  currentId: string | undefined;
}

/** The search param of a detail page's tab (`useTab` default). */
const DETAIL_TAB_PARAM = 'tab';

/**
 * A neighbor's detail path. The open tab goes along, so Prev and Next keep it
 * (a tab the neighbor lacks shows the first tab, see `Tabs`).
 */
function neighborPath(basePath: string, id: string, tab: string | null): string {
  const path = `${basePath}/${id}`;
  if (tab == null || tab === '') return path;
  return `${path}?${new URLSearchParams({ [DETAIL_TAB_PARAM]: tab }).toString()}`;
}

export function EntityNavButtons({
  resource,
  basePath,
  currentId,
}: EntityNavButtonsProps): React.JSX.Element {
  const { t } = useTranslation();
  const { prevId, nextId } = useEntityNeighbors(resource, currentId);
  const [searchParams] = useSearchParams();
  const tab = searchParams.get(DETAIL_TAB_PARAM);

  return (
    <PrevNextButtons
      variant="header"
      className="ml-auto"
      prevLabel={t('common.prev')}
      nextLabel={t('common.next')}
      prevTo={prevId != null ? neighborPath(basePath, prevId, tab) : null}
      nextTo={nextId != null ? neighborPath(basePath, nextId, tab) : null}
    />
  );
}
