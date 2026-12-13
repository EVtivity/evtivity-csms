// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EntityCombobox } from '@/components/entity-combobox';

export interface FleetMemberSelection {
  id: string;
  name: string;
}

interface FleetMember {
  id: string;
  firstName: string | null;
  lastName: string | null;
}

interface FleetMemberComboboxProps {
  /** Ids of the help and error lines that describe the field (`FormField` passes them). */
  'aria-describedby'?: string | undefined;
  id: string;
  fleetId: string;
  /** The member the card goes to, null for no member. */
  value: FleetMemberSelection | null;
  onSelect: (member: FleetMemberSelection | null) => void;
  /** Offer only active members (default); false also offers inactive ones, such as for a filter. */
  activeOnly?: boolean;
}

export function fleetMemberName(member: {
  firstName: string | null;
  lastName: string | null;
}): string {
  return `${member.firstName ?? ''} ${member.lastName ?? ''}`.trim();
}

/** Search the active members of a fleet by name and pick one, or clear the pick for no member. */
export function FleetMemberCombobox({
  'aria-describedby': describedBy,
  id,
  fleetId,
  value,
  onSelect,
  activeOnly = true,
}: FleetMemberComboboxProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <EntityCombobox<FleetMember>
      aria-describedby={describedBy}
      id={id}
      value={value?.id ?? ''}
      valueLabel={value?.name ?? null}
      onChange={(_memberId, member) => {
        onSelect(member == null ? null : { id: member.id, name: fleetMemberName(member) });
      }}
      placeholder={t('fleets.cards.searchMembers')}
      aria-label={t('fleets.cards.searchMembers')}
      pickedAriaLabel={null}
      queryKey="fleets"
      source="/fleets"
      listPath={`/v1/fleets/${encodeURIComponent(fleetId)}/drivers`}
      listParams={activeOnly ? { active: 'true' } : undefined}
      getLabel={fleetMemberName}
    />
  );
}
