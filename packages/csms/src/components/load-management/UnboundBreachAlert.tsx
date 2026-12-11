// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { AlertCircle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

export interface UnboundBreachNode {
  nodeId: string;
  stationIds: string[];
}

export type UnboundLimitReason =
  | 'late_answer'
  | 'refused'
  | 'limit_reset'
  | 'above_accepted_limit'
  | 'never_sent'
  | 'clear_not_answered'
  | 'stop_not_answered'
  | 'foreign_profile';

/** A limit of a station in the breach that has no bound, by EVSE (null: the station limit). */
export interface UnboundBreachStation {
  stationId: string;
  limits: { evseNumber: number | null; reason: UnboundLimitReason }[];
}

/** Each reason a limit has no bound, named by the shared station limit state. */
const REASON_KEYS = {
  late_answer: 'loadManagement.limitStatus.no_reply_retrying.label',
  refused: 'loadManagement.limitStatus.refused_retrying.label',
  limit_reset: 'loadManagement.limitStatus.resetCause',
  above_accepted_limit: 'loadManagement.breachReasons.aboveAcceptedLimit',
  never_sent: 'loadManagement.breachReasons.notSentYet',
  clear_not_answered: 'loadManagement.limitStatus.no_reply_retrying.label',
  stop_not_answered: 'loadManagement.limitStatus.session_stop_refused.label',
  foreign_profile: 'loadManagement.limitStatus.other_limit_found.label',
} as const satisfies Record<UnboundLimitReason, string>;

/** Every station of the breach once, in natural order (CS-2 before CS-10). */
export function breachStationIds(nodes: readonly UnboundBreachNode[], locale: string): string[] {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  return [...new Set(nodes.flatMap((n) => n.stationIds))].sort((a, b) => collator.compare(a, b));
}

/**
 * The destructive alert naming every station load management cannot bound that
 * puts a component over its limit, with each unconfirmed limit and its reason.
 */
export function UnboundBreachAlert({
  nodes,
  stations = [],
}: {
  nodes: readonly UnboundBreachNode[];
  stations?: readonly UnboundBreachStation[] | undefined;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const stationIds = breachStationIds(nodes, i18n.language);
  const limitsOf = (stationId: string): UnboundBreachStation['limits'] =>
    [...(stations.find((s) => s.stationId === stationId)?.limits ?? [])].sort(
      (a, b) => (a.evseNumber ?? 0) - (b.evseNumber ?? 0),
    );
  return (
    <Alert variant="destructive" className="items-start" data-testid="unbound-breach">
      <AlertCircle className="mt-0.5" />
      <div className="min-w-0 space-y-3">
        <div className="space-y-1">
          <AlertTitle>{t('loadManagement.unboundBreachTitle')}</AlertTitle>
          <AlertDescription>{t('loadManagement.unboundBreachLead')}</AlertDescription>
        </div>
        <ul className="list-disc space-y-1 pl-5 text-sm" data-testid="unbound-breach-stations">
          {stationIds.map((id) => {
            const limits = limitsOf(id);
            return (
              <li key={id} className="wrap-anywhere">
                <span data-testid="unbound-breach-station">{id}</span>
                <ul className="list-[circle] pl-5" data-testid="unbound-breach-limits">
                  {limits.length === 0 ? (
                    <li>{t('loadManagement.breachReasons.notSentYet')}</li>
                  ) : (
                    limits.map((l) => (
                      <li key={`${String(l.evseNumber)}-${l.reason}`}>
                        {t('loadManagement.unboundBreachLimit', {
                          limit:
                            l.evseNumber == null
                              ? t('loadManagement.unboundBreachStationLimit')
                              : t('loadManagement.unboundBreachEvse', { evse: l.evseNumber }),
                          reason: t(REASON_KEYS[l.reason]),
                        })}
                      </li>
                    ))
                  )}
                </ul>
              </li>
            );
          })}
        </ul>
      </div>
    </Alert>
  );
}
