import { type ChangeEvent, type PointerEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ControlSize } from "./Button";
import { Icon, type IconName } from "./Icon";
import { IconButton } from "./IconButton";
import "./TextField.css";

export interface TextFieldProps {
  /** The label. Always there for assistive technology; `hideLabel` hides it visually. */
  label: string;
  hideLabel?: boolean;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  size?: ControlSize;
  /**
   * `date` is the system's own day picker, giving back `YYYY-MM-DD` (or "" for none).
   * `password` draws dots, with an eye at the end to show what was typed (#1014).
   */
  type?: "text" | "search" | "password" | "date";
  /** For a date: the earliest and latest days it takes, as `YYYY-MM-DD`. */
  min?: string;
  max?: string;
  /** A glyph before the text, like the search lens. */
  icon?: IconName;
  /** Statuses and away messages are written in italic. */
  italic?: boolean;
  /** Codes and addresses. */
  mono?: boolean;
  /** Typed exactly, like a username or an address: no spelling check, no automatic capital. */
  literal?: boolean;
  /**
   * What a password manager, or the phone's keyboard, should offer here
   * (#1014): `username`; `current-password` for one you already have; or
   * `new-password` for one being chosen, on both boxes where it's typed twice,
   * so a manager saves the new one and doesn't take the second box for a third.
   */
  autoComplete?: "username" | "current-password" | "new-password";
  readOnly?: boolean;
  disabled?: boolean;
  /** Help under the field. */
  hint?: string;
  /** What's wrong, in words. Marks the field invalid. */
  error?: string;
  maxLength?: number;
  autoFocus?: boolean;
  onEnter?: () => void;
  /** Focus left the field: its box, and a password's eye with it (#1014). */
  onBlur?: () => void;
}

/**
 * A single-line text field: a label, a box in one of the three heights, and
 * optional help or an error in words under it. A password's box has an eye at
 * its end that shows what was typed, and hides it again (#1014).
 */
export function TextField({
  label,
  hideLabel = false,
  value,
  onChange,
  placeholder,
  size = "md",
  type = "text",
  icon,
  italic = false,
  mono = false,
  literal = false,
  autoComplete,
  readOnly = false,
  disabled = false,
  hint,
  error,
  maxLength,
  min,
  max,
  autoFocus,
  onEnter,
  onBlur,
}: TextFieldProps) {
  const id = useId();
  const input = useRef<HTMLInputElement | null>(null);
  const eye = useRef<HTMLSpanElement | null>(null);
  const secret = type === "password";
  const [shown, setShown] = useState(false);
  // What a screen reader hears when the eye is pressed: a button whose name
  // changes under focus isn't reliably read out again.
  const [said, setSaid] = useState("");
  // A password shown in letters goes back to dots when its form is sent, so
  // nothing keeps it as plain text, and a password manager sees a password.
  useEffect(() => {
    const form = input.current?.form;
    if (!secret || !form) return;
    const hide = () => {
      setShown(false);
      setSaid("");
    };
    form.addEventListener("submit", hide);
    return () => form.removeEventListener("submit", hide);
  }, [secret]);
  // The whole box is the target: a press on its padding focuses the input.
  // The eye is its own button, and works where it's pressed.
  const focusFromBox = (event: PointerEvent<HTMLSpanElement>) => {
    if (event.target instanceof Node && eye.current?.contains(event.target)) return;
    if (event.target !== input.current && !disabled) {
      event.preventDefault();
      input.current?.focus();
    }
  };
  // Where the caret was when the eye was pressed, while you were typing.
  const caret = useRef<{ start: number; end: number; direction: "forward" | "backward" | "none" } | null>(null);
  const toggle = () => {
    const node = input.current;
    caret.current =
      node && document.activeElement === node
        ? { start: node.selectionStart ?? node.value.length, end: node.selectionEnd ?? node.value.length, direction: node.selectionDirection ?? "none" }
        : null;
    setShown(!shown);
    setSaid(shown ? "Your password is hidden." : "Your password is shown.");
  };
  // A box whose type changes can lose its caret to the start, and the next
  // letter typed would go in front: Chromium moves it there when it next lays
  // out the box, a frame after it goes back to dots. Laid out here, at once,
  // the box is rebuilt before the caret is put back where it was.
  useLayoutEffect(() => {
    const node = input.current;
    const at = caret.current;
    caret.current = null;
    if (!node || !at || document.activeElement !== node) return;
    void node.offsetWidth;
    node.setSelectionRange(at.start, at.end, at.direction);
  }, [shown]);
  // A password is typed exactly, shown or not: a phone keyboard that capitalizes
  // or corrects it while it's in letters changes the password.
  const exact = literal || secret;
  const helpId = hint || error ? `${id}-help` : undefined;
  return (
    <div className="k-field" data-kit="TextField">
      <label className="k-field-label" htmlFor={id} data-hidden={hideLabel ? "yes" : undefined}>
        {label}
      </label>
      <span
        className="k-field-box"
        data-kit-control=""
        data-size={size}
        data-invalid={error ? "yes" : undefined}
        data-readonly={readOnly ? "yes" : undefined}
        onPointerDown={focusFromBox}
      >
        {icon ? <Icon name={icon} size="sm" /> : null}
        <input
          ref={input}
          id={id}
          className="k-field-input"
          type={secret && shown ? "text" : type}
          value={value}
          placeholder={placeholder}
          readOnly={readOnly}
          disabled={disabled}
          maxLength={maxLength}
          min={min}
          max={max}
          autoFocus={autoFocus}
          autoComplete={autoComplete}
          aria-invalid={error ? true : undefined}
          aria-describedby={helpId}
          data-italic={italic ? "yes" : undefined}
          data-empty={value === "" ? "yes" : undefined}
          data-mono={mono ? "yes" : undefined}
          autoCapitalize={exact ? "none" : undefined}
          autoCorrect={exact ? "off" : undefined}
          spellCheck={exact ? false : undefined}
          onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value)}
          onBlur={(event) => {
            // To its own eye isn't leaving the field.
            if (!(event.relatedTarget instanceof Node && eye.current?.contains(event.relatedTarget))) onBlur?.();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && onEnter) {
              event.preventDefault();
              onEnter();
            }
          }}
        />
        {secret ? (
          // Pressed with a pointer, the eye leaves focus where it was: the
          // caret stays in the box, and a phone's keyboard neither opens nor closes.
          <span
            className="k-field-eye"
            ref={eye}
            onMouseDown={(event) => event.preventDefault()}
            onBlur={(event) => {
              if (event.relatedTarget !== input.current) onBlur?.();
            }}
          >
            <IconButton icon="preview" size="sm" label={shown ? "Hide password" : "Show password"} disabled={disabled} onClick={toggle} />
          </span>
        ) : null}
      </span>
      {secret ? (
        <span className="k-sr-only" role="status">
          {said}
        </span>
      ) : null}
      {helpId ? (
        <span id={helpId} className="k-field-help" data-error={error ? "yes" : undefined}>
          {error ?? hint}
        </span>
      ) : null}
    </div>
  );
}
