// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { emailError } from '@/lib/field-checks';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { EditButton } from '@/components/edit-button';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { Input } from '@/components/ui/input';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { FormField } from '@/components/ui/form-field';
import { SaveError } from '@/components/ui/field-error';
import { Select } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { useAuth, useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import type { AvatarData } from '@/components/AccountAvatar';
import { AvatarField } from '@/components/avatar/AvatarField';
import { useToast } from '@/components/ui/toast';
import { useSavedToast } from '@/components/saved-message';
import { useFormErrors } from '@/hooks/use-form-errors';
import { applyAvatarChoice, userAvatarPath, type AvatarChoice } from '@/lib/avatar';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { explainUserRefusal } from '@/lib/user-write';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { updateUserNeedsProof } from '@evtivity/lib/admin-equivalent';
import { permissionCatalog } from '@evtivity/lib/permissions';
import { requiresAllSites } from '@evtivity/lib/user-access-scope';
import {
  FactorProofField,
  proofRejection,
  type FactorProof,
  type ProofRejection,
} from '@/components/FactorProofField';
import { useMfaStatus } from '@/components/profile/mfa-status';
import {
  UserAccessField,
  accessKindForRole,
  offeredRoles,
  userAccessBody,
  userAccessKindOf,
  type SiteAccessChoice,
} from '@/components/user/UserAccessField';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { roleLabel } from '@/lib/role-label';

export interface UserDetailUser {
  passkeyCount?: number;
  /** Sign-in is refused until then after repeated wrong passwords or codes. */
  signInLockedUntil?: string | null;
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  roleId: string;
  isActive: boolean;
  hasAllSiteAccess: boolean;
  siteIds: string[];
  /** `fleets` for a fleet user, who reaches only the fleets in `fleetIds`. */
  accessScope?: 'sites' | 'fleets';
  fleetIds?: string[];
  /** The user's permissions (GET /v1/users/:id). */
  permissions?: string[];
  mfaEnabled?: boolean;
  mfaMethod?: string | null;
  /** 'sso' for an account an SSO sign-in created. */
  authSource?: 'password' | 'sso';
  /** SSO may link this password account at its next sign-in. */
  ssoLinkAllowed?: boolean;
  /** The account is bound to its identity provider user. */
  ssoLinked?: boolean;
  /** The user's avatar (GET /v1/users/:id). */
  avatar?: AvatarData | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UserRole {
  id: string;
  name: string;
  /** False for the Fleet Manager role while Fleets is off. */
  assignable?: boolean;
}

export interface UserDetailsTabProps {
  user: UserDetailUser;
  userId: string;
  roles: UserRole[] | undefined;
  /**
   * False when the user holds permissions the operator lacks: only the name
   * can change (the API refuses email, status, role, site access and phone
   * changes).
   */
  canAdminister: boolean;
}

function userForm(user: UserDetailUser) {
  return {
    email: user.email,
    firstName: user.firstName ?? '',
    lastName: user.lastName ?? '',
    phone: user.phone ?? '',
    roleId: user.roleId,
    isActive: user.isActive,
    accessKind: userAccessKindOf(user),
    selectedSiteIds: user.siteIds,
    selectedFleetIds: user.fleetIds ?? [],
  };
}

function userBody(form: ReturnType<typeof userForm>) {
  return {
    email: form.email.trim(),
    firstName: form.firstName.trim(),
    lastName: form.lastName.trim(),
    phone: form.phone.trim() || null,
    roleId: form.roleId,
    isActive: form.isActive,
    access: userAccessBody(form.accessKind, form.selectedSiteIds, form.selectedFleetIds),
  };
}

export function UserDetailsTab({
  user,
  userId,
  roles,
  canAdminister,
}: UserDetailsTabProps): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const canGrantAllSites = useHasAllSiteAccess();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const savedToast = useSavedToast();
  const ownUserId = useAuth((s) => s.user?.id);
  // Another user's avatar needs users:write (the own one is edited on the Profile page, where
  // UserDetail sends the own user). An avatar grants no access, so it takes no proof.
  const canEditAvatar = useHasPermission('users:write');

  const [editing, setEditing] = useState(false);
  const [form, setForm, , base] = useLoadedValues(userForm(user), undefined, {
    recordId: editing ? userId : 'closed',
  });
  const {
    email,
    firstName,
    lastName,
    phone,
    roleId,
    isActive,
    accessKind,
    selectedSiteIds,
    selectedFleetIds,
  } = form;
  const setField = fieldSetter(setForm);
  const setEmail = setField('email');
  const setFirstName = setField('firstName');
  const setLastName = setField('lastName');
  const setPhone = setField('phone');
  const setRoleId = setField('roleId');
  const setIsActive = setField('isActive');
  const setAccessKind = setField('accessKind');
  const setSelectedSiteIds = setField('selectedSiteIds');
  const setSelectedFleetIds = setField('selectedFleetIds');
  const featureFlags = useFeatureFlags();
  // The Fleet Manager role is offered only once Fleets is known to be on.
  const fleetEnabled = featureFlags.isLoaded && featureFlags.flags.fleetEnabled;
  // What a role that decides the access itself (Finance Manager, Fleet Manager) puts back when
  // another role is chosen after it. Null until the person picks an access in this form.
  const [siteAccessChoice, setSiteAccessChoice] = useState<SiteAccessChoice | null>(null);
  const [hasSubmittedEdit, setHasSubmittedEdit] = useState(false);
  // Moving an admin-equivalent user's email or phone, or reactivating one, takes a
  // fresh proof of the signed-in account.
  const { data: mfaStatus } = useMfaStatus();
  const proofKinds = mfaStatus?.factorProofKinds ?? [];
  const [proof, setProof] = useState<FactorProof | null>(null);
  const [proofFailure, setProofFailure] = useState<ProofRejection | null>(null);
  const [proofRound, setProofRound] = useState(0);
  const emailChanged =
    editing && canAdminister && email.trim().toLowerCase() !== user.email.toLowerCase();
  // A role change replaces the permissions with the role defaults: a grant when the
  // defaults hold a permission the user lacks.
  const held = user.permissions ?? [];
  const newRoleName = roles?.find((r) => r.id === roleId)?.name;
  const roleDefaults =
    editing && canAdminister && roleId !== user.roleId && newRoleName != null
      ? permissionCatalog.defaultsFor(newRoleName)
      : null;
  const phoneChanged = editing && canAdminister && phone.trim() !== (user.phone ?? '');
  const reactivated = editing && canAdminister && isActive && !user.isActive;
  // The API's own rule, so the field shows exactly when the API asks.
  const needsProof =
    proofKinds.length > 0 &&
    updateUserNeedsProof({
      held,
      roleName: roles?.find((r) => r.id === user.roleId)?.name ?? '',
      newRole:
        roleDefaults != null && newRoleName != null
          ? { name: newRoleName, defaults: roleDefaults }
          : null,
      accountChanged: emailChanged || phoneChanged || reactivated,
      ssoLinkGranted: false,
    });

  const updateMutation = useMutation({
    mutationFn: (body: {
      email?: string;
      firstName?: string;
      lastName?: string;
      phone?: string | null;
      roleId?: string;
      isActive?: boolean;
      accessScope?: 'sites' | 'fleets';
      hasAllSiteAccess?: boolean;
      siteIds?: string[];
      fleetIds?: string[];
      /** The lists as loaded: the API applies the difference. */
      base?: { siteIds?: string[]; fleetIds?: string[] };
      proof?: FactorProof;
    }) => {
      const path = `/v1/users/${userId}`;
      return api.patch<UserDetailUser>(path, body).catch(explainUserRefusal(path));
    },
    onError: (err: unknown) => {
      setProofFailure(proofRejection(err));
    },
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      setEditing(false);
      setHasSubmittedEdit(false);
    },
  });

  function startEdit(): void {
    setProof(null);
    setProofFailure(null);
    setProofRound((n) => n + 1);
    updateMutation.reset();
    setSiteAccessChoice(null);
    setEditing(true);
  }

  /**
   * The access another role gets: what the person picked, else the stored one. Read when the role
   * changes, because the roles can load after the form opened. All Sites stays only when the stored
   * role is known not to have given it (Finance Manager does).
   */
  function siteAccessForNextRole(): SiteAccessChoice {
    if (siteAccessChoice != null) return siteAccessChoice;
    const storedRole = roles?.find((r) => r.id === user.roleId)?.name;
    const keepsAll = storedRole != null && !requiresAllSites(storedRole);
    return keepsAll && userAccessKindOf(user) === 'all' ? 'all' : 'sites';
  }

  function getEditValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (canAdminister && email.trim() === '') {
      errors.email = t('validation.required');
    } else if (canAdminister) {
      const wrong = emailError(t, email);
      if (wrong != null) errors.email = wrong;
    }
    // An account of an identity provider can have no name: only a name taken away is refused.
    if (firstName.trim() === '' && base.firstName.trim() !== '') {
      errors.firstName = t('validation.required');
    }
    if (lastName.trim() === '' && base.lastName.trim() !== '') {
      errors.lastName = t('validation.required');
    }
    if (roleId.trim() === '') {
      errors.roleId = t('validation.selectRequired');
    }
    // A site-restricted operator cannot leave a user without a site: the
    // user would drop out of its view (the API answers 400 INVALID_SITE_IDS).
    if (
      canAdminister &&
      accessKind === 'sites' &&
      !canGrantAllSites &&
      selectedSiteIds.length === 0
    ) {
      errors.siteIds = t('users.siteAccessRequired');
    }
    return errors;
  }

  const clientErrors = getEditValidationErrors();
  const { errors: editErrors, saveError } = useFormErrors(updateMutation, clientErrors, {
    email,
    firstName,
    lastName,
    phone,
    roleId,
    isActive,
    siteIds: selectedSiteIds,
    fleetIds: selectedFleetIds,
  });

  /** The avatar is stored at once, apart from the form's Save. */
  async function saveAvatar(choice: AvatarChoice): Promise<void> {
    await applyAvatarChoice(userAvatarPath(userId, ownUserId), choice);
    toast({
      title: t(choice.kind === 'remove' ? 'avatar.removed' : 'avatar.saved'),
      variant: 'success',
    });
    // The user page and list, and for the own account the sidebar user menu.
    void queryClient.invalidateQueries({ queryKey: ['users'] });
  }

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmittedEdit(true);
    if (Object.keys(clientErrors).length > 0) return;
    const edited = changedFields(userBody(form), userBody(base));
    if (!canAdminister) {
      updateMutation.mutate({
        ...(edited.firstName !== undefined ? { firstName: edited.firstName } : {}),
        ...(edited.lastName !== undefined ? { lastName: edited.lastName } : {}),
      });
      return;
    }
    if (needsProof && proof == null) return;
    const { email: editedEmail, access, ...fields } = edited;
    updateMutation.mutate({
      ...(needsProof && proof != null ? { proof } : {}),
      ...fields,
      ...(emailChanged && editedEmail !== undefined ? { email: editedEmail } : {}),
      // The role and the access are checked together (the API replaces the
      // permissions with the role defaults on a changed role).
      ...(access === undefined && fields.roleId === undefined
        ? {}
        : fields.roleId !== undefined || accessKind !== base.accessKind || accessKind === 'all'
          ? userAccessBody(accessKind, selectedSiteIds, selectedFleetIds)
          : // The same kind of access: only the sites or fleets given or taken
            // here, so one another person took away does not come back.
            accessKind === 'fleets'
            ? { fleetIds: selectedFleetIds, base: { fleetIds: base.selectedFleetIds } }
            : { siteIds: selectedSiteIds, base: { siteIds: base.selectedSiteIds } }),
    });
  }

  function getRoleName(rid: string): string {
    const name = roles?.find((r) => r.id === rid)?.name;
    return name != null ? roleLabel(name, t) : rid;
  }

  return (
    <TabPanel
      title={t('common.details')}
      actions={
        !editing ? (
          <EditButton access={canEditAvatar} label={t('common.edit')} onClick={startEdit} />
        ) : undefined
      }
    >
      {editing ? (
        <form onSubmit={handleSave} noValidate className="grid gap-6">
          <AvatarField
            avatar={user.avatar}
            firstName={user.firstName}
            lastName={user.lastName}
            access="users:write"
            description={t('avatar.editDescriptionUser')}
            {...(canEditAvatar ? { onSave: saveAvatar } : {})}
          />
          <FormField
            id="edit-email"
            label={t('common.email')}
            error={canAdminister && hasSubmittedEdit && editErrors.email}
          >
            {canAdminister ? (
              <Input
                id="edit-email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                }}
              />
            ) : (
              <Input id="edit-email" value={user.email} disabled />
            )}
          </FormField>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
            <FormField
              id="edit-first"
              label={t('users.firstName')}
              error={hasSubmittedEdit && editErrors.firstName}
            >
              <Input
                id="edit-first"
                value={firstName}
                maxLength={100}
                onChange={(e) => {
                  setFirstName(e.target.value);
                }}
              />
            </FormField>
            <FormField
              id="edit-last"
              label={t('users.lastName')}
              error={hasSubmittedEdit && editErrors.lastName}
            >
              <Input
                id="edit-last"
                value={lastName}
                maxLength={100}
                onChange={(e) => {
                  setLastName(e.target.value);
                }}
              />
            </FormField>
          </div>
          {!canAdminister && (
            <p className="text-sm text-muted-foreground">{t('users.nameOnlyNotice')}</p>
          )}
          {canAdminister && (
            <>
              <FormField
                id="edit-phone"
                label={t('users.phone')}
                error={hasSubmittedEdit && editErrors.phone}
              >
                <Input
                  id="edit-phone"
                  type="tel"
                  value={phone}
                  maxLength={50}
                  onChange={(e) => {
                    setPhone(e.target.value);
                  }}
                  placeholder={t('users.phonePlaceholder')}
                />
              </FormField>
              <FormField
                id="edit-role"
                label={t('users.role')}
                error={hasSubmittedEdit && editErrors.roleId}
              >
                <Select
                  id="edit-role"
                  value={roleId}
                  onChange={(e) => {
                    const name = roles?.find((r) => r.id === e.target.value)?.name;
                    setRoleId(e.target.value);
                    // The role decides the access: Fleets for the Fleet Manager role,
                    // All Sites for the Finance Manager role, the site access chosen before
                    // for every other role.
                    if (name != null)
                      setAccessKind(accessKindForRole(name, siteAccessForNextRole()));
                  }}
                >
                  <option value="">{t('users.selectRole')}</option>
                  {offeredRoles(
                    roles ?? [],
                    canGrantAllSites && fleetEnabled,
                    user.roleId,
                    canGrantAllSites,
                  ).map((role) => (
                    <option key={role.id} value={role.id}>
                      {roleLabel(role.name, t)}
                    </option>
                  ))}
                </Select>
              </FormField>
              <CheckboxField
                id="edit-active"
                label={t('common.active')}
                checked={isActive}
                onChange={(e) => {
                  setIsActive(e.target.checked);
                }}
              />
              <UserAccessField
                idPrefix="edit"
                kind={accessKind}
                onKindChange={(kind) => {
                  setAccessKind(kind);
                  if (kind !== 'fleets') setSiteAccessChoice(kind);
                }}
                siteIds={selectedSiteIds}
                onSiteIdsChange={setSelectedSiteIds}
                fleetIds={selectedFleetIds}
                onFleetIdsChange={setSelectedFleetIds}
                canGrantAllSites={canGrantAllSites}
                roleName={newRoleName}
                error={hasSubmittedEdit ? editErrors.siteIds : undefined}
              />
            </>
          )}
          {needsProof && (
            <FactorProofField
              key={`email-${String(proofRound)}`}
              idPrefix="user-email-proof"
              kinds={proofKinds}
              codeMethod={mfaStatus?.mfaMethod ?? null}
              description={t(roleDefaults != null ? 'users.roleProofHint' : 'users.emailProofHint')}
              onChange={setProof}
              rejection={proofFailure}
              showMissing={hasSubmittedEdit}
            />
          )}
          {updateMutation.isError && <SaveError error={saveError} />}
          <div className="flex justify-end gap-2">
            <CancelButton
              onClick={() => {
                setEditing(false);
                setHasSubmittedEdit(false);
              }}
            />
            <SaveButton access="users:write" isPending={updateMutation.isPending} />
          </div>
        </form>
      ) : (
        <DescriptionList layout="grid">
          <DescriptionItem label={t('common.email')}>{user.email}</DescriptionItem>
          <DescriptionItem label={t('common.name')}>
            {[user.firstName, user.lastName].filter(Boolean).join(' ') || '-'}
          </DescriptionItem>
          <DescriptionItem label={t('users.phone')}>{user.phone ?? '-'}</DescriptionItem>
          <DescriptionItem label={t('users.role')}>
            <Badge variant="secondary">{getRoleName(user.roleId)}</Badge>
          </DescriptionItem>
          <DescriptionItem label={t('common.status')}>
            <Badge variant={user.isActive ? 'default' : 'outline'}>
              {user.isActive ? t('common.active') : t('common.inactive')}
            </Badge>
          </DescriptionItem>
          <DescriptionItem label={t('users.access.label')}>
            {user.accessScope === 'fleets'
              ? t('users.access.fleetsCount', { count: user.fleetIds?.length ?? 0 })
              : user.hasAllSiteAccess
                ? t('users.allSites')
                : t('users.sitesCount', { count: user.siteIds.length })}
          </DescriptionItem>
          <DescriptionItem label={t('users.lastLogin')}>
            {user.lastLoginAt != null
              ? formatDateTime(user.lastLoginAt, timezone)
              : t('common.never')}
          </DescriptionItem>
          <DescriptionItem label={t('common.created')}>
            {formatDateTime(user.createdAt, timezone)}
          </DescriptionItem>
          <DescriptionItem label={t('common.lastUpdated')}>
            {formatDateTime(user.updatedAt, timezone)}
          </DescriptionItem>
        </DescriptionList>
      )}
    </TabPanel>
  );
}
