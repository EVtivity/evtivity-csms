// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the page says when a layout cannot be saved: which item is the reason
// and what to do about it, in the user's language. The rules themselves are
// the design model's (`checkDesignForWrite`), asked before anything is sent.

import type { TFunction } from 'i18next';
import {
  MAX_COORD_M,
  MAX_POINTS,
  MAX_SIZE_M,
  stationIdOfViewId,
  type DesignElement,
  type DesignFloor,
  type DesignRefusal,
} from '@evtivity/lib/site-layout-design';
import { tileName, tileOfElement } from './palette-defaults';
import { getApiErrorCode } from '@/lib/api';
import { formatNumber } from '@/lib/formatting';

/** The name of a drawn item: its own, the text of a label, else the name of its tile (with the number of a space). */
export function elementName(e: DesignElement, t: TFunction): string {
  if (e.label != null) return e.label;
  if (e.kind === 'label') return e.text;
  const tile = tileOfElement(e);
  const kind = tile == null ? t(`layoutDesigner.kinds.${e.kind}`) : tileName(tile, t);
  return 'spaceNumber' in e && e.spaceNumber != null ? `${kind} ${e.spaceNumber}` : kind;
}

/** Why the open drawing cannot be stored. */
export function refusalText(
  refusal: DesignRefusal,
  floors: readonly DesignFloor[],
  t: TFunction,
): string {
  if (!('elementId' in refusal)) return t(`layoutDesigner.refused.${refusal.reason}`);
  const floor = floors.find((f) => f.id === refusal.floorId);
  const element = floor?.elements.find((e) => e.id === refusal.elementId);
  const name =
    element == null ? t(`layoutDesigner.kinds.${refusal.kind}`) : elementName(element, t);
  const item = floors.length > 1 && floor != null ? `${name} (${floor.name})` : name;
  const max = {
    tooFar: MAX_COORD_M,
    tooLarge: MAX_SIZE_M,
    tooManyCorners: MAX_POINTS,
  }[refusal.reason as string];
  return t(`layoutDesigner.refused.${refusal.reason}`, {
    item,
    max: max == null ? '' : formatNumber(max, 0),
  });
}

/**
 * The error to show for a save the server refused: what it says about a
 * station or a floor plan picture that changed on the site meanwhile. Any
 * other error is returned as it is.
 */
export function serverRefusal(
  err: unknown,
  stations: ReadonlyArray<{ id: string; stationId: string }>,
  t: TFunction,
): unknown {
  if (getApiErrorCode(err) !== 'VALIDATION_ERROR') return err;
  const body = (err as { body?: { field?: unknown; details?: { stationId?: unknown } } }).body;
  const id = body?.details?.stationId;
  const station =
    typeof id === 'string' ? stations.find((s) => s.id === stationIdOfViewId(id)) : undefined;
  if (body?.field === 'floors.plan') return new Error(t('layoutDesigner.refused.plan'));
  if (station != null && body?.field === 'floors.evseSpaces') {
    return new Error(t('layoutDesigner.refused.evses', { station: station.stationId }));
  }
  if (station != null && body?.field === 'stationStyles') {
    return new Error(t('layoutDesigner.refused.style', { station: station.stationId }));
  }
  return new Error(t('layoutDesigner.refused.unknown'));
}
