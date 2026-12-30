// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { permissionCatalog, type Permission } from '@evtivity/lib/permissions';
import { InfoNote } from '@/components/ui/info-note';

/**
 * In place of a part of a page the viewer may open but not read in full: names the permission
 * that is missing, as the permission editor shows it. Not a failed load, so there is no Retry.
 * A whole page the viewer may not open shows `AccessRefused`.
 */
export function MissingPermissionNote({
  permission,
}: {
  permission: Permission;
}): React.JSX.Element {
  const { t } = useTranslation();
  const at = permission.lastIndexOf(':');
  const resource = permission.slice(0, at);
  const group = permissionCatalog.groups().find((g) => g.resource === resource);
  const name = group == null ? resource : t(group.labelKey, resource);
  const section = group?.kind === 'settings' ? `${t('users.settingsPermissions')} > ` : '';
  const action = t(
    permission.endsWith(':write') ? 'users.permissionWrite' : 'users.permissionRead',
  );
  return (
    <div data-testid="missing-permission">
      <InfoNote className="text-sm">
        {t('common.missingPermission', { permission: `${section}${name} (${action})` })}
      </InfoNote>
    </div>
  );
}
