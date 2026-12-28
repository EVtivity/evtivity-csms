// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The markers, avatars and labels over the 3D site: their look, their texts and
// where the frame loop puts each one.

import type { TFunction } from 'i18next';
import { formatNumber } from '@/lib/formatting';
import type { ScreenPoint, SiteScene } from './site-layout-scene-types';
import {
  stationLabelInRange,
  OVERHEAD_BADGE,
  overheadBadgeScale,
  overheadHitPx,
  overheadBadgesCrowded,
  type VirtualSign,
} from './site-layout-grid';
import { type LinkLabel } from './site-layout-links';
import { parseAvatarKey } from './site-layout-stall-avatars';
import { placeLayoutPopup, type PopupRect } from './layout-popup-position';
import { parkingSignHoverKey } from './site-layout-parking-sign-hover';

/**
 * The hover text of a virtual status sign: the station and the reservation
 * time or the maintenance window (its end alone when the start is not known).
 */
export function virtualSignTooltip(
  t: TFunction,
  sign: VirtualSign,
  stationId: string,
  window: { startsAt: string | null; endsAt: string } | null | undefined,
  language: string,
): string {
  const format = (iso: string): string =>
    new Intl.DateTimeFormat(language, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(iso));
  const id = stationId;
  if (window == null) {
    return sign === 'reserved'
      ? t('sites.layoutSigns.reservedNow', { id })
      : t('sites.layoutSigns.maintenanceNow', { id });
  }
  const end = format(window.endsAt);
  if (window.startsAt == null) {
    return sign === 'reserved'
      ? t('sites.layoutSigns.reservedUntil', { id, end })
      : t('sites.layoutSigns.maintenanceUntil', { id, end });
  }
  const start = format(window.startsAt);
  return sign === 'reserved'
    ? t('sites.layoutSigns.reservedWindow', { id, start, end })
    : t('sites.layoutSigns.maintenanceWindow', { id, start, end });
}

/**
 * The overhead badges (state markers, driver avatars): the icon or picture on
 * a solid white round background in both themes, with no border or ring
 * (replacing the translucent card color); the soft
 * drop shadow (`OVERHEAD_ICON_SHADOW`) keeps it apart from light ground.
 */
export const OVERHEAD_BADGE_BACKGROUND = 'rounded-full bg-white';

/**
 * An invisible round hit area centered on an overhead badge, `--badge-hit`
 * wide (set by `scaleBadge`, at least 24 screen px), so hover and click keep
 * a 24 px target when the badge is drawn smaller.
 */
export const OVERHEAD_HIT_AREA =
  "relative before:absolute before:left-1/2 before:top-1/2 before:size-(--badge-hit,24px) before:-translate-x-1/2 before:-translate-y-1/2 before:rounded-full before:content-['']";

/**
 * A soft shadow that keeps the round overhead badges readable on light and
 * dark ground. A box shadow, never a `filter`: the browser draws a filter
 * again for every badge on every frame, which held a site of 105 stations at
 * 16 frames a second.
 */
export const OVERHEAD_ICON_SHADOW =
  'shadow-[0_1px_2px_rgb(0_0_0/0.45),0_0_4px_rgb(255_255_255/0.6)]';

/** The text of a link label: name, breaker and limit, or a station's allocated limit. */
export function linkLabelText(label: LinkLabel): string {
  const parts: string[] = [];
  if (label.name != null) parts.push(label.name);
  if (label.amps != null) parts.push(`${formatNumber(label.amps, 0)} A`);
  if (label.kva != null) {
    parts.push(`${formatNumber(label.kva, Number.isInteger(label.kva) ? 0 : 1)} kVA`);
  }
  if (label.kw != null) parts.push(`${formatNumber(label.kw, 1)} kW`);
  return parts.join(' · ');
}

type Rect = { left: number; top: number; right: number; bottom: number };

type Size = { width: number; height: number };

/**
 * Sets an inline style property of an overlay element only when its value
 * changes: the frame loop places every marker and label on each drawn frame,
 * and an unchanged write (a custom property above all) still costs a style pass.
 */
function writeStyle(el: HTMLElement, name: string, value: string): void {
  if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
}

/**
 * The layer of a label or card that shows only while something is hovered or tapped: above every
 * bar, button, window (`z-[890]` to `z-[950]`) and details card (`z-[1000]`) of the stage, so it
 * reads in full wherever its equipment stands. It takes no pointer: a click goes to what is under it.
 */
export const HOVER_LABEL_LAYER = 'pointer-events-none z-[1010]';

/** Space between a hovered label and the side of the stage, which cuts what passes it, in px. */
const LABEL_EDGE_PX = 4;

/** The point of a hovered label moved so that the stage shows all of it, once it shows a part. */
function insideStage(p: ScreenPoint | null, size: Size, stage: HTMLElement): ScreenPoint | null {
  if (p == null) return null;
  const { clientWidth, clientHeight } = stage;
  const half = size.width / 2;
  const seen =
    p.x + half > 0 && p.x - half < clientWidth && p.y > 0 && p.y - size.height < clientHeight;
  if (!seen) return p;
  const x = Math.min(p.x, clientWidth - LABEL_EDGE_PX - half);
  const y = Math.min(p.y, clientHeight - LABEL_EDGE_PX);
  return {
    ...p,
    x: Math.max(x, LABEL_EDGE_PX + half),
    y: Math.max(y, LABEL_EDGE_PX + size.height),
  };
}

/**
 * Places one overlay label above its point (or one row higher) where it
 * covers no placed label. `size` is the label size read before any write of
 * the frame.
 */
function placeLabel(
  el: HTMLElement,
  p: ScreenPoint | null,
  placed: Rect[],
  size: Size = { width: el.offsetWidth, height: el.offsetHeight },
  lifts: readonly number[] = [0, size.height + 4],
): boolean {
  let shown = false;
  if (p != null && p.visible) {
    for (const lift of lifts) {
      const y = p.y - lift;
      const rect = {
        left: p.x - size.width / 2,
        right: p.x + size.width / 2,
        top: y - size.height,
        bottom: y,
      };
      const covers = placed.some(
        (o) =>
          rect.left < o.right && o.left < rect.right && rect.top < o.bottom && o.top < rect.bottom,
      );
      if (!covers) {
        placed.push(rect);
        writeStyle(el, 'left', `${String(p.x)}px`);
        writeStyle(el, 'top', `${String(y)}px`);
        shown = true;
        break;
      }
    }
  }
  writeStyle(el, 'visibility', shown ? 'visible' : 'hidden');
  return shown;
}

/**
 * Places a station's state marker above its point. Unlike the labels it never
 * hides for another one: every station in view shows its marker, and the
 * labels placed after it keep clear of it.
 */
function placeMarker(
  el: HTMLElement,
  p: ScreenPoint | null,
  placed: Rect[],
  size: Size = { width: el.offsetWidth, height: el.offsetHeight },
): Rect | null {
  if (p == null || !p.visible) {
    writeStyle(el, 'visibility', 'hidden');
    return null;
  }
  const rect = {
    left: p.x - size.width / 2,
    right: p.x + size.width / 2,
    top: p.y - size.height,
    bottom: p.y,
  };
  placed.push(rect);
  writeStyle(el, 'left', `${String(p.x)}px`);
  writeStyle(el, 'top', `${String(p.y)}px`);
  writeStyle(el, 'visibility', 'visible');
  return rect;
}

/**
 * Scales an overhead badge to its world size within the clamp
 * (`overheadBadgeScale`), pinned at its bottom center (its anchor point), and
 * returns its size on screen.
 */
function scaleBadge(
  el: HTMLElement,
  p: ScreenPoint | null,
  size: Size,
  fullPx: number,
  minPx: number,
): Size {
  const scale = p == null ? 1 : overheadBadgeScale(p.pxPerMeter, fullPx, minPx);
  writeStyle(el, 'transform-origin', '50% 100%');
  writeStyle(el, 'scale', String(scale));
  // The hit area grows back to 24 screen px as the badge shrinks (OVERHEAD_HIT_AREA).
  writeStyle(el, '--badge-hit', `${String(overheadHitPx(scale, fullPx))}px`);
  return { width: size.width * scale, height: size.height * scale };
}

/** What the frame loop places: the elements over the scene and what is hovered, picked or open. */
export interface Overhead {
  /** The state marker of each station, with its insight mark. */
  markers: Map<string, HTMLDivElement>;
  /** The button of each state marker: it takes the keyboard focus. */
  chips: Map<string, HTMLButtonElement>;
  avatars: Map<string, HTMLDivElement>;
  links: Map<string, HTMLDivElement>;
  transformers: Map<string, HTMLDivElement>;
  energy: Map<string, HTMLDivElement>;
  /** The time window of each virtual status sign (hover or tap). */
  virtualSigns: Map<string, HTMLDivElement>;
  /** The label of each EVSE plate (hover or tap), keyed `<stationId>:<index>`. */
  evsePlates: Map<string, HTMLDivElement>;
  /** The label of each unit charger's box number plate (hover or tap), keyed by view id. */
  unitPlates: Map<string, HTMLDivElement>;
  /** The meaning of each station's German charging sign (hover or tap), keyed by view id. */
  parkingSigns: Map<string, HTMLDivElement>;
  tooltip: HTMLDivElement | null;
  popup: HTMLDivElement | null;
  sessionPopup: HTMLDivElement | null;
  /** The station under a mouse or pen pointer (its 3D model or its marker). */
  hovered: string | null;
  /** The power equipment whose label shows (hover, or a tap on touch): no label is always on. */
  hoveredEquipment: string | null;
  selected: string | null;
  sessionStation: string | null;
  listOpen: boolean;
  stationCount: number;
}

export function emptyOverhead(): Overhead {
  return {
    markers: new Map(),
    chips: new Map(),
    avatars: new Map(),
    links: new Map(),
    transformers: new Map(),
    energy: new Map(),
    virtualSigns: new Map(),
    evsePlates: new Map(),
    unitPlates: new Map(),
    parkingSigns: new Map(),
    tooltip: null,
    popup: null,
    sessionPopup: null,
    hovered: null,
    hoveredEquipment: null,
    selected: null,
    sessionStation: null,
    listOpen: false,
    stationCount: 0,
  };
}

/** A React ref that keeps the element of `key` in `map` while it is mounted. */
export function keepElement<T>(map: Map<string, T>, key: string): (el: T | null) => void {
  return (el) => {
    if (el == null) map.delete(key);
    else map.set(key, el);
  };
}

/** The width the open station list takes from the right of the stage, in px (w-64 plus margins). */
const LIST_PANEL_SPACE_PX = 280;

/** The popups stay left of the open station list panel (16 rem wide, 12 px from the edge). */
export function popupAreaWidth(stage: HTMLElement, listOpen: boolean): number {
  return listOpen && stage.clientWidth > 600
    ? stage.clientWidth - LIST_PANEL_SPACE_PX
    : stage.clientWidth;
}

/** The open window of the stage (`data-stage-window`), in the stage's own px; null without one. */
function openWindow(stage: HTMLElement): PopupRect | null {
  const el = stage.querySelector<HTMLElement>('[data-stage-window]');
  if (el == null) return null;
  const { offsetLeft: left, offsetTop: top, offsetWidth, offsetHeight } = el;
  return { left, top, right: left + offsetWidth, bottom: top + offsetHeight };
}

/** The station popup stands clear of its charger by at most this, however near the camera is. */
const POPUP_CLEAR_PX = 200;

/** Puts every marker, avatar, label and popup at its place in the frame just drawn. */
export function placeOverhead(current: SiteScene, stage: HTMLElement, o: Overhead): void {
  // Every station shows its state marker, whatever the site's size;
  // then the driver avatars over the charging cars (an avatar that
  // would cover a marker sits lower or higher, else hides). Power
  // equipment labels (panels, circuits, transformers, batteries,
  // solar canopies) are tooltips: only the hovered or tapped one shows.
  const placed: Rect[] = [];
  // A large site shows only the nearer avatars (stationLabelInRange).
  const view = current.viewDistance();
  const count = o.stationCount;
  // Read every label size first, then write positions: no layout
  // read after a write within the frame (a 200-station site stays smooth).
  const sizes = new Map<HTMLElement, Size>();
  for (const refs of [o.avatars, o.markers, o.links, o.transformers, o.energy, o.virtualSigns]) {
    for (const el of refs.values()) {
      sizes.set(el, { width: el.offsetWidth, height: el.offsetHeight });
    }
  }
  // An equipment label shows only while its equipment is hovered or tapped.
  const equipment = o.hoveredEquipment;
  const placeEquipment = (key: string, el: HTMLElement, p: () => ScreenPoint | null) => {
    if (key !== equipment) {
      writeStyle(el, 'visibility', 'hidden');
      return;
    }
    const size = sizes.get(el) ?? { width: el.offsetWidth, height: el.offsetHeight };
    placeLabel(el, insideStage(p(), size, stage), [], size);
  };
  // Badges are world-size within a clamp: they shrink with the site
  // as the camera moves away (OVERHEAD_BADGE).
  // Only the markers in the picture decide whether it is crowded: up close, a site has
  // many more on top of each other beside it.
  const inPicture = (r: Rect): boolean =>
    r.right > 0 && r.bottom > 0 && r.left < stage.clientWidth && r.top < stage.clientHeight;
  const markers: Rect[] = [];
  for (const [id, el] of o.markers) {
    const p = current.labelPoint(id);
    const size = scaleBadge(
      el,
      p,
      sizes.get(el) ?? { width: el.offsetWidth, height: el.offsetHeight },
      OVERHEAD_BADGE.markerPx,
      OVERHEAD_BADGE.minMarkerPx,
    );
    const rect = placeMarker(el, p, placed, size);
    if (rect != null && inPicture(rect)) markers.push(rect);
  }
  // Markers that overlap each other: only the state icons show, no avatars.
  const crowded = overheadBadgesCrowded(markers);
  const tooltip = o.tooltip;
  const hovered = o.hovered;
  if (tooltip != null) {
    const p = hovered != null ? current.labelPoint(hovered) : null;
    if (p == null || !p.visible) {
      tooltip.style.visibility = 'hidden';
    } else {
      tooltip.style.left = `${String(p.x)}px`;
      tooltip.style.top = `${String(p.y - 22)}px`;
      tooltip.style.visibility = 'visible';
    }
  }
  for (const [key, el] of o.avatars) {
    const { viewId, stall } = parseAvatarKey(key);
    const p = current.avatarPoint(viewId, stall);
    const size = scaleBadge(
      el,
      p,
      sizes.get(el) ?? { width: el.offsetWidth, height: el.offsetHeight },
      OVERHEAD_BADGE.avatarPx,
      OVERHEAD_BADGE.minAvatarPx,
    );
    placeLabel(
      el,
      !crowded && p != null && stationLabelInRange(p.distance, view, count) ? p : null,
      placed,
      size,
      [0, -(size.height + 2), -(size.height * 2 + 4), size.height + 4],
    );
  }
  for (const [id, el] of o.links) {
    placeEquipment(id, el, () => current.linkLabelPoint(id));
  }
  for (const [id, el] of o.transformers) {
    placeEquipment(`transformer:${id}`, el, () => current.transformerLabelPoint(id));
  }
  for (const [id, el] of o.energy) {
    placeEquipment(`energy:${id}`, el, () => current.energyLabelPoint(id));
  }
  for (const [id, el] of o.virtualSigns) {
    placeEquipment(`virtual:${id}`, el, () => current.virtualSignPoint(id));
  }
  for (const [id, el] of o.unitPlates) {
    placeEquipment(`unit:${id}`, el, () => current.unitPlatePoint(id));
  }
  for (const [id, el] of o.parkingSigns) {
    placeEquipment(parkingSignHoverKey(id), el, () => current.parkingSignPoint(id));
  }
  for (const [key, el] of o.evsePlates) {
    const at = key.lastIndexOf(':');
    const stationId = key.slice(0, at);
    const index = Number(key.slice(at + 1));
    placeEquipment(`evse:${key}`, el, () => current.evsePlatePoint(stationId, index));
  }
  const popup = o.popup;
  const selected = o.selected;
  if (popup != null && selected != null && stage.clientWidth > 0) {
    const p = current.labelPoint(selected);
    if (p == null) return;
    // Beside what the station draws (its car too), so the charger it is about stays in sight.
    const drawn = current.designer.screenBoxOf([`eq:station:${selected}`]);
    placeLayoutPopup(
      popup,
      {
        left: Math.max(p.x - POPUP_CLEAR_PX, Math.min(p.x, drawn?.minX ?? p.x)),
        right: Math.min(p.x + POPUP_CLEAR_PX, Math.max(p.x, drawn?.maxX ?? p.x)),
        top: p.y,
        bottom: p.y,
      },
      { left: 0, top: 0, width: popupAreaWidth(stage, o.listOpen), height: stage.clientHeight },
      18,
      openWindow(stage),
    );
  }
  const sessionPopup = o.sessionPopup;
  const sessionStation = o.sessionStation;
  if (sessionPopup != null && sessionStation != null && stage.clientWidth > 0) {
    const { viewId, stall } = parseAvatarKey(sessionStation);
    const p = current.avatarPoint(viewId, stall);
    if (p == null) return;
    placeLayoutPopup(
      sessionPopup,
      { left: p.x, right: p.x, top: p.y, bottom: p.y },
      { left: 0, top: 0, width: popupAreaWidth(stage, o.listOpen), height: stage.clientHeight },
      24,
      openWindow(stage),
    );
  }
}
