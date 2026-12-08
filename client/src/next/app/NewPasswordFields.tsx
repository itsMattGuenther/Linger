import { useState } from "react";
import { passwordAgainProblem } from "../../lib/account";
import { TextField } from "../kit";

export interface NewPasswordFieldsProps {
  /** The first box's label, "Password" or "New password". The second is the same, "again". */
  label: string;
  password: string;
  onPassword: (value: string) => void;
  again: string;
  onAgain: (value: string) => void;
  /** Help under the first box: how long it has to be. */
  hint?: string;
  autoFocus?: boolean;
  /** Enter in either box, where there's no form for Enter to send. */
  onEnter?: () => void;
}

/**
 * Choosing a new password (#1014): typed twice, since one typed once with a
 * typo is a password nobody knows, and its owner is locked out from the
 * first minute. The second box says in words when the two don't match,
 * before anything is sent (`passwordAgainProblem`); the form waits for them
 * to. Both boxes have the eye (`TextField`), and both are marked as a new
 * password, so a password manager offers to save it once.
 */
export function NewPasswordFields({ label, password, onPassword, again, onAgain, hint, autoFocus, onEnter }: NewPasswordFieldsProps) {
  const [left, setLeft] = useState(false);
  // Emptied, the second box starts over: nothing to say until it's typed in and left again.
  if (again === "" && left) setLeft(false);
  return (
    <>
      <TextField
        label={label}
        type="password"
        autoComplete="new-password"
        value={password}
        onChange={onPassword}
        hint={hint}
        autoFocus={autoFocus}
        onEnter={onEnter}
      />
      <TextField
        label={`${label} again`}
        type="password"
        autoComplete="new-password"
        value={again}
        onChange={onAgain}
        error={passwordAgainProblem(password, again, left) ?? undefined}
        onBlur={() => setLeft(again !== "")}
        onEnter={onEnter}
      />
    </>
  );
}
