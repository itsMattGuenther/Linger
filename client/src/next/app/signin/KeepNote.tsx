import type { ReactNode } from "react";
import { copyText } from "../../core/copy";
import { type NoteToKeep, noteWords } from "../../core/signin";
import { minimizer } from "../../core/windowControls";
import { Button, TitleBar } from "../../kit";
import { LogoMark } from "../LogoMark";
import { CopyAddressButton, ReachNote, RefusedNote, useCopyAddress } from "../settings/SignInElsewhere";
import "./SignInView.css";

export interface KeepNoteProps {
  note: NoteToKeep;
  phone: boolean;
  /** On to the list. The note doesn't come back. */
  onGo: () => void;
  /** Kept in reach at the bottom, as under the sign-in: the voice bar, when you're in voice. */
  below?: ReactNode;
  /** Where the desktop draws no close button, Linger draws its own. */
  onClose?: () => void;
}

/**
 * The note to keep, once, after making an account (#1087, SPEC §4.23): what
 * the next device asks for when this one isn't at hand. You're signed in
 * already, and the list is a press away. Nothing here has the focus, so the
 * Enter that sent the form can't put the note down unread.
 */
export function KeepNote({ note, phone, onGo, below, onClose }: KeepNoteProps) {
  const [said, copy] = useCopyAddress(copyText, noteWords(note));
  return (
    <div className="nx-signin" data-screen="keep-note">
      <TitleBar leading={<LogoMark />} onMinimize={onClose && minimizer()} onClose={onClose}>
        Linger
      </TitleBar>
      <div className="nx-signin-body">
        <div className="nx-signin-form">
          <div className="nx-signin-intro" role="status">
            <h1 className="nx-signin-title">You're in.</h1>
            <p className="nx-signin-lead">{phone ? "Keep this for when you add your computer or a new phone." : "Keep this for when you add your phone or a new computer."}</p>
          </div>
          <p className="nx-signin-keep">
            <span>
              <span className="nx-signin-keep-name">{note.name}</span> on Linger
            </span>
            {note.name === note.address ? null : <span>{note.address}</span>}
            <span>@{note.username}</span>
          </p>
          <p className="nx-signin-help">Your password isn't in it, so it's safe to send to yourself.</p>
          <ReachNote server={note.server} phone={phone} />
          <CopyAddressButton said={said} onClick={copy} label="Copy it" fill />
          <Button variant="primary" onClick={onGo} fill>
            {`Go to ${note.name}`}
          </Button>
          {/* Under the buttons, so it moves neither as it comes. */}
          <RefusedNote said={said} what="note" />
        </div>
      </div>
      {below}
    </div>
  );
}
