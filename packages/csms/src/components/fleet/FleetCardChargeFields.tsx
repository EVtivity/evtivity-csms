// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  FLEET_CARD_CHARGE_SCOPES,
  FLEET_CARD_CHARGE_SITES_MAX,
  USAGE_LIMIT_BOUNDS,
  type FleetCardChargeScope,
} from '@evtivity/lib/fleet-usage-limits';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { SiteMultiPicker } from '@/components/site-multi-picker';
import { api } from '@/lib/api';
import { useIsFleetUser } from '@/lib/auth';
import { formatNumber } from '@/lib/formatting';
import { cn } from '@/lib/utils';

/** The usage limit fields of a fleet RFID card, as the API names them. */
export type CardUsageLimitField =
  | 'dailySessionLimit'
  | 'concurrentSessionLimit'
  | 'monthlyEnergyLimitKwh';

export const CARD_USAGE_LIMIT_FIELDS: readonly {
  field: CardUsageLimitField;
  key: 'daily' | 'concurrent' | 'energy';
  bounds: { min: number; max: number };
}[] = [
  { field: 'dailySessionLimit', key: 'daily', bounds: USAGE_LIMIT_BOUNDS.cardDailySessions },
  {
    field: 'concurrentSessionLimit',
    key: 'concurrent',
    bounds: USAGE_LIMIT_BOUNDS.cardConcurrentSessions,
  },
  {
    field: 'monthlyEnergyLimitKwh',
    key: 'energy',
    bounds: USAGE_LIMIT_BOUNDS.cardMonthlyEnergyKwh,
  },
];

export type CardUsageLimitInputs = Record<CardUsageLimitField, string>;

/**
 * A whole-number limit typed in a field: null for an empty field (no limit; an
 * empty sessions-at-once value follows the company setting),
 * the number within its bounds, else 'invalid'.
 */
export function parseUsageLimitInput(
  text: string,
  bounds: { min: number; max: number },
): number | null | 'invalid' {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  if (!/^\d+$/.test(trimmed)) return 'invalid';
  const value = Number(trimmed);
  if (value < bounds.min || value > bounds.max) return 'invalid';
  return value;
}

/** The field text of a stored limit (empty for none). */
export function usageLimitInput(value: number | null): string {
  return value == null ? '' : String(value);
}

/** The parsed limits, or the fields whose text is not a valid limit. */
export function parseUsageLimits(inputs: CardUsageLimitInputs): {
  values: Record<CardUsageLimitField, number | null>;
  invalid: CardUsageLimitField[];
} {
  const values = {} as Record<CardUsageLimitField, number | null>;
  const invalid: CardUsageLimitField[] = [];
  for (const { field, bounds } of CARD_USAGE_LIMIT_FIELDS) {
    const parsed = parseUsageLimitInput(inputs[field], bounds);
    if (parsed === 'invalid') {
      invalid.push(field);
      values[field] = null;
    } else {
      values[field] = parsed;
    }
  }
  return { values, invalid };
}

/** The scope check of a card form: Chosen Sites needs 1 to 100 sites. */
export function chargeSitesValid(scope: FleetCardChargeScope, siteIds: readonly string[]): boolean {
  return scope !== 'sites' || (siteIds.length > 0 && siteIds.length <= FLEET_CARD_CHARGE_SITES_MAX);
}

export function isSameSiteSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

/** Where a card charges, in the short words of the card list. */
export function FleetCardScopeText({
  scope,
  siteCount,
}: {
  scope: string;
  siteCount: number;
}): React.JSX.Element {
  const { t } = useTranslation();
  if (scope === 'sites') {
    return <span>{t('fleets.cards.chargeScope.sitesCount', { count: siteCount })}</span>;
  }
  if (scope === 'fleet_stations')
    return <span>{t('fleets.cards.chargeScope.fleet_stations')}</span>;
  return <span className="text-muted-foreground">{t('fleets.cards.chargeScope.network')}</span>;
}

interface NamedSite {
  id: string;
  name: string | null;
}

/**
 * Where a fleet RFID card may charge: the whole network, the fleet's own
 * stations or the chosen sites. Operators pick from the site list, a fleet
 * user from the sites that hold its fleet's stations. A fleet user that
 * changes the sites drops the ones an operator chose outside that list.
 */
export function FleetCardChargeScopeField({
  idPrefix,
  fleetId,
  scope,
  onScopeChange,
  siteIds,
  onSiteIdsChange,
  error,
}: {
  idPrefix: string;
  fleetId: string;
  scope: FleetCardChargeScope;
  onScopeChange: (scope: FleetCardChargeScope) => void;
  siteIds: string[];
  onSiteIdsChange: (ids: string[]) => void;
  error: string | undefined;
}): React.JSX.Element {
  const { t } = useTranslation();
  const isFleetUser = useIsFleetUser();
  // A fleet user picks from the sites of its fleet's stations; an operator searches every site.
  const { data: sitesData } = useQuery({
    queryKey: ['fleets', fleetId, 'card-sites'],
    queryFn: () => api.get<{ data: NamedSite[] }>(`/v1/fleets/${fleetId}/card-sites`),
    enabled: isFleetUser && scope === 'sites',
  });
  const sites = sitesData?.data ?? [];
  const listedIds = new Set(sites.map((site) => site.id));
  const unlistedCount =
    isFleetUser && sitesData != null ? siteIds.filter((id) => !listedIds.has(id)).length : 0;
  const changeSites = (ids: string[]): void => {
    onSiteIdsChange(isFleetUser ? ids.filter((id) => listedIds.has(id)) : ids);
  };
  const scopeId = `${idPrefix}-scope`;

  return (
    <div className="grid gap-2">
      <Label htmlFor={scopeId}>{t('fleets.cards.chargeScope.label')}</Label>
      <Select
        id={scopeId}
        value={scope}
        aria-describedby={`${scopeId}-hint`}
        onChange={(e) => {
          const next = FLEET_CARD_CHARGE_SCOPES.find((s) => s === e.target.value);
          if (next != null) onScopeChange(next);
        }}
      >
        {FLEET_CARD_CHARGE_SCOPES.map((s) => (
          <option key={s} value={s}>
            {t(`fleets.cards.chargeScope.${s}`)}
          </option>
        ))}
      </Select>
      <p id={`${scopeId}-hint`} className="text-xs text-muted-foreground">
        {t(
          isFleetUser ? 'fleets.cards.chargeScope.hintFleetUser' : 'fleets.cards.chargeScope.hint',
        )}
      </p>
      {scope === 'sites' && unlistedCount > 0 && (
        <p className="text-sm" data-testid={`${idPrefix}-operator-sites`}>
          {t('fleets.cards.chargeScope.operatorSites', { count: unlistedCount })}
        </p>
      )}
      {scope === 'sites' && !isFleetUser && (
        <SiteMultiPicker
          idPrefix={idPrefix}
          siteIds={siteIds}
          onSiteIdsChange={changeSites}
          invalid={error != null}
        />
      )}
      {scope === 'sites' && isFleetUser && (
        <div
          className={cn(
            'max-h-48 space-y-2 overflow-y-auto rounded-md border p-3',
            error != null ? 'border-destructive' : 'border-border',
          )}
          data-testid={`${idPrefix}-sites-list`}
          role="group"
          aria-label={t('fleets.cards.chargeScope.sitesLabel')}
        >
          {sites.length === 0 && (
            <p className="text-xs text-muted-foreground">{t('fleets.cards.chargeScope.noSites')}</p>
          )}
          {sites.map((site) => (
            <div key={site.id} className="flex items-center gap-2">
              <Checkbox
                id={`${idPrefix}-site-${site.id}`}
                checked={siteIds.includes(site.id)}
                onChange={(e) => {
                  changeSites(
                    e.target.checked
                      ? [...siteIds, site.id]
                      : siteIds.filter((id) => id !== site.id),
                  );
                }}
              />
              <Label htmlFor={`${idPrefix}-site-${site.id}`}>
                {site.name ?? t('common.unnamedSite')}
              </Label>
            </div>
          ))}
        </div>
      )}
      {scope === 'sites' && (
        <p className="text-xs text-muted-foreground">
          {t('fleets.cards.chargeScope.sitesHint', {
            max: formatNumber(FLEET_CARD_CHARGE_SITES_MAX, 0),
          })}
        </p>
      )}
      {error != null && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

/** The three optional usage limits of a fleet RFID card. */
export function FleetCardUsageLimitFields({
  idPrefix,
  values,
  onChange,
  invalid,
}: {
  idPrefix: string;
  values: CardUsageLimitInputs;
  onChange: (field: CardUsageLimitField, value: string) => void;
  /** The fields to show as invalid (after a submit). */
  invalid: readonly CardUsageLimitField[];
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <>
      {CARD_USAGE_LIMIT_FIELDS.map(({ field, key, bounds }) => {
        const id = `${idPrefix}-${key}`;
        const isInvalid = invalid.includes(field);
        return (
          <div key={field} className="grid gap-2">
            <Label htmlFor={id}>{t(`fleets.cards.usageLimits.${key}`)}</Label>
            <Input
              id={id}
              type="number"
              min={bounds.min}
              max={bounds.max}
              step={1}
              value={values[field]}
              onChange={(e) => {
                onChange(field, e.target.value);
              }}
              aria-describedby={`${id}-hint`}
              aria-invalid={isInvalid ? true : undefined}
              className={isInvalid ? 'border-destructive' : ''}
            />
            {isInvalid && (
              <p className="text-sm text-destructive">
                {t('fleets.cards.usageLimits.invalid', {
                  min: formatNumber(bounds.min, 0),
                  max: formatNumber(bounds.max, 0),
                })}
              </p>
            )}
            <p id={`${id}-hint`} className="text-xs text-muted-foreground">
              {t(`fleets.cards.usageLimits.${key}Hint`)}
            </p>
          </div>
        );
      })}
    </>
  );
}
