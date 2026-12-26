// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A small top-down drawing of each site type for its tile on the designer
// canvas: grass, paving, buildings, spaces and the chargers, in theme colors.

import type { DesignerSiteType } from '@evtivity/lib/site-layout-design';

const GRASS = 'fill-success/15';
const PAVING = 'fill-muted-foreground/35';
const BUILDING = 'fill-muted-foreground/75';
const LINE = 'stroke-background';
const CHARGER = 'fill-primary';

/** A row of space lines from x0, `n` spaces `w` wide, from y0 to y1. */
function Spaces({
  x0,
  y0,
  y1,
  n,
  w = 4,
}: {
  x0: number;
  y0: number;
  y1: number;
  n: number;
  w?: number;
}): React.JSX.Element {
  return (
    <g className={LINE} strokeWidth={0.6}>
      {Array.from({ length: n + 1 }, (_, i) => (
        <line key={i} x1={x0 + i * w} y1={y0} x2={x0 + i * w} y2={y1} />
      ))}
    </g>
  );
}

/** Charger dots along a line. */
function Chargers({ xs, y }: { xs: number[]; y: number }): React.JSX.Element {
  return (
    <g className={CHARGER}>
      {xs.map((x) => (
        <circle key={x} cx={x} cy={y} r={1.3} />
      ))}
    </g>
  );
}

const range = (from: number, n: number, step: number): number[] =>
  Array.from({ length: n }, (_, i) => from + i * step);

function Art({ type }: { type: DesignerSiteType }): React.JSX.Element {
  switch (type) {
    case 'blank':
      // Open grass with only the chargers and their spaces: a site drawn from scratch.
      return (
        <>
          <rect
            x={6}
            y={5}
            width={52}
            height={30}
            rx={2}
            className="fill-none stroke-muted-foreground"
            strokeWidth={0.6}
            strokeDasharray="2 1.5"
          />
          <Spaces x0={22} y0={18} y1={26} n={5} />
          <Chargers xs={range(24, 5, 4)} y={16.5} />
        </>
      );
    case 'parking_lot':
      return (
        <>
          <rect x={6} y={5} width={52} height={30} rx={1} className={PAVING} />
          <Spaces x0={8} y0={6} y1={13} n={12} />
          <rect x={8} y={17.5} width={48} height={3} className={GRASS} />
          <Spaces x0={8} y0={13} y1={17.5} n={0} />
          <Spaces x0={8} y0={20.5} y1={27} n={12} />
          <Chargers xs={range(10, 6, 4)} y={19} />
        </>
      );
    case 'office_retail':
      return (
        <>
          <rect x={4} y={3} width={56} height={11} className={BUILDING} />
          <rect x={4} y={16} width={56} height={20} className={PAVING} />
          <Spaces x0={8} y0={17} y1={25} n={12} />
          <Chargers xs={range(10, 6, 4)} y={15} />
        </>
      );
    case 'curbside':
      return (
        <>
          <rect x={0} y={11} width={64} height={18} className={PAVING} />
          <line
            x1={0}
            y1={20}
            x2={64}
            y2={20}
            className={LINE}
            strokeWidth={0.6}
            strokeDasharray="3 2"
          />
          <Spaces x0={4} y0={11} y1={15} n={7} w={8} />
          <Chargers xs={range(6, 7, 8)} y={9.5} />
        </>
      );
    case 'depot':
      return (
        <>
          <rect x={4} y={4} width={56} height={32} rx={1} className={PAVING} />
          <Spaces x0={8} y0={5} y1={19} n={8} w={6} />
          {range(9, 8, 6).map((x) => (
            <rect key={x} x={x} y={7} width={4} height={10} rx={0.6} className={BUILDING} />
          ))}
          <rect x={8} y={26} width={48} height={4} className={GRASS} />
          <Chargers xs={range(11, 8, 6)} y={5.5} />
        </>
      );
    case 'custom':
      return (
        <>
          {[
            [10, 8, 0],
            [34, 6, 20],
            [18, 24, -15],
            [44, 24, 10],
          ].map(([x = 0, y = 0, a = 0]) => (
            <g
              key={`${String(x)}-${String(y)}`}
              transform={`rotate(${String(a)} ${String(x + 5)} ${String(y + 5)})`}
            >
              <rect x={x} y={y} width={10} height={10} rx={1} className={PAVING} />
              <line
                x1={x + 5}
                y1={y + 1}
                x2={x + 5}
                y2={y + 9}
                className={LINE}
                strokeWidth={0.6}
              />
              <circle cx={x + 5} cy={y - 0.5} r={1.3} className={CHARGER} />
            </g>
          ))}
        </>
      );
    case 'single_family_home':
      return (
        <>
          <rect x={14} y={3} width={28} height={14} className={BUILDING} />
          <rect x={18} y={17} width={14} height={20} className={PAVING} />
          <Spaces x0={18} y0={18} y1={30} n={2} w={7} />
          <Chargers xs={[21.5, 28.5]} y={18.5} />
          <circle cx={48} cy={26} r={4} className={GRASS} />
          <circle cx={9} cy={28} r={3} className={GRASS} />
        </>
      );
    case 'multifamily':
      return (
        <>
          <rect x={4} y={2} width={56} height={12} className={BUILDING} />
          <rect x={4} y={17} width={56} height={20} className={PAVING} />
          <Spaces x0={8} y0={18} y1={25} n={12} />
          <Spaces x0={8} y0={30} y1={37} n={12} />
          <Chargers xs={range(10, 4, 4)} y={17.5} />
        </>
      );
    case 'underground_garage':
      return (
        <>
          <rect x={4} y={4} width={56} height={32} rx={1} className={BUILDING} />
          <rect x={7} y={7} width={44} height={26} className={PAVING} />
          <Spaces x0={8} y0={8} y1={15} n={10} />
          <Spaces x0={8} y0={25} y1={32} n={10} />
          {range(11.5, 4, 12).map((x) => (
            <rect key={x} x={x} y={19} width={1.5} height={1.5} className="fill-background" />
          ))}
          <rect x={52} y={7} width={6} height={26} className="fill-muted-foreground/50" />
          <Chargers xs={range(10, 3, 4)} y={8} />
        </>
      );
    case 'multi_storey':
      return (
        <>
          {[12, 7, 2].map((y, i) => (
            <rect
              key={y}
              x={8 + i * 4}
              y={y}
              width={40}
              height={24}
              rx={1}
              className={i === 2 ? PAVING : BUILDING}
            />
          ))}
          <Spaces x0={18} y0={4} y1={11} n={7} />
          <Chargers xs={range(20, 4, 4)} y={4.5} />
        </>
      );
    case 'large_public':
      return (
        <>
          <rect x={2} y={2} width={60} height={36} rx={1} className={PAVING} />
          {[3, 12, 21, 30].map((y) => (
            <Spaces key={y} x0={4} y0={y} y1={y + 6} n={14} />
          ))}
          <Chargers xs={range(6, 4, 4)} y={3.5} />
        </>
      );
    case 'fast_charging_hub':
      return (
        <>
          <rect x={2} y={4} width={60} height={32} rx={1} className={PAVING} />
          <rect x={6} y={6} width={36} height={11} className="fill-primary/25" />
          <Spaces x0={8} y0={8} y1={16} n={8} />
          <Chargers xs={range(10, 8, 4)} y={7.5} />
          <rect x={6} y={24} width={40} height={4} className={BUILDING} />
          <rect x={46} y={7} width={14} height={9} className={BUILDING} />
        </>
      );
    case 'truck_coach':
      return (
        <>
          <rect x={2} y={3} width={60} height={34} rx={1} className={PAVING} />
          {range(6, 4, 8).map((y) => (
            <g key={y}>
              <rect x={10} y={y} width={44} height={5} className="fill-muted-foreground/20" />
              <rect x={14} y={y + 1} width={30} height={3} rx={0.5} className={BUILDING} />
              <circle cx={38} cy={y - 1} r={1.3} className={CHARGER} />
            </g>
          ))}
        </>
      );
    case 'campus':
      return (
        <>
          {[3, 23, 43].map((x) => (
            <g key={x}>
              <rect x={x} y={3} width={18} height={10} className={BUILDING} />
              <rect x={x} y={16} width={18} height={18} className={PAVING} />
              <Spaces x0={x + 1} y0={17} y1={23} n={4} />
              <circle cx={x + 3} cy={16.5} r={1.2} className={CHARGER} />
            </g>
          ))}
        </>
      );
  }
}

/** The tile drawing of a site type. */
export function SiteTypeArt({
  type,
  className,
}: {
  type: DesignerSiteType;
  className?: string;
}): React.JSX.Element {
  return (
    <svg viewBox="0 0 64 40" className={className} aria-hidden="true">
      <rect x={0} y={0} width={64} height={40} className={GRASS} />
      <Art type={type} />
    </svg>
  );
}
