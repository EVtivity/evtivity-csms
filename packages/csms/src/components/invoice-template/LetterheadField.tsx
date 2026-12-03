// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Upload } from 'lucide-react';
import { sendStorageUpload, type StorageUploadTicket } from '@evtivity/lib/storage-upload';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { RemoveButton } from '@/components/remove-button';
import { ApiError, api, getApiErrorCode } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';

const LETTERHEAD_MAX_BYTES = 2 * 1024 * 1024;
const REASONS = [
  'not_uploaded',
  'not_a_pdf',
  'encrypted',
  'too_many_pages',
  'unreadable',
  'not_a4',
  'active_content',
  'not_own_upload',
  'too_large',
] as const;
type Reason = (typeof REASONS)[number];

interface Props {
  letterheadSha256: string | null;
  onChange: (sha256: string | null) => void;
  disabled?: boolean;
}

/** Why an upload was refused, from the reply's code and `details.reason`. */
function refusalReason(err: unknown): Reason | null {
  const code = getApiErrorCode(err);
  if (code === 'INVOICE_LETTERHEAD_TOO_LARGE') return 'too_large';
  if (code !== 'INVOICE_LETTERHEAD_REJECTED' || !(err instanceof ApiError)) return null;
  const details = (err.body as { details?: { reason?: unknown } } | null)?.details;
  const reason = details?.reason;
  return typeof reason === 'string' && (REASONS as readonly string[]).includes(reason)
    ? (reason as Reason)
    : 'unreadable';
}

/**
 * The template letterhead: one PDF of one or two A4 pages, uploaded into
 * quarantine, checked and cleaned by the server, then named in the next save.
 */
export function LetterheadField({
  letterheadSha256,
  onChange,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noStorage, setNoStorage] = useState(false);

  async function upload(file: File): Promise<void> {
    setError(null);
    if (file.size > LETTERHEAD_MAX_BYTES) {
      setError(
        t('invoiceTemplates.letterheadRefused', {
          reason: t('invoiceTemplates.letterheadReasons.too_large'),
        }),
      );
      return;
    }
    setPending(true);
    try {
      const ticket = await api.post<StorageUploadTicket & { s3Key: string }>(
        '/v1/invoice-templates/letterheads/upload-url',
        { contentType: 'application/pdf', fileSize: file.size },
      );
      const sent = await sendStorageUpload(ticket, file);
      if (!sent.ok) throw new Error(t('invoiceTemplates.letterheadReasons.not_uploaded'));
      const stored = await api.post<{ sha256: string }>(
        '/v1/invoice-templates/letterheads/confirm',
        {
          s3Key: ticket.s3Key,
        },
      );
      onChange(stored.sha256);
    } catch (err) {
      if (getApiErrorCode(err) === 'STORAGE_NOT_CONFIGURED') {
        setNoStorage(true);
        return;
      }
      const reason = refusalReason(err);
      setError(
        reason != null
          ? t('invoiceTemplates.letterheadRefused', {
              reason: t(`invoiceTemplates.letterheadReasons.${reason}`),
            })
          : getErrorMessage(err, t, 'invoiceTemplates.letterheadReasons.not_uploaded'),
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-2">
      <Label htmlFor="invoice-letterhead-file">{t('invoiceTemplates.letterhead')}</Label>
      <p className="text-sm">
        {letterheadSha256 != null
          ? t('invoiceTemplates.letterheadSet')
          : t('invoiceTemplates.letterheadNone')}
      </p>
      <input
        ref={input}
        id="invoice-letterhead-file"
        type="file"
        accept="application/pdf"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file != null) void upload(file);
        }}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          className="relative"
          disabled={disabled || pending || noStorage}
          onClick={() => input.current?.click()}
        >
          <ButtonPendingLabel pending={pending}>
            <span className="flex items-center gap-2">
              <Upload className="h-4 w-4" aria-hidden="true" />
              {t('invoiceTemplates.letterheadUpload')}
            </span>
          </ButtonPendingLabel>
        </Button>
        {letterheadSha256 != null && (
          <RemoveButton
            label={t('invoiceTemplates.letterheadRemove')}
            disabled={disabled || pending}
            onClick={() => {
              onChange(null);
            }}
          />
        )}
      </div>
      {noStorage && (
        <p className="text-sm text-warning-text">
          {t('invoiceTemplates.letterheadStorageMissing')}
        </p>
      )}
      {error != null && <p className="text-sm text-destructive">{error}</p>}
      <p className="text-xs text-muted-foreground">{t('invoiceTemplates.letterheadHelp')}</p>
    </div>
  );
}
