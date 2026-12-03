// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { ConfirmToggle } from '@/components/ui/confirm-toggle';
import { SaveButton } from '@/components/save-button';
import { SavedMessage } from '@/components/saved-message';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { useLoadedValues, useSavedBaseline } from '@/hooks/use-loaded-values';

const ISO15118_KEY = 'smartCharging.iso15118Enabled';
const MAX_POWER_KEY = 'smartCharging.defaultMaxPowerW';
// The range the API accepts.
export const DEFAULT_MAX_POWER_W_MIN = 1;
export const DEFAULT_MAX_POWER_W_MAX = 10_000_000;

interface Props {
  settings: Record<string, unknown> | undefined;
}

interface Values {
  iso15118Enabled: boolean;
  defaultMaxPowerW: string;
}

function parseMaxPowerW(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const watts = Number(text);
  return watts >= DEFAULT_MAX_POWER_W_MIN && watts <= DEFAULT_MAX_POWER_W_MAX ? watts : null;
}

/**
 * The ISO 15118 charging profiles the CSMS sends from an EV's charging needs,
 * and the EV power limit it assumes when the EV reports none.
 */
export function SmartChargingDefaultsSettings({ settings }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const storedIso = settings?.[ISO15118_KEY];
  const storedPower = settings?.[MAX_POWER_KEY];
  // As the OCPP server reads them: a value of another type reads as the default.
  const loaded: Values = {
    iso15118Enabled: typeof storedIso === 'boolean' ? storedIso : true,
    defaultMaxPowerW: typeof storedPower === 'number' ? String(storedPower) : '22000',
  };
  const [values, setValues, takeNextLoad] = useLoadedValues(loaded, () => {
    setHasSubmitted(false);
  });
  const [baseline, setBaseline] = useSavedBaseline(loaded);
  const hasUnsavedChanges = JSON.stringify(values) !== JSON.stringify(baseline);
  const maxPowerW = parseMaxPowerW(values.defaultMaxPowerW);
  const maxPowerInvalid = hasSubmitted && maxPowerW == null;

  const mutation = useMutation({
    mutationFn: async (body: { iso15118Enabled: boolean; defaultMaxPowerW: number }) => {
      await api.put(`/v1/settings/${ISO15118_KEY}`, { value: body.iso15118Enabled });
      await api.put(`/v1/settings/${MAX_POWER_KEY}`, { value: body.defaultMaxPowerW });
    },
    onSuccess: (_data, body) => {
      const saved = {
        iso15118Enabled: body.iso15118Enabled,
        defaultMaxPowerW: String(body.defaultMaxPowerW),
      };
      takeNextLoad(saved);
      setBaseline(saved);
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const update = (next: Partial<Values>): void => {
    setValues((prev) => ({ ...prev, ...next }));
    mutation.reset();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.smartChargingDefaults.title')}</CardTitle>
        <CardDescription>{t('settings.smartChargingDefaults.description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            setHasSubmitted(true);
            if (maxPowerW == null) return;
            mutation.mutate({
              iso15118Enabled: values.iso15118Enabled,
              defaultMaxPowerW: maxPowerW,
            });
          }}
        >
          <div className="flex items-center justify-between rounded-lg border p-4">
            <div className="space-y-0.5">
              <Label className="leading-6">{t('settings.smartChargingDefaults.iso15118')}</Label>
              <p className="text-xs text-muted-foreground">
                {t('settings.smartChargingDefaults.iso15118Help')}
              </p>
            </div>
            <ConfirmToggle
              aria-label={t('settings.smartChargingDefaults.iso15118')}
              label={t('settings.smartChargingDefaults.iso15118')}
              offDescription={t('settings.smartChargingDefaults.iso15118OffEffect')}
              size="lg"
              checked={values.iso15118Enabled}
              onCheckedChange={(checked) => {
                update({ iso15118Enabled: checked });
              }}
            />
          </div>
          <div className="grid max-w-lg gap-2">
            <Label htmlFor="smart-charging-default-max-power">
              {t('settings.smartChargingDefaults.defaultMaxPower')}
            </Label>
            <Input
              id="smart-charging-default-max-power"
              type="number"
              min={DEFAULT_MAX_POWER_W_MIN}
              max={DEFAULT_MAX_POWER_W_MAX}
              step={1}
              value={values.defaultMaxPowerW}
              aria-describedby="smart-charging-default-max-power-help"
              className={maxPowerInvalid ? 'border-destructive' : ''}
              onChange={(e) => {
                update({ defaultMaxPowerW: e.target.value });
              }}
            />
            <p id="smart-charging-default-max-power-help" className="text-xs text-muted-foreground">
              {t('settings.smartChargingDefaults.defaultMaxPowerHelp')}
            </p>
            {maxPowerInvalid && (
              <p className="text-sm text-destructive">
                {t('settings.smartChargingDefaults.defaultMaxPowerRange', {
                  min: DEFAULT_MAX_POWER_W_MIN,
                  max: DEFAULT_MAX_POWER_W_MAX,
                })}
              </p>
            )}
          </div>
          <div className="flex items-center gap-3">
            <SaveButton isPending={mutation.isPending} disabled={!hasUnsavedChanges} />
            {hasUnsavedChanges && (
              <p className="text-sm text-muted-foreground">{t('settings.unsavedChanges')}</p>
            )}
            {mutation.isSuccess && !hasUnsavedChanges && <SavedMessage />}
          </div>
          {mutation.isError && (
            <p className="text-sm text-destructive">{getErrorMessage(mutation.error, t)}</p>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
