// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EntityCombobox } from '@/components/entity-combobox';

export interface FleetCardSelection {
  id: string;
  name: string;
}

interface FleetCardOption {
  id: string;
  idToken: string;
  label: string | null;
}

interface FleetCardComboboxProps {
  /** Ids of the help and error lines that describe the field (`FormField` passes them). */
  'aria-describedby'?: string | undefined;
  id: string;
  fleetId: string;
  value: FleetCardSelection | null;
  onSelect: (card: FleetCardSelection | null) => void;
}

/** The card value, with its label when it has one. */
export function fleetCardName(card: { idToken: string; label: string | null }): string {
  return card.label != null && card.label !== '' ? `${card.label} (${card.idToken})` : card.idToken;
}

/** Search the RFID cards of a fleet by value or label and pick one, or clear the pick. */
export function FleetCardCombobox({
  'aria-describedby': describedBy,
  id,
  fleetId,
  value,
  onSelect,
}: FleetCardComboboxProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <EntityCombobox<FleetCardOption>
      aria-describedby={describedBy}
      id={id}
      value={value?.id ?? ''}
      valueLabel={value?.name ?? null}
      onChange={(_cardId, card) => {
        onSelect(card == null ? null : { id: card.id, name: fleetCardName(card) });
      }}
      placeholder={t('fleets.sessionFilters.searchCards')}
      aria-label={t('fleets.sessionFilters.searchCards')}
      pickedAriaLabel={null}
      queryKey="fleets"
      source="/fleets"
      sourceAlso={['fleetCards:read']}
      listPath={`/v1/fleets/${encodeURIComponent(fleetId)}/cards`}
      getLabel={fleetCardName}
      renderItem={(card) => (
        <span className="font-medium wrap-anywhere">{fleetCardName(card)}</span>
      )}
    />
  );
}
