// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Pagination } from '@/components/ui/pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useClientPage } from '@/hooks/use-client-page';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';

/** One Local Controller publishing the campaign firmware for its members. */
export interface CampaignPublication {
  id: number;
  controllerId: string;
  controllerIdentity: string;
  status: string;
  location: string | null;
  updatedAt: string;
}

const PUBLICATION_FAILED = new Set([
  'DownloadFailed',
  'InvalidChecksum',
  'PublishFailed',
  'Rejected',
  'CommandFailed',
  'ControllerOffline',
  'ControllerTimeout',
  'CampaignCanceled',
]);

function publicationVariant(status: string): 'success' | 'destructive' | 'secondary' {
  if (status === 'Published') return 'success';
  if (PUBLICATION_FAILED.has(status)) return 'destructive';
  return 'secondary';
}

/** The Local Controllers serving a campaign: their publication state and location. */
export function CampaignPublicationsCard({
  publications,
}: {
  publications: readonly CampaignPublication[];
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const { pageItems, page, totalPages, setPage } = useClientPage(publications);
  if (publications.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('firmwareCampaigns.publicationsTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {t('firmwareCampaigns.publicationsDescription')}
        </p>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('firmwareCampaigns.publicationController')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead>{t('firmwareCampaigns.publicationLocation')}</TableHead>
                <TableHead>{t('common.lastUpdated')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageItems.map((publication) => (
                <TableRow key={publication.id}>
                  <TableCell className="font-medium">{publication.controllerIdentity}</TableCell>
                  <TableCell>
                    <Badge variant={publicationVariant(publication.status)}>
                      {t(`firmwareCampaigns.publicationStatuses.${publication.status}`, {
                        defaultValue: publication.status,
                      })}
                    </Badge>
                  </TableCell>
                  <TableCell className="wrap-anywhere">
                    {publication.location ?? t('common.na')}
                  </TableCell>
                  <TableCell>{formatDateTime(publication.updatedAt, timezone)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      </CardContent>
    </Card>
  );
}
