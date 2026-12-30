// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { useTab } from '@/hooks/use-tab';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { GenerateTab } from '@/components/reports/GenerateTab';
import { GeneratedReportsTab } from '@/components/reports/GeneratedReportsTab';
import { SchedulesTab } from '@/components/reports/SchedulesTab';
import { NeviComplianceTab } from '@/components/reports/NeviComplianceTab';
import { SustainabilityTab } from '@/components/reports/SustainabilityTab';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { useHasPermission } from '@/lib/auth';
import { useReportTypes } from '@/hooks/use-report-types';

export function Reports(): React.JSX.Element {
  const { t } = useTranslation();
  // Without the right to make reports there is no form to fill in: the page opens at the reports.
  const canWrite = useHasPermission('reports:write');
  const [chosen, setTab] = useTab(canWrite ? 'generate' : 'generated');
  const tab = !canWrite && chosen === 'generate' ? 'generated' : chosen;
  const canReadAudit = useHasPermission('audit:read');
  // The station report tabs show only when the caller may run their report type
  // (the server's rule: a Finance Manager without station access gets neither).
  const { all: reportTypes } = useReportTypes();
  const hasType = (type: string): boolean => reportTypes.some((info) => info.type === type);
  // Its figures are counts of sessions: GET /v1/carbon/report asks for sessions:read.
  const canReadSessions = useHasPermission('sessions:read');
  const showSustainability = canReadSessions && hasType('sustainability');
  const showNevi = hasType('nevi');

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('reports.title')}
        subtitle={t(canWrite ? 'reports.subtitle' : 'reports.subtitleReadOnly')}
      />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          {canWrite && <TabsTrigger value="generate">{t('reports.generateTab')}</TabsTrigger>}
          <TabsTrigger value="schedules">{t('reports.schedulesTab')}</TabsTrigger>
          {showSustainability && (
            <TabsTrigger value="sustainability">{t('nav.sustainability')}</TabsTrigger>
          )}
          {showNevi && <TabsTrigger value="nevi">{t('nevi.title')}</TabsTrigger>}
          <TabsTrigger value="generated">{t('reports.generatedReportsTab')}</TabsTrigger>
          {canReadAudit && <TabsTrigger value="history">{t('audit.history')}</TabsTrigger>}
        </TabsList>

        {canWrite && (
          <TabsContent value="generate">
            <GenerateTab
              onGenerated={() => {
                setTab('generated');
              }}
            />
          </TabsContent>
        )}

        <TabsContent value="generated">
          <GeneratedReportsTab />
        </TabsContent>

        <TabsContent value="schedules">
          <SchedulesTab />
        </TabsContent>

        {showSustainability && (
          <TabsContent value="sustainability">
            <SustainabilityTab />
          </TabsContent>
        )}

        {showNevi && (
          <TabsContent value="nevi">
            <NeviComplianceTab />
          </TabsContent>
        )}

        {canReadAudit && (
          <TabsContent value="history">
            {/* Report schedule changes, and generated, downloaded and deleted reports. */}
            <EntityHistoryTab
              entityType="report_schedule"
              entityId={null}
              extraColumns={[
                {
                  header: t('common.name'),
                  className: 'text-sm font-medium',
                  render: (row) => {
                    const after = row.after as { name?: string } | null;
                    const before = row.before as { name?: string } | null;
                    return after?.name ?? before?.name ?? row.entityIdSnapshot;
                  },
                },
              ]}
            />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
