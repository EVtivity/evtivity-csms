// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Browser at the left of the designer (Fusion
// 360, an exception to the no item lists rule of the same day): the floors
// (show, rename, move up or down, remove, add), the shown floor's plan, its
// layers with an eye each and their items, its equipment and its groups. Its
// station list is the one of the stage: every charger with its live state and
// a search, a click turns to it.
// Click an item to select it (a charger with its spaces, a group whole),
// double-click to look at it; the lock locks it in place.

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Tooltip } from '@/components/ui/tooltip';
import { LayoutStationList } from '../LayoutStationList';
import type { LayoutStation } from '../StationCard';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FileImage,
  Group,
  Layers,
  Lock,
  LockOpen,
  PanelLeftClose,
  Palette,
  Plus,
  Router,
  Trash2,
  Zap,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { cn } from '@/lib/utils';
import { FloorRenameField } from './FloorRenameField';
import { LAYER_ICON } from './ToolButton';
import {
  KINDS,
  stationIdOfViewId,
  LAYERS,
  type Layer,
  type DesignFloor,
  type EquipmentKind,
} from '@evtivity/lib/site-layout-design';
import { itemsOf, type FloorItem } from './edit-ops';

/** Items shown under one folder; the rest are counted. */
const FOLDER_ITEMS = 300;
const EQUIPMENT_ORDER: readonly EquipmentKind[] = [
  'station',
  'transformer',
  'panel',
  'battery',
  'solar_canopy',
];

type BrowserKey =
  | 'label'
  | 'close'
  | 'addFloor'
  | 'floors'
  | 'floorUp'
  | 'floorDown'
  | 'removeFloor'
  | 'floorHint'
  | 'plan'
  | 'layers'
  | 'hide'
  | 'show'
  | 'equipment'
  | 'groups'
  | 'group'
  | 'lock'
  | 'unlock'
  | 'more'
  | 'kinds.station'
  | 'kinds.transformer'
  | 'kinds.panel'
  | 'kinds.battery'
  | 'kinds.solar_canopy'
  | 'stations'
  | 'notShown';

/** A station or Local Controller of the site, with the name of its picked style. */
export interface BrowserComponent {
  id: string;
  name: string;
  styleName: string;
}

export interface DesignerBrowserProps {
  /** The phone layout's drawer: wider, for the 44 px row buttons a finger needs. */
  drawer?: boolean;
  title: string;
  floors: readonly DesignFloor[];
  current: number;
  onShowFloor: (index: number) => void;
  onAddFloor: () => void;
  onRenameFloor: (index: number, name: string) => void;
  onSwapFloors: (a: number, b: number) => void;
  onRemoveFloor: (index: number) => void;
  /** The shown floor, its panels included. */
  floor: DesignFloor;
  hidden: ReadonlySet<Layer>;
  onLayer: (layer: Layer, shown: boolean) => void;
  plan: { locked: boolean } | null;
  onPlanLock: () => void;
  onPlanRemove: () => void;
  selection: readonly string[];
  onSelect: (ids: string[]) => void;
  onLookAt: (id: string) => void;
  onPin: (id: string, on: boolean) => void;
  nameOf: (id: string, item: FloorItem) => string;
  onClose: () => void;
  /** The site's chargers on every floor, with their live state (one list, with a search). */
  stations: readonly LayoutStation[];
  currentDrawKw: (stationId: string) => number | undefined;
  /** A station picked in the list: turns to it, on the floor that holds it. */
  onStation: (viewId: string) => void;
  /** The name of each station's picked style. */
  stationStyles: readonly BrowserComponent[];
  /** The site's Local Controllers, under the stations. */
  controllers: readonly BrowserComponent[];
  /** A Local Controller picked in the list: turns to it. */
  onController: (id: string) => void;
  /** The stations the saved layout does not hold yet (`NewStationMarks`). */
  newStations: ReadonlySet<string>;
  /** Opens the style picker of a station or controller. */
  onStyle: (kind: 'station' | 'controller', id: string) => void;
  /** The station or controller whose picker is open. */
  styling: string | null;
  /** View mode: the floors, plan, locks and styles show without their change actions. */
  readOnly?: boolean;
}

function Row({
  depth,
  name,
  open,
  onToggle,
  children,
  selected = false,
  actions,
}: {
  depth: number;
  /** The row's name, for its expand button. */
  name?: string | undefined;
  open?: boolean | undefined;
  onToggle?: (() => void) | undefined;
  children: React.ReactNode;
  selected?: boolean | undefined;
  actions?: React.ReactNode;
}): React.JSX.Element {
  const Chevron = open === true ? ChevronDown : ChevronRight;
  return (
    <div
      className={cn(
        'group flex min-w-0 items-center gap-1.5 rounded-sm py-1 pr-1.5 text-sm hover:bg-accent pointer-coarse:min-h-11',
        selected && 'bg-primary/10 text-link',
      )}
      style={{ paddingLeft: 4 + depth * 14 }}
    >
      {onToggle != null ? (
        <button
          type="button"
          aria-expanded={open === true}
          aria-label={name}
          className="flex shrink-0 items-center rounded-sm p-0.5 text-muted-foreground pointer-coarse:size-11 pointer-coarse:justify-center focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
          onClick={onToggle}
        >
          <Chevron className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      ) : (
        <span className="w-4.5 shrink-0 pointer-coarse:w-11" aria-hidden="true" />
      )}
      <div className="flex min-w-0 flex-1 items-center gap-1.5 pointer-coarse:self-stretch">
        {children}
      </div>
      {actions != null && <div className="flex shrink-0 items-center">{actions}</div>}
    </div>
  );
}

function IconAction({
  label,
  icon: Icon,
  onClick,
  pressed,
  hint,
  reason,
}: {
  /** Why the action is off now. */
  reason?: string | null;
  label: string;
  /** The tooltip, when it says more than the label. */
  hint?: string | undefined;
  icon: typeof Eye;
  onClick: () => void;
  pressed?: boolean;
}): React.JSX.Element {
  const button = (
    <button
      type="button"
      aria-label={label}
      disabled={reason != null}
      {...(pressed != null ? { 'aria-pressed': pressed } : {})}
      className="rounded-sm p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-50 disabled:hover:text-muted-foreground pointer-coarse:flex pointer-coarse:size-11 pointer-coarse:items-center pointer-coarse:justify-center focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  );
  return reason != null ? (
    <DisabledWithReason reason={reason}>{button}</DisabledWithReason>
  ) : (
    <Tooltip content={hint ?? label}>{button}</Tooltip>
  );
}

export function DesignerBrowser(props: DesignerBrowserProps): React.JSX.Element {
  const { t } = useTranslation();
  const readOnly = props.readOnly === true;
  const b = (key: BrowserKey, options: Record<string, string | number> = {}): string =>
    t(`layoutDesigner.browser.${key}`, options);
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () => new Set(['site', 'floors', 'stations']),
  );
  const [renaming, setRenaming] = useState<number | null>(null);
  const toggle = (key: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const isOpen = (key: string): boolean => open.has(key);
  const items = useMemo(() => itemsOf(props.floor), [props.floor]);
  // The charger selected on the canvas, marked in the station list.
  const selectedStation = useMemo(() => {
    for (const id of props.selection) {
      const item = items[id];
      if (item?.type === 'equipment' && item.equipment.kind === 'station') {
        return item.equipment.refId;
      }
    }
    return null;
  }, [items, props.selection]);
  const styleNames = new Map(props.stationStyles.map((c) => [c.id, c.styleName]));
  /** The palette button of a station or Local Controller: its picked style is the hint. */
  const styleAction = (kind: 'station' | 'controller', id: string, name: string) => (
    <IconAction
      label={t('layoutDesigner.browser.changeStyle', { name })}
      hint={
        kind === 'station' && styleNames.has(id)
          ? t('layoutDesigner.browser.styleOf', { name, style: styleNames.get(id) })
          : undefined
      }
      icon={Palette}
      pressed={props.styling === id}
      onClick={() => {
        props.onStyle(kind, id);
      }}
    />
  );
  const chosen = new Set(props.selection);
  const pinned = new Set(props.floor.pinned ?? []);
  const byLayer = useMemo(() => {
    const out = new Map<Layer, Array<[string, FloorItem]>>();
    for (const [id, item] of Object.entries(items)) {
      if (item.type !== 'element') continue;
      const layer = KINDS[item.element.kind].layer;
      out.set(layer, [...(out.get(layer) ?? []), [id, item]]);
    }
    return out;
  }, [items]);
  const byEquipment = useMemo(() => {
    const out = new Map<EquipmentKind, Array<[string, FloorItem]>>();
    for (const [id, item] of Object.entries(items)) {
      if (item.type !== 'equipment') continue;
      const kind = item.equipment.kind;
      out.set(kind, [...(out.get(kind) ?? []), [id, item]]);
    }
    return out;
  }, [items]);
  // Highest level on top, as the floors stack up.
  const floorOrder = props.floors.map((f, i) => ({ f, i })).sort((x, y) => y.f.level - x.f.level);

  const itemRows = (list: ReadonlyArray<[string, FloorItem]>, depth: number) => (
    <>
      {list.slice(0, FOLDER_ITEMS).map(([id, item]) => {
        const name = props.nameOf(id, item);
        const locked = pinned.has(id);
        // An office, a store or a street does not draw power equipment: there is nothing to mark.
        if (item.type === 'equipment' && item.equipment.hidden) {
          return (
            <Row key={id} depth={depth}>
              <span className="min-w-0 flex-1 text-muted-foreground">
                <span className="block truncate">{name}</span>
                <span className="block text-xs">{b('notShown')}</span>
              </span>
            </Row>
          );
        }
        return (
          <Row
            key={id}
            depth={depth}
            selected={chosen.has(id)}
            actions={
              readOnly ? undefined : (
                <IconAction
                  label={b(locked ? 'unlock' : 'lock', { name })}
                  icon={locked ? Lock : LockOpen}
                  pressed={locked}
                  onClick={() => {
                    props.onPin(id, !locked);
                  }}
                />
              )
            }
          >
            <button
              type="button"
              className="min-w-0 flex-1 truncate text-left pointer-coarse:self-stretch focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              title={name}
              onClick={() => {
                props.onSelect([id]);
              }}
              onDoubleClick={() => {
                props.onLookAt(id);
              }}
            >
              {name}
            </button>
          </Row>
        );
      })}
      {list.length > FOLDER_ITEMS && (
        <Row depth={depth}>
          <span className="text-xs text-muted-foreground">
            {b('more', { count: list.length - FOLDER_ITEMS })}
          </span>
        </Row>
      )}
    </>
  );

  return (
    <section
      data-designer-ui
      aria-label={t('layoutDesigner.browser.label')}
      className={cn(
        'pointer-events-auto flex max-h-full flex-col rounded-lg border bg-card/95 shadow-md',
        props.drawer === true ? 'w-80 max-w-full' : 'w-64 pointer-coarse:w-80',
      )}
    >
      <div className="flex items-center justify-between border-b px-3 py-1.5">
        <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {b('label')}
        </h2>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t('layoutDesigner.browser.close')}
          title={b('close')}
          onClick={props.onClose}
        >
          <PanelLeftClose className="h-4 w-4" />
        </Button>
      </div>
      <div className="min-h-0 overflow-y-auto p-1.5">
        <Row
          depth={0}
          name={props.title}
          open={isOpen('site')}
          onToggle={() => {
            toggle('site');
          }}
        >
          <Zap className="h-3.5 w-3.5 shrink-0 text-link" aria-hidden="true" />
          <span className="truncate font-medium">{props.title}</span>
        </Row>
        {isOpen('site') && (
          <>
            <Row
              depth={1}
              name={b('floors')}
              open={isOpen('floors')}
              onToggle={() => {
                toggle('floors');
              }}
              actions={
                readOnly ? undefined : (
                  <IconAction label={b('addFloor')} icon={Plus} onClick={props.onAddFloor} />
                )
              }
            >
              <Layers className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{b('floors')}</span>
            </Row>
            {isOpen('floors') &&
              floorOrder.map(({ f, i }, k) => (
                <Row
                  key={f.id}
                  depth={2}
                  selected={i === props.current}
                  actions={
                    readOnly ? undefined : (
                      <>
                        {/* One floor has no other to change places with. */}
                        {floorOrder.length > 1 && (
                          <>
                            <IconAction
                              label={b('floorUp', { name: f.name })}
                              icon={ArrowUp}
                              onClick={() => {
                                const above = floorOrder[k - 1];
                                if (above != null) props.onSwapFloors(i, above.i);
                              }}
                            />
                            <IconAction
                              label={b('floorDown', { name: f.name })}
                              icon={ArrowDown}
                              onClick={() => {
                                const below = floorOrder[k + 1];
                                if (below != null) props.onSwapFloors(i, below.i);
                              }}
                            />
                          </>
                        )}
                        <IconAction
                          label={b('removeFloor', { name: f.name })}
                          reason={
                            props.floors.length < 2
                              ? t('layoutDesigner.notice.onlyFloor')
                              : f.evseSpaces.length > 0 || f.equipment.length > 0
                                ? t('layoutDesigner.notice.floorHoldsAssets')
                                : null
                          }
                          icon={Trash2}
                          onClick={() => {
                            props.onRemoveFloor(i);
                          }}
                        />
                      </>
                    )
                  }
                >
                  {renaming === i ? (
                    <FloorRenameField
                      floor={f}
                      onDone={(name) => {
                        setRenaming(null);
                        if (name != null && name !== f.name) props.onRenameFloor(i, name);
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      aria-current={i === props.current ? 'true' : undefined}
                      title={b('floorHint')}
                      className="min-w-0 flex-1 truncate text-left pointer-coarse:self-stretch focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                      onClick={() => {
                        props.onShowFloor(i);
                      }}
                      onDoubleClick={() => {
                        if (!readOnly) setRenaming(i);
                      }}
                    >
                      {f.name}
                    </button>
                  )}
                </Row>
              ))}
            {props.plan != null && (
              <Row
                depth={1}
                actions={
                  readOnly ? undefined : (
                    <>
                      <IconAction
                        label={t(
                          `layoutDesigner.tools.${props.plan.locked ? 'unlockPlan' : 'lockPlan'}`,
                        )}
                        icon={props.plan.locked ? Lock : LockOpen}
                        pressed={props.plan.locked}
                        onClick={props.onPlanLock}
                      />
                      <IconAction
                        label={t('layoutDesigner.tools.removePlan')}
                        icon={Trash2}
                        onClick={props.onPlanRemove}
                      />
                    </>
                  )
                }
              >
                <FileImage className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{b('plan')}</span>
              </Row>
            )}
            <Row
              depth={1}
              name={b('stations')}
              open={isOpen('stations')}
              onToggle={() => {
                toggle('stations');
              }}
            >
              <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{b('stations')}</span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {props.stations.length + props.controllers.length}
              </span>
            </Row>
            {isOpen('stations') && (
              <div className="py-1 pl-3">
                <LayoutStationList
                  stations={props.stations}
                  currentDrawKw={props.currentDrawKw}
                  selectedId={selectedStation}
                  onSelect={props.onStation}
                  badge={(s) =>
                    props.newStations.has(stationIdOfViewId(s.id)) && (
                      <Tooltip content={t('layoutDesigner.newStationHelp', { name: s.stationId })}>
                        <Badge size="sm">{t('layoutDesigner.newStation')}</Badge>
                      </Tooltip>
                    )
                  }
                  action={
                    readOnly
                      ? undefined
                      : (s) => styleAction('station', stationIdOfViewId(s.id), s.stationId)
                  }
                />
              </div>
            )}
            {isOpen('stations') &&
              props.controllers.map((c) => (
                <Row
                  key={c.id}
                  depth={2}
                  selected={props.styling === c.id}
                  actions={readOnly ? undefined : styleAction('controller', c.id, c.name)}
                >
                  <Router
                    className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left pointer-coarse:self-stretch focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                    onClick={() => {
                      props.onController(c.id);
                    }}
                  >
                    <span className="block truncate">{c.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {c.styleName}
                    </span>
                  </button>
                </Row>
              ))}
            <Row
              depth={1}
              name={b('layers')}
              open={isOpen('layers')}
              onToggle={() => {
                toggle('layers');
              }}
            >
              <Layers className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{b('layers')}</span>
            </Row>
            {isOpen('layers') &&
              LAYERS.map((layer) => {
                const Icon = LAYER_ICON[layer];
                const list = byLayer.get(layer) ?? [];
                const shown = !props.hidden.has(layer);
                const key = `layer:${layer}`;
                const name = t(`layoutDesigner.layers.${layer}`);
                return (
                  <div key={layer}>
                    <Row
                      depth={2}
                      name={name}
                      open={isOpen(key)}
                      onToggle={
                        list.length > 0
                          ? () => {
                              toggle(key);
                            }
                          : undefined
                      }
                      actions={
                        <IconAction
                          label={b(shown ? 'hide' : 'show', { name })}
                          icon={shown ? Eye : EyeOff}
                          pressed={shown}
                          onClick={() => {
                            props.onLayer(layer, !shown);
                          }}
                        />
                      }
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className={cn('truncate', !shown && 'text-muted-foreground')}>
                        {name}
                      </span>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {list.length}
                      </span>
                    </Row>
                    {isOpen(key) && itemRows(list, 3)}
                  </div>
                );
              })}
            <Row
              depth={1}
              name={b('equipment')}
              open={isOpen('equipment')}
              onToggle={() => {
                toggle('equipment');
              }}
            >
              <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{b('equipment')}</span>
            </Row>
            {isOpen('equipment') &&
              EQUIPMENT_ORDER.map((kind) => {
                const list = byEquipment.get(kind) ?? [];
                if (list.length === 0) return null;
                const key = `eq:${kind}`;
                return (
                  <div key={kind}>
                    <Row
                      depth={2}
                      name={b(`kinds.${kind}`)}
                      open={isOpen(key)}
                      onToggle={() => {
                        toggle(key);
                      }}
                    >
                      <span className="truncate">{b(`kinds.${kind}`)}</span>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {list.length}
                      </span>
                    </Row>
                    {isOpen(key) && itemRows(list, 3)}
                  </div>
                );
              })}
            {(props.floor.groups ?? []).length > 0 && (
              <>
                <Row
                  depth={1}
                  name={b('groups')}
                  open={isOpen('groups')}
                  onToggle={() => {
                    toggle('groups');
                  }}
                >
                  <Group className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{b('groups')}</span>
                </Row>
                {isOpen('groups') &&
                  (props.floor.groups ?? []).map((g, i) => (
                    <Row key={g.id} depth={2} selected={g.itemIds.every((id) => chosen.has(id))}>
                      <button
                        type="button"
                        className="min-w-0 flex-1 truncate text-left pointer-coarse:self-stretch focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                        onClick={() => {
                          props.onSelect(g.itemIds);
                        }}
                      >
                        {b('group', { n: i + 1, count: g.itemIds.length })}
                      </button>
                    </Row>
                  ))}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
