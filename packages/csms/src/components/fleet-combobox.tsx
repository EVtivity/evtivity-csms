// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EntityCombobox } from '@/components/entity-combobox';

export interface FleetSelection {
  id: string;
  name: string;
}

interface FleetComboboxProps {
  /** Ids of the help and error lines that describe the field (`FormField` passes them). */
  'aria-describedby'?: string | undefined;
  /** Names a field that has an id but no visible `Label`. */
  'aria-label'?: string | undefined;
  /** The input id, so a `Label htmlFor` names the field. */
  id?: string | undefined;
  value: FleetSelection | null;
  onSelect: (fleet: FleetSelection | null) => void;
  /** Fleets left out of the results (those already picked). */
  excludeIds?: readonly string[] | undefined;
}

/** Search the fleets by name and pick one: every fleet is reachable, not only a first page. */
export function FleetCombobox({
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  id,
  value,
  onSelect,
  excludeIds,
}: FleetComboboxProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <EntityCombobox<FleetSelection>
      aria-describedby={describedBy}
      id={id}
      value={value?.id ?? ''}
      valueLabel={value?.name ?? null}
      onChange={(_fleetId, fleet) => {
        onSelect(fleet == null ? null : { id: fleet.id, name: fleet.name });
      }}
      placeholder={t('fleets.searchFleets')}
      aria-label={ariaLabel ?? (id == null ? t('fleets.searchFleets') : undefined)}
      pickedAriaLabel={id == null ? t('tokens.fleet') : null}
      excludeIds={excludeIds}
      queryKey="fleets"
      source="/fleets"
      listPath="/v1/fleets"
      itemPath={(fleetId) => `/v1/fleets/${encodeURIComponent(fleetId)}`}
      getLabel={(fleet) => fleet.name}
    />
  );
}
