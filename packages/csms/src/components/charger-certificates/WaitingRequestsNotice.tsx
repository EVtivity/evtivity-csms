// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { api } from '@/lib/api';

/** How many chargers wait for a certificate an operator has to sign; nothing without one. */
export function WaitingRequestsNotice(): React.JSX.Element | null {
  const { t } = useTranslation();
  const query = 'status=pending&certificateType=ChargingStationCertificate&signable=true&limit=1';
  const { data } = useQuery({
    // Prefix of the list of requests: a new or signed one refreshes both.
    queryKey: ['pnc-csr-requests', 'waiting'],
    queryFn: () => api.get<{ total: number }>(`/v1/pnc/csr-requests?${query}`),
  });
  if (data == null || data.total === 0) return null;
  return (
    <Alert variant="warning" className="mb-6">
      <AlertTriangle className="h-4 w-4" />
      <div>
        <AlertTitle>{t('chargerCertificates.requests.waiting', { count: data.total })}</AlertTitle>
        <AlertDescription>
          {`${t('chargerCertificates.requests.waitingText')} `}
          <Link to="/certificates?tab=requests" className="font-medium underline">
            {t('chargerCertificates.requests.show')}
          </Link>
        </AlertDescription>
      </div>
    </Alert>
  );
}
