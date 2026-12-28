// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { EntityLink } from '@/components/entity-link';
import { Gauge } from 'lucide-react';
import { buttonVariants } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/content-state';
import { PowerBar } from '@/components/load-management/PowerBar';
import { cn } from '@/lib/utils';
import {
  LAYOUT_CHIP_FRAME_CLASS,
  LAYOUT_CHIP_ICON_CLASS,
  LAYOUT_CHIP_ITEM_CLASS,
} from './layout-chip';
import type { HierarchyLinkNode } from './site-layout-links';
import type { LoadManagementStation } from './site-layout-data';
import { CloseIconButton } from '@/components/close-icon-button';
import { Tooltip } from '@/components/ui/tooltip';

/** The chip that opens the load management window, styled like the Live OCPP button. */
export function LayoutLoadButton({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const label = t('sites.layoutView.loadView.button');
  return (
    <Tooltip content={label}>
      <button
        type="button"
        className={cn(
          LAYOUT_CHIP_FRAME_CLASS,
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        )}
        aria-pressed={open}
        data-testid="layout-load-toggle"
        onClick={onToggle}
      >
        <span className={cn(LAYOUT_CHIP_ITEM_CLASS, open && 'bg-accent')}>
          <Gauge className={LAYOUT_CHIP_ICON_CLASS} aria-hidden="true" />
          <span className="max-sm:sr-only">{label}</span>
        </span>
      </button>
    </Tooltip>
  );
}

/** The stations of the window, only those on a circuit: the selected one alone, else all by OCPP id. */
export function loadWindowStations(
  stations: readonly LoadManagementStation[],
  focusId: string | null,
): LoadManagementStation[] {
  const onCircuit = stations.filter((s) => s.circuitId !== null);
  const focused = focusId == null ? [] : onCircuit.filter((s) => s.id === focusId);
  if (focused.length > 0) return focused;
  return onCircuit.sort((a, b) =>
    a.stationId.localeCompare(b.stationId, undefined, { numeric: true }),
  );
}

interface LayoutLoadWindowProps {
  /** Placement classes over the default top left place (the site layout designer moves it). */
  placementClassName?: string | undefined;
  siteId: string;
  stations: readonly LoadManagementStation[];
  roots: readonly HierarchyLinkNode[];
  /** The selected station's database id: the window shows it alone. */
  focusId: string | null;
  onClose: () => void;
}

/**
 * A simplified load management view over the 3D layout: the draw of each top
 * level transformer or panel against its capacity, then each station's draw,
 * allocated limit and maximum. Read only; the Load Management tab has the rest.
 */
export function LayoutLoadWindow({
  siteId,
  stations,
  roots,
  focusId,
  onClose,
  placementClassName,
}: LayoutLoadWindowProps): React.JSX.Element {
  const { t } = useTranslation();
  const titleId = useId();
  const shown = loadWindowStations(stations, focusId);
  const focused = shown.length === 1 && shown[0]?.id === focusId;
  return (
    <section
      aria-labelledby={titleId}
      data-testid="layout-load-window"
      data-stage-window
      className={cn(
        'pointer-events-auto absolute left-3 right-3 top-[5.5rem] z-[890] flex max-h-[calc(100%-6.5rem)] flex-col overflow-hidden rounded-lg border bg-card text-card-foreground shadow-lg sm:right-auto sm:w-[26rem] sm:max-w-[calc(100%-1.5rem)]',
        placementClassName,
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5">
        <h2 id={titleId} className="flex items-center gap-2 text-sm font-semibold">
          <Gauge className="h-4 w-4" aria-hidden="true" />
          {t('sites.layoutView.loadView.title')}
        </h2>
        <CloseIconButton title={t('sites.layoutView.loadView.close')} size="sm" onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-3">
        {!focused &&
          roots.map((node) => (
            <div key={node.id} data-testid={`layout-load-node-${node.id}`}>
              <PowerBar
                label={node.name}
                currentKw={node.currentDrawKw ?? 0}
                limitKw={node.maxContinuousKw}
                maxKw={node.maxContinuousKw}
              />
            </div>
          ))}
        {shown.length === 0 ? (
          <EmptyState>{t('sites.layoutView.loadView.noStations')}</EmptyState>
        ) : (
          shown.map((s) => (
            <div key={s.id} data-testid={`layout-load-station-${s.stationId}`}>
              <PowerBar
                label={s.stationId}
                currentKw={s.currentDrawKw}
                limitKw={s.allocatedLimitKw}
                maxKw={s.stationMaxKw ?? 0}
              />
            </div>
          ))
        )}
      </div>
      <div className="border-t px-3 py-2">
        <EntityLink
          fallback={null}
          to={`/sites/${siteId}?tab=load-management`}
          className={buttonVariants({ variant: 'link', size: 'xs' })}
        >
          {t('sites.layoutView.loadView.open')}
        </EntityLink>
      </div>
    </section>
  );
}
