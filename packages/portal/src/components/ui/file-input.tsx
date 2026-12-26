// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';

export interface FileInputProps {
  /** The file types the picker offers (`image/*`). */
  accept?: string | undefined;
  /** Opens the camera on a phone. */
  capture?: 'environment' | 'user' | undefined;
  onFile: (file: File) => void;
  testId?: string | undefined;
}

/**
 * The hidden file picker behind a button (`ref.current?.click()`). It clears its
 * value after each choice, so the same file can be picked again.
 */
const FileInput = React.forwardRef<HTMLInputElement, FileInputProps>(
  ({ accept, capture, onFile, testId }, ref) => (
    <input
      ref={ref}
      type="file"
      accept={accept}
      capture={capture}
      className="hidden"
      data-testid={testId}
      onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file != null) onFile(file);
      }}
    />
  ),
);
FileInput.displayName = 'FileInput';

export { FileInput };
