// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { FileUploadButton } from '@/components/ui/file-upload-button';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/textarea';

/** A PEM text: pasted, or read from a file. */
export function PemField({
  id,
  label,
  help,
  value,
  rows = 4,
  required = true,
  error,
  onChange,
}: {
  id: string;
  label: string;
  help?: string;
  value: string;
  rows?: number;
  required?: boolean;
  error?: string | undefined;
  onChange: (text: string) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <FormField id={id} label={label} help={help} as="custom" required={required} error={error}>
      <Textarea
        id={id}
        aria-describedby={help == null ? undefined : `${id}-help`}
        rows={rows}
        className="font-mono"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
      <FileUploadButton
        variant="outline"
        size="sm"
        className="mt-2"
        accept=".pem,.crt,.cer,.key,.txt"
        aria-label={`${t('chargerCertificates.form.chooseFile')}: ${label}`}
        onFiles={([file]) => {
          void file?.text().then(onChange);
        }}
      >
        {t('chargerCertificates.form.chooseFile')}
      </FileUploadButton>
    </FormField>
  );
}
