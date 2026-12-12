// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { CheckboxField } from '@/components/ui/checkbox-field';

/**
 * The Uses Station Units checkbox of the New Station page and the station edit
 * form, laid out like the Simulator station checkbox. Unchecked: the station
 * has no units and the EVSE & Connectors tab shows no unit controls.
 */
export function StationUsesUnitsField({
  id,
  checked,
  onCheckedChange,
}: {
  id: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="space-y-1">
      <CheckboxField
        id={id}
        label={t('stations.usesUnits')}
        help={t('stations.usesUnitsHelp')}
        helpId={`${id}-help`}
        checked={checked}
        onChange={(e) => {
          onCheckedChange(e.target.checked);
        }}
      />
    </div>
  );
}
