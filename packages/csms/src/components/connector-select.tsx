// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { ErrorState } from '@/components/ui/content-state';
import { Select } from '@/components/ui/select';
import { evseIdOfChoice, type ConnectorChoices } from '@/hooks/use-connector-choices';

interface ConnectorSelectProps {
  /** Ids of the help and error lines that describe the field (`FormField` passes them). */
  'aria-describedby'?: string | undefined;
  id?: string | undefined;
  invalid?: boolean | undefined;
  /** False until a station is picked. */
  hasStation: boolean;
  choices: ConnectorChoices;
  /**
   * The picked connector (`1-2`), only an EVSE (`1`, the connector of a stored reservation:
   * the first one of that EVSE shows), or empty for the whole station.
   */
  value: string;
  onChange: (value: string) => void;
  /** EVSEs another row of the same form already took, with every connector they have. */
  takenEvses?: ReadonlySet<number> | undefined;
  /** Another row of the same form names this station: a connector must be chosen. */
  wholeStationTaken?: boolean | undefined;
}

/**
 * The connector of a reservation. An empty value reserves the whole station, and the field
 * says so. Connectors that cannot be loaded show an error with Retry, never an endless
 * "Loading...": the form must not send a reservation of the whole station meanwhile
 * (`choices.isLoaded`).
 */
export function ConnectorSelect({
  'aria-describedby': describedBy,
  id,
  invalid,
  hasStation,
  choices,
  value,
  onChange,
  takenEvses,
  wholeStationTaken = false,
}: ConnectorSelectProps): React.JSX.Element {
  const { t } = useTranslation();

  if (hasStation && choices.isFailed) return <ErrorState onRetry={choices.retry} />;
  if (!hasStation || !choices.isLoaded) {
    return (
      <Select id={id} aria-describedby={describedBy} invalid={invalid} disabled>
        <option value="">
          {hasStation ? t('common.loading') : t('reservations.selectStationFirst')}
        </option>
      </Select>
    );
  }

  const evseId = evseIdOfChoice(value);
  const picked =
    choices.options.find((option) => option.key === value) ??
    choices.options.find((option) => option.evseId === evseId);
  const options = choices.options.filter(
    (option) => takenEvses?.has(option.evseId) !== true || option === picked,
  );
  const selected = picked?.key ?? value;
  const note =
    choices.options.length === 0
      ? t('reservations.stationWithoutConnectors')
      : options.length === 0
        ? t('reservations.connectorsTaken')
        : value !== ''
          ? null
          : wholeStationTaken
            ? t('reservations.stationInOtherRow')
            : t('reservations.wholeStationNote');
  const noteId = id != null && note != null ? `${id}-note` : undefined;

  return (
    <div className="space-y-1.5">
      <Select
        id={id}
        aria-describedby={[describedBy, noteId].filter(Boolean).join(' ') || undefined}
        invalid={invalid}
        value={selected}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      >
        <option value="">
          {wholeStationTaken ? t('reservations.chooseConnector') : t('reservations.wholeStation')}
        </option>
        {picked == null && value !== '' && (
          // Reserved before the connector went out of service.
          <option value={value}>{t('reservations.connectorRetired', { id: value })}</option>
        )}
        {options.map((option) => (
          <option key={option.key} value={option.key}>
            {option.label}
          </option>
        ))}
      </Select>
      {note != null && (
        <p id={noteId} className="text-xs text-muted-foreground">
          {note}
        </p>
      )}
    </div>
  );
}
