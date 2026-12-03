// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Info } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DriverCombobox } from '@/components/driver-combobox';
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
  reason:
    | 'no_simulator_stations'
    | 'real_stations'
    | 'roaming_published'
    | 'simulator_offline'
    | 'live_payments'
    | null;
  simulatorStations: number;
  onlineSimulatorStations: number;
  evses: number;
  /** Usable RFID cards of the driver asked for, null without one. */
  driverCards?: number | null;
  /** The simulator test driver picked until the operator picks another. */
  defaultDriver?: { id: string; name: string } | null;
  run: SiteSimulationRun | null;
}

/** Run lengths offered, minutes. */
export const RUN_LENGTHS = [15, 30, 60, 120, 240, 480, 1440] as const;
const DEFAULT_RUN_MINUTES = 120;

const REASON_KEYS = {
  no_simulator_stations: 'loadManagement.simulation.reasonNoStations',
  real_stations: 'loadManagement.simulation.reasonRealStations',
  roaming_published: 'loadManagement.simulation.reasonRoamingPublished',
  simulator_offline: 'loadManagement.simulation.reasonOffline',
  live_payments: 'loadManagement.simulation.reasonLivePayments',
} as const;

export const siteSimulationKey = (siteId: string): readonly unknown[] => [
  'sites',
  siteId,
  'simulation',
];

/** The most cars a run may ask for: the simulator EVSEs, and the driver's cards once known. */
export function maxCars(evses: number, driverCards: number | null | undefined): number {
  return driverCards == null ? evses : Math.min(evses, driverCards);
}

/** What the Cars at Once field keeps of a typed value: digits only, so no sign, decimal or exponent. */
export function carsInput(value: string): string {
  return value.replace(/\D/g, '');
}

/** The validation error key of the Cars at Once field, or null. */
export function carsError(value: string, max: number): string | null {
  const n = Number(value);
  if (value.trim() === '' || !Number.isInteger(n) || n < 1 || n > Math.max(1, max)) {
    return 'loadManagement.simulation.carsRange';
  }
  return null;
}

/**
 * Starts and stops the site's automatic simulation run: simulated cars charge
 * on the site's simulator stations only. Shown on a site with simulator
 * stations to users who may drive stations, change load management and read
 * drivers. The cars charge with the RFID cards of one chosen driver.
 */
export function SiteSimulationCard({ siteId }: { siteId: string }): React.JSX.Element | null {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const queryClient = useQueryClient();
  const canDriveStations = useHasPermission('stations:write');
  const canChangeLoadManagement = useHasPermission('loadManagement:write');
  const canReadDrivers = useHasPermission('drivers:read');
  const canRun = canDriveStations && canChangeLoadManagement && canReadDrivers;
  // Undefined until the operator picks or clears a driver: the default driver applies.
  const [pickedDriver, setDriver] = useState<{ id: string; name: string } | null | undefined>(
    undefined,
  );
  const [defaultDriver, setDefaultDriver] = useState<{ id: string; name: string } | null>(null);
  const driver = pickedDriver === undefined ? defaultDriver : pickedDriver;
  const [cars, setCars] = useState('1');
  const [minutes, setMinutes] = useState(String(DEFAULT_RUN_MINUTES));
  const [submitted, setSubmitted] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const query = useQuery({
    queryKey: [...siteSimulationKey(siteId), driver?.id ?? null],
    queryFn: () =>
      api.get<SiteSimulationState>(
        `/v1/sites/${siteId}/simulation${
          driver != null ? `?driverId=${encodeURIComponent(driver.id)}` : ''
        }`,
      ),
    placeholderData: (previous) => previous,
    enabled: canRun,
    refetchInterval: 15_000,
  });
  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: siteSimulationKey(siteId) });
  };
  const start = useMutation({
    mutationFn: () =>
      api.post(`/v1/sites/${siteId}/simulation`, {
        driverId: driver?.id,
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
  const offered = state?.defaultDriver ?? null;
  if (pickedDriver === undefined && offered != null && defaultDriver?.id !== offered.id) {
    setDefaultDriver(offered);
  }
  if (!canRun || state == null || state.simulatorStations === 0) return null;
  const run = state.run;
  // Until the reply for the picked driver arrives, its card count is not known.
  const cardsLoading = driver != null && query.isPlaceholderData;
  const driverCards = driver != null && !cardsLoading ? (state.driverCards ?? null) : null;
  const max = maxCars(state.evses, driverCards);
  const error = carsError(cars, max);
  const driverError =
    driver == null
      ? 'loadManagement.simulation.driverRequired'
      : driverCards === 0
        ? 'loadManagement.simulation.noDriverCards'
        : null;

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
              if (error != null || driverError != null || !state.available || cardsLoading) {
                return;
              }
              start.mutate();
            }}
          >
            {state.reason != null && (
              <Alert variant="info">
                <Info className="h-4 w-4" />
                <AlertDescription>{t(REASON_KEYS[state.reason])}</AlertDescription>
              </Alert>
            )}
            <div className="grid gap-2">
              <Label htmlFor="simulation-driver">{t('loadManagement.simulation.driver')}</Label>
              <DriverCombobox
                id="simulation-driver"
                invalid={submitted && driverError != null}
                value={driver}
                onSelect={(d) => {
                  setDriver(d);
                  start.reset();
                }}
              />
              <p className="text-xs text-muted-foreground">
                {t('loadManagement.simulation.driverHint')}
              </p>
              {submitted && driverError != null && (
                <p className="text-sm text-destructive">{t(driverError)}</p>
              )}
            </div>
            <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="simulation-cars">{t('loadManagement.simulation.cars')}</Label>
                <Input
                  id="simulation-cars"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={Math.max(1, max)}
                  step={1}
                  value={cars}
                  aria-describedby="simulation-cars-hint"
                  aria-invalid={submitted && error != null}
                  className={submitted && error != null ? 'border-destructive' : ''}
                  onChange={(e) => {
                    setCars(carsInput(e.target.value));
                    start.reset();
                  }}
                />
                <p id="simulation-cars-hint" className="text-xs text-muted-foreground">
                  {driverCards == null
                    ? t('loadManagement.simulation.carsHint', { evses: state.evses })
                    : t('loadManagement.simulation.carsHintDriver', {
                        evses: state.evses,
                        cards: driverCards,
                      })}
                </p>
                {submitted && error != null && (
                  <p className="text-sm text-destructive">
                    {t('loadManagement.simulation.carsRange', { evses: max })}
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
              disabled={!state.available || cardsLoading || start.isPending}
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
