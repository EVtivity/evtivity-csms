// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import type { UseQueryResult } from '@tanstack/react-query';
import { ErrorState, LoadingState } from '@/components/ui/content-state';
import { CheckList } from '@/components/ui/check-list';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { READINESS_KEY, type Readiness, type ReadinessReason } from './authority';

/** While something is missing the page looks again by itself: nothing announces a changed setup. */
const RECHECK_MS = 10_000;

export function useChargerCertificateReadiness(): UseQueryResult<Readiness> {
  const canRead = useHasPermission('certificates:read');
  return useQuery({
    queryKey: READINESS_KEY,
    queryFn: () => api.get<Readiness>('/v1/certificates/readiness'),
    enabled: canRead,
    refetchInterval: ({ state }) => (state.data?.ready === false ? RECHECK_MS : false),
  });
}

/** The names of the OCPP server processes are for users of all sites; the others get no name. */
const fixOf = (reason: ReadinessReason, detail: string | null) =>
  detail == null && (reason === 'no_tls' || reason === 'not_trusted_yet')
    ? (`${reason}_unnamed` as const)
    : reason;

/**
 * The checks in a card: while they load, when they fail, and for a role that may not see them. The
 * query comes from the page: a second one would ask again each time the card appears.
 */
export function ReadinessPanel({
  query: { data, isError, refetch },
}: {
  query: UseQueryResult<Readiness>;
}): React.JSX.Element {
  const { t } = useTranslation();
  const canRead = useHasPermission('certificates:read');
  if (!canRead) {
    return (
      <p className="text-sm text-muted-foreground">
        {t('chargerCertificates.setup.checksNotAllowed')}
      </p>
    );
  }
  if (data != null) return <ReadinessChecks readiness={data} />;
  if (!isError) return <LoadingState />;
  return (
    <ErrorState
      onRetry={() => {
        void refetch();
      }}
    />
  );
}

/** What charger certificates need, each with its state and, when something is missing, what to do. */
export function ReadinessChecks({ readiness }: { readiness: Readiness }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <CheckList
      aria-label={t('chargerCertificates.setup.checks')}
      items={readiness.checks.map(({ check, state, reason, detail }) => ({
        id: check,
        state,
        text:
          reason == null
            ? t(`chargerCertificates.setup.ok.${check}`, { address: detail ?? '' })
            : t(`chargerCertificates.setup.reason.${reason}`, { detail: detail ?? '' }),
        detail:
          reason == null
            ? undefined
            : t(`chargerCertificates.setup.fix.${fixOf(reason, detail)}`, {
                detail: detail ?? '',
              }),
      }))}
    />
  );
}
