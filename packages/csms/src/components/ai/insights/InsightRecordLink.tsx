// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { EntityLink } from '@/components/entity-link';

/** Records an insight can name, with their detail page. */
const INSIGHT_RECORD_PATHS = {
  station: '/stations/',
  session: '/sessions/',
  site: '/sites/',
  reservation: '/reservations/',
  driver: '/drivers/',
  token: '/tokens/',
} as const;

export type InsightRecordKind = keyof typeof INSIGHT_RECORD_PATHS;

/**
 * A record an insight names: a link to its detail page, labelled the way
 * people know the record (a station's OCPP id, a site's name, a reservation
 * number, a driver's name, an idToken). Without the page's read permission
 * (`EntityLink`), or without a label (the API sends none when the record no longer exists, or a
 * driver to a caller without `drivers:read` or a token to one without
 * `tokens:read`), it shows the plain id
 * instead of a link that would fail. The insight itself is already scoped to
 * the user's sites, and so are the station, session, site and reservation it
 * names. A click does not reach a clickable table row.
 */
export function InsightRecordLink({
  kind,
  id,
  label,
}: {
  kind: InsightRecordKind;
  id: string;
  /** The display label; null shows the plain id. */
  label: string | null | undefined;
}): React.JSX.Element {
  const plain = <span data-testid={`ai-insight-record-${kind}`}>{id}</span>;
  if (label == null || label === '') return plain;
  return (
    <EntityLink
      to={`${INSIGHT_RECORD_PATHS[kind]}${encodeURIComponent(id)}`}
      className="text-link hover:underline"
      data-testid={`ai-insight-record-${kind}`}
      fallback={plain}
      onClick={(e) => {
        e.stopPropagation();
      }}
    >
      {label}
    </EntityLink>
  );
}
