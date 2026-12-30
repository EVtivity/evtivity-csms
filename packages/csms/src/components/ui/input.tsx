// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { FieldError } from '@/components/ui/field-error';
import { useFieldLocked } from '@/components/ui/field-lock';
import { FieldMessageContext } from '@/components/ui/field-message';
import { useTyping } from '@/hooks/use-typing';
import { UNREADABLE_NUMBER } from '@/lib/typed-decimal';
import { cn } from '@/lib/utils';

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  /** Marks the control invalid: `aria-invalid` and the destructive border. */
  invalid?: boolean | undefined;
}

const PlainInput = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, invalid, type, autoComplete = 'off', ...props }, ref) => {
    // A read-only field shows a text to copy; a locked form leaves it as it is.
    const locked = useFieldLocked() && props.readOnly !== true;
    return (
      <input
        type={type}
        autoComplete={autoComplete}
        className={cn(
          'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
          invalid === true && 'border-destructive',
          className,
        )}
        ref={ref}
        {...props}
        disabled={locked || props.disabled}
        aria-invalid={invalid === true ? true : props['aria-invalid']}
      />
    );
  },
);
PlainInput.displayName = 'PlainInput';

/** The event with the value the field reports: the browser gives '' for a text it cannot read. */
function unreadableEvent(
  event: React.SyntheticEvent<HTMLInputElement>,
): React.ChangeEvent<HTMLInputElement> {
  const input = event.currentTarget;
  const target = new Proxy(input, {
    get: (_input, key): unknown =>
      key === 'value' ? UNREADABLE_NUMBER : Reflect.get(input, key, input),
  });
  return Object.create(event, {
    target: { value: target },
    currentTarget: { value: target },
  }) as React.ChangeEvent<HTMLInputElement>;
}

/**
 * `type="number"`: a browser gives '' for a text that is no number ("7,5" in English, "5e", "-"),
 * the same as for an empty field, where '' often means no limit. The field reports
 * `UNREADABLE_NUMBER` for it, keeps the text and says why, so nothing is saved for it.
 */
const NumberInput = React.forwardRef<HTMLInputElement, InputProps>(
  ({ value, invalid, onChange, onFocus, onBlur, ...props }, ref) => {
    const { t } = useTranslation();
    const setRowMessage = React.useContext(FieldMessageContext);
    const input = React.useRef<HTMLInputElement | null>(null);
    React.useImperativeHandle<HTMLInputElement | null, HTMLInputElement | null>(
      ref,
      () => input.current,
    );
    const [unreadable, setUnreadable] = React.useState(false);
    const [typing, setTyping] = useTyping();
    // The caller put another value in place of the unreadable one: the text goes with it.
    const [shown, setShown] = React.useState(value);
    if (!Object.is(shown, value)) {
      setShown(value);
      if (shown === UNREADABLE_NUMBER) setUnreadable(false);
    }
    const empty = value === UNREADABLE_NUMBER || Number.isNaN(value) || value === '';
    React.useLayoutEffect(() => {
      const node = input.current;
      if (!unreadable && value === '' && node?.validity.badInput === true) node.value = '';
    }, [unreadable, value]);

    // React sends no change event from one unreadable text to the next or to an empty field,
    // which all have the value '', so the input event counts too, once for each event.
    const handled = React.useRef<Event | null>(null);
    const report = (event: React.SyntheticEvent<HTMLInputElement>): void => {
      if (handled.current === event.nativeEvent) return;
      handled.current = event.nativeEvent;
      setTyping(event.currentTarget);
      const bad = event.currentTarget.validity.badInput;
      setUnreadable(bad);
      if (bad) onChange?.(unreadableEvent(event));
      else if (event.type === 'change' || unreadable) {
        onChange?.(event as React.ChangeEvent<HTMLInputElement>);
      } else handled.current = null;
    };

    const message =
      unreadable && empty && (!typing || invalid === true) ? t('validation.invalidNumber') : null;
    React.useEffect(() => {
      if (setRowMessage == null) return;
      setRowMessage(message);
      return () => {
        setRowMessage(null);
      };
    }, [setRowMessage, message]);

    const field = (
      <PlainInput
        {...props}
        ref={input}
        type="number"
        value={empty ? '' : value}
        invalid={invalid === true || message != null}
        onInput={report}
        onChange={report}
        onFocus={(e) => {
          // A message that shows stays: a refused save puts the focus here.
          if (message == null) setTyping(e.target);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setTyping(null);
          onBlur?.(e);
        }}
      />
    );
    if (setRowMessage != null || message == null) return field;
    return (
      <>
        {field}
        <FieldError>{message}</FieldError>
      </>
    );
  },
);
NumberInput.displayName = 'NumberInput';

/** The text field of the app. `type="number"` reports a text that is no number as `UNREADABLE_NUMBER`. */
const Input = React.forwardRef<HTMLInputElement, InputProps>((props, ref) =>
  props.type === 'number' ? (
    <NumberInput {...props} ref={ref} />
  ) : (
    <PlainInput {...props} ref={ref} />
  ),
);
Input.displayName = 'Input';

export { Input };
