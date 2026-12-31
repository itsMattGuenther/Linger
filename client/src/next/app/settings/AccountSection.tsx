import { useState } from "react";
import { MIN_PASSWORD_CHARS, passwordReady } from "../../../lib/account";
import { exportLine, type ExportPhase } from "../../../lib/export";
import { type UpdateCheck, updateLead, updateLine } from "../../../lib/updates";
import { ignoredLine, type StartAtSignIn } from "../../core/autostart";
import { thisDevice } from "../../core/phone";
import { HEADINGS } from "../../core/settings";
import { progressLines, type UpdateProgress } from "../../core/updates";
import type { User } from "../../../generated/User";
import { Button, Checkbox, Name, Progress, SettingRow, Switch, TextField } from "../../kit";
import { NewPasswordFields } from "../NewPasswordFields";
import { AddDevice, type DeviceCodes } from "./AddDevice";
import { Actions, Block, Fields, Note, SaveLine, useSave } from "./parts";
import type { ElsewhereProps } from "./SignInElsewhere";
import { type SignInsProps, WhereSignedIn } from "./WhereSignedIn";

export interface AccountProps {
  /** The phone app: "this phone", and no updates or start at sign-in (SPEC §4.15). */
  phone?: boolean;
  /** Back, on the phone, hides the section and keeps it: false until it's opened again. */
  onScreen?: boolean;
  /** The server you sign in to, for the password's sentence. */
  serverName: string;
  /**
   * This copy's version, or null outside the app. The desktop shows it with
   * Updates; the phone, which has none, under This Phone, since updating it
   * by hand starts with knowing which one you have (SPEC §4.15).
   */
  version: string | null;
  /**
   * Change your password (SET-2). The wiring signs back in with the new one,
   * since a change ends every other sign-in; resolves to the problem in words, or null.
   */
  changePassword: (current: string, next: string) => Promise<string | null>;
  /**
   * The last sign-in link somebody made you (#581), in words: who, when, and
   * whether it was used. Shown under your password, so one you didn't ask
   * for doesn't go unnoticed. Left out when there's none.
   */
  signInLink?: string | null;
  /**
   * Adding another of your devices (#1086): the server's address and your
   * username (#1059), and the codes that need no password. With several
   * servers it follows the server picker, as the password does. Left out until
   * the server has said who you are.
   */
  addDevice?: ElsewhereProps & { codes: DeviceCodes };
  /** Where you're signed in on this server, and signing one place out (#1085). Follows the server picker too. */
  signIns: SignInsProps;
  /** Taking everything with you (EXP-1, EXP-2): how it stands, and the two things to do. */
  archive: { phase: ExportPhase; start: () => void; download: (url: string) => void };
  /**
   * Updates (UPD-1 to UPD-4, UPD-6, #772): Linger updates itself. Leave out
   * on the phone, which its store updates (SPEC §4.15).
   */
  updates?: {
    check: UpdateCheck | null;
    looking: boolean;
    /** Restart now (or Update) was pressed, and where the list window has got with it (#1097). */
    step: UpdateProgress | null;
    /** Why the update didn't happen, in words. */
    problem: string | null;
    checkAgain: () => void;
    /**
     * Restart now, or Update for a copy that needs a password: the list
     * window does it, since only it knows whether you're in voice (#772).
     */
    install: () => void;
    /** Open the release page for a version (#174). */
    openNotes: (version: string) => void;
  };
  /**
   * Start Linger when you sign in to the computer (#228), as the computer has
   * it. Left out where it isn't offered (a browser, macOS) and until the
   * computer has answered.
   */
  startAtSignIn?: StartAtSignIn & {
    onChange: (on: boolean) => void;
    /** Open the user guide's lines for a desktop that won't start Linger by itself. */
    openGuide: () => void;
  };
  /**
   * Open one of Linger's own web pages in the browser: the privacy page, and
   * where to report a problem. Both are under This Phone and This Computer,
   * because App Review wants them inside the app (#779).
   */
  openPage: (url: string) => void;
  /**
   * Who you've blocked on this server (T-1605), and unblocking one: null when
   * the server took it, or what went wrong in words. Shown only while there's
   * somebody on it.
   */
  blocked?: { people: readonly User[]; unblock: (id: User["id"]) => Promise<string | null> };
  /**
   * Delete your account on this server (#650, SPEC §4.19), after your
   * password, with what you wrote if `everything`. Resolves to the problem in
   * words, or null, after which the wiring signs this server out. `host` is
   * true for the host, who can't, and is told why instead; `outdated` for a
   * server from before it, which needs an update first. `selfDm` where people
   * can DM themselves (#1129), which goes whatever they choose.
   */
  deleteAccount?: { host: boolean; outdated: boolean; selfDm: boolean; run: (password: string, everything: boolean) => Promise<string | null> };
  /** Sign out on this computer (SIGN-13). With several servers this is all of them. */
  signOut: () => void;
  severalServers: boolean;
  /** Add a server (SIGN-8). Offered here with one server; with several it's in Servers. */
  addServer?: () => void;
}

/** Account & App: your password, your archive, updates and this computer. */
export function AccountSection({
  serverName,
  version,
  changePassword,
  signInLink,
  addDevice,
  signIns,
  archive,
  updates,
  startAtSignIn,
  openPage,
  blocked,
  deleteAccount,
  signOut,
  severalServers,
  addServer,
  phone = false,
  onScreen = true,
}: AccountProps) {
  const device = thisDevice(phone);
  // A password changed here ends every other sign-in, so the list is asked for again.
  const [changes, setChanges] = useState(0);
  const [added, setAdded] = useState(0);
  const change = async (current: string, next: string) => {
    const problem = await changePassword(current, next);
    if (problem === null) setChanges((count) => count + 1);
    return problem;
  };
  return (
    <>
      <Password serverName={serverName} changePassword={change} signInLink={signInLink ?? null} />
      {addDevice ? (
        <AddDevice {...addDevice} serverName={serverName} phone={phone} onScreen={onScreen} onAdded={() => setAdded((count) => count + 1)} />
      ) : null}
      <WhereSignedIn key={changes} serverName={serverName} {...signIns} phone={phone} onScreen={onScreen} added={added} />
      {blocked && blocked.people.length > 0 ? <Blocked serverName={serverName} {...blocked} /> : null}
      <Block
        heading={HEADINGS.archive}
        lead="Download public rooms and your own DMs, including shared files, as a zip. Messages open in any text editor. Available once an hour."
      >
        <Note tone={archive.phase.kind === "failed" ? "problem" : "status"}>{exportLine(archive.phase) || "Nothing built yet."}</Note>
        <Actions start>
          <Button busy={archive.phase.kind === "working"} onClick={archive.start}>
            Export everything
          </Button>
          {archive.phase.kind === "ready" ? (
            <Button
              variant="primary"
              icon="go"
              onClick={() => {
                if (archive.phase.kind === "ready") archive.download(archive.phase.url);
              }}
            >
              Download it
            </Button>
          ) : null}
        </Actions>
      </Block>
      {updates === undefined ? null : <Updates updates={updates} version={version} />}
      <Block heading={phone ? HEADINGS.phone : HEADINGS.computer}>
        {phone && version !== null ? <Note tone="status">{`You're on version ${version}.`}</Note> : null}
        {startAtSignIn ? (
          <>
            <SettingRow
              title={START_AT_SIGN_IN}
              description="Linger opens your list by itself each time you sign in to this computer."
              control={<Switch label={START_AT_SIGN_IN} checked={startAtSignIn.on} disabled={startAtSignIn.changing} onChange={startAtSignIn.onChange} />}
            />
            {startAtSignIn.problem ? <Note tone="problem">{startAtSignIn.problem}</Note> : null}
            {startAtSignIn.ignoredBy !== null ? (
              <>
                <Note tone="status">{ignoredLine(startAtSignIn.ignoredBy)}</Note>
                <Actions start>
                  <Button icon="go" onClick={startAtSignIn.openGuide}>
                    How to add it
                  </Button>
                </Actions>
              </>
            ) : null}
          </>
        ) : null}
        <Actions start>
          <Button variant="quiet" icon="go" onClick={() => openPage(PRIVACY_URL)}>
            Privacy
          </Button>
          <Button variant="quiet" icon="go" onClick={() => openPage(REPORT_URL)}>
            Report a problem
          </Button>
        </Actions>
        <p className="nx-set-lead">
          {severalServers
            ? `Signing out forgets every server on ${device}. It doesn't delete your accounts. Each server signs out on its own, in Servers.`
            : `Signing out forgets this server on ${device}. It doesn't delete your account.`}
        </p>
        <Actions start>
          {addServer && !severalServers ? (
            <Button icon="plus" onClick={addServer}>
              Add a server
            </Button>
          ) : null}
          <Button variant="danger" icon="leave" onClick={signOut}>
            {severalServers ? "Sign out of everything" : "Sign out"}
          </Button>
        </Actions>
      </Block>
      {deleteAccount ? <DeleteAccount serverName={serverName} device={device} archive={archive} {...deleteAccount} /> : null}
    </>
  );
}

/**
 * Deleting your account on this server (#650, SPEC §4.19). One button until
 * it's asked for; then what goes, the one box, a way to take a copy first,
 * and the password, so a borrowed, unlocked phone can't do it. The host
 * can't, and is told why instead.
 */
function DeleteAccount({
  serverName,
  device,
  archive,
  host,
  outdated,
  selfDm,
  run,
}: { serverName: string; device: string; archive: AccountProps["archive"] } & NonNullable<AccountProps["deleteAccount"]>) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [everything, setEverything] = useState(false);
  const save = useSave();
  const working = save.phase.kind === "saving";
  const ready = password !== "" && !working;
  const submit = async () => {
    if (!ready) return;
    await save.run(run(password, everything));
  };

  if (host) {
    return (
      <Block heading={HEADINGS.deleteAccount}>
        <Note>
          {`You're the host, so your account on ${serverName} can't be deleted: the server would have nobody in charge. To close the server, shut it down and delete its data. The host guide says how.`}
        </Note>
      </Block>
    );
  }
  if (outdated) {
    return (
      <Block heading={HEADINGS.deleteAccount}>
        <Note>{`${serverName} needs an update before an account can be deleted from the app. Ask its host to update it.`}</Note>
      </Block>
    );
  }
  const copy = archive.phase;
  return (
    <Block heading={HEADINGS.deleteAccount} lead={`Deletes your account on ${serverName} for good, and signs ${device} out of it. Your accounts on other servers stay.`}>
      {open ? (
        <>
          <Note>Your name, status, style, sign-ins and settings here go at once, and can't be brought back. Your username stays taken, so nobody new can pass as you.</Note>
          <Checkbox checked={everything} disabled={working} onChange={setEverything}>
            Also delete everything I wrote
          </Checkbox>
          <Note>
            {everything
              ? "Your messages and the files on them go, and so do your reactions and your votes in polls still open."
              : `Left unticked, what you wrote stays where it is, and shows as “Deleted account”.${selfDm ? " Your DM with yourself is deleted either way." : ""}`}
          </Note>
          <Actions start>
            {copy.kind === "ready" ? (
              <Button icon="go" onClick={() => archive.download(copy.url)}>
                Download your copy
              </Button>
            ) : (
              <Button busy={copy.kind === "working"} disabled={working} onClick={archive.start}>
                Download your copy first
              </Button>
            )}
          </Actions>
          {copy.kind === "idle" ? null : <Note tone={copy.kind === "failed" ? "problem" : "status"}>{exportLine(copy)}</Note>}
          {/* A form, as a password box's should be (#1014): Enter sends it, and a password shown in letters goes back to dots. */}
          <form
            className="nx-set-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <Fields>
              <TextField
                label="Your password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(value) => {
                  setPassword(value);
                  save.reset();
                }}
              />
            </Fields>
            <Actions phase={save.phase} saved="Deleted">
              <Button
                variant="quiet"
                disabled={working}
                onClick={() => {
                  setOpen(false);
                  setPassword("");
                  setEverything(false);
                  save.reset();
                }}
              >
                Keep my account
              </Button>
              <Button variant="danger" type="submit" disabled={!ready} busy={working}>
                Delete my account
              </Button>
            </Actions>
          </form>
        </>
      ) : (
        <Actions start>
          <Button variant="danger" onClick={() => setOpen(true)}>
            {`Delete my account on ${serverName}…`}
          </Button>
        </Actions>
      )}
    </Block>
  );
}

/** The switch's words, as the issue asked for them: plain, for somebody who has never heard of autostart. */
const START_AT_SIGN_IN = "Start Linger when I sign in to the computer";

/** The website's privacy page. App Review wants it linked inside the app as well as in the store (guideline 5.1.1(i), #779). */
const PRIVACY_URL = "https://linger.im/privacy";

/** Where the website's own "Report a problem" goes: GitHub's choice of issue forms (#779). */
const REPORT_URL = "https://github.com/itsMattGuenther/Linger/issues/new/choose";

function Password({ serverName, changePassword, signInLink }: { serverName: string; changePassword: AccountProps["changePassword"]; signInLink: string | null }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const save = useSave();
  const ready = passwordReady(current, next, again) && save.phase.kind !== "saving";
  const submit = async () => {
    if (!ready) return;
    const ok = await save.run(changePassword(current, next));
    if (ok) {
      setCurrent("");
      setNext("");
      setAgain("");
    }
  };
  // A real form (#1014): Enter in any box sends it, a password manager sees
  // a password change, and a box shown in letters goes back to dots when
  // it's sent, so the next password typed there isn't in plain sight.
  return (
    <Block heading={HEADINGS.password} lead={`The password you sign in to ${serverName} with.`}>
      <form
        className="nx-set-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Fields>
          <TextField
            label="Current password"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(value) => {
              setCurrent(value);
              save.reset();
            }}
          />
          <NewPasswordFields
            label="New password"
            password={next}
            onPassword={(value) => {
              setNext(value);
              save.reset();
            }}
            again={again}
            onAgain={(value) => {
              setAgain(value);
              save.reset();
            }}
            hint={`At least ${MIN_PASSWORD_CHARS} characters. No rules about symbols.`}
          />
        </Fields>
        <Actions phase={save.phase} saved="Password changed">
          <Button variant="primary" type="submit" disabled={!ready} busy={save.phase.kind === "saving"}>
            Change password
          </Button>
        </Actions>
      </form>
      {signInLink ? <Note>{signInLink}</Note> : null}
    </Block>
  );
}

/**
 * Who you've blocked (T-1605): where a block is undone, besides the person's
 * own card. Only there while somebody's on it.
 */
function Blocked({ serverName, people, unblock }: { serverName: string } & NonNullable<AccountProps["blocked"]>) {
  const save = useSave();
  const busy = save.phase.kind === "saving";
  return (
    <Block heading={HEADINGS.blocked} lead={`Their messages fold into a grey line for you on ${serverName}, and their DMs and knocks don't reach you. They aren't told.`}>
      <ul className="nx-set-list" aria-label="Blocked">
        {people.map((person) => (
          <li key={person.id} className="nx-set-item">
            <div className="nx-set-item-line">
              <span className="nx-set-item-mark" />
              <Name person={person} />
              <span className="nx-set-item-sub nx-set-mono">@{person.username}</span>
              <span className="nx-set-item-buttons">
                <Button size="sm" disabled={busy} onClick={() => void save.run(unblock(person.id))}>
                  Unblock
                </Button>
              </span>
            </div>
          </li>
        ))}
      </ul>
      <SaveLine phase={save.phase.kind === "problem" ? save.phase : { kind: "idle" }} />
    </Block>
  );
}

/**
 * Updates (#772): how this copy updates, the version it's on, and a newer one
 * if there is: ready, on its day's wait, or out for a copy somebody has to
 * update. Restart now asks the list window, which waits while you're in voice;
 * from then on this says where the update is, with a bar while it downloads
 * (#1097), until Linger closes or it says why it didn't happen.
 */
function Updates({ updates, version }: { updates: NonNullable<AccountProps["updates"]>; version: string | null }) {
  const { check, step } = updates;
  const under = step ? progressLines(step) : null;
  const problem = !under && updates.problem !== null ? `Couldn't update: ${updates.problem}` : null;
  const newer = check?.kind === "newer" ? { version: check.version, line: check.line } : check?.kind === "managed" ? check.newer : null;
  return (
    <Block heading={HEADINGS.updates} lead={updateLead(check)}>
      <Note tone="status">{version === null ? "Running outside the desktop app, so there's no version to update." : `You're on version ${version}.`}</Note>
      <Note tone={problem ? "problem" : "status"}>
        {under ? `${under.words}. ${under.detail}` : (problem ?? (updateLine(check, updates.looking) || "Not checked yet."))}
      </Note>
      {under && under.percent !== null ? <Progress label={under.words} percent={under.percent} /> : null}
      {newer?.line ? <Note tone="status">{newer.line}</Note> : null}
      <Actions start>
        <Button disabled={updates.looking} busy={updates.looking} onClick={updates.checkAgain}>
          Check again
        </Button>
        {newer ? (
          <Button variant="quiet" icon="go" onClick={() => updates.openNotes(newer.version)}>
            What's new
          </Button>
        ) : null}
        {check?.kind === "newer" ? (
          <Button variant="primary" disabled={step !== null} onClick={updates.install}>
            {check.silent ? "Restart now" : "Update"}
          </Button>
        ) : null}
      </Actions>
    </Block>
  );
}
