import { isTauri } from "@tauri-apps/api/core";
import { type FormEvent, type MouseEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { openExternal } from "../../../lib/external";
import { hostOf } from "../../../lib/link";
import { isLinuxApp, onPhone, thisDevice } from "../../core/phone";
import { HEADINGS } from "../../core/settings";
import {
  displayNameProblem,
  keyringWords,
  forgetTicket,
  type LetInWait,
  loginReady,
  MIN_PASSWORD_CHARS,
  type NameSaid,
  newPasswordReady,
  registerReady,
  type SignInActions,
  type SignInStep,
  setupReady,
} from "../../core/signin";
import { minimizer } from "../../core/windowControls";
import { Button, TextField, TitleBar } from "../../kit";
import { DeviceNumber } from "../DeviceNumber";
import { LogoMark } from "../LogoMark";
import { NewPasswordFields } from "../NewPasswordFields";
import "./SignInView.css";

/**
 * What Linger is and how a server gets started, for somebody who found it with
 * no invite (#1095). The website, never a server: the app names none
 * (docs/decisions.md, "The Linger community server").
 */
const HOW_IT_WORKS_URL = "https://linger.im";

export interface SignInViewProps {
  actions: SignInActions;
  /** Why the last sign-in ended, when it ended on its own (SIGN-11). */
  notice?: string | null;
  /**
   * This computer can't remember a sign-in between runs (SIGN-9): the
   * system's own reason, for the line's tooltip. The line says it in words of
   * its own (#702, `keyringWords`).
   */
  keyringNotice?: string | null;
  /** Adding another server: the way back to the list. Left out when there's nothing to go back to. */
  onCancel?: () => void;
  /** Adding a server to the ones you're on, rather than signing in for the first time. */
  adding?: boolean;
  /** Kept in reach at the bottom while you sign in: the voice bar, when you're in voice. */
  below?: ReactNode;
  /** Where the desktop draws no close button, Linger draws its own. */
  onClose?: () => void;
  /**
   * A link an invite page's "Open in Linger" sent (#607, core/offeredLink.ts):
   * it starts in the paste box, and nothing happens until Continue.
   */
  offered?: string;
}

/**
 * Signing in, in the list window (parity SIGN-1…6, SIGN-9, SIGN-11): one box
 * to paste into, and what's pasted decides the next form. The same screen adds
 * another server, with a way back to the list. Where it lives is decision 16;
 * the list window is the default until that's decided.
 */
export function SignInView({ actions, notice, keyringNotice, onCancel, onClose, adding = false, below, offered }: SignInViewProps) {
  const [step, setStep] = useState<SignInStep>({ kind: "paste" });
  // Back from waiting to be let in, the box starts empty: that code is used up.
  const [filled, setFilled] = useState(offered);
  const back = () => setStep({ kind: "paste" });

  return (
    <div className="nx-signin" data-screen="signin">
      <TitleBar leading={<LogoMark />} onMinimize={onClose && minimizer()} onClose={onClose}>
        Linger
      </TitleBar>
      <div className="nx-signin-body">
        {notice && step.kind === "paste" ? (
          <p className="nx-signin-notice" role="status">
            {notice}
          </p>
        ) : null}
        {step.kind === "paste" ? <Paste check={actions.check} onStep={setStep} onCancel={onCancel} adding={adding} offered={filled} /> : null}
        {step.kind === "login" ? <Login step={step} login={actions.login} onBack={back} /> : null}
        {step.kind === "register" ? (
          <Register step={step} register={actions.register} onBack={back} onSignIn={() => setStep({ kind: "login", baseUrl: step.baseUrl, serverName: step.serverName })} />
        ) : null}
        {step.kind === "setup" ? <Setup step={step} setup={actions.setup} onBack={back} /> : null}
        {step.kind === "newPassword" ? <NewPassword step={step} newPassword={actions.newPassword} onBack={back} /> : null}
        {step.kind === "letIn" ? (
          <LetIn
            step={step}
            letIn={actions.letIn}
            onBack={() => {
              setFilled(undefined);
              back();
            }}
          />
        ) : null}
        {keyringNotice ? (
          <p className="nx-signin-keyring" role="status" title={keyringNotice}>
            {keyringWords(thisDevice(onPhone()), isLinuxApp(navigator.userAgent, isTauri()))}
          </p>
        ) : null}
      </div>
      {below}
    </div>
  );
}

/**
 * A form's send: busy while it runs, and the problem in words if it comes back
 * with one. A display name that looks like somebody's already here (#574) is
 * kept apart, for the name field to say, until the name is changed.
 */
function useSend() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [onName, setOnName] = useState<string | null>(null);
  const send = async (work: () => Promise<NameSaid>) => {
    setBusy(true);
    setProblem(null);
    setOnName(null);
    const said = await work();
    // Signed in: this screen is about to go, so there's nothing to reset.
    if (said === null) return;
    if (typeof said === "string") setProblem(said);
    else setOnName(said.onName);
    setBusy(false);
  };
  return { busy, problem, onName, nameChanged: () => setOnName(null), send, setProblem };
}

function Paste({
  check,
  onStep,
  onCancel,
  adding,
  offered,
}: {
  check: SignInActions["check"];
  onStep: (step: SignInStep) => void;
  onCancel?: () => void;
  adding: boolean;
  offered?: string;
}) {
  const elsewhere = useId();
  const [pasted, setPasted] = useState(offered ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pasted.trim() === "" || busy) return;
    setBusy(true);
    setProblem(null);
    const answer = await check(pasted);
    setBusy(false);
    if ("problem" in answer) setProblem(answer.problem);
    else onStep(answer.step);
  };
  return (
    <form className="nx-signin-form" onSubmit={(event) => void submit(event)} aria-label="Where to go">
      <div className="nx-signin-intro">
        <h1 className="nx-signin-title">{adding ? "Add a server." : "Join your people."}</h1>
        <p className="nx-signin-lead">{adding ? "An invite, or the address of one you're on." : "Your invite, or the address of a server you're on."}</p>
      </div>
      <TextField
        label="Server or link"
        value={pasted}
        onChange={setPasted}
        placeholder="linger.example"
        hint={offered !== undefined && pasted === offered ? "From the link you opened. Check the address, then Continue." : "An invite to join, or an address to sign in."}
        error={problem ?? undefined}
        autoFocus
      />
      <Button variant="primary" type="submit" icon="go" busy={busy} disabled={pasted.trim() === ""} fill>
        Continue
      </Button>
      {onCancel ? (
        <Button variant="quiet" onClick={onCancel} fill>
          Back to the list
        </Button>
      ) : null}
      <div className="nx-signin-more">
        <section className="nx-signin-elsewhere" aria-labelledby={elsewhere}>
          <h2 id={elsewhere} className="nx-signin-elsewhere-title">
            On Linger somewhere else already?
          </h2>
          <p className="nx-signin-help">
            On that computer or phone, open Settings, then Account & App, then {HEADINGS.addDevice}. You won't need the address or your password.
          </p>
        </section>
        <p className="nx-signin-help">Don't have it with you? Anybody on your server can tell you its address, and its host can send you a sign-in link.</p>
        {/* Not on Add a Server: somebody adding one already has one. */}
        {adding ? null : (
          <p className="nx-signin-help">
            No invite yet? A friend who runs a server sends you one. See how it works at{" "}
            <a
              className="nx-signin-link"
              href={HOW_IT_WORKS_URL}
              title={HOW_IT_WORKS_URL}
              rel="noreferrer noopener"
              onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                event.preventDefault();
                openExternal(HOW_IT_WORKS_URL);
              }}
            >
              linger.im
            </a>
            .
          </p>
        )}
        <p className="nx-signin-help">Setting up a new server? Paste the whole setup link from its logs, token and all.</p>
      </div>
    </form>
  );
}

/** Which server this form is for, and the way back to the paste box. */
function Where({ baseUrl, serverName, onBack }: { baseUrl: string; serverName: string | null; onBack: () => void }) {
  return (
    <div className="nx-signin-where">
      <span className="nx-signin-server">{serverName ?? hostOf(baseUrl)}</span>
      <Button variant="quiet" size="sm" onClick={onBack}>
        Change
      </Button>
    </div>
  );
}

function Login({ step, login, onBack }: { step: Extract<SignInStep, { kind: "login" }>; login: SignInActions["login"]; onBack: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const { busy, problem, send } = useSend();
  const ready = loginReady(username, password) && !busy;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) void send(() => login(step.baseUrl, username, password));
  };
  return (
    <form className="nx-signin-form" onSubmit={submit} aria-label="Sign in">
      <Where baseUrl={step.baseUrl} serverName={step.serverName} onBack={onBack} />
      <TextField label="Username" value={username} onChange={setUsername} autoComplete="username" autoFocus literal />
      <TextField label="Password" type="password" autoComplete="current-password" value={password} onChange={setPassword} />
      <Problem words={problem} />
      <Button variant="primary" type="submit" busy={busy} disabled={!ready} fill>
        Sign in
      </Button>
      <p className="nx-signin-help">Forgot your password? Ask the host for a sign-in link, and paste it where the address went.</p>
    </form>
  );
}

function Register({
  step,
  register,
  onBack,
  onSignIn,
}: {
  step: Extract<SignInStep, { kind: "register" }>;
  register: SignInActions["register"];
  onBack: () => void;
  /**
   * An invite opened by somebody who already has an account here: on a new
   * phone, say, where the link was the easiest way in (Matt, 2026-10-03).
   * Signing in leaves the invite unused.
   */
  onSignIn: () => void;
}) {
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const { busy, problem, onName, nameChanged, send } = useSend();
  // A name the server said looks like somebody's here waits for a new one.
  const ready = registerReady(username, displayName, password, again) && onName === null && !busy;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) void send(() => register(step.baseUrl, step.code, step.serverName, username, displayName, password));
  };
  return (
    <form className="nx-signin-form" onSubmit={submit} aria-label="Join">
      <Where baseUrl={step.baseUrl} serverName={step.serverName} onBack={onBack} />
      <p className="nx-signin-lead">
        You're joining {step.serverName ?? hostOf(step.baseUrl)}. Pick a username people can mention you by, and the name they'll see in their lists.
      </p>
      <TextField
        label="Username"
        value={username}
        onChange={setUsername}
        hint="Lowercase letters, numbers and underscores. It can't change later."
        autoComplete="username"
        autoFocus
        literal
      />
      <TextField
        label="Display name"
        value={displayName}
        onChange={(next) => {
          setDisplayName(next);
          nameChanged();
        }}
        error={displayNameProblem(displayName) ?? onName ?? undefined}
      />
      <NewPasswordFields
        label="Password"
        password={password}
        onPassword={setPassword}
        again={again}
        onAgain={setAgain}
        hint={`At least ${MIN_PASSWORD_CHARS} characters. No rules about symbols.`}
      />
      <Problem words={problem} />
      <Button variant="primary" type="submit" busy={busy} disabled={!ready} fill>
        Join
      </Button>
      <div className="nx-signin-switch">
        <span>Already have an account here?</span>
        <Button variant="quiet" size="sm" onClick={onSignIn}>
          Sign in
        </Button>
      </div>
    </form>
  );
}

function Setup({ step, setup, onBack }: { step: Extract<SignInStep, { kind: "setup" }>; setup: SignInActions["setup"]; onBack: () => void }) {
  const [serverName, setServerName] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const { busy, problem, send } = useSend();
  const ready = setupReady(serverName, username, displayName, password, again) && !busy;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) void send(() => setup(step.baseUrl, step.token, serverName, username, displayName, password));
  };
  return (
    <form className="nx-signin-form" onSubmit={submit} aria-label="Set up this server">
      <Where baseUrl={step.baseUrl} serverName={null} onBack={onBack} />
      <p className="nx-signin-lead">Nobody has set this server up yet. Whoever does becomes its host: that's you.</p>
      <TextField label="Server name" value={serverName} onChange={setServerName} hint="What your friends will see this place called." autoFocus />
      <TextField label="Username" value={username} onChange={setUsername} autoComplete="username" literal />
      <TextField label="Display name" value={displayName} onChange={setDisplayName} error={displayNameProblem(displayName) ?? undefined} />
      <NewPasswordFields
        label="Password"
        password={password}
        onPassword={setPassword}
        again={again}
        onAgain={setAgain}
        hint={`At least ${MIN_PASSWORD_CHARS} characters.`}
      />
      <Problem words={problem} />
      <Button variant="primary" type="submit" busy={busy} disabled={!ready} fill>
        Set up this server
      </Button>
    </form>
  );
}

/**
 * A sign-in link the host made (#581): choose a new password for the account
 * it names, and you're in. Every other sign-in the account had ends.
 */
function NewPassword({
  step,
  newPassword,
  onBack,
}: {
  step: Extract<SignInStep, { kind: "newPassword" }>;
  newPassword: SignInActions["newPassword"];
  onBack: () => void;
}) {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const { busy, problem, send } = useSend();
  const ready = newPasswordReady(password, again) && !busy;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) void send(() => newPassword(step.baseUrl, step.code, password));
  };
  return (
    <form className="nx-signin-form" onSubmit={submit} aria-label="Choose a new password">
      <Where baseUrl={step.baseUrl} serverName={step.serverName} onBack={onBack} />
      <p className="nx-signin-lead">
        {step.madeBy ?? "The host"} made this link so @{step.username} can choose a new password. Anywhere else you're signed in as @{step.username} will be signed
        out.
      </p>
      <NewPasswordFields
        label="New password"
        password={password}
        onPassword={setPassword}
        again={again}
        onAgain={setAgain}
        hint={`At least ${MIN_PASSWORD_CHARS} characters. No rules about symbols.`}
        autoFocus
      />
      <Problem words={problem} />
      <Button variant="primary" type="submit" busy={busy} disabled={!ready} fill>
        Save and sign in
      </Button>
    </form>
  );
}

/**
 * Waiting for another of your devices to let this one in (#1086). The number
 * is the point of the screen: the other device shows the same one, which is how
 * its owner knows it's this device they're letting in.
 */
function LetIn({ step, letIn, onBack }: { step: Extract<SignInStep, { kind: "letIn" }>; letIn: SignInActions["letIn"]; onBack: () => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [reached, setReached] = useState(true);
  const waiting = useRef<LetInWait | null>(null);
  const asks = useRef(letIn);
  asks.current = letIn;
  const { baseUrl, ticket } = step;
  useEffect(() => {
    const wait: LetInWait = { left: false, cancelled: false, onReached: setReached };
    waiting.current = wait;
    void asks.current(baseUrl, ticket, wait).then((words) => {
      if (!wait.left) setProblem(words);
    });
    return () => {
      wait.left = true;
    };
  }, [baseUrl, ticket]);

  const cancel = () => {
    if (waiting.current) waiting.current.cancelled = true;
    forgetTicket(ticket);
    onBack();
  };
  if (problem !== null) {
    return (
      <div className="nx-signin-form">
        <h1 className="nx-signin-title">Not signed in.</h1>
        <Problem words={problem} />
        <Button variant="primary" onClick={onBack} fill>
          Start again
        </Button>
      </div>
    );
  }
  return (
    <div className="nx-signin-letin">
      <div className="nx-signin-letin-words">
        <LogoMark />
        <h1 className="nx-signin-title">Say yes on your other device.</h1>
        <p className="nx-signin-lead">
          Signing in to {step.serverName} as <span className="nx-signin-username">@{step.username}</span>. Your other device should show this number too:
        </p>
        <DeviceNumber number={step.number} size="lg" />
        <p className="nx-signin-help" role="status">
          {reached ? "Waiting for your other device…" : `Can't reach ${step.serverName} right now. Still trying.`}
        </p>
      </div>
      <div className="nx-signin-letin-foot">
        <Button onClick={cancel} fill>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function Problem({ words }: { words: string | null }) {
  return words ? (
    <p className="nx-signin-problem" role="alert">
      {words}
    </p>
  ) : null;
}
