// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The site's layout values as direct actions on the canvas, in Edit mode: the counts of the
// site type with fewer and more buttons (click a count to type it), Turn for
// a lot or yard, and the two-state charger placement or mounting. Each press
// is one undo step that redraws the generated layout. A refused change is
// disabled with its reason; a refused typed count shows the reason at its field.

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RotateCw } from 'lucide-react';
import { AddIconButton } from '@/components/add-icon-button';
import { MinusIconButton } from '@/components/minus-icon-button';
import { Button } from '@/components/ui/button';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { cn } from '@/lib/utils';
import {
  CHARGER_MOUNTINGS,
  CHARGER_PLACEMENTS,
  chargerMountingOf,
  chargerPlacementOf,
  type LayoutStationKind,
  type SiteLayoutSettings,
  type SiteType,
} from '@evtivity/lib/site-layout';
import { NumberField } from './number-field';
import { ON_CLASS } from './ToolButton';
import {
  COUNT_FIELDS,
  TURNING_TYPES,
  countLimit,
  countOf,
  layoutValueRefusal,
  nextFacing,
  type CountField,
  type LayoutValueChange,
  type LayoutValueRefusal,
} from './site-layout-values';

const PLACEMENT_LABEL = {
  islands: 'sites.layoutSettings.chargerPlacementIslands',
  lot_edge: 'sites.layoutSettings.chargerPlacementLotEdge',
} as const;

/** Whether a site type has layout values to set (a custom site has none). */
export function hasLayoutValues(siteType: SiteType): boolean {
  return COUNT_FIELDS[siteType].length > 0 || TURNING_TYPES.has(siteType);
}

export function SiteLayoutBar({
  siteType,
  settings,
  stations,
  onChange,
}: {
  siteType: SiteType;
  /** The settings the drawing uses now (the design's values over the stored ones). */
  settings: SiteLayoutSettings;
  /** The stations at the site: a change may not leave fewer spots than they need. */
  stations: ReadonlyArray<LayoutStationKind | undefined>;
  onChange: (change: LayoutValueChange) => void;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const counts = COUNT_FIELDS[siteType];
  const turns = TURNING_TYPES.has(siteType);
  if (!hasLayoutValues(siteType)) return null;

  const refusalText = (r: LayoutValueRefusal): string => {
    if (r.reason === 'range') return t('layoutDesigner.siteLayout.range', r);
    if (r.reason === 'pairEmpty') return t(`layoutDesigner.siteLayout.pairEmpty.${r.type}`);
    const one = r.stations === 1;
    const tooFew = one
      ? t('layoutDesigner.siteLayout.tooFewForOne', { count: r.spots })
      : t('layoutDesigner.siteLayout.tooFew', { count: r.spots, stations: r.stations });
    // A charger for two spots or more: the number of stations alone does not explain it.
    if (r.needed <= r.stations) return tooFew;
    const sentences = [tooFew, t('layoutDesigner.siteLayout.sideBySide')];
    // Enough spots in all, only split wrongly between the sides: their number says nothing.
    if (r.needed > r.spots) {
      const needed = one
        ? t('layoutDesigner.siteLayout.oneNeeds', { count: r.needed })
        : t('layoutDesigner.siteLayout.spotsNeeded', { count: r.needed });
      sentences.splice(1, 0, needed);
    }
    return sentences.join(' ');
  };
  const refusalOf = (change: LayoutValueChange) =>
    layoutValueRefusal(siteType, settings, change, stations);

  /** A button that applies `change`, or shows why it cannot. */
  const action = (
    key: string,
    change: LayoutValueChange,
    label: string,
    content: React.ReactNode,
    opts: { icon?: boolean; pressed?: boolean } = {},
  ) => {
    const refused = refusalOf(change);
    const button = (
      <Button
        key={key}
        type="button"
        variant="ghost"
        size={opts.icon === true ? 'icon-touch' : 'touch'}
        aria-label={label}
        title={refused == null ? label : undefined}
        {...(opts.pressed != null ? { 'aria-pressed': opts.pressed } : {})}
        className={cn(opts.pressed === true && ON_CLASS)}
        disabled={refused != null}
        onClick={() => {
          onChange(change);
        }}
      >
        {content}
      </Button>
    );
    return refused == null ? (
      button
    ) : (
      <DisabledWithReason key={key} reason={refusalText(refused)}>
        {button}
      </DisabledWithReason>
    );
  };

  return (
    <div
      data-designer-ui
      role="toolbar"
      aria-label={t('layoutDesigner.siteLayout.label')}
      data-testid="designer-site-layout-bar"
      className="pointer-events-auto flex w-max max-w-full flex-wrap items-center justify-center gap-0.5 rounded-lg border bg-card/95 p-0.5 shadow-md"
    >
      {counts.map((field) => (
        <CountControl
          key={field}
          field={field}
          value={countOf(settings, field)}
          refusalOf={refusalOf}
          refusalText={refusalText}
          onChange={onChange}
        />
      ))}
      {siteType === 'parking_lot' &&
        CHARGER_PLACEMENTS.map((p) =>
          action(
            `placement:${p}`,
            { field: 'chargerPlacement', value: p },
            t(PLACEMENT_LABEL[p]),
            t(PLACEMENT_LABEL[p]),
            { pressed: chargerPlacementOf({ ...settings, siteType }) === p },
          ),
        )}
      {siteType === 'office_retail' &&
        CHARGER_MOUNTINGS.map((m) =>
          action(
            `mounting:${m}`,
            { field: 'mounting', value: m },
            t(`layoutDesigner.siteLayout.mounting.${m}`),
            t(`layoutDesigner.siteLayout.mounting.${m}`),
            { pressed: chargerMountingOf(settings) === m },
          ),
        )}
      {turns &&
        action(
          'turn',
          { field: 'facingDeg', value: nextFacing(settings.facingDeg) },
          t('layoutDesigner.siteLayout.turn'),
          <RotateCw className="h-4 w-4" />,
          { icon: true },
        )}
    </div>
  );
}

/** One count: fewer, the count (click to type it), more. */
function CountControl({
  field,
  value,
  refusalOf,
  refusalText,
  onChange,
}: {
  field: CountField;
  value: number;
  refusalOf: (change: LayoutValueChange) => LayoutValueRefusal | null;
  refusalText: (r: LayoutValueRefusal) => string;
  onChange: (change: LayoutValueChange) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [typing, setTyping] = useState(false);
  const name = t(`layoutDesigner.siteLayout.fields.${field}`);
  return (
    <div role="group" aria-label={name} className="flex items-center gap-0.5 px-1">
      <span className="text-xs text-muted-foreground">{name}</span>
      <StepButton
        change={{ field, value: value - 1 }}
        title={t('layoutDesigner.siteLayout.less', { name })}
        refusalOf={refusalOf}
        refusalText={refusalText}
        onChange={onChange}
      />
      {typing ? (
        <NumberField
          name={name}
          value={value}
          range={{ ...countLimit(field), whole: true }}
          className="w-20"
          refusalOf={(typed) => {
            const refused = refusalOf({ field, value: typed });
            return refused == null ? null : refusalText(refused);
          }}
          onApply={(typed) => {
            onChange({ field, value: typed });
          }}
          onClose={() => {
            setTyping(false);
          }}
        />
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="touch"
          className="tabular-nums"
          aria-label={t('layoutDesigner.siteLayout.typeCount', { name, count: value })}
          title={t('layoutDesigner.siteLayout.typeCount', { name, count: value })}
          onClick={() => {
            setTyping(true);
          }}
        >
          {value}
        </Button>
      )}
      <StepButton
        more
        change={{ field, value: value + 1 }}
        title={t('layoutDesigner.siteLayout.more', { name })}
        refusalOf={refusalOf}
        refusalText={refusalText}
        onChange={onChange}
      />
    </div>
  );
}

/** One step of a count (fewer or more), disabled with its reason when refused. */
function StepButton({
  change,
  title,
  more = false,
  refusalOf,
  refusalText,
  onChange,
}: {
  change: LayoutValueChange;
  title: string;
  more?: boolean;
  refusalOf: (change: LayoutValueChange) => LayoutValueRefusal | null;
  refusalText: (r: LayoutValueRefusal) => string;
  onChange: (change: LayoutValueChange) => void;
}): React.JSX.Element {
  const refused = refusalOf(change);
  const props = {
    title,
    size: 'touch' as const,
    disabled: refused != null,
    onClick: () => {
      onChange(change);
    },
  };
  // The bar shows only in Edit mode, which its caller gates on the write permission.
  const button = more ? (
    <AddIconButton {...props} access="local" />
  ) : (
    <MinusIconButton {...props} />
  );
  return refused == null ? (
    button
  ) : (
    <DisabledWithReason reason={refusalText(refused)}>{button}</DisabledWithReason>
  );
}
