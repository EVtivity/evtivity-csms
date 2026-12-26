// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The styles of the site's stations and Local Controllers in the designer: which styles fit
// each one, the style the
// draft holds for it (absent or not fitting: the automatic model, or the
// wall enclosure of a controller), and the change that picks another one.

import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import { freeSpotTypeOf, siteTypeOf } from '@evtivity/lib/site-layout';
import type { LayoutStation } from '../StationCard';
import {
  CONTROLLER_STYLE_IDS,
  chargerConfigOf,
  isChargerStyleId,
  isControllerStyleId,
  styleThumbnailModel,
  type ChargerStyleId,
  type ControllerStyleId,
} from '../site-layout-charger-styles';
import { inServiceLayoutEvses, layoutKindOfStation } from '../site-layout-units';
import {
  stationThumbnailModel,
  type ThumbnailModel,
  type ThumbnailSiteShape,
} from '../site-layout-station-thumbnail';
import type { BrowserComponent } from './DesignerBrowser';
import type { StyleOption } from './StylePicker';
import {
  designWallMount,
  fittingStyleIds,
  stationFixedModel,
  type DesignDraft,
} from '@evtivity/lib/site-layout-design';

export const AUTO_STYLE = 'auto';
export const DEFAULT_CONTROLLER_STYLE: ControllerStyleId = 'wall_enclosure';

/** A Local Controller of the site (the controller list the CSMS already reads). */
export interface DesignerController {
  id: string;
  stationId: string;
}

/**
 * The styles a station may take on the drawn layout, by the shared rule the
 * API's save check calls (`fittingStyleIds`): none for a station with units
 * or one that keeps a fixed model, else the catalog's fit for its EVSEs and
 * connectors (wall boxes only on a facade). On a custom site the station's
 * spot type counts too, so the picker may offer fewer styles than the API
 * accepts, never more.
 */
export function fittingStylesOf(
  station: LayoutStation,
  settings: ThumbnailSiteShape,
): ChargerStyleId[] {
  const units = (station.units?.length ?? 0) > 0 || station.unitCharger != null;
  const kind = layoutKindOfStation(station);
  const siteType = siteTypeOf(settings);
  const connectorTypes = inServiceLayoutEvses(station.evses).flatMap((e) =>
    e.connectors.map((c) => c.connectorType),
  );
  return fittingStyleIds({
    config: chargerConfigOf(station),
    units,
    fixedModel: stationFixedModel(
      {
        kind: station.chargingKind,
        depot: kind.depot,
        connectorTypes,
        ports: kind.ports ?? 1,
        units,
      },
      siteType,
      siteType === 'custom' && station.freePosition != null
        ? freeSpotTypeOf(station.freePosition)
        : undefined,
    ),
    facade: designWallMount(settings),
  });
}

/** The draft without the station styles the stations cannot take (`fittingStylesOf`): what is drawn is what is saved. */
export function withFittingStyles(
  draft: DesignDraft,
  fits: (stationId: string) => ReadonlySet<string> | undefined,
): DesignDraft {
  if (draft.stationStyles == null) return draft;
  const entries = Object.entries(draft.stationStyles);
  const kept = entries.filter(([id, key]) => fits(id)?.has(key) === true);
  return kept.length === entries.length
    ? draft
    : { ...draft, stationStyles: Object.fromEntries(kept) };
}

interface StationChoice {
  station: LayoutStation;
  auto: ThumbnailModel;
  options: StyleOption[];
  fits: ReadonlySet<string>;
}

export interface ComponentStyles {
  /** The style of each station that has a fitting one (the scene's input). */
  chargerStyles: ReadonlyMap<string, ChargerStyleId>;
  /** The style of each controller. */
  controllerStyles: ReadonlyMap<string, ControllerStyleId>;
  stations: BrowserComponent[];
  controllers: BrowserComponent[];
  /** The picker of one station or controller; null when it is not on the site. */
  pickerOf: (
    kind: 'station' | 'controller',
    id: string,
  ) => {
    name: string;
    options: StyleOption[];
    current: string;
    hint: string;
    plate: 'ac' | 'dc';
  } | null;
  /** The draft as Save sends it: station styles that do not fit their station (or a station not on the site) dropped. */
  forSave: (draft: DesignDraft) => DesignDraft;
  /** The draft with `key` picked for the station or controller (`auto` clears a station's). */
  withStyle: (
    draft: DesignDraft,
    kind: 'station' | 'controller',
    id: string,
    key: string,
  ) => DesignDraft;
}

export function useComponentStyles(
  stations: readonly LayoutStation[],
  settings: ThumbnailSiteShape,
  controllers: readonly DesignerController[],
  draft: DesignDraft | null,
  t: TFunction,
): ComponentStyles {
  const choices = useMemo(() => {
    const out = new Map<string, StationChoice>();
    for (const station of stations) {
      const auto = stationThumbnailModel(station, settings);
      const config = chargerConfigOf(station);
      const fitting = fittingStylesOf(station, settings);
      out.set(station.id, {
        station,
        auto,
        fits: new Set(fitting),
        options: [
          { key: AUTO_STYLE, label: t('layoutDesigner.stylePicker.automatic'), model: auto },
          ...fitting.map((id) => ({
            key: id,
            label: t(`layoutDesigner.chargerStyles.${id}`),
            model: styleThumbnailModel(id, config),
          })),
        ],
      });
    }
    return out;
  }, [stations, settings, t]);

  const chargerStyles = useMemo(() => {
    const out = new Map<string, ChargerStyleId>();
    for (const [id, key] of Object.entries(draft?.stationStyles ?? {})) {
      if (isChargerStyleId(key) && choices.get(id)?.fits.has(key) === true) out.set(id, key);
    }
    return out;
  }, [draft?.stationStyles, choices]);

  const controllerStyles = useMemo(() => {
    const out = new Map<string, ControllerStyleId>();
    for (const c of controllers) {
      const key = draft?.controllerStyles?.[c.id];
      out.set(c.id, isControllerStyleId(key) ? key : DEFAULT_CONTROLLER_STYLE);
    }
    return out;
  }, [draft?.controllerStyles, controllers]);

  const styleName = (key: ChargerStyleId | typeof AUTO_STYLE): string =>
    key === AUTO_STYLE
      ? t('layoutDesigner.stylePicker.automatic')
      : t(`layoutDesigner.chargerStyles.${key}`);

  return {
    chargerStyles,
    controllerStyles,
    stations: [...choices.values()].map((c) => ({
      id: c.station.id,
      name: c.station.stationId,
      styleName: styleName(chargerStyles.get(c.station.id) ?? AUTO_STYLE),
    })),
    controllers: controllers.map((c) => ({
      id: c.id,
      name: c.stationId,
      styleName: t(
        `layoutDesigner.controllerStyles.${controllerStyles.get(c.id) ?? DEFAULT_CONTROLLER_STYLE}`,
      ),
    })),
    pickerOf(kind, id) {
      if (kind === 'station') {
        const c = choices.get(id);
        if (c == null) return null;
        return {
          name: c.station.stationId,
          options: c.options,
          current: chargerStyles.get(id) ?? AUTO_STYLE,
          plate: c.station.chargingKind,
          hint: t(
            (c.station.units?.length ?? 0) > 0
              ? 'layoutDesigner.stylePicker.unitsHint'
              : c.options.length > 1
                ? 'layoutDesigner.stylePicker.stationHint'
                : 'layoutDesigner.stylePicker.fixedHint',
          ),
        };
      }
      const c = controllers.find((x) => x.id === id);
      if (c == null) return null;
      return {
        name: c.stationId,
        options: CONTROLLER_STYLE_IDS.map((s) => ({
          key: s,
          label: t(`layoutDesigner.controllerStyles.${s}`),
          model: `controller:${s}`,
        })),
        current: controllerStyles.get(id) ?? DEFAULT_CONTROLLER_STYLE,
        plate: 'dc',
        hint: t('layoutDesigner.stylePicker.controllerHint'),
      };
    },
    forSave: (d) => withFittingStyles(d, (id) => choices.get(id)?.fits),
    withStyle(d, kind, id, key) {
      if (kind === 'station') {
        const rest = Object.entries(d.stationStyles ?? {}).filter(([k]) => k !== id);
        return {
          ...d,
          stationStyles: Object.fromEntries(key === AUTO_STYLE ? rest : [...rest, [id, key]]),
        };
      }
      return { ...d, controllerStyles: { ...(d.controllerStyles ?? {}), [id]: key } };
    },
  };
}
