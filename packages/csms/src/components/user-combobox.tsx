// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EntityCombobox, type EntityComboboxProps } from '@/components/entity-combobox';

export interface UserComboboxItem {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
}

/** The user's name, or the email when the user has no name. */
export function userComboboxLabel(user: UserComboboxItem): string {
  const name = [user.firstName, user.lastName].filter((p) => p != null && p !== '').join(' ');
  return name !== '' ? name : user.email;
}

type UserComboboxProps = Omit<EntityComboboxProps<UserComboboxItem>, 'placeholder'> & {
  placeholder?: string | undefined;
};

/** Search the operator users by name or email and pick one by id. */
export function UserCombobox({ placeholder, ...props }: UserComboboxProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <EntityCombobox<UserComboboxItem>
      {...props}
      placeholder={placeholder ?? t('users.searchPlaceholder')}
      queryKey="users"
      source="/users"
      listPath="/v1/users"
      itemPath={(id) => `/v1/users/${encodeURIComponent(id)}`}
      getLabel={userComboboxLabel}
      renderItem={(user) => (
        <>
          <span className="font-medium">{userComboboxLabel(user)}</span>{' '}
          {userComboboxLabel(user) !== user.email && (
            <span className="ml-2 text-muted-foreground">{user.email}</span>
          )}
        </>
      )}
    />
  );
}
