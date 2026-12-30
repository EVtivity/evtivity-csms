// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { formatDate, useUserTimezone } from '@/lib/timezone';
import { CHARGER_CERTIFICATES_KEY } from './authority';

interface NotRenewed {
  count: number;
  ended: number;
  firstEnd: string | null;
}

/** One line on the Dashboard, however many chargers have no new certificate; none without one. */
export function NotRenewedNotice(): React.JSX.Element | null {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const { data } = useQuery({
    queryKey: [...CHARGER_CERTIFICATES_KEY, 'not-renewed'],
    queryFn: () => api.get<NotRenewed>('/v1/certificates/not-renewed'),
    enabled: useHasPermission('certificates:read'),
  });
  if (data == null || data.count === 0) return null;
  const { count, ended, firstEnd } = data;
  return (
    <Alert variant="destructive">
      <AlertCircle className="h-4 w-4" />
      <div>
        <AlertTitle>{t('chargerCertificates.notRenewed.title', { count })}</AlertTitle>
        <AlertDescription>
          {ended > 0 && `${t('chargerCertificates.notRenewed.ended', { count: ended })} `}
          {firstEnd != null &&
            `${t('chargerCertificates.notRenewed.next', { date: formatDate(firstEnd, timezone) })} `}
          <Link to="/certificates" className="font-medium underline">
            {t('chargerCertificates.notRenewed.show')}
          </Link>
        </AlertDescription>
      </div>
    </Alert>
  );
}
