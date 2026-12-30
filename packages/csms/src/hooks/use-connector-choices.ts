// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { usePortLabel } from '@/hooks/use-port-label';
import { api } from '@/lib/api';

/** The part of `GET /v1/stations/:id/connectors` a connector choice reads. */
interface StationEvse {
  evseId: number;
  retiredAt?: string | null;
  connectors: Array<{
    connectorId: number;
    connectorType: string | null;
    maxPowerKw: number | string | null;
    retiredAt?: string | null;
  }>;
}

export interface ConnectorChoice {
  /** `<evse>-<connector>`, such as `1-2`. */
  key: string;
  evseId: number;
  label: string;
}

export interface ConnectorChoices {
  /** The connectors in service. Empty until `isLoaded`. */
  options: ConnectorChoice[];
  isLoaded: boolean;
  isFailed: boolean;
  retry: () => void;
}

/** The query key of a station's connectors, shared by every page that reads them. */
export function stationConnectorsKey(stationId: string | undefined): readonly unknown[] {
  return ['stations', stationId, 'connectors'];
}

/** The EVSE number of a connector choice; null for the whole station. */
export function evseIdOfChoice(value: string): number | null {
  const evseId = Number(value.split('-')[0]);
  return value !== '' && Number.isInteger(evseId) ? evseId : null;
}

/** The connectors of a station a reservation can ask for: retired ones take none. */
export function useConnectorChoices(
  stationId: string | null | undefined,
  enabled = true,
): ConnectorChoices {
  const portLabel = usePortLabel();
  const query = useQuery({
    queryKey: stationConnectorsKey(stationId ?? undefined),
    queryFn: () => api.get<StationEvse[]>(`/v1/stations/${stationId ?? ''}/connectors`),
    enabled: enabled && stationId != null,
  });
  const { data } = query;

  const options = useMemo(
    () =>
      (data ?? [])
        .filter((evse) => evse.retiredAt == null)
        .flatMap((evse) => {
          const inService = evse.connectors.filter((connector) => connector.retiredAt == null);
          return inService.map((connector) => {
            const key = `${String(evse.evseId)}-${String(connector.connectorId)}`;
            const id = inService.length > 1 ? key : evse.evseId;
            return { key, evseId: evse.evseId, label: portLabel({ ...connector, id }) };
          });
        }),
    [data, portLabel],
  );

  return {
    options,
    isLoaded: data != null,
    isFailed: query.isLoadingError,
    retry: () => {
      void query.refetch();
    },
  };
}
