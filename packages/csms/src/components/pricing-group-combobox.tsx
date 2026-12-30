// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EntityCombobox, type EntityComboboxProps } from '@/components/entity-combobox';

export interface PricingGroupComboboxItem {
  id: string;
  name: string;
  description?: string | null;
}

type PricingGroupComboboxProps = Omit<
  EntityComboboxProps<PricingGroupComboboxItem>,
  'placeholder'
> & {
  placeholder?: string | undefined;
};

/** Search the pricing groups by name or description and pick one by id. */
export function PricingGroupCombobox({
  placeholder,
  ...props
}: PricingGroupComboboxProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <EntityCombobox<PricingGroupComboboxItem>
      {...props}
      placeholder={placeholder ?? t('common.search')}
      queryKey="pricing-groups"
      source="/pricing"
      listPath="/v1/pricing-groups"
      itemPath={(id) => `/v1/pricing-groups/${encodeURIComponent(id)}`}
      getLabel={(group) => group.name}
      renderItem={(group) => (
        <>
          <span className="font-medium">{group.name}</span>
          {group.description != null && group.description !== '' && (
            <>
              {' '}
              <span className="ml-2 text-muted-foreground">{group.description}</span>
            </>
          )}
        </>
      )}
    />
  );
}
