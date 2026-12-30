// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EntityCombobox, type EntityComboboxProps } from '@/components/entity-combobox';

export interface PartnerComboboxItem {
  id: string;
  name: string;
  countryCode?: string | null;
  partyId?: string | null;
}

type PartnerComboboxProps = Omit<EntityComboboxProps<PartnerComboboxItem>, 'placeholder'> & {
  placeholder?: string | undefined;
};

/** Search the roaming partners by name, country code or party id and pick one by id. */
export function PartnerCombobox({
  placeholder,
  ...props
}: PartnerComboboxProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <EntityCombobox<PartnerComboboxItem>
      {...props}
      placeholder={placeholder ?? t('roaming.partners.searchPlaceholder')}
      queryKey="ocpi-partners"
      source="/roaming"
      listPath="/v1/ocpi/partners"
      itemPath={(id) => `/v1/ocpi/partners/${encodeURIComponent(id)}`}
      getLabel={(partner) => partner.name}
      renderItem={(partner) => (
        <>
          <span className="font-medium">{partner.name}</span>{' '}
          {partner.countryCode != null && partner.partyId != null && (
            <span className="ml-2 text-muted-foreground">
              {partner.countryCode}-{partner.partyId}
            </span>
          )}
        </>
      )}
    />
  );
}
