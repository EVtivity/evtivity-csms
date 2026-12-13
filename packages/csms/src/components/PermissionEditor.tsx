// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  FLEET_USER_PERMISSIONS,
  permissionCatalog,
  type PermissionKind,
} from '@evtivity/lib/permissions';
import { api } from '@/lib/api';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { useIsFleetUser } from '@/lib/auth';

/** A group of `GET /v1/permissions`. */
export interface PermissionGroup {
  resource: string;
  kind: PermissionKind;
  labelKey: string;
  permissions: string[];
}

const FLEET_USER_SET = new Set<string>(FLEET_USER_PERMISSIONS);

interface PermissionEditorProps {
  value: string[];
  onChange: (perms: string[]) => void;
  disabled?: boolean;
  columns?: 1 | 2;
  maxHeight?: string;
  /**
   * Only these permissions are offered (`rolePermissionCeiling` of
   * `lib/permission-ceiling`: a fleet user's list, the finance allow-list);
   * every one when unset.
   */
  allowed?: readonly string[] | undefined;
}

export function PermissionEditor({
  value,
  onChange,
  disabled = false,
  columns = 2,
  maxHeight,
  allowed,
}: PermissionEditorProps): React.JSX.Element {
  const { t } = useTranslation();
  // A fleet user (its own API keys) cannot read the catalog route and never
  // holds more than the fleet user list, so it builds the groups from the
  // built-in catalog.
  const isFleetUser = useIsFleetUser();

  const { data: fetchedGroups = [] } = useQuery({
    queryKey: ['permission-groups'],
    queryFn: () => api.get<PermissionGroup[]>('/v1/permissions'),
    enabled: !isFleetUser,
  });
  const allGroups: PermissionGroup[] = isFleetUser
    ? permissionCatalog.groups().map((g) => ({ ...g, permissions: [...g.permissions] }))
    : fetchedGroups;
  const offered = isFleetUser
    ? (allowed ?? FLEET_USER_PERMISSIONS).filter((p) => FLEET_USER_SET.has(p))
    : allowed;
  const groups =
    offered == null
      ? allGroups
      : allGroups
          .map((g) => ({ ...g, permissions: g.permissions.filter((p) => offered.includes(p)) }))
          .filter((g) => g.permissions.length > 0);

  const valueSet = new Set(value);
  // A write offered without its read (fleetBilling:write for a fleet user) implies the read.
  const offeredSet = new Set(groups.flatMap((g) => g.permissions));

  function handleToggle(perm: string, checked: boolean): void {
    const next = new Set(valueSet);

    if (checked) {
      next.add(perm);
      // Selecting write auto-selects read
      if (perm.endsWith(':write')) {
        const readVersion = perm.replace(':write', ':read');
        if (offeredSet.has(readVersion)) next.add(readVersion);
      }
    } else {
      next.delete(perm);
      // Deselecting read auto-deselects write
      if (perm.endsWith(':read')) {
        const writeVersion = perm.replace(':read', ':write');
        next.delete(writeVersion);
      }
    }

    onChange([...next]);
  }

  const pageGroups = groups.filter((g) => g.kind === 'page');
  const settingsGroups = groups.filter((g) => g.kind === 'settings');

  const gridClass =
    columns === 1 ? 'grid grid-cols-1 gap-2' : 'grid grid-cols-1 md:grid-cols-2 gap-2';

  return (
    <div
      className="space-y-4"
      style={maxHeight != null ? { maxHeight, overflowY: 'auto' } : undefined}
    >
      {pageGroups.length > 0 && (
        <div className="space-y-3">
          <p className="text-sm font-medium">{t('users.pagePermissions')}</p>
          <div className={gridClass}>
            {pageGroups.map((group) => (
              <PermissionGroupRow
                key={group.resource}
                group={group}
                valueSet={valueSet}
                onToggle={handleToggle}
                disabled={disabled}
              />
            ))}
          </div>
        </div>
      )}

      {settingsGroups.length > 0 && (
        <div className="space-y-3">
          <p className="text-sm font-medium">{t('users.settingsPermissions')}</p>
          <div className={gridClass}>
            {settingsGroups.map((group) => (
              <PermissionGroupRow
                key={group.resource}
                group={group}
                valueSet={valueSet}
                onToggle={handleToggle}
                disabled={disabled}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function PermissionGroupRow({
  group,
  valueSet,
  onToggle,
  disabled,
}: {
  group: PermissionGroup;
  valueSet: Set<string>;
  onToggle: (perm: string, checked: boolean) => void;
  disabled: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const searchPerm = group.permissions.find((p) => p.endsWith(':search'));
  const readPerm = group.permissions.find((p) => p.endsWith(':read'));
  const writePerm = group.permissions.find((p) => p.endsWith(':write'));
  // Read and write imply search, which is then shown checked without being stored.
  const searchImplied =
    (readPerm != null && valueSet.has(readPerm)) || (writePerm != null && valueSet.has(writePerm));

  return (
    <div className="flex items-center gap-4 rounded-md border border-border p-2">
      <span className="text-sm font-medium min-w-28">{t(group.labelKey, group.resource)}</span>
      <div className="flex items-center gap-4 ml-auto">
        {searchPerm != null && (
          <CheckboxField
            id={`perm-${searchPerm}`}
            label={t('users.permissionSearch')}
            labelClassName="text-xs"
            rowClassName="gap-1.5"
            checked={valueSet.has(searchPerm) || searchImplied}
            onChange={(e) => {
              onToggle(searchPerm, e.target.checked);
            }}
            disabled={disabled || searchImplied}
          />
        )}
        {readPerm != null && (
          <CheckboxField
            id={`perm-${readPerm}`}
            label={t('users.permissionRead')}
            labelClassName="text-xs"
            rowClassName="gap-1.5"
            checked={valueSet.has(readPerm)}
            onChange={(e) => {
              onToggle(readPerm, e.target.checked);
            }}
            disabled={disabled || (writePerm != null && valueSet.has(writePerm))}
          />
        )}
        {writePerm != null && (
          <CheckboxField
            id={`perm-${writePerm}`}
            label={t('users.permissionWrite')}
            labelClassName="text-xs"
            rowClassName="gap-1.5"
            checked={valueSet.has(writePerm)}
            onChange={(e) => {
              onToggle(writePerm, e.target.checked);
            }}
            disabled={disabled}
          />
        )}
      </div>
    </div>
  );
}
