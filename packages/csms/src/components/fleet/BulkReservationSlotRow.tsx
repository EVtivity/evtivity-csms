// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { memo, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { ConnectorSelect } from '@/components/connector-select';
import { StationCombobox, type StationSelection } from '@/components/station-combobox';
import { FleetMemberCombobox } from '@/components/fleet/FleetMemberCombobox';
import { useConnectorChoices } from '@/hooks/use-connector-choices';
import { CloseIconButton } from '@/components/close-icon-button';
import { FormField } from '@/components/ui/form-field';

export interface BulkReservationSlotState {
  /** Names the row in the form only, so a removed row takes nothing from the others. */
  id: number;
  station: StationSelection | null;
  connectorKey: string;
  driver: { id: string; name: string } | null;
}

let lastSlotId = 0;

export function emptyBulkReservationSlot(): BulkReservationSlotState {
  lastSlotId += 1;
  return { id: lastSlotId, station: null, connectorKey: '', driver: null };
}

interface BulkReservationSlotRowProps {
  fleetId: string;
  slot: BulkReservationSlotState;
  onChange: (next: BulkReservationSlotState) => void;
  /** Gets the id of the row; null for the only row. */
  onRemove: ((id: number) => void) | null;
  /** The EVSEs other rows already picked at this row's station. */
  takenEvses?: ReadonlySet<number> | undefined;
  /** Another row names the same station, so this one cannot take the whole station. */
  stationShared?: boolean;
  /** The form was sent: the row says when it has no station or its connectors are still loading. */
  submitted?: boolean;
}

/**
 * One station of a bulk reservation. A form holds up to 100 of them, so a row renders only when
 * its own values change (`memo`): the form passes functions and sets that stay the same.
 */
export const BulkReservationSlotRow = memo(function BulkReservationSlotRow({
  fleetId,
  slot,
  onChange,
  onRemove,
  takenEvses,
  stationShared = false,
  submitted = false,
}: BulkReservationSlotRowProps): React.JSX.Element {
  const { t } = useTranslation();
  const fieldId = useId();
  const stationFieldId = `${fieldId}-station`;
  const driverFieldId = `${fieldId}-driver`;

  const stationMissing = submitted && slot.station == null;
  const connectorChoices = useConnectorChoices(slot.station?.id);

  return (
    <div className="rounded-md border p-3 space-y-3">
      <div className="flex items-start gap-2">
        <div className="grid gap-3 flex-1 md:grid-cols-3 items-start">
          <FormField
            id={stationFieldId}
            label={t('reservations.stationId')}
            labelClassName="text-xs text-muted-foreground"
            compact
            error={stationMissing ? t('validation.selectRequired') : undefined}
          >
            <StationCombobox
              id={stationFieldId}
              invalid={stationMissing}
              value={slot.station}
              onSelect={(station) => {
                onChange({ ...slot, station, connectorKey: '' });
              }}
            />
          </FormField>
          <FormField
            id={`${fieldId}-connector`}
            label={t('reservations.connector')}
            labelClassName="text-xs text-muted-foreground"
            compact
            // Failed connectors show their own error with Retry.
            error={
              submitted &&
              slot.station != null &&
              !connectorChoices.isLoaded &&
              !connectorChoices.isFailed
                ? t('reservations.connectorsNotLoaded')
                : submitted &&
                    stationShared &&
                    slot.connectorKey === '' &&
                    !connectorChoices.isFailed
                  ? t('validation.selectRequired')
                  : undefined
            }
          >
            <ConnectorSelect
              id={`${fieldId}-connector`}
              hasStation={slot.station != null}
              choices={connectorChoices}
              value={slot.connectorKey}
              onChange={(connectorKey) => {
                onChange({ ...slot, connectorKey });
              }}
              takenEvses={takenEvses}
              wholeStationTaken={stationShared}
            />
          </FormField>
          <FormField
            id={driverFieldId}
            label={t('reservations.driverName')}
            labelClassName="text-xs text-muted-foreground"
            compact
          >
            <FleetMemberCombobox
              id={driverFieldId}
              fleetId={fleetId}
              value={slot.driver}
              onSelect={(driver) => {
                onChange({ ...slot, driver });
              }}
            />
          </FormField>
        </div>
        {onRemove != null && (
          <CloseIconButton
            title={t('reservations.removeSlotStation')}
            onClick={() => {
              onRemove(slot.id);
            }}
            className="mt-5"
          />
        )}
      </div>
    </div>
  );
});
