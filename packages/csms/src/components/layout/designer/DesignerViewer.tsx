// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The saved layout design of a site, read only and without the designer's
// toolbars: the first floor as the designer's scene draws it (its elements,
// equipment, station and controller styles), or the generated drawing when
// the site has no saved design. The Dashboard Site Layout card shows it.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import type { DesignDraft, DesignFloor } from '@evtivity/lib/site-layout-design';
import { LoadingLogo } from '@/components/loading-logo';
import { cn } from '@/lib/utils';
import SiteLayout3D from '../SiteLayout3D';
import type { LayoutTerminal } from '../layout-terminals';
import type { LayoutInsight, LoadManagementStation } from '../site-layout-data';
import type { SceneController } from '../site-layout-scene-types';
import { fetchSiteLayoutDesign, siteLayoutDesignKey } from './design-api';
import { openingDraft, type ServerDesign } from './design-open';
import { layoutForType } from '@evtivity/lib/site-layout-generate';
import type { DesignerSite } from './designer-site';
import {
  floorPanelPoints,
  useDesignedScene,
  useSceneStyles,
  useSiteDesign,
} from './use-designed-scene';

/** A design that could not be read draws the generated layout. */
const NO_DESIGN: ServerDesign = { revision: 0, document: null };
const NO_FLOORS: readonly DesignFloor[] = [];
const NO_CONTROLLERS: readonly SceneController[] = [];

export interface DesignerViewerProps {
  siteId: string;
  site: DesignerSite;
  terminals: ReadonlyMap<string, readonly LayoutTerminal[]>;
  insights: ReadonlyMap<string, readonly LayoutInsight[]>;
  loadManaged: boolean;
  currentDrawKw: (stationId: string) => number | undefined;
  allocatedLimitKw: (stationId: string) => number | null | undefined;
  /** The load management stations, for the most a charger can draw; not the window with their bars. */
  powerStations?: readonly LoadManagementStation[] | undefined;
  stageClassName: string;
  /** False while the stage is off screen: the scene pauses. */
  active: boolean;
  fitKey: number;
  onUnavailable: () => void;
}

export function DesignerViewer({
  siteId,
  site,
  terminals,
  insights,
  loadManaged,
  currentDrawKw,
  allocatedLimitKw,
  powerStations,
  stageClassName,
  active,
  fitKey,
  onUnavailable,
}: DesignerViewerProps): React.JSX.Element {
  const { t } = useTranslation();
  const design = useQuery({
    queryKey: siteLayoutDesignKey(siteId),
    queryFn: () => fetchSiteLayoutDesign(siteId),
  });
  useEffect(() => {
    if (design.isLoadingError) {
      console.warn(
        'Loading the saved site layout failed, showing the generated layout',
        design.error,
      );
    }
  }, [design.isLoadingError, design.error]);
  const server: ServerDesign | undefined =
    design.data ?? (design.isLoadingError ? NO_DESIGN : undefined);

  // The design opens once per site and saved design: a live station update
  // gives a new site object and must not open it again.
  const siteRef = useRef(site);
  useEffect(() => {
    siteRef.current = site;
  }, [site]);
  const [opened, setOpened] = useState<{ siteId: string; draft: DesignDraft } | null>(null);
  useEffect(() => {
    if (server == null) return;
    const s = siteRef.current;
    const { draft } = openingDraft(
      server,
      null,
      `site:${siteId}`,
      () => layoutForType(s, s.ownType).floors,
    );
    setOpened({ siteId, draft });
  }, [server, siteId]);

  const { layout, held, draft } = useSiteDesign(
    site,
    opened?.siteId === siteId ? opened.draft : null,
  );
  const floor = draft?.floors[0] ?? null;
  const { styles, sceneControllers } = useSceneStyles(site, layout, draft, t);
  const scene = useDesignedScene(layout, floor, draft?.floors ?? NO_FLOORS);
  const panelPoints = useMemo(() => floorPanelPoints(floor), [floor]);

  if (draft == null || floor == null) {
    return (
      <div
        data-testid="designer-viewer-loading"
        className={cn('flex w-full items-center justify-center', stageClassName)}
      >
        <LoadingLogo size="inline" label={t('sites.layoutView.loading3d')} />
      </div>
    );
  }
  return (
    <SiteLayout3D
      key={`${siteId}:${floor.id}`}
      stations={scene.stations}
      settings={scene.settings}
      terminals={terminals}
      hierarchy={scene.home ? site.hierarchy : null}
      equipment={site.equipment}
      loadManaged={loadManaged}
      logoUrl={site.logoUrl}
      region={site.region}
      roadSigns={site.roadSigns}
      california={site.california}
      insights={insights}
      viewOnly
      pageScroll
      cameraView="front"
      stageClassName={stageClassName}
      active={active}
      fitKey={fitKey}
      currentDrawKw={currentDrawKw}
      allocatedLimitKw={allocatedLimitKw}
      powerStations={powerStations}
      onUnavailable={onUnavailable}
      designed={scene.designed}
      stationPoses={scene.stationPoses}
      accessibleHolders={held?.accessible}
      groundSettings={layout.ground}
      chargerStyles={styles.chargerStyles}
      controllers={scene.home ? sceneControllers : NO_CONTROLLERS}
      panelPoints={panelPoints}
    />
  );
}
