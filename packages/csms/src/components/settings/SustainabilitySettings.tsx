// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { SaveButton } from '@/components/save-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useSettingsSave, type SettingEntries } from '@/hooks/use-settings-save';
import { SavedMessage } from '@/components/saved-message';
import { useHasCompanyWidePermission } from '@/lib/auth';
import {
  NumberSettingField,
  numberSettingText,
  numberSettingTextError,
} from './NumberSettingField';

interface SustainabilitySettingsProps {
  settings: Record<string, unknown> | undefined;
}

interface Values {
  gridEmissionFactor: string;
  evEfficiency: string;
  gasolineEmissionFactor: string;
  avgMpg: string;
}

function entriesOf(values: Values): SettingEntries {
  return {
    'sustainability.gridEmissionFactor': Number(values.gridEmissionFactor),
    'sustainability.evEfficiency': Number(values.evEfficiency),
    'sustainability.gasolineEmissionFactor': Number(values.gasolineEmissionFactor),
    'sustainability.avgMpg': Number(values.avgMpg),
  };
}

export function SustainabilitySettings({
  settings,
}: SustainabilitySettingsProps): React.JSX.Element {
  const { t } = useTranslation();
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const queryClient = useQueryClient();

  const loaded = useMemo(
    () => ({
      gridEmissionFactor: numberSettingText(settings, 'sustainability.gridEmissionFactor'),
      evEfficiency: numberSettingText(settings, 'sustainability.evEfficiency'),
      gasolineEmissionFactor: numberSettingText(settings, 'sustainability.gasolineEmissionFactor'),
      avgMpg: numberSettingText(settings, 'sustainability.avgMpg'),
    }),
    [settings],
  );
  const [submitted, setSubmitted] = useState(false);
  // A settings reload replaces the values only while they are unedited.
  const [values, setValues, takeNextLoad, base] = useLoadedValues<Values>(loaded);
  const saveSettings = useSettingsSave(base);
  const { gridEmissionFactor, evEfficiency, gasolineEmissionFactor, avgMpg } = values;
  const setGridEmissionFactor = (gridEmissionFactor: string): void => {
    setValues((v) => ({ ...v, gridEmissionFactor }));
  };
  const setEvEfficiency = (evEfficiency: string): void => {
    setValues((v) => ({ ...v, evEfficiency }));
  };
  const setGasolineEmissionFactor = (gasolineEmissionFactor: string): void => {
    setValues((v) => ({ ...v, gasolineEmissionFactor }));
  };
  const setAvgMpg = (avgMpg: string): void => {
    setValues((v) => ({ ...v, avgMpg }));
  };

  const sustainabilityMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (vals: Values) => saveSettings(entriesOf(vals), entriesOf(base)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.sustainability')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{t('settings.sustainabilityDescription')}</p>
        <div className="grid gap-4 sm:grid-cols-2 items-start">
          <NumberSettingField
            settingKey="sustainability.gridEmissionFactor"
            id="grid-emission-factor"
            label={t('settings.gridEmissionFactor')}
            help={t('settings.gridEmissionFactorHint')}
            value={gridEmissionFactor}
            onChange={setGridEmissionFactor}
            submitted={submitted}
            disabled={!canWriteSystem}
          />
          <NumberSettingField
            settingKey="sustainability.evEfficiency"
            id="ev-efficiency"
            label={t('settings.evEfficiency')}
            help={t('settings.evEfficiencyHint')}
            value={evEfficiency}
            onChange={setEvEfficiency}
            submitted={submitted}
            disabled={!canWriteSystem}
          />
          <NumberSettingField
            settingKey="sustainability.gasolineEmissionFactor"
            id="gasoline-emission-factor"
            label={t('settings.gasolineEmissionFactor')}
            help={t('settings.gasolineEmissionFactorHint')}
            value={gasolineEmissionFactor}
            onChange={setGasolineEmissionFactor}
            submitted={submitted}
            disabled={!canWriteSystem}
          />
          <NumberSettingField
            settingKey="sustainability.avgMpg"
            id="avg-mpg"
            label={t('settings.avgMpg')}
            help={t('settings.avgMpgHint')}
            value={avgMpg}
            onChange={setAvgMpg}
            submitted={submitted}
            disabled={!canWriteSystem}
          />
        </div>
        <SaveButton
          access={canWriteSystem}
          isPending={sustainabilityMutation.isPending}
          type="button"
          onClick={() => {
            const sent = { gridEmissionFactor, evEfficiency, gasolineEmissionFactor, avgMpg };
            setSubmitted(true);
            const wrong = Object.entries(sent).some(
              ([name, text]) => numberSettingTextError(`sustainability.${name}`, text, t) != null,
            );
            if (wrong) {
              sustainabilityMutation.reset();
              return;
            }
            sustainabilityMutation.mutate(sent, {
              onSuccess: () => {
                takeNextLoad(sent);
              },
            });
          }}
        />
        {sustainabilityMutation.isSuccess &&
          JSON.stringify(sustainabilityMutation.variables) ===
            JSON.stringify({
              gridEmissionFactor,
              evEfficiency,
              gasolineEmissionFactor,
              avgMpg,
            }) && <SavedMessage />}
      </CardContent>
    </Card>
  );
}
