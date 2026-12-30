// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useTab } from '@/hooks/use-tab';
import { DetailLoadError } from '@/components/ui/detail-load-error';
import { DetailPage } from '@/components/ui/detail-page';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { CopyableId } from '@/components/copyable-id';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { UserDetailsTab } from '@/components/user/UserDetailsTab';
import type { UserDetailUser, UserRole } from '@/components/user/UserDetailsTab';
import { UserPermissionsTab } from '@/components/user/UserPermissionsTab';
import { UserSecurityTab } from '@/components/user/UserSecurityTab';
import { UserAccessCards } from '@/components/user/UserAccessCards';
import { SsoLinkCard } from '@/components/user/SsoLinkCard';
import { api, getApiErrorCode } from '@/lib/api';
import { explainUserRefusal, USER_NOT_CHANGEABLE } from '@/lib/user-write';
import { isSubsetOf } from '@evtivity/lib/permissions';
import { useAuth, useHasPermission } from '@/lib/auth';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { SaveError } from '@/components/ui/field-error';
import { AccountProofDialog } from '@/components/user/AccountProofDialog';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { AlertTriangle, LockOpen } from 'lucide-react';
import { LoadingLogo } from '@/components/loading-logo';
import { AccountAvatar } from '@/components/AccountAvatar';

export function UserDetail(): React.JSX.Element {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const currentUserId = useAuth((s) => s.user?.id);
  const ownPermissions = useAuth((s) => s.permissions);
  const canWriteUsers = useHasPermission('users:write');
  const canReadAudit = useHasPermission('audit:read');
  const [activeTab, setActiveTab] = useTab('details');
  const queryClient = useQueryClient();
  const { data: securityPublic } = useQuery({
    queryKey: ['security-public'],
    queryFn: () => api.get<{ ssoEnabled?: boolean }>('/v1/security/public'),
  });
  const ssoEnabled = securityPublic?.ssoEnabled === true;

  const isOwnUser = id === currentUserId;

  // Redirect to profile page when viewing own user
  useEffect(() => {
    if (isOwnUser) {
      void navigate('/profile', { replace: true });
    }
  }, [isOwnUser, navigate]);

  const {
    data: user,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['users', id],
    queryFn: () => api.get<UserDetailUser>(`/v1/users/${id ?? ''}`),
    enabled: id != null,
  });

  const timezone = useUserTimezone();
  const [unlocking, setUnlocking] = useState(false);
  // The refusal of the Security tab, kept once that tab is gone.
  const [refusal, setRefusal] = useState<{ userId: string; error: unknown } | null>(null);

  const { data: roles } = useQuery({
    queryKey: ['roles'],
    queryFn: () => api.get<UserRole[]>('/v1/roles'),
  });

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (user == null) {
    return (
      <DetailLoadError backTo="/users" title={t('users.title')} error={error} onRetry={refetch} />
    );
  }

  // Account changes (password, invite, email, status, role, permissions, site
  // access, phone) need every permission of the user: the API answers 404
  // otherwise.
  const canAdminister = isSubsetOf(user.permissions ?? [], ownPermissions);
  // The password reset and the SSO link changes also need users:write.
  const canWriteAccount = canAdminister && canWriteUsers;

  function keepRefusal(error: unknown): void {
    setRefusal({ userId: id ?? '', error });
  }
  function ssoWrite(write: Promise<unknown>): Promise<unknown> {
    return write.catch(explainUserRefusal(`/v1/users/${id ?? ''}`)).catch((err: unknown) => {
      if (getApiErrorCode(err) === USER_NOT_CHANGEABLE) keepRefusal(err);
      throw err;
    });
  }

  return (
    <div className="space-y-6">
      <DetailPage
        backTo="/users"
        leading={
          <AccountAvatar
            avatar={user.avatar}
            firstName={user.firstName}
            lastName={user.lastName}
            size="lg"
          />
        }
        title={user.email}
        subtitle={<CopyableId id={user.id} />}
        badges={
          <Badge variant={user.isActive ? 'default' : 'outline'}>
            {user.isActive ? t('common.active') : t('common.inactive')}
          </Badge>
        }
        nav={<EntityNavButtons resource="users" basePath="/users" currentId={id} />}
      />

      {user.signInLockedUntil != null && (
        <Alert variant="warning" data-testid="user-locked">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-4">
            <span>
              {t('users.lockedUntil', { time: formatDateTime(user.signInLockedUntil, timezone) })}
            </span>
            {canWriteAccount && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setUnlocking(true);
                }}
              >
                <LockOpen className="h-4 w-4" />
                {t('users.unlock')}
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      {unlocking && (
        <AccountProofDialog
          path={`/v1/users/${user.id}/unlock`}
          idPrefix="user-unlock-proof"
          title={t('users.unlock')}
          description={t('users.unlockConfirm')}
          proofHint={t('users.unlockProofHint')}
          success={t('users.unlocked')}
          variant="default"
          queryKey={['users', user.id]}
          onClose={() => {
            setUnlocking(false);
          }}
        />
      )}

      {!canAdminister && refusal?.userId === user.id && <SaveError error={refusal.error} />}

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="details">{t('common.details')}</TabsTrigger>
          <TabsTrigger value="permissions">{t('users.permissions')}</TabsTrigger>
          {canAdminister && <TabsTrigger value="security">{t('users.securityTab')}</TabsTrigger>}
          {canReadAudit && <TabsTrigger value="history">{t('audit.history')}</TabsTrigger>}
        </TabsList>

        <TabsContent value="details">
          <UserDetailsTab
            user={user}
            userId={user.id}
            roles={roles}
            canAdminister={canAdminister}
          />
        </TabsContent>

        <TabsContent value="permissions">
          <UserPermissionsTab
            userId={user.id}
            canEdit={canAdminister}
            fleetUser={user.accessScope === 'fleets'}
            roleName={roles?.find((r) => r.id === user.roleId)?.name}
          />
        </TabsContent>

        {canAdminister && (
          <TabsContent value="security">
            {canWriteAccount && <UserSecurityTab userId={user.id} onRefused={keepRefusal} />}
            <UserAccessCards
              userId={user.id}
              mfaEnabled={user.mfaEnabled === true}
              mfaMethod={user.mfaMethod ?? null}
              passkeyCount={user.passkeyCount ?? 0}
            />
            {/* Readers see the link state; changing it needs users:write. */}
            {ssoEnabled &&
              (canWriteAccount ? (
                <SsoLinkCard
                  linked={user.ssoLinked === true}
                  allowed={user.ssoLinkAllowed === true}
                  allow={(proof) =>
                    ssoWrite(
                      api.patch(`/v1/users/${user.id}`, {
                        ssoLinkAllowed: true,
                        ...(proof != null ? { proof } : {}),
                      }),
                    )
                  }
                  withdraw={() =>
                    ssoWrite(api.patch(`/v1/users/${user.id}`, { ssoLinkAllowed: false }))
                  }
                  unlink={(proof) =>
                    ssoWrite(
                      api.delete(`/v1/users/${user.id}/sso-link`, proof != null ? { proof } : {}),
                    )
                  }
                  onChanged={() => {
                    void queryClient.invalidateQueries({ queryKey: ['users', user.id] });
                  }}
                />
              ) : (
                <SsoLinkCard
                  linked={user.ssoLinked === true}
                  allowed={user.ssoLinkAllowed === true}
                  onChanged={() => undefined}
                />
              ))}
          </TabsContent>
        )}

        {canReadAudit && (
          <TabsContent value="history">
            <EntityHistoryTab entityType="user" entityId={user.id} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
