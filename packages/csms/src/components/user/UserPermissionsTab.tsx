// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { EditButton } from '@/components/edit-button';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { TabPanel } from '@/components/ui/tab-panel';
import { EmptyState } from '@/components/ui/content-state';
import { PermissionEditor } from '@/components/PermissionEditor';
import { rolePermissionCeiling } from '@/lib/permission-ceiling';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { explainUserRefusal } from '@/lib/user-write';
import { SaveError } from '@/components/ui/field-error';
import {
  FactorProofField,
  proofRejection,
  type FactorProof,
  type ProofRejection,
} from '@/components/FactorProofField';
import { useSavedToast } from '@/components/saved-message';
import { useMfaStatus } from '@/components/profile/mfa-status';

export interface UserPermissionsTabProps {
  userId: string;
  /** False when the user holds permissions the operator lacks: the API refuses the change. */
  canEdit: boolean;
  /** A fleet user: only the fleet user permissions are offered. */
  fleetUser?: boolean;
  /** The user's role: a Finance Manager is offered only the finance allow-list. */
  roleName?: string | undefined;
}

const NONE: string[] = [];

export function UserPermissionsTab({
  userId,
  canEdit,
  fleetUser = false,
  roleName,
}: UserPermissionsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const queryClient = useQueryClient();

  const [editingPermissions, setEditingPermissions] = useState(false);
  // Granting a permission takes a fresh proof of the signed-in account; removing does not.
  const { data: mfaStatus } = useMfaStatus();
  const proofKinds = mfaStatus?.factorProofKinds ?? [];
  const [proof, setProof] = useState<FactorProof | null>(null);
  const [proofFailure, setProofFailure] = useState<ProofRejection | null>(null);
  const [proofAsked, setProofAsked] = useState(false);
  const [proofRound, setProofRound] = useState(0);

  const {
    data: loadedPermissions,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['users', userId, 'permissions'],
    queryFn: () => api.get<string[]>(`/v1/users/${userId}/permissions`),
  });

  const userPermissions = loadedPermissions ?? NONE;
  const loaded = loadedPermissions != null;

  const [editPermissions, setEditPermissions, , base] = useLoadedValues<string[]>(
    userPermissions,
    undefined,
    { recordId: editingPermissions ? userId : 'closed' },
  );
  const grants = editingPermissions && editPermissions.some((p) => !userPermissions.includes(p));
  const needsProof = grants && proofKinds.length > 0;

  const permissionsMutation = useMutation({
    // The API applies the difference from the loaded list (`base`): a
    // permission another user gave or took meanwhile stays.
    mutationFn: (body: { permissions: string[]; proof?: FactorProof }) => {
      const path = `/v1/users/${userId}/permissions`;
      return api
        .put<string[]>(path, { ...body, base: { permissions: base } })
        .catch(explainUserRefusal(path));
    },
    onError: (err: unknown) => {
      setProofFailure(proofRejection(err));
    },
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['users', userId, 'permissions'] });
      setEditingPermissions(false);
    },
  });

  function startEditPermissions(): void {
    setEditingPermissions(true);
    setProof(null);
    setProofFailure(null);
    setProofAsked(false);
    setProofRound((n) => n + 1);
  }

  function save(): void {
    if (needsProof && proof == null) {
      setProofAsked(true);
      return;
    }
    permissionsMutation.mutate({
      permissions: editPermissions,
      ...(needsProof && proof != null ? { proof } : {}),
    });
  }

  return (
    <TabPanel
      title={t('users.permissions')}
      description={loaded ? t('users.writeImpliesRead') : undefined}
      actions={
        loaded && canEdit && !editingPermissions ? (
          <EditButton
            access="users:write"
            label={t('common.edit')}
            onClick={startEditPermissions}
          />
        ) : undefined
      }
      isLoading={isLoading}
      isError={isError}
      onRetry={() => {
        void refetch();
      }}
    >
      {userPermissions.length === 0 && !editingPermissions ? (
        <EmptyState>{t('users.noPermissions')}</EmptyState>
      ) : (
        <div className="space-y-4">
          <PermissionEditor
            value={editingPermissions ? editPermissions : userPermissions}
            onChange={setEditPermissions}
            disabled={!editingPermissions}
            allowed={rolePermissionCeiling({ fleetUser, roleName })}
          />
          {needsProof && (
            <FactorProofField
              key={`permissions-${String(proofRound)}`}
              idPrefix="user-permissions-proof"
              kinds={proofKinds}
              codeMethod={mfaStatus?.mfaMethod ?? null}
              description={t('users.grantProofHint')}
              onChange={setProof}
              rejection={proofFailure}
              showMissing={proofAsked}
            />
          )}
          {permissionsMutation.isError && <SaveError error={permissionsMutation.error} />}
          {editingPermissions && (
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  setEditingPermissions(false);
                }}
              />
              <SaveButton
                access="users:write"
                isPending={permissionsMutation.isPending}
                onClick={save}
              />
            </div>
          )}
        </div>
      )}
    </TabPanel>
  );
}
