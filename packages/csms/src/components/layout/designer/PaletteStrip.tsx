// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The palette on the canvas: icon tabs of element groups, and a tile per
// element kind showing the element as its own 3D builder draws it (the icon
// until the scene is ready). Drag a tile onto the ground: a ghost follows the
// pointer and the element lands where it is dropped. A tap or click places it in
// the middle of the view.

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Accessibility,
  Armchair,
  ArrowRightLeft,
  ArrowUpDown,
  Ban,
  Box,
  BrickWall,
  Building,
  Building2,
  Bus,
  Car,
  CircleDot,
  Columns3,
  Construction,
  DoorOpen,
  Droplet,
  Droplets,
  Fence,
  Flower2,
  Hotel,
  House,
  IdCard,
  HousePlus,
  Footprints,
  Lamp,
  Layers2,
  LogIn,
  LogOut,
  Milestone,
  PlugZap,
  Minus,
  MoveRight,
  PackageOpen,
  RectangleHorizontal,
  Route,
  Rows3,
  Shield,
  Signpost,
  Spline,
  Sprout,
  Square,
  SquareDashed,
  SquareParking,
  Store,
  ShoppingBasket,
  TrafficCone,
  TreeDeciduous,
  Truck,
  Type,
  Umbrella,
  Warehouse,
  Wrench,
  Waves,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useMediaQuery } from '@/hooks/use-media-query';
import { cn } from '@/lib/utils';
import { ManagedTabLink } from './ManagedTabLink';
import { ToolButton } from './ToolButton';
import type { ElementKind } from '@evtivity/lib/site-layout-design';
import { PALETTE, PALETTE_TABS, type PaletteTab, type PaletteTile } from './palette-defaults';

/** The drag data type of a palette tile. */
export const PALETTE_DRAG = 'application/x-evtivity-layout-element';

const TAB_ICON: Record<PaletteTab, LucideIcon> = {
  spaces: SquareParking,
  ground: Route,
  structures: Building2,
  depot: Bus,
  landscape: Flower2,
  furniture: Lamp,
  signs: Signpost,
};

const TILE_ICON: Record<string, LucideIcon> = {
  parking_space: RectangleHorizontal,
  parking_row: Rows3,
  accessible_space: Accessibility,
  pull_through_bay: Truck,
  bus_bay: Bus,
  truck_lane: ArrowRightLeft,
  loading_zone: PackageOpen,
  paved_area: Square,
  depot_yard: Warehouse,
  curb_island: Minus,
  planting_area: Sprout,
  planting_bed: Flower2,
  pond: Droplet,
  bench: Armchair,
  restricted_area: Ban,
  street: Car,
  lane: Route,
  'lane:entrance': LogIn,
  walkway: Footprints,
  pedestrian_crossing: Columns3,
  speed_bump: Waves,
  stop_line: Minus,
  direction_arrow: MoveRight,
  building: Building,
  'building:office': Building2,
  'building:retail_store': Store,
  'building:convenience_store': ShoppingBasket,
  'building:warehouse': Warehouse,
  'building:apartment_block': Hotel,
  'building:ranch_house': House,
  'building:two_story_house': HousePlus,
  'building:garage_house': Car,
  'building:townhouse_row': Building,
  wall: BrickWall,
  fence: Fence,
  curb: Spline,
  pillar: Box,
  gatehouse: Shield,
  bus_wash_bay: Droplets,
  maintenance_building: Wrench,
  'parking_row:staff': IdCard,
  'fence:chain_link': Fence,
  sliding_gate: DoorOpen,
  ramp: ArrowUpDown,
  stair_core: Layers2,
  elevator_core: Layers2,
  charging_canopy: Umbrella,
  obstacle: SquareDashed,
  bollard: CircleDot,
  wheel_stop: Minus,
  height_clearance_bar: Construction,
  entry_barrier: TrafficCone,
  lighting_pole: Lamp,
  tree: TreeDeciduous,
  ev_sign: Zap,
  'road_sign:entrance': LogIn,
  'road_sign:exit': LogOut,
  'road_sign:height_limit': Construction,
  'road_sign:one_way': MoveRight,
  'road_sign:reserved': Milestone,
  label: Type,
};

/** Kinds that are white paint on the ground. */
const PAINT: ReadonlySet<ElementKind> = new Set<ElementKind>([
  'loading_zone',
  'restricted_area',
  'pedestrian_crossing',
  'stop_line',
  'direction_arrow',
]);

export function PaletteStrip({
  onDragTile,
  onPlace,
  thumbnail,
  compact = false,
  siteId,
}: {
  siteId: string;
  /** The phone layout's More Tools sheet: full width, no card of its own, a grid of tiles, no drag hint. */
  compact?: boolean;
  /** The tile's picture drawn by its own 3D builder, null while the scene is not ready. */
  thumbnail: ((tile: PaletteTile) => string | null) | null;
  /** A tile starts (the tile) or ends (null) a drag. */
  onDragTile: (tile: PaletteTile | null) => void;
  /** A tile clicked (or chosen with the keyboard): placed in the middle of the view. */
  onPlace: (tile: PaletteTile) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const touch = useMediaQuery('(pointer: coarse)');
  const [tab, setTab] = useState<PaletteTab | 'power'>('spaces');
  const name = (tile: PaletteTile): string =>
    tile.face != null
      ? t(`layoutDesigner.signFaces.${tile.face}`)
      : tile.style != null
        ? t(`layoutDesigner.buildingStyles.${tile.style}`)
        : tile.variant != null
          ? t(`layoutDesigner.tileVariants.${tile.variant}`)
          : t(`layoutDesigner.kinds.${tile.kind}`);
  return (
    <div
      className={cn(
        'flex flex-col gap-1',
        compact ? 'w-full' : 'w-80 rounded-lg border bg-card/95 p-1 shadow-md pointer-coarse:w-93',
      )}
    >
      <div
        role="group"
        aria-label={t('layoutDesigner.palette')}
        className={cn('flex justify-between', compact && 'flex-wrap')}
      >
        {PALETTE_TABS.map((id) => (
          <ToolButton
            key={id}
            label={t(`layoutDesigner.paletteTabs.${id}`)}
            icon={TAB_ICON[id]}
            pressed={tab === id}
            onClick={() => {
              setTab(id);
            }}
          />
        ))}
        <ToolButton
          label={t('layoutDesigner.power.label')}
          icon={PlugZap}
          pressed={tab === 'power'}
          onClick={() => {
            setTab('power');
          }}
        />
      </div>
      {tab === 'power' && (
        <div className="space-y-1 p-2 text-sm">
          <p>{t('layoutDesigner.power.text')}</p>
          <ManagedTabLink siteId={siteId} tab="load-management" />
        </div>
      )}
      {!compact && tab !== 'power' && (
        <p className="px-1 text-xs text-muted-foreground">
          {t(touch ? 'layoutDesigner.paletteHintTouch' : 'layoutDesigner.paletteHint')}
        </p>
      )}
      <div
        className={cn(
          'gap-1',
          compact
            ? 'grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))]'
            : 'grid max-h-80 grid-cols-3 overflow-y-auto',
        )}
      >
        {(tab === 'power' ? [] : PALETTE[tab]).map((tile) => {
          const Icon = TILE_ICON[tile.key] ?? Square;
          const label = name(tile);
          const picture = thumbnail?.(tile) ?? null;
          return (
            <Button
              key={tile.key}
              type="button"
              variant="ghost"
              size="cell"
              // A finger scrolls the tiles: there is nothing to drag with.
              draggable={!touch}
              title={label}
              aria-label={label}
              data-palette-tile={tile.key}
              className={cn('flex-col gap-1 rounded-md p-1.5 hover:bg-accent')}
              onDragStart={(e) => {
                e.dataTransfer.setData(PALETTE_DRAG, tile.key);
                e.dataTransfer.effectAllowed = 'copy';
                onDragTile(tile);
              }}
              onDragEnd={() => {
                onDragTile(null);
              }}
              onClick={() => {
                onPlace(tile);
              }}
            >
              {picture != null ? (
                <img
                  src={picture}
                  alt=""
                  className={cn(
                    'h-[54px] w-[72px] rounded-sm object-contain',
                    // White paint needs the dark of the ground it is painted on.
                    PAINT.has(tile.kind) && 'bg-muted-foreground',
                  )}
                  draggable={false}
                />
              ) : (
                <Icon className="h-6 w-6 text-muted-foreground" />
              )}
              <span className="line-clamp-2 w-full text-center text-xs leading-tight">{label}</span>
            </Button>
          );
        })}
      </div>
    </div>
  );
}
