// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Shuffle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { FileUploadButton } from '@/components/ui/file-upload-button';
import { useStorageGuard } from '@/components/StorageUnavailableDialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SaveButton } from '@/components/save-button';
import { CancelButton } from '@/components/cancel-button';
import { RemoveButton } from '@/components/remove-button';
import { AccountAvatar, type AvatarData } from '@/components/AccountAvatar';
import { avatarErrorText, type AvatarChoice } from '@/lib/avatar';
import { cn } from '@/lib/utils';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';
import { LoadingState } from '@/components/ui/content-state';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Label } from '@/components/ui/label';
import { SaveError } from '@/components/ui/field-error';

type AvatarLib = typeof import('@evtivity/lib/account-avatar');
type Generated = import('@evtivity/lib/account-avatar').GeneratedAvatar;

/** The avatar module (DiceBear and the shared rules), loaded on demand out of the first bundle. */
function useAvatarLib(): AvatarLib | null {
  const [lib, setLib] = useState<AvatarLib | null>(null);
  useEffect(() => {
    let active = true;
    void import('@evtivity/lib/account-avatar').then((mod) => {
      if (active) setLib(mod);
    });
    return () => {
      active = false;
    };
  }, []);
  return lib;
}

const FILE_MESSAGES = {
  wrong_type: 'avatar.wrongType',
  too_large: 'avatar.tooLarge',
} as const;

export interface AvatarEditorProps {
  /** The current avatar. */
  avatar: AvatarData | null | undefined;
  firstName: string | null | undefined;
  lastName: string | null | undefined;
  /**
   * Stores the choice. A rejection shows its message and keeps the editor
   * open; success closes it (`onDone`).
   */
  onSave: (choice: AvatarChoice) => Promise<void>;
  /** Called after a save, a removal or a cancel. */
  onDone: () => void;
  /** Who may store the avatar (see `AvatarField`): gates Save, Remove and the upload. */
  access: WriteAccess;
}

/**
 * The CSMS avatar editor (Profile page, user and driver edit forms, New pages): a DiceBear Avataaars builder with Random and None options, a
 * photo upload (JPEG, PNG or WebP smaller than 1 MB, checked here before any
 * request) and Remove. The option lists, the allow-list and the file check
 * come from `@evtivity/lib/account-avatar`, shared with the portal and the API.
 */
export function AvatarEditor({
  avatar,
  firstName,
  lastName,
  onSave,
  onDone,
  access,
}: AvatarEditorProps): React.JSX.Element {
  const { t } = useTranslation();
  const canStore = useWriteAllowed(access);
  const lib = useAvatarLib();
  const [mode, setMode] = useState<'create' | 'upload'>('create');
  const [draft, setDraft] = useState<Generated | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  const storage = useStorageGuard();

  // Start from the saved generated avatar, else a random one.
  useEffect(() => {
    if (lib != null && draft == null) setDraft(lib.editableGeneratedAvatar(avatar));
  }, [lib, avatar, draft]);

  async function run(choice: AvatarChoice): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await onSave(choice);
      onDone();
    } catch (err) {
      if (!storage.handleUploadError(err)) {
        setError(avatarErrorText(err, t));
      }
    } finally {
      setBusy(false);
    }
  }

  function setOption(key: string, value: string | number): void {
    setDraft((d) => (d == null ? d : { ...d, options: { ...d.options, [key]: value } }));
  }

  /** A dropdown pick: None stores the component's probability 0, a variant stores 100. */
  function selectVariant(key: string, value: string): void {
    if (lib == null) return;
    setDraft((d) =>
      d == null ? d : { ...d, options: lib.withAvatarVariantSelection(d.options, key, value) },
    );
  }

  async function upload(file: File | undefined): Promise<void> {
    if (file == null || lib == null) return;
    const problem = lib.avatarFileProblem(file);
    if (problem != null) {
      setError(t(FILE_MESSAGES[problem]));
      return;
    }
    if (!(await lib.avatarFileReadable(file))) {
      setError(t('avatar.unreadable'));
      return;
    }
    await run({ kind: 'image', file });
  }

  const preview: AvatarData | null | undefined =
    mode === 'create' ? (draft == null ? null : { kind: 'generated', ...draft }) : avatar;
  const choices = lib?.avatarOptionChoices() ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-col items-center gap-3">
        <AccountAvatar
          avatar={preview}
          firstName={firstName}
          lastName={lastName}
          size="lg"
          className="h-28 w-28 text-3xl"
        />
        <SegmentedControl
          aria-label={t('avatar.edit')}
          value={mode}
          onValueChange={(m) => {
            setMode(m);
            setError(null);
          }}
          options={[
            { value: 'create', label: t('avatar.create') },
            { value: 'upload', label: t('avatar.upload') },
          ]}
        />
      </div>

      {lib == null || draft == null ? (
        <LoadingState />
      ) : mode === 'create' ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 items-start">
            {choices
              .filter((c) => c.kind === 'enum')
              .map((choice) => (
                <Label key={choice.key} className="space-y-1 leading-5">
                  <span>{t(`avatar.options.${choice.key}`, { defaultValue: choice.key })}</span>
                  <Select
                    value={lib.avatarVariantSelection(draft.options, choice.key)}
                    onChange={(e) => {
                      selectVariant(choice.key, e.target.value);
                    }}
                  >
                    {lib.avatarVariantHasNone(choice.key) && (
                      <option value={lib.AVATAR_NONE_VALUE}>
                        {t(`avatar.none.${choice.key}`, { defaultValue: choice.key })}
                      </option>
                    )}
                    {choice.values.map((value) => (
                      <option key={value} value={value}>
                        {choice.key === 'flip'
                          ? t(`avatar.values.${value}`, { defaultValue: value })
                          : lib.humanizeAvatarValue(value)}
                      </option>
                    ))}
                  </Select>
                </Label>
              ))}
          </div>

          {choices
            .filter((c) => c.kind === 'color' && lib.avatarColorShown(draft.options, c.key))
            .map((choice) => (
              <fieldset key={choice.key} className="space-y-1">
                <legend className="text-sm font-medium">
                  {t(`avatar.options.${choice.key}`, { defaultValue: choice.key })}
                </legend>
                <div className="flex flex-wrap gap-2" role="radiogroup">
                  {choice.values.map((color) => {
                    const selected = draft.options[choice.key] === color;
                    return (
                      <button
                        key={color}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        aria-label={`#${color}`}
                        className={cn(
                          'h-7 w-7 rounded-full border',
                          selected && 'ring-2 ring-ring ring-offset-2',
                        )}
                        style={{ backgroundColor: `#${color}` }}
                        onClick={() => {
                          setOption(choice.key, color);
                        }}
                      />
                    );
                  })}
                </div>
              </fieldset>
            ))}
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{t('avatar.uploadHint')}</p>
          {canStore && (
            <FileUploadButton
              accept={lib.AVATAR_MIME_TYPES.join(',')}
              disabled={busy}
              guard={storage.guard}
              onFiles={(files) => {
                void upload(files[0]);
              }}
              data-testid="avatar-file"
            >
              {t('avatar.chooseImage')}
            </FileUploadButton>
          )}
        </div>
      )}

      {error != null && <SaveError>{error}</SaveError>}

      {/*
        The dialog footer (DialogFooter order): stacked full width on phones with
        Save on top; from sm one row, Remove set apart on the left and Random,
        Cancel, Save on the right. The shared buttons take no className, so a
        flex wrapper stretches each one on phones and carries its order.
      */}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {avatar != null && (
          <div className="flex flex-col sm:mr-auto">
            <RemoveButton
              access={access}
              label={t('avatar.remove')}
              disabled={busy}
              onClick={() => {
                setRemoveOpen(true);
              }}
            />
          </div>
        )}
        <div className="flex flex-col sm:order-2">
          <CancelButton onClick={onDone} />
        </div>
        {mode === 'create' && lib != null && draft != null && (
          <>
            <Button
              type="button"
              variant="outline"
              className="gap-1.5 sm:order-1"
              disabled={busy}
              onClick={() => {
                setDraft(lib.randomGeneratedAvatar());
              }}
            >
              <Shuffle className="h-4 w-4" />
              {t('avatar.random')}
            </Button>
            <div className="flex flex-col sm:order-3">
              <SaveButton
                access={access}
                type="button"
                isPending={busy}
                onClick={() => {
                  void run({ kind: 'generated', avatar: draft });
                }}
              />
            </div>
          </>
        )}
      </div>

      <ConfirmDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        title={t('avatar.removeConfirmTitle')}
        description={t('avatar.removeConfirm')}
        confirmLabel={t('avatar.remove')}
        isPending={busy}
        onConfirm={() => {
          void run({ kind: 'remove' });
        }}
      />
      {storage.dialog}
    </div>
  );
}
