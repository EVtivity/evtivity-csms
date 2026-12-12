// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Site Type select of the site Details edit form and the New Site page,
// with the Charger Placement select a parking lot adds.

import { useTranslation } from 'react-i18next';
import {
  CHARGER_PLACEMENTS,
  SITE_TYPES,
  type ChargerPlacement,
  type SiteType,
} from '@evtivity/lib/site-layout';
import { Select } from '@/components/ui/select';
import { CHARGER_PLACEMENT_LABEL, SITE_TYPE_LABEL } from './site-type';
import { FormField } from '@/components/ui/form-field';

interface SiteTypeFieldProps {
  id: string;
  value: SiteType;
  onChange: (value: SiteType) => void;
  /** The parking lot's charger placement (shown only for a parking lot). */
  placement: ChargerPlacement;
  onPlacementChange: (value: ChargerPlacement) => void;
}

export function SiteTypeField({
  id,
  value,
  onChange,
  placement,
  onPlacementChange,
}: SiteTypeFieldProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <>
      <FormField
        id={id}
        label={t('sites.layoutSettings.siteType')}
        help={t('sites.layoutSettings.siteTypeHint')}
      >
        <Select
          id={id}
          value={value}
          onChange={(e) => {
            onChange(e.target.value as SiteType);
          }}
        >
          {SITE_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(SITE_TYPE_LABEL[type])}
            </option>
          ))}
        </Select>
      </FormField>
      {value === 'parking_lot' && (
        <FormField
          id={`${id}-placement`}
          label={t('sites.layoutSettings.chargerPlacement')}
          help={t('sites.layoutSettings.chargerPlacementHint')}
        >
          <Select
            id={`${id}-placement`}
            value={placement}
            onChange={(e) => {
              onPlacementChange(e.target.value as ChargerPlacement);
            }}
          >
            {CHARGER_PLACEMENTS.map((p) => (
              <option key={p} value={p}>
                {t(CHARGER_PLACEMENT_LABEL[p])}
              </option>
            ))}
          </Select>
        </FormField>
      )}
    </>
  );
}
