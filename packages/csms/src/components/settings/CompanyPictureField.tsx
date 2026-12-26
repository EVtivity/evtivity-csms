// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import { MAX_PDF_LOGO_BYTES } from '@evtivity/lib/pdf-branding';
import { ResetButton } from '@/components/reset-button';
import { FileUploadButton } from '@/components/ui/file-upload-button';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';

const MAX_KB = MAX_PDF_LOGO_BYTES / 1024;

function read(file: File, as: 'dataUri' | 'text'): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(reader.result as string);
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('The file could not be read'));
    };
    if (as === 'text') reader.readAsText(file);
    else reader.readAsDataURL(file);
  });
}

/** Whether this browser can draw the file, whatever its name says. */
export function isDrawable(dataUri: string): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      resolve(true);
    };
    image.onerror = () => {
      resolve(false);
    };
    image.src = dataUri;
  });
}

interface CompanyPictureFieldProps {
  settingKey: string;
  id: string;
  label: string;
  help: string;
  uploadLabel: string;
  /** `svg`: SVG only, stored as its text (the QR code icon). */
  format?: 'image' | 'svg';
  /** The picture in use differs from the default, so there is something to reset. */
  canReset: boolean;
  /** The value the default is stored as (empty unless a key needs the picture itself). */
  defaultValue?: () => Promise<string>;
  canWrite: boolean;
  onSaved: () => void;
  /** The preview of the picture in use. */
  children: React.ReactNode;
}

/** A company picture: preview, upload with a check of the content, and the way back. */
export function CompanyPictureField({
  settingKey,
  id,
  label,
  help,
  uploadLabel,
  format = 'image',
  canReset,
  defaultValue,
  canWrite,
  onSaved,
  children,
}: CompanyPictureFieldProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [error, setError] = useState<string | undefined>(undefined);
  const mutation = useMutation({
    mutationFn: (value: string) => api.put(`/v1/settings/${settingKey}`, { value }),
    onSuccess: () => {
      toast({ title: t('common.saved'), variant: 'success' });
      onSaved();
    },
    onError: (err: unknown) => {
      setError(getErrorMessage(err, t));
    },
  });

  async function upload(file: File | undefined): Promise<void> {
    if (file == null) return;
    setError(undefined);
    const wrongType = format === 'svg' ? t('settings.invalidSvg') : t('settings.invalidImage');
    if (format === 'svg' && !/\.svg$/i.test(file.name)) {
      setError(wrongType);
      return;
    }
    if (file.size > MAX_PDF_LOGO_BYTES) {
      setError(t('settings.pdfLogoTooLarge', { maxKb: MAX_KB }));
      return;
    }
    try {
      const dataUri = await read(file, 'dataUri');
      if (!(await isDrawable(dataUri))) {
        setError(wrongType);
        return;
      }
      mutation.mutate(format === 'svg' ? await read(file, 'text') : dataUri);
    } catch (err) {
      setError(getErrorMessage(err, t));
    }
  }

  async function reset(): Promise<void> {
    setError(undefined);
    try {
      mutation.mutate(defaultValue != null ? await defaultValue() : '');
    } catch (err) {
      setError(getErrorMessage(err, t));
    }
  }

  return (
    <FormField
      id={id}
      label={label}
      as="group"
      help={`${help} ${t(format === 'svg' ? 'settings.svgFormats' : 'settings.pictureFormats', { maxKb: MAX_KB })}`.trim()}
      error={error}
    >
      <div className="flex flex-wrap items-center gap-4">
        {children}
        <div className="flex flex-wrap items-center gap-2">
          {canWrite && (
            <FileUploadButton
              variant="outline"
              size="sm"
              accept={
                format === 'svg'
                  ? '.svg,image/svg+xml'
                  : 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/x-icon'
              }
              disabled={mutation.isPending}
              onFiles={(files) => {
                void upload(files[0]);
              }}
            >
              {uploadLabel}
            </FileUploadButton>
          )}
          {canReset && (
            <ResetButton
              access={canWrite}
              label={t('settings.pdfLogoReset')}
              disabled={mutation.isPending}
              onClick={() => {
                void reset();
              }}
            />
          )}
        </div>
      </div>
    </FormField>
  );
}
