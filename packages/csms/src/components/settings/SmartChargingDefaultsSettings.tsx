// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { SaveButton } from '@/components/save-button';
import { SavedMessage } from '@/components/saved-message';
import { useLoadedValues, useSavedBaseline } from '@/hooks/use-loaded-values';
import { useSettingsSave } from '@/hooks/use-settings-save';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useHasCompanyWidePermission } from '@/lib/auth';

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
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const queryClient = useQueryClient();
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const storedIso = settings?.[ISO15118_KEY];
  const storedPower = settings?.[MAX_POWER_KEY];
  // As the OCPP server reads them: a value of another type reads as the default.
  const loaded: Values = {
    iso15118Enabled: typeof storedIso === 'boolean' ? storedIso : true,
    defaultMaxPowerW: typeof storedPower === 'number' ? String(storedPower) : '22000',
  };
  const [values, setValues, takeNextLoad, base] = useLoadedValues(loaded, () => {
    setHasSubmitted(false);
  });
  const saveSettings = useSettingsSave(base);
  const [baseline, setBaseline] = useSavedBaseline(loaded);
  const hasUnsavedChanges = JSON.stringify(values) !== JSON.stringify(baseline);
  const maxPowerW = parseMaxPowerW(values.defaultMaxPowerW);
  const maxPowerInvalid = hasSubmitted && maxPowerW == null;

  const mutation = useMutation({
    mutationFn: (body: { iso15118Enabled: boolean; defaultMaxPowerW: number }) =>
      saveSettings(
        { [ISO15118_KEY]: body.iso15118Enabled, [MAX_POWER_KEY]: body.defaultMaxPowerW },
        { [ISO15118_KEY]: base.iso15118Enabled, [MAX_POWER_KEY]: Number(base.defaultMaxPowerW) },
      ),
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
          <SettingToggleRow
            label={t('settings.smartChargingDefaults.iso15118')}
            description={t('settings.smartChargingDefaults.iso15118Help')}
            offDescription={t('settings.smartChargingDefaults.iso15118OffEffect')}
            checked={values.iso15118Enabled}
            disabled={!canWriteSystem}
            onCheckedChange={(checked) => {
              update({ iso15118Enabled: checked });
            }}
          />
          <FormField
            id="smart-charging-default-max-power"
            label={t('settings.smartChargingDefaults.defaultMaxPower')}
            help={t('settings.smartChargingDefaults.defaultMaxPowerHelp')}
            error={
              maxPowerInvalid
                ? t('settings.smartChargingDefaults.defaultMaxPowerRange', {
                    min: DEFAULT_MAX_POWER_W_MIN,
                    max: DEFAULT_MAX_POWER_W_MAX,
                  })
                : undefined
            }
            className="max-w-lg"
          >
            <Input
              id="smart-charging-default-max-power"
              type="number"
              min={DEFAULT_MAX_POWER_W_MIN}
              max={DEFAULT_MAX_POWER_W_MAX}
              step={1}
              value={values.defaultMaxPowerW}
              invalid={maxPowerInvalid}
              onChange={(e) => {
                update({ defaultMaxPowerW: e.target.value });
              }}
            />
          </FormField>
          <div className="flex items-center gap-3">
            <SaveButton
              access={canWriteSystem}
              isPending={mutation.isPending}
              disabled={!hasUnsavedChanges}
            />
            {hasUnsavedChanges && (
              <p className="text-sm text-muted-foreground">{t('settings.unsavedChanges')}</p>
            )}
            {mutation.isSuccess && !hasUnsavedChanges && <SavedMessage />}
          </div>
          {mutation.isError && <SaveError error={mutation.error} />}
        </form>
      </CardContent>
    </Card>
  );
}
