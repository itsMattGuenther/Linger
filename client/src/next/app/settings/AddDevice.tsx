import { type ReactNode, useEffect, useRef, useState } from "react";
import type { DeviceKind } from "../../../generated/DeviceKind";
import type { DeviceLinkState } from "../../../generated/DeviceLinkState";
import { addDeviceLink, addDeviceWords, addressReach, signInAddress } from "../../../lib/link";
import { aDevice, codeShowing, type MadeCode, sentenceStart, showCode, whichScreen } from "../../core/deviceLink";
import { HEADINGS } from "../../core/settings";
import { ASK_EVERY_MS } from "../../core/signin";
import { Button, Sheet, Spinner } from "../../kit";
import { DeviceNumber } from "../DeviceNumber";
import { useBackButton } from "../useBackButton";
import { Actions, Block, Note } from "./parts";
import { CopyAddressButton, type CopySaid, type ElsewhereProps, ReachNote, RefusedNote, useCopyAddress } from "./SignInElsewhere";
import { SquareCode } from "./SquareCode";

/**
 * Getting Linger onto another of your devices (#1086, SPEC §4.23). Every one
 * of these is the same function while the server is, so asking goes on from
 * one drawing to the next.
 */
export interface DeviceCodes {
  /** Make a code, in place of the last. */
  make: () => Promise<MadeCode>;
  /** What became of it, or null when the server can't be asked right now. */
  look: () => Promise<DeviceLinkState | null>;
  /** Let the device that used it in, or don't: the problem in words, or null. */
  answer: (code: string, allow: boolean) => Promise<string | null>;
  /** Stop showing it, and it stops working: the problem in words, or null. */
  stop: () => Promise<string | null>;
}

interface AddDeviceProps extends ElsewhereProps {
  codes: DeviceCodes;
  serverName: string;
  phone: boolean;
  /** False while the phone's Back hides the section, which keeps it. */
  onScreen: boolean;
  /** Something got in, so there's another sign-in to list. */
  onAdded: () => void;
}

/** A device that used the code, as much as it said. */
interface Asking {
  device: DeviceKind;
  number: number;
}

/** How the last code ended. */
type Ended = { kind: "in"; device: DeviceKind | null } | { kind: "refused" } | { kind: "over" } | { kind: "stopped" };

/**
 * How long the question is on screen before it can be answered. It takes the
 * place of the code the moment somebody uses it, and a press meant for what
 * was there (Copy link, say) mustn't land on Let it in.
 */
const READ_FIRST_MS = 700;

/**
 * Account & App's block: a code for the new device to read, then the question
 * this one asks. The question is what keeps a stranger out, so nothing about it
 * is easy to do by accident: nothing has the focus, so Enter alone does nothing, and it
 * can't be pressed in its first moment.
 */
export function AddDevice({ server, serverName, username, copy, codes, phone, onScreen, onAdded }: AddDeviceProps) {
  const { make, look, answer, stop } = codes;
  const [code, setCode] = useState<string | null>(() => codeShowing(server, Date.now()));
  // Making a code, or stopping one: one at a time, so a Stop still on its way can't end the next code.
  const [working, setWorking] = useState(false);
  const [asking, setAsking] = useState<Asking | null>(null);
  // Yes was pressed here, or the server says it was.
  const [letting, setLetting] = useState(false);
  const [reached, setReached] = useState(true);
  const [ended, setEnded] = useState<Ended | null>(null);
  const [outdated, setOutdated] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const visible = usePageVisible();

  // The yes or no pressed for the code, and whether its reply is still out.
  const said = useRef<{ allow: boolean; out: boolean } | null>(null);

  const show = (next: string | null) => {
    showCode(server, next, Date.now());
    // At once, for an answer about the last code that lands before this is drawn.
    latest.current.code = next;
    said.current = null;
    setCode(next);
    setAsking(null);
    setLetting(false);
    setReached(true);
    setProblem(null);
  };

  const begin = async () => {
    setWorking(true);
    setProblem(null);
    const made = await make();
    setWorking(false);
    if (made.kind === "made") {
      setEnded(null);
      show(made.link.code);
    } else if (made.kind === "outdated") setOutdated(true);
    else setProblem(made.words);
  };

  // What became of the code, asked while somebody can see the answer. Each
  // code has its own asking, so a late answer about the last is never taken
  // for this one's.
  const watching = code !== null && onScreen && visible;
  const latest = useRef({ show, onAdded, asking, code });
  latest.current = { show, onAdded, asking, code };
  useEffect(() => {
    if (!watching) return undefined;
    let alive = true;
    let next: number | undefined;
    const ask = async () => {
      const heard = await look();
      if (!alive || latest.current.code !== code) return;
      setReached(heard !== null);
      // While a yes or a no is on its way, this may be what came of it, and
      // the answer's own reply says that better: a no would read as a code
      // that ran out. The next look hears anything else.
      const news = said.current?.out === true ? null : heard;
      if (news?.state === "asked") setAsking({ device: news.device, number: news.number });
      else if (news?.state === "approved") setLetting(true);
      else if (news?.state === "in") {
        setEnded({ kind: "in", device: latest.current.asking?.device ?? null });
        latest.current.show(null);
        latest.current.onAdded();
        return;
      } else if (news?.state === "gone") {
        // A no whose reply was lost is heard of here.
        setEnded({ kind: said.current?.allow === false ? "refused" : "over" });
        latest.current.show(null);
        return;
      }
      next = window.setTimeout(() => void ask(), ASK_EVERY_MS);
    };
    void ask();
    return () => {
      alive = false;
      window.clearTimeout(next);
    };
  }, [watching, code, look]);

  const say = async (allow: boolean) => {
    if (code === null) return null;
    const pressed = { allow, out: true };
    said.current = pressed;
    const words = await answer(code, allow);
    pressed.out = false;
    if (words !== null) return words;
    // Another code by now: there's nothing left to say about this one.
    if (latest.current.code !== code) return null;
    if (allow) setLetting(true);
    else {
      setEnded({ kind: "refused" });
      show(null);
    }
    return null;
  };
  const halt = async () => {
    setWorking(true);
    setProblem(null);
    const words = await stop();
    setWorking(false);
    if (words !== null) {
      // It may still work, so it stays on screen, where its question can be answered.
      setProblem(words);
      return;
    }
    // After a yes, the device may have got in first: the list says whether it did.
    setEnded(letting ? { kind: "stopped" } : null);
    if (letting) onAdded();
    show(null);
  };
  const trouble = problem === null ? null : <Note tone="problem">{problem}</Note>;

  const address = signInAddress(server);
  const [copied, copyAddress] = useCopyAddress(copy, address);
  const byHand = (
    <>
      <span className="nx-set-address">{address}</span> as <span className="nx-set-address">@{username}</span>
    </>
  );
  const here = addressReach(server) === "device";

  if (here || outdated) {
    return (
      <Block
        heading={HEADINGS.addDevice}
        lead={
          <>
            {phone ? "On your computer or another phone, sign in to " : "On another computer or your phone, sign in to "}
            {byHand}, with your password.
          </>
        }
      >
        {here ? <ReachNote server={server} phone={phone} /> : <Note>{`${serverName} needs an update before it can sign a device in without your password. Ask its host to update it.`}</Note>}
        <Actions start>
          <CopyAddressButton said={copied} onClick={copyAddress} />
        </Actions>
        <RefusedNote said={copied} />
      </Block>
    );
  }

  // Keyed apart, so no button of one becomes a button of the next: focus left
  // on Stop would be focus on Let it in, and Enter would say yes.
  if (code !== null && letting) {
    return (
      <Block key="letting" heading={HEADINGS.addDevice}>
        <p className="nx-set-letting" role="status">
          <Spinner />
          <span>{`Letting ${aDevice(asking?.device ?? null)} in as @${username}…`}</span>
        </p>
        {reached ? null : <NotReached serverName={serverName} />}
        <Actions start>
          <Button busy={working} onClick={() => void halt()}>
            Stop
          </Button>
        </Actions>
        {trouble}
      </Block>
    );
  }
  if (code !== null && asking !== null) {
    return (
      <Block key="asking" heading={HEADINGS.addDevice}>
        <Question {...asking} username={username} say={say} phone={phone} onScreen={onScreen} />
      </Block>
    );
  }
  if (code !== null) {
    return (
      <Block key="showing" heading={HEADINGS.addDevice}>
        <Code server={server} serverName={serverName} code={code} username={username} copy={copy} phone={phone} stopping={working} onStop={() => void halt()} />
        {trouble}
        <ReachNote server={server} phone={phone} />
        {reached ? null : <NotReached serverName={serverName} />}
      </Block>
    );
  }
  return (
    <Block
      key="rest"
      heading={HEADINGS.addDevice}
      lead={
        phone
          ? "Get Linger onto your computer or another phone, with no password to type. This shows a code to use there, and asks you before it lets anything in."
          : "Get Linger onto your phone or another computer, with no password to type. This shows a code to use there, and asks you before it lets anything in."
      }
    >
      {ended === null ? null : <Note tone="status">{endedWords(ended, username)}</Note>}
      <Actions start>
        <Button busy={working} onClick={() => void begin()}>
          Show a code
        </Button>
      </Actions>
      {trouble}
      <p className="nx-set-server-elsewhere-line">
        <span>Or sign in there with your password: {byHand}</span>
        <CopyAddressButton said={copied} onClick={copyAddress} size="sm" />
      </p>
      <RefusedNote said={copied} />
      <ReachNote server={server} phone={phone} />
    </Block>
  );
}

function endedWords(ended: Ended, username: string): string {
  switch (ended.kind) {
    case "in":
      return `${sentenceStart(aDevice(ended.device))} is in, as @${username}.`;
    case "refused":
      return "Not let in, and that code is used up. Make a new one to try again.";
    case "over":
      return "That code has run out. If your other device isn't in yet, make a new one.";
    case "stopped":
      return "Stopped. If that device got in first, it's in the list below, with Sign out.";
  }
}

function NotReached({ serverName }: { serverName: string }) {
  return <Note tone="status">{`Can't reach ${serverName} right now. Still trying.`}</Note>;
}

/** The code, for a camera and for typing: the square first on a computer, the words first on a phone, which is rarely pointed at by one. */
function Code({
  server,
  serverName,
  code,
  username,
  copy,
  phone,
  stopping,
  onStop,
}: ElsewhereProps & { serverName: string; code: string; phone: boolean; stopping: boolean; onStop: () => void }) {
  const link = addDeviceLink(server, code);
  const words = addDeviceWords(server, code);
  const [copied, copyLink] = useCopyAddress(copy, link);
  const [square, setSquare] = useState(false);
  const you = <span className="nx-set-address">@{username}</span>;
  const picture = <SquareCode link={link} label="The same link, for a phone's camera" />;
  const typed = (
    <p className="nx-set-code" data-phone={phone ? "yes" : undefined}>
      <span>{words.start}</span>
      <span className="nx-set-code-end">{words.code}</span>
    </p>
  );
  const refused =
    copied === "refused" ? <Note tone="problem">Couldn't reach the clipboard. Select the link and copy it yourself.</Note> : null;

  if (phone) {
    return (
      <>
        <p className="nx-set-lead">On your other device, open Linger and type this where it asks for a server:</p>
        {typed}
        <p className="nx-set-lead">It signs you in as {you}. Works once, for 15 minutes, and not until you say yes here.</p>
        {square ? picture : null}
        <Actions start>
          <CopyLinkButton said={copied} onClick={copyLink} />
          <Button variant="quiet" onClick={() => setSquare((shown) => !shown)}>
            {square ? "Hide the square code" : "Show a code to scan"}
          </Button>
          <Button variant="quiet" busy={stopping} onClick={onStop}>
            Stop
          </Button>
        </Actions>
        {refused}
      </>
    );
  }
  return (
    <div className="nx-set-add">
      {picture}
      <div className="nx-set-add-words">
        <p className="nx-set-lead">
          Point your phone's camera at this. It leads to Linger, and signs you in to {serverName} as {you}. No address, username or password to type.
        </p>
        <p className="nx-set-lead">No camera on the other device? Open Linger there and type this where it asks for a server:</p>
        {typed}
        <Actions start>
          <CopyLinkButton said={copied} onClick={copyLink} />
          <Button variant="quiet" busy={stopping} onClick={onStop}>
            Stop
          </Button>
        </Actions>
        {refused}
        <Note>Works once, for 15 minutes. Nobody gets in until you say yes here.</Note>
      </div>
    </div>
  );
}

function CopyLinkButton({ said, onClick }: { said: CopySaid; onClick: () => void }) {
  return (
    <Button icon={said === "copied" ? "check" : undefined} onClick={onClick}>
      {said === "copied" ? "Copied" : "Copy link"}
    </Button>
  );
}

/**
 * Let it in, or don't. On the phone it rises over the page, where the person is
 * looking for it; Back puts it down, unanswered, in the block it came from, and
 * a tap beside it does nothing, since neither is a no.
 */
function Question({
  device,
  number,
  username,
  say,
  phone,
  onScreen,
}: Asking & { username: string; say: (allow: boolean) => Promise<string | null>; phone: boolean; onScreen: boolean }) {
  const [saying, setSaying] = useState<"yes" | "no" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [read, setRead] = useState(false);
  const [down, setDown] = useState(false);
  useEffect(() => {
    // Only while it can be seen: opened again, it's read again.
    if (!onScreen) return undefined;
    const timer = window.setTimeout(() => setRead(true), READ_FIRST_MS);
    return () => {
      window.clearTimeout(timer);
      setRead(false);
    };
  }, [onScreen]);
  const risen = phone && onScreen && !down;
  useBackButton(risen, () => setDown(true));

  const press = async (allow: boolean) => {
    setSaying(allow ? "yes" : "no");
    setProblem(null);
    const words = await say(allow);
    setSaying(null);
    setProblem(words);
  };
  const buttons: ReactNode = (
    <>
      <Button variant="primary" fill={phone} busy={saying === "yes"} disabled={!read || saying !== null} onClick={() => void press(true)}>
        Let it in
      </Button>
      <Button fill={phone} busy={saying === "no"} disabled={!read || saying !== null} onClick={() => void press(false)}>
        Don't allow
      </Button>
    </>
  );
  const question = (
    <div className="nx-set-letin" data-phone={phone ? "yes" : undefined}>
      {/* Said aloud as it appears: focus isn't moved to it, since a key pressed then would answer it. */}
      <div className="nx-set-letin-panel" role="alert">
        <DeviceNumber number={number} size={phone ? "lg" : "md"} />
        <div className="nx-set-letin-words">
          <p className="nx-set-letin-title">{`Let ${aDevice(device)} in as @${username}?`}</p>
          <p className="nx-set-lead">{`Say yes only if ${whichScreen(device)} shows ${number}.`}</p>
        </div>
      </div>
      {phone ? <div className="nx-set-letin-buttons">{buttons}</div> : <Actions start>{buttons}</Actions>}
      {problem === null ? null : <Note tone="problem">{problem}</Note>}
    </div>
  );
  if (!risen) return question;
  return (
    <>
      {/* What's under the sheet, where the question goes when Back puts it down. */}
      <Note tone="status">A device is asking to be let in.</Note>
      <Sheet>{question}</Sheet>
    </>
  );
}

/** Whether anybody could be looking: false for a window minimized or on another desktop, and an app in the background. */
function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState !== "hidden");
  useEffect(() => {
    const changed = () => setVisible(document.visibilityState !== "hidden");
    changed();
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  return visible;
}
