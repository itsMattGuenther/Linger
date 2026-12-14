import type { TalkKeyReach, VoiceDeviceList } from "../../../lib/ipc";
import { inQuietHours, MAX_SOUND_VOLUME, type SoundCategory, type SoundPrefs } from "../../../lib/sound";
import { clockTime } from "../../../lib/time";
import { useEffect, useState } from "react";
import { type VoicePrefs, volumeLabel } from "../../../lib/voice";
import { desktopOf } from "../../core/closing";
import { MIC_TEST_LINES, type MicTest, micTestLine, micTestWaits } from "../../core/micTest";
import { copyText } from "../../core/copy";
import { canBeTalkKey, hyprlandBind, talkButton, talkKeyName } from "../../core/talkKey";
import { CHIMES, deviceOptions, HEADINGS, quietChoices, SYSTEM_DEFAULT } from "../../core/settings";
import { Button, IconButton, Select, SettingRow, Slider, Switch } from "../../kit";
import { Block, Fields, Note } from "./parts";

export interface SoundProps {
  /** Chimes, quiet hours and the sound volume, on this computer (SND-1 to SND-4, SND-8). Changes take effect at once. */
  sound: SoundPrefs;
  onSound: (prefs: SoundPrefs) => void;
  /** Play a chime now, whatever the switches say (SND-4), at the sound volume. */
  onPreview: (category: SoundCategory) => void;
  /** Devices and push-to-talk, on this computer (VOICE-8, VOICE-9). */
  voice: VoicePrefs;
  onVoice: (prefs: VoicePrefs) => void;
  /** What's plugged in: null outside the desktop app, "looking" while the core is asked. */
  devices: VoiceDeviceList | null | "looking";
  /** How far the talk key reaches on this computer (#500): null outside the desktop app, or while the shell is asked. */
  talkReach?: TalkKeyReach | null;
  /** The microphone test (#907): where it is, and how to start and stop it. Left out outside the desktop app, which is what tests the microphone. */
  micTest?: MicTest;
  onMicTest?: (go: "start" | "stop") => void;
  /** Now, for saying whether quiet hours are on right now. */
  now: number;
  /** The phone app, which is text only for now (SPEC §4.15): no Voice block. */
  phone?: boolean;
}

/** A minute of the day as this computer writes clock times. */
function minuteText(minutes: number): string {
  return clockTime(new Date(2000, 0, 1, Math.floor(minutes / 60), minutes % 60).getTime());
}

/** Sound & Voice (SND, VOICE-8, VOICE-9). */
export function SoundSection({ sound, onSound, onPreview, voice, onVoice, devices, talkReach = null, micTest, onMicTest, now, phone = false }: SoundProps) {
  // Choosing the push-to-talk key (decision 6): the next key pressed, if it's
  // one that types nothing, or the middle or a side mouse button where the
  // key is heard with any app in front (#500), or will be once the desktop or
  // macOS allows it: there a game's mouse is where it's held. Escape leaves
  // it as it was.
  const [picking, setPicking] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const mouse = talkReach !== null && ["anywhere", "desktop", "permission", "reopen"].includes(talkReach.kind);
  useEffect(() => {
    if (!picking) return;
    const pick = (code: string) => {
      setPicking(false);
      setRefused(null);
      onVoice({ ...voice, pushToTalkKey: code });
    };
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.code === "Escape") {
        setPicking(false);
        setRefused(null);
        return;
      }
      if (!canBeTalkKey(event.code)) {
        setRefused(`That key types something. Pick Ctrl, Alt, Shift${mouse ? ", a function key or a mouse button" : " or a function key"}.`);
        return;
      }
      pick(event.code);
    };
    // The button that asked is pressed with the left one, which never picks.
    const onButton = (event: MouseEvent) => {
      const code = talkButton(event.button);
      if (code === null) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === "mousedown") pick(code);
    };
    window.addEventListener("keydown", onKey, true);
    if (mouse) {
      window.addEventListener("mousedown", onButton, true);
      window.addEventListener("mouseup", onButton, true);
    }
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onButton, true);
      window.removeEventListener("mouseup", onButton, true);
    };
  }, [picking, voice, onVoice, mouse]);
  const from = minuteText(sound.quietFrom);
  const until = minuteText(sound.quietUntil);
  const right =
    sound.volume === 0
      ? "Sound volume is at 0%, so nothing plays, previews included."
      : sound.muted
        ? "All chimes are off. Play still plays a preview."
        : sound.quietHours && inQuietHours(new Date(now), sound.quietFrom, sound.quietUntil)
          ? `Quiet hours are on until ${until}: no message or knock chimes. Voice and mute sounds still play.`
          : null;

  return (
    <>
      <Block heading={HEADINGS.chimes}>
        {/* One column with no gaps, so every rule between rows has the same space either side. */}
        <div className="nx-set-rows">
          {/* One level for every cue (#234). Every step is saved; letting go plays one DM chime at the new level. */}
          <SettingRow
            title="Sound volume"
            description={`How loud every chime below plays, up to ${volumeLabel(MAX_SOUND_VOLUME)}. Let go of it to hear one. Voices in a call aren't affected.`}
            wide
            control={
              <span className="nx-set-volume">
                <Slider
                  label="Sound volume"
                  value={sound.volume}
                  min={0}
                  max={MAX_SOUND_VOLUME}
                  step={0.05}
                  valueText={volumeLabel(sound.volume)}
                  onChange={(volume) => onSound({ ...sound, volume })}
                  onCommit={() => onPreview("dms")}
                />
                <span className="nx-set-volume-value">{volumeLabel(sound.volume)}</span>
              </span>
            }
          />
          <SettingRow
            title="Mute all notification sounds"
            description="One switch for every chime below. Voice itself is never affected."
            control={<Switch label="Mute all notification sounds" checked={sound.muted} onChange={(muted) => onSound({ ...sound, muted })} />}
          />
          <SettingRow
            title="Quiet hours"
            description={`No DM, room, knock or door chimes, and no arrival cards, from ${from} to ${until} on this computer's clock. Voice and mute sounds still play.`}
            control={<Switch label="Quiet hours" checked={sound.quietHours} onChange={(quietHours) => onSound({ ...sound, quietHours })} />}
          />
          {sound.quietHours ? (
            <div className="nx-set-quiet">
              <Select
                label="Quiet from"
                size="sm"
                value={String(sound.quietFrom)}
                onChange={(value) => onSound({ ...sound, quietFrom: Number(value) })}
                options={quietChoices(sound.quietFrom).map((minutes) => ({ value: String(minutes), label: minuteText(minutes) }))}
              />
              <Select
                label="Quiet until"
                size="sm"
                value={String(sound.quietUntil)}
                onChange={(value) => onSound({ ...sound, quietUntil: Number(value) })}
                options={quietChoices(sound.quietUntil).map((minutes) => ({ value: String(minutes), label: minuteText(minutes) }))}
              />
            </div>
          ) : null}
          {right ? (
            <div className="nx-set-rows-note">
              <Note tone="status">{right}</Note>
            </div>
          ) : null}
          <div className="nx-set-chimes">
            {CHIMES.map((chime) => (
              <SettingRow
                key={chime.category}
                title={chime.label}
                description={chime.hint}
                control={
                  <>
                    <IconButton icon="play" label={`Play the ${chime.label.toLowerCase()} chime`} size="sm" onClick={() => onPreview(chime.category)} />
                    <Switch
                      label={chime.label}
                      checked={sound.categories[chime.category]}
                      onChange={(on) => onSound({ ...sound, categories: { ...sound.categories, [chime.category]: on } })}
                    />
                  </>
                }
              />
            ))}
          </div>
        </div>
        <Note>Play always sounds a preview. Live chimes follow the switches and quiet hours.</Note>
      </Block>
      {phone ? null : (
        <Block heading={HEADINGS.voice} lead="Talking happens in a room: Join, in a room's voice strip, turns your microphone on there.">
          {devices === null || devices === "looking" ? (
            <Note tone="status">{devices === null ? "Microphones and speakers are picked in the desktop app." : "Looking for microphones and speakers…"}</Note>
          ) : (
            <>
              <Fields>
                <Select
                  label="Microphone"
                  value={voice.devices.input ?? SYSTEM_DEFAULT}
                  onChange={(input) => onVoice({ ...voice, devices: { ...voice.devices, input: input === SYSTEM_DEFAULT ? null : input } })}
                  options={deviceOptions(devices.inputs, devices.default_input, voice.devices.input)}
                />
                <Select
                  label="Speakers"
                  value={voice.devices.output ?? SYSTEM_DEFAULT}
                  onChange={(output) => onVoice({ ...voice, devices: { ...voice.devices, output: output === SYSTEM_DEFAULT ? null : output } })}
                  options={deviceOptions(devices.outputs, devices.default_output, voice.devices.output)}
                />
              </Fields>
              <Note>Linger's own sounds play on these Speakers too. A change applies at once, in a call too. If a device you picked isn't plugged in, Linger uses the system default rather than stopping you talking.</Note>
            </>
          )}
          {micTest && onMicTest ? <MicTestRow test={micTest} cleanUp={voice.cleanUp} onGo={onMicTest} /> : null}
          {/* What the desktop app does to the microphone before sending it (#904, #906). All on unless turned off. */}
          <SettingRow
            title="Even out my volume"
            description="Brings your voice to a normal speaking level, so nobody has to turn you up. A quiet room stays quiet. Turn it off if your own audio gear already does this."
            control={
              <Switch label="Even out my volume" checked={voice.cleanUp.level} onChange={(level) => onVoice({ ...voice, cleanUp: { ...voice.cleanUp, level } })} />
            }
          />
          <SettingRow
            title="Remove background noise"
            description="Takes out the sounds behind your voice, like a fan or a hum. Turn it off to send music or an instrument as it is."
            control={
              <Switch label="Remove background noise" checked={voice.cleanUp.noise} onChange={(noise) => onVoice({ ...voice, cleanUp: { ...voice.cleanUp, noise } })} />
            }
          />
          <SettingRow
            title="Remove echo"
            description="Stops what comes out of your speakers going back in through your microphone, so nobody hears themselves. With headphones there's nothing to remove, and it leaves your voice alone."
            control={<Switch label="Remove echo" checked={voice.cleanUp.echo} onChange={(echo) => onVoice({ ...voice, cleanUp: { ...voice.cleanUp, echo } })} />}
          />
          <SettingRow
            title="Push to talk"
            description="Opens the microphone only while you hold the key. Not holding it isn't muting: nobody sees you as muted. Off by default: a room you leave running shouldn't need a key held down."
            control={<Switch label="Push to talk" checked={voice.pushToTalk} onChange={(pushToTalk) => onVoice({ ...voice, pushToTalk })} />}
          />
          <SettingRow
            title="Talk key"
            description="The key you hold. Right Ctrl unless you pick another: the shortcuts use the left one, so they never open the microphone."
            control={
              <>
                <kbd className="nx-set-key" title="The push-to-talk key">
                  {talkKeyName(voice.pushToTalkKey)}
                </kbd>
                <Button size="sm" variant="secondary" onClick={() => setPicking((on) => !on)}>
                  {picking ? (mouse ? "Press a key or button…" : "Press a key…") : "Change"}
                </Button>
              </>
            }
          />
          {refused ? <Note tone="problem">{refused}</Note> : null}
          {talkReach ? <TalkReach reach={talkReach} /> : null}
        </Block>
      )}
    </>
  );
}

/** Why the talk key works only with a Linger window in front (#500). */
const WINDOW_ONLY: Readonly<Record<Extract<TalkKeyReach, { kind: "window" }>["why"], string>> = {
  mac: "Works while a Linger window is in front: a Mac has no code for this key, so Linger can't hear it with another app in front. Any other key can be.",
  desktop: "Works while a Linger window is in front: this desktop doesn't give apps shortcuts that work everywhere.",
  installed: "Works while a Linger window is in front: this copy of Linger isn't installed, so your desktop can't give it a shortcut. An installed Linger can.",
};

/**
 * Where the talk key works on this computer (SPEC §4.14, #500): with any app
 * in front, or only with Linger's, and on Hyprland the line that gives it a
 * key, to copy.
 */
/**
 * The microphone test (#907): a button, and under it the lines that move
 * with your voice while it listens, then what it heard and what to do about
 * it. The shell listens and plays it back; nothing of the sound comes here.
 */
function MicTestRow({ test, cleanUp, onGo }: { test: MicTest; cleanUp: VoicePrefs["cleanUp"]; onGo: (go: "start" | "stop") => void }) {
  const said =
    test.step === "opening"
      ? "Opening the microphone…"
      : test.step === "listening"
        ? "Listening. Say something."
        : test.step === "playing"
          ? test.said.heard === "nothing"
            ? micTestLine(test.said, cleanUp)
            : "Playing it back…"
          : test.problem !== null
            ? test.problem
            : test.said !== null
              ? micTestLine(test.said, cleanUp)
              : null;
  return (
    <div className="nx-set-mictest-block">
      <SettingRow
        title="Test your microphone"
        description="Talk for a few seconds, and Linger plays it back the way the others hear you. Nothing is sent or kept."
        control={
          test.step === "listening" ? (
            <Button size="sm" variant="secondary" onClick={() => onGo("stop")}>
              Stop
            </Button>
          ) : (
            <Button size="sm" variant="secondary" busy={test.step === "opening"} disabled={test.step !== "idle"} onClick={() => onGo("start")}>
              Test
            </Button>
          )
        }
      />
      {said === null ? null : (
        <div className="nx-set-mictest">
          {test.step === "listening" ? <MicLines levels={test.levels} /> : null}
          <Note tone={test.step === "idle" && test.problem !== null && !micTestWaits(test.problem) ? "problem" : "status"}>{said}</Note>
        </div>
      )}
    </div>
  );
}

/** The lines that move with your voice: the latest levels, oldest on the left. */
function MicLines({ levels }: { levels: readonly number[] }) {
  const shown = [...Array.from({ length: Math.max(0, MIC_TEST_LINES - levels.length) }, () => 0), ...levels];
  return (
    <span className="nx-set-mictest-lines" aria-hidden="true">
      {shown.map((level, at) => (
        // A line is at least a dot, so silence still reads as listening.
        <i key={at} style={{ height: `${Math.round(Math.max(0.12, level) * 100)}%` }} />
      ))}
    </span>
  );
}

function TalkReach({ reach }: { reach: TalkKeyReach }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  if (reach.kind === "anywhere") {
    // Windows hides an administrator's keys; a Mac has no such thing (#587).
    const onWindows = desktopOf(navigator.userAgent) === "windows";
    return (
      <Note>
        Works with a game or any other app in front: Linger listens for this one key, only while you're in voice, and the game still gets it.
        {onWindows ? " A game run as administrator hides its keys from Linger, as it does from Discord." : null}
      </Note>
    );
  }
  if (reach.kind === "permission") {
    // macOS hides keys from an app it hasn't allowed under Input Monitoring
    // (#1061), whose name sounds like more than Linger does.
    return (
      <Note>
        Works with a game or any other app in front once macOS allows it. Join voice with push to talk on, and Linger appears in System Settings, under
        Privacy & Security, Input Monitoring: turn it on there, then quit Linger and open it again. It still listens only for this one key, only while
        you're in voice. Until then, it works while a Linger window is in front.
      </Note>
    );
  }
  if (reach.kind === "reopen") {
    // macOS offers to quit and reopen an app it has just allowed, and a copy
    // that was running before may not hear the key until then.
    return (
      <Note>
        macOS allows it now. If the key doesn't work with a game or another app in front yet, quit Linger and open it again. It still listens only for this
        one key, only while you're in voice. Until then, it works while a Linger window is in front.
      </Note>
    );
  }
  if (reach.kind === "window") return <Note>{WINDOW_ONLY[reach.why]}</Note>;
  if (reach.hyprland === null || reach.bind === null) {
    return (
      <Note>
        Works with any app in front once your desktop gives Linger a key. KDE and GNOME ask the first time you join voice with push to talk on; their
        shortcut settings change it. Linger never sees your keys: the desktop tells it when its shortcut goes down and up.
      </Note>
    );
  }
  const line = hyprlandBind(reach.hyprland, reach.bind, reach.shortcut);
  const where = reach.hyprland === "lua" ? "your Hyprland config (on Omarchy, ~/.config/hypr/bindings.lua)" : "hyprland.conf";
  return (
    <>
      <Note>
        Works with any app in front once Hyprland gives Linger the key: add this line to {where}. Linger never sees your keys: Hyprland tells it when this
        one goes down and up. Until then, it works while a Linger window is in front.
      </Note>
      <div className="nx-set-bind">
        <code className="nx-set-bind-line">{line}</code>
        <Button size="sm" icon={copied === "yes" ? "check" : undefined} onClick={() => void copyText(line).then((ok) => setCopied(ok ? "yes" : "no"))}>
          {copied === "yes" ? "Copied" : "Copy"}
        </Button>
      </div>
      {copied === "no" ? <Note tone="problem">Couldn't reach the clipboard. Select the line and copy it yourself.</Note> : null}
    </>
  );
}
