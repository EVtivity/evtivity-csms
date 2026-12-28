// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Archive, ArchiveRestore } from 'lucide-react';
import { CopyableId } from '@/components/copyable-id';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { LoadingLogo } from '@/components/loading-logo';
import { TemplateBadges } from '@/components/invoice-template/TemplateBadges';
import { TemplateEditor } from '@/components/invoice-template/TemplateEditor';
import { MakeDefaultButton } from '@/components/make-default-button';
import { Button } from '@/components/ui/button';
import { DetailPage } from '@/components/ui/detail-page';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState } from '@/components/ui/content-state';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTab } from '@/hooks/use-tab';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { INVOICE_TEMPLATES_KEY } from '@/lib/invoice-templates';
import type { InvoiceTemplateDetail as Detail } from '@/lib/invoice-templates';
import { SaveError } from '@/components/ui/field-error';

/** One invoice template: the editor with its live preview, and its history. */
export function InvoiceTemplateDetail(): React.JSX.Element {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('settings.invoiceTemplates:write');
  const [tab, setTab] = useTab('editor');
  const [confirmArchive, setConfirmArchive] = useState(false);

  const {
    data,
    isLoading,
    isLoadingError: isError,
    error,
    refetch,
  } = useQuery({
    queryKey: [...INVOICE_TEMPLATES_KEY, id],
    queryFn: () => api.get<Detail>(`/v1/invoice-templates/${id}`),
    enabled: id !== '',
  });

  const action = useMutation({
    mutationFn: (kind: 'default' | 'archive' | 'restore') =>
      kind === 'default'
        ? api.put<Detail>(`/v1/invoice-templates/${id}/default`, {})
        : api.post<Detail>(`/v1/invoice-templates/${id}/${kind}`, {}),
    onSuccess: () => {
      setConfirmArchive(false);
      void queryClient.invalidateQueries({ queryKey: INVOICE_TEMPLATES_KEY });
    },
  });

  if (isLoading) return <LoadingLogo />;
  if (isError || data == null) {
    return (
      <ErrorState
        error={error}
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }

  const archived = data.archivedAt != null;
  const canMakeDefault = canWrite && !archived && !data.isDefault;
  const canArchive = canWrite && !archived && !data.isSystem && !data.isDefault;
  const canRestore = canWrite && archived;

  return (
    <DetailPage
      backTo="/settings/invoice-templates"
      title={data.name}
      subtitle={<CopyableId id={data.id} />}
      badges={<TemplateBadges template={data} />}
      actions={
        canMakeDefault || canArchive || canRestore ? (
          <>
            {canMakeDefault && (
              <MakeDefaultButton
                size="header"
                label={t('invoiceTemplates.makeDefault')}
                access="settings.invoiceTemplates:write"
                disabled={action.isPending}
                onClick={() => {
                  action.mutate('default');
                }}
              />
            )}
            {canArchive && (
              <Button
                size="header"
                variant="destructive"
                disabled={action.isPending}
                onClick={() => {
                  setConfirmArchive(true);
                }}
              >
                <Archive className="h-4 w-4" />
                {t('invoiceTemplates.archive')}
              </Button>
            )}
            {canRestore && (
              <Button
                size="header"
                variant="outline"
                disabled={action.isPending}
                onClick={() => {
                  action.mutate('restore');
                }}
              >
                <ArchiveRestore className="h-4 w-4" />
                {t('invoiceTemplates.restore')}
              </Button>
            )}
          </>
        ) : undefined
      }
    >
      <p className="text-sm text-muted-foreground">
        {t('invoiceTemplates.assignedCount', {
          fleets: data.assignedFleets,
          drivers: data.assignedDrivers,
        })}
      </p>
      {action.isError && !confirmArchive && <SaveError error={action.error} />}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="editor">{t('invoiceTemplates.tabs.editor')}</TabsTrigger>
          <TabsTrigger value="history">{t('invoiceTemplates.tabs.history')}</TabsTrigger>
        </TabsList>
        <TabsContent value="editor" keepMounted>
          <TemplateEditor key={data.id} template={data} canWrite={canWrite} />
        </TabsContent>
        <TabsContent value="history">
          <EntityHistoryTab entityType="invoice_template" entityId={data.id} />
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={confirmArchive}
        onOpenChange={(open) => {
          setConfirmArchive(open);
          if (!open) action.reset();
        }}
        title={t('invoiceTemplates.archiveTitle')}
        description={t('invoiceTemplates.archiveConfirm')}
        confirmLabel={t('invoiceTemplates.archive')}
        confirmIcon={<Archive className="h-4 w-4" />}
        variant="destructive"
        isPending={action.isPending}
        onConfirm={() => {
          action.mutate('archive');
        }}
      />
    </DetailPage>
  );
}
