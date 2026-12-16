import { useEffect, useState } from "react";
import { HEADINGS } from "../../core/settings";
import { type SignInsAnswer, signInRows } from "../../core/signIns";
import { Button, SettingRow } from "../../kit";
import { Block, Note, useSave } from "./parts";

/**
 * Where you're signed in on a server, and signing one place out (#1085, SPEC
 * §4.22): for a lost phone, or a computer you no longer have.
 */
export interface SignInsProps {
  /** Ask the server for the list. The same function while the server is, since a new one asks again. */
  ask: () => Promise<SignInsAnswer>;
  /** Sign one out: the problem in words, or null. */
  end: (id: string) => Promise<string | null>;
  now: number;
}

interface WhereSignedInProps extends SignInsProps {
  serverName: string;
  phone: boolean;
  /** False while the phone's Back hides the section, which keeps it: a sign-out still going is still told of. */
  onScreen: boolean;
  /** Counts the devices let in from here (#1086), so the list is asked for again, without losing a sign-out still going. */
  added?: number;
}

/**
 * Account & App's block. The list is asked for each time it comes on screen,
 * since it changes without this app hearing of it. This device has no Sign out
 * here: the one under This Computer does that, and forgets the server too.
 */
export function WhereSignedIn({ serverName, ask, end, now, phone, onScreen, added = 0 }: WhereSignedInProps) {
  const [answer, setAnswer] = useState<SignInsAnswer | null>(null);
  const { phase, run, reset } = useSave();
  useEffect(() => {
    if (!onScreen) return undefined;
    let alive = true;
    void ask().then((said) => {
      if (alive) setAnswer(said);
    });
    return () => {
      alive = false;
      // Leaving, a problem on screen has been read. One still to come hasn't, and is kept for coming back.
      reset();
    };
  }, [ask, onScreen, added, reset]);
  // Signed out here, so an answer asked for before that can't bring one back.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [ending, setEnding] = useState<string | null>(null);
  const signOut = async (id: string) => {
    setEnding(id);
    const done = await run(end(id));
    setEnding(null);
    if (done) setGone((before) => new Set([...before, id]));
  };

  if (answer?.kind === "outdated") {
    return (
      <Block heading={HEADINGS.signIns}>
        <Note>{`${serverName} needs an update before it can say where you're signed in. Ask its host to update it.`}</Note>
      </Block>
    );
  }
  return (
    <Block heading={HEADINGS.signIns} lead="Lost a device, or stopped using one? Sign it out here. Your password and your other devices stay as they are.">
      {answer === null ? (
        <Note tone="status">Asking the server…</Note>
      ) : answer.kind === "problem" ? (
        <Note tone="problem">{answer.words}</Note>
      ) : (
        <div className="nx-set-rows nx-set-signins">
          {signInRows(answer.signIns.filter((one) => !gone.has(one.id)), now, phone).map((row) => (
            <SettingRow
              key={row.id}
              title={row.title}
              description={row.line}
              control={
                row.thisOne ? null : (
                  <Button size="sm" busy={ending === row.id} disabled={ending !== null && ending !== row.id} onClick={() => void signOut(row.id)}>
                    Sign out
                  </Button>
                )
              }
            />
          ))}
        </div>
      )}
      {phase.kind === "problem" ? <Note tone="problem">{phase.words}</Note> : null}
    </Block>
  );
}
