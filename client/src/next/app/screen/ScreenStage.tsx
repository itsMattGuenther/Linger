import { useEffect } from "react";
import type { User } from "../../../generated/User";
import { loadVoicePrefs, volumeLabel } from "../../../lib/voice";
import { setDetailsShown, useDetailsShown, useWatchLine } from "../../../lib/screen/detailsLine";
import { type ScreenWatchState, watchOver } from "../../../lib/screen/watch";
import { isFullScreenKey, typingIn } from "../../core/keys";
import { onPhone } from "../../core/phone";
import { Icon, IconButton, Name, Slider } from "../../kit";
import "./ScreenStage.css";

export interface StageProps {
  /** Whose screen this is. */
  sharer: User | null;
  /** Who else is watching it, not you. */
  others: readonly User[];
  status: ScreenWatchState["status"];
  /** Your line can't keep up and the picture is behind: said on your screen alone (#360). */
  behind?: boolean;
  /** Over, and you're still in that voice: their next share opens here (#360). */
  opensNext?: boolean;
  /** Filling the monitor. */
  full: boolean;
  onFull: (full: boolean) => void;
  /** Stop watching. */
  onClose: () => void;
  /** Where the picture is drawn. */
  onCanvas: (canvas: HTMLCanvasElement | null) => void;
  /** The share carries the computer's sound (#736): your button for it, and how loud. Left out for a share without. */
  sound?: StageSound;
}

/** A watched share's sound, as its screen shows it (#736): yours alone, kept on this device. */
export interface StageSound {
  /** This device can play it (WebCodecs' Opus on a phone; always on a computer). */
  playable: boolean;
  on: boolean;
  /** 0 to 1. */
  volume: number;
  onToggle: () => void;
  onVolume: (volume: number) => void;
}

/** Why a phone without the decoder plays no sound: said on the sound button. */
export const SOUND_UNPLAYABLE = "This device can't play the sound of a shared screen.";

/** "Eli", "Eli and Dave", "Eli, Dave and Sam": who else is watching, by name. */
function namesOf(people: readonly User[]): string {
  const names = people.map((person) => person.display_name);
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Somebody's screen, above the room's conversation (SPEC §4.20, #360, concept
 * A): whose it is and who else is watching, Full screen and Stop watching,
 * and the picture as big as the space allows with its shape kept. Until the
 * picture comes, and when it can't or has stopped, it says so in its place.
 * Your line not keeping up says so over the picture's foot, the slowness
 * being yours: the person sharing and everybody else are told nothing.
 * F or a double-click on the picture fills the monitor and gives it back.
 * A share carrying the computer's sound (#736) gets a speaker that turns it
 * off and on, and on a computer a slider for how loud, both kept on this
 * device and nobody else's business. The meter shows the details line
 * (#1028) under the bar: what arrives, what's shown, how evenly, and what's
 * dropped, read on this computer and kept to it.
 */
export function ScreenStage({ sharer, others, status, behind = false, opensNext = false, full, onFull, onClose, onCanvas, sound }: StageProps) {
  const whose = sharer?.display_name ?? "Somebody";
  const over = watchOver(status);
  const detailsShown = useDetailsShown();
  const details = useWatchLine(detailsShown && status === "showing");
  // Escape leaves full screen, as everywhere else.
  useEffect(() => {
    if (!full) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onFull(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, onFull]);
  // F does what Full screen does, while there's a screen to fill.
  useEffect(() => {
    if (over) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isFullScreenKey(event, typingIn(document.activeElement), loadVoicePrefs().pushToTalkKey)) return;
      event.preventDefault();
      onFull(!full);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, onFull, over]);
  const words =
    status === "unplayable"
      ? `This device can't play ${whose}'s screen.`
      : status === "ended"
        ? `${whose} stopped sharing.${opensNext ? " If they share again, it opens here." : ""}`
        : status === "lost"
          ? `Lost the connection to ${whose}'s screen.`
          : `Waiting for ${whose}'s screen…`;
  const size = onPhone() ? "lg" : "md";
  return (
    <section className="nx-stage" data-full={full ? "yes" : undefined} aria-label={`${whose}'s screen`}>
      <div className="nx-stage-bar">
        <span className="nx-stage-mark" aria-hidden="true">
          <Icon name="screen" size="md" />
        </span>
        <span className="nx-stage-whose">
          {sharer ? <Name person={sharer} size="control" /> : whose}
          <span>'s screen</span>
        </span>
        {others.length > 0 ? <span className="nx-stage-others">with {namesOf(others)} watching</span> : null}
        <span className="nx-stage-gap" />
        {/* There while the screen waits too, so the buttons stay put while a share starts again or the watch moves to another; the line shows once the picture does. */}
        {over ? null : <IconButton icon="details" label="Show the details" size={size} pressed={detailsShown} onClick={() => setDetailsShown(!detailsShown)} />}
        {sound && !over ? <SoundControls sound={sound} whose={whose} size={size} /> : null}
        {over ? null : (
          <IconButton icon={full ? "windowed" : "fullscreen"} label={full ? "Leave full screen" : "Full screen"} shortcut={full ? "Esc" : fullKey()} size={size} onClick={() => onFull(!full)} />
        )}
        <IconButton icon="close" label={over ? "Close" : "Stop watching"} size={size} onClick={onClose} />
      </div>
      {details && !over ? <p className="nx-stage-details">{details}</p> : null}
      <div className="nx-stage-pic" onDoubleClick={over ? undefined : () => onFull(!full)}>
        <canvas ref={onCanvas} className="nx-stage-canvas" hidden={status !== "showing"} role="img" aria-label={`${whose}'s screen`} />
        {status === "showing" ? null : (
          <p className="nx-stage-words" role="status">
            {words}
          </p>
        )}
        {status === "showing" && behind ? (
          <p className="nx-stage-slow" role="status">
            Your connection is slow, so {whose}'s screen is behind.
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** The speaker, and on a computer how loud, for a share's sound (#736). */
function SoundControls({ sound, whose, size }: { sound: StageSound; whose: string; size: "md" | "lg" }) {
  const playing = sound.playable && sound.on;
  return (
    <>
      {playing && !onPhone() ? (
        <span className="nx-stage-volume">
          <Slider label={`How loud ${whose}'s screen is for you`} value={sound.volume} min={0} max={1} step={0.05} valueText={volumeLabel(sound.volume)} onChange={sound.onVolume} />
        </span>
      ) : null}
      <IconButton
        icon={playing ? "speaker" : "speakerOff"}
        label={playing ? "Turn the sound off" : "Turn the sound on"}
        size={size}
        unavailable={sound.playable ? undefined : SOUND_UNPLAYABLE}
        onClick={sound.onToggle}
      />
    </>
  );
}

/** F, named after Full screen, unless it's the push-to-talk key or there's no keyboard. */
function fullKey(): string | undefined {
  return onPhone() || loadVoicePrefs().pushToTalkKey === "KeyF" ? undefined : "F";
}
