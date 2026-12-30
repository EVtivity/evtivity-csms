// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { TabPanel } from '@/components/ui/tab-panel';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { MfaResetPanel } from '@/components/user/MfaResetPanel';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { explainUserRefusal } from '@/lib/user-write';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { formatDate, useUserTimezone } from '@/lib/timezone';

interface UserApiKey {
  id: number;
  name: string | null;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  tokenSuffix: string | null;
}

export interface UserAccessCardsProps {
  userId: string;
  mfaEnabled: boolean;
  mfaMethod: string | null;
  passkeyCount: number;
}

/**
 * The second factor and the API keys of another user, on the user's Security
 * tab. The parent shows the tab only when the operator holds every permission
 * of the user (the API answers 404 otherwise); the changes also need
 * users:write.
 */
export function UserAccessCards({
  userId,
  mfaEnabled,
  mfaMethod,
  passkeyCount,
}: UserAccessCardsProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const timezone = useUserTimezone();
  const canWrite = useHasPermission('users:write');
  const [revokeKeyId, setRevokeKeyId] = useState<number | null>(null);
  const {
    data: keys,
    isLoading: keysLoading,
    isLoadingError: keysError,
    refetch: refetchKeys,
  } = useQuery({
    queryKey: ['users', userId, 'api-keys'],
    queryFn: () => api.get<UserApiKey[]>(`/v1/users/${userId}/api-keys`),
    staleTime: 30_000,
  });

  const revokeMutation = useMutation({
    mutationFn: (keyId: number) => {
      const path = `/v1/users/${userId}/api-keys/${String(keyId)}`;
      return api.delete<{ success: boolean }>(path).catch(explainUserRefusal(path));
    },
    onSuccess: () => {
      setRevokeKeyId(null);
      void queryClient.invalidateQueries({ queryKey: ['users', userId, 'api-keys'] });
      toast({ title: t('settings.apiKeyRevoked'), variant: 'success' });
    },
    onError: (err: unknown) => {
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    },
  });

  return (
    <>
      <MfaResetPanel
        subject="user"
        resetPath={`/v1/users/${userId}/mfa/reset`}
        queryKey={['users', userId]}
        mfaEnabled={mfaEnabled}
        mfaMethod={mfaMethod}
        passkeyCount={passkeyCount}
        canWrite={canWrite}
      />

      <TabPanel
        title={t('settings.apiKeys')}
        description={t('users.apiKeysDescription')}
        bodyClassName="space-y-4"
      >
        {keysLoading ? (
          <LoadingState />
        ) : keysError ? (
          <ErrorState
            onRetry={() => {
              void refetchKeys();
            }}
          />
        ) : keys == null || keys.length === 0 ? (
          <EmptyState>{t('users.noApiKeys')}</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('settings.apiKeyNameColumn')}</TableHead>
                  <TableHead>{t('settings.apiKeyKeyColumn')}</TableHead>
                  <TableHead>{t('settings.apiKeyCreatedColumn')}</TableHead>
                  <TableHead>{t('settings.apiKeyLastUsedColumn')}</TableHead>
                  <TableHead>{t('settings.apiKeyExpiresColumn')}</TableHead>
                  {canWrite && <TableHead className="text-right">{t('common.actions')}</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {keys.map((key) => (
                  <TableRow key={key.id}>
                    <TableCell className="font-medium">{key.name ?? ''}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {key.tokenSuffix != null ? `...${key.tokenSuffix}` : '-'}
                    </TableCell>
                    <TableCell>{formatDate(key.createdAt, timezone)}</TableCell>
                    <TableCell>
                      {key.lastUsedAt != null
                        ? formatDate(key.lastUsedAt, timezone)
                        : t('settings.apiKeyNeverUsed')}
                    </TableCell>
                    <TableCell>
                      {key.expiresAt == null
                        ? t('settings.apiKeyNever')
                        : formatDate(key.expiresAt, timezone)}
                    </TableCell>
                    {canWrite && (
                      <TableCell className="text-right">
                        <RemoveIconButton
                          access={canWrite}
                          title={t('settings.apiKeyRevoke')}
                          onClick={() => {
                            setRevokeKeyId(key.id);
                          }}
                        />
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </TabPanel>

      <ConfirmDialog
        open={revokeKeyId != null}
        onOpenChange={(open) => {
          if (!open) setRevokeKeyId(null);
        }}
        title={t('settings.apiKeyRevoke')}
        description={t('settings.apiKeyRevokeConfirm')}
        confirmLabel={t('settings.apiKeyRevoke')}
        variant="destructive"
        isPending={revokeMutation.isPending}
        onConfirm={() => {
          if (revokeKeyId != null) revokeMutation.mutate(revokeKeyId);
        }}
      />
    </>
  );
}
