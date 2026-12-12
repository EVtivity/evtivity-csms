// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { REPORT_PERIODS, isReportPeriod, type ReportPeriod } from '@evtivity/lib/report-period';
import { Select } from '@/components/ui/select';
import { FormField } from '@/components/ui/form-field';

interface ReportPeriodFieldProps {
  id: string;
  value: ReportPeriod;
  onChange: (period: ReportPeriod) => void;
}

export function ReportPeriodField({
  id,
  value,
  onChange,
}: ReportPeriodFieldProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <FormField id={id} label={t('reports.reportPeriod')} help={t('reports.reportPeriodHelper')}>
      <Select
        id={id}
        value={value}
        onChange={(e) => {
          if (isReportPeriod(e.target.value)) onChange(e.target.value);
        }}
      >
        {REPORT_PERIODS.map((period) => (
          <option key={period} value={period}>
            {t(`reports.periods.${period}`)}
          </option>
        ))}
      </Select>
    </FormField>
  );
}
