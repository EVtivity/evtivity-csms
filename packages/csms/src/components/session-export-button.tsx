// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { EXPORT_LIMITED_HEADER } from '@evtivity/lib/session-export';
import { useTranslation } from 'react-i18next';
import { ExportButton } from '@/components/export-button';
import { HelpTip } from '@/components/ui/help-tip';
import { useToast } from '@/components/ui/toast';
import { API_BASE_URL } from '@/lib/config';
import { downloadApiFile } from '@/lib/csv-download';
import { getErrorMessage } from '@/lib/error-message';

/**
 * Exports a session list as CSV: the button names the limits of the file, and
 * after the download a warning says when one of them left sessions out
 * (`X-Export-Limited`).
 */
export function SessionExportButton({
  path,
  params,
  fileName,
}: {
  /** The export route, such as `/v1/sessions/export`. */
  path: string;
  /** The search and filters of the list. */
  params: URLSearchParams;
  fileName: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();

  async function exportList(): Promise<void> {
    const query = params.toString();
    try {
      const headers = await downloadApiFile(
        `${API_BASE_URL}${path}${query !== '' ? `?${query}` : ''}`,
        fileName,
      );
      const limits = headers.get(EXPORT_LIMITED_HEADER)?.split(',') ?? [];
      if (limits.length === 0) return;
      toast({
        title: t('sessions.exportLimited'),
        description: [
          ...(limits.includes('days') ? [t('sessions.exportLimitedDays')] : []),
          ...(limits.includes('rows') ? [t('sessions.exportLimitedRows')] : []),
        ].join(' '),
        variant: 'warning',
      });
    } catch (err: unknown) {
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    }
  }

  return (
    <div className="flex items-center gap-2">
      <ExportButton
        label={t('sites.exportCsv')}
        onClick={() => {
          void exportList();
        }}
      />
      <HelpTip content={t('sessions.exportHelp')} />
    </div>
  );
}
