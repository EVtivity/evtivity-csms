// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Info } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { TabPanel } from '@/components/ui/tab-panel';
import { StartButton } from '@/components/start-button';
import { StopButton } from '@/components/stop-button';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';

interface SiteSimulationRun {
  id: string;
  status: 'running' | 'stopped' | 'finished';
  cars: number;
  startsAt: string;
  endsAt: string;
}

export interface SiteSimulationState {
  available: boolean;
  reason: 'no_simulator_stations' | 'simulator_offline' | 'live_payments' | null;
  simulatorStations: number;
  onlineSimulatorStations: number;
  evses: number;
  run: SiteSimulationRun | null;
}

/** Run lengths offered, minutes. */
export const RUN_LENGTHS = [15, 30, 60, 120, 240, 480, 1440] as const;
const DEFAULT_RUN_MINUTES = 120;

const REASON_KEYS = {
  no_simulator_stations: 'loadManagement.simulation.reasonNoStations',
  simulator_offline: 'loadManagement.simulation.reasonOffline',
  live_payments: 'loadManagement.simulation.reasonLivePayments',
} as const;

export const siteSimulationKey = (siteId: string): readonly unknown[] => [
  'sites',
  siteId,
  'simulation',
];

/** The validation error key of the Cars at Once field, or null. */
export function carsError(value: string, evses: number): string | null {
  const n = Number(value);
  if (value.trim() === '' || !Number.isInteger(n) || n < 1 || n > Math.max(1, evses)) {
    return 'loadManagement.simulation.carsRange';
  }
  return null;
}

/**
 * Starts and stops the site's automatic simulation run: simulated cars charge
 * on the site's simulator stations only. Shown on a site with simulator
 * stations to users who may drive stations and change load management.
 */
export function SiteSimulationCard({ siteId }: { siteId: string }): React.JSX.Element | null {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const queryClient = useQueryClient();
  const canDriveStations = useHasPermission('stations:write');
  const canChangeLoadManagement = useHasPermission('loadManagement:write');
  const canRun = canDriveStations && canChangeLoadManagement;
  const [cars, setCars] = useState('1');
  const [minutes, setMinutes] = useState(String(DEFAULT_RUN_MINUTES));
  const [submitted, setSubmitted] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const query = useQuery({
    queryKey: siteSimulationKey(siteId),
    queryFn: () => api.get<SiteSimulationState>(`/v1/sites/${siteId}/simulation`),
    enabled: canRun,
    refetchInterval: 15_000,
  });
  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: siteSimulationKey(siteId) });
  };
  const start = useMutation({
    mutationFn: () =>
      api.post(`/v1/sites/${siteId}/simulation`, {
        cars: Number(cars),
        runMinutes: Number(minutes),
      }),
    onSuccess: refresh,
  });
  const stop = useMutation({
    mutationFn: () => api.post(`/v1/sites/${siteId}/simulation/stop`, {}),
    onSuccess: () => {
      setConfirmStop(false);
      refresh();
    },
  });
  const state = query.data;
  if (!canRun || state == null || state.simulatorStations === 0) return null;
  const run = state.run;
  const error = carsError(cars, state.evses);

  return (
    <TabPanel title={t('loadManagement.simulation.title')} data-testid="site-simulation">
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {t('loadManagement.simulation.description')}
        </p>
        {run != null ? (
          <div className="space-y-3" data-testid="site-simulation-running">
            <p className="text-sm">
              {t('loadManagement.simulation.running', {
                cars: run.cars,
                endsAt: formatDateTime(run.endsAt, timezone),
              })}
            </p>
            <StopButton
              label={t('loadManagement.simulation.stop')}
              onClick={() => {
                setConfirmStop(true);
              }}
            />
          </div>
        ) : (
          <form
            noValidate
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              setSubmitted(true);
              if (error != null || !state.available) return;
              start.mutate();
            }}
          >
            {state.reason != null && (
              <Alert variant="info">
                <Info className="h-4 w-4" />
                <AlertDescription>{t(REASON_KEYS[state.reason])}</AlertDescription>
              </Alert>
            )}
            <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="simulation-cars">{t('loadManagement.simulation.cars')}</Label>
                <Input
                  id="simulation-cars"
                  type="number"
                  value={cars}
                  aria-describedby="simulation-cars-hint"
                  aria-invalid={submitted && error != null}
                  className={submitted && error != null ? 'border-destructive' : ''}
                  onChange={(e) => {
                    setCars(e.target.value);
                    start.reset();
                  }}
                />
                <p id="simulation-cars-hint" className="text-xs text-muted-foreground">
                  {t('loadManagement.simulation.carsHint', { evses: state.evses })}
                </p>
                {submitted && error != null && (
                  <p className="text-sm text-destructive">
                    {t('loadManagement.simulation.carsRange', { evses: state.evses })}
                  </p>
                )}
              </div>
              <div className="grid gap-2">
                <Label htmlFor="simulation-length">
                  {t('loadManagement.simulation.runLength')}
                </Label>
                <Select
                  id="simulation-length"
                  value={minutes}
                  onChange={(e) => {
                    setMinutes(e.target.value);
                    start.reset();
                  }}
                >
                  {RUN_LENGTHS.map((m) => (
                    <option key={m} value={String(m)}>
                      {m < 60
                        ? t('loadManagement.simulation.minutes', { count: m })
                        : t('loadManagement.simulation.hours', { count: m / 60 })}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
            <StartButton
              type="submit"
              label={t('loadManagement.simulation.start')}
              onClick={() => {
                setSubmitted(true);
              }}
              disabled={!state.available || start.isPending}
            />
            {start.isError && (
              <p className="text-sm text-destructive">{getErrorMessage(start.error, t)}</p>
            )}
          </form>
        )}
      </div>
      <ConfirmDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title={t('loadManagement.simulation.stopTitle')}
        description={t('loadManagement.simulation.stopDescription')}
        confirmLabel={t('loadManagement.simulation.stop')}
        variant="destructive"
        isPending={stop.isPending}
        onConfirm={() => {
          stop.mutate();
        }}
      />
    </TabPanel>
  );
}
