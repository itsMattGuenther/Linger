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

/**
 * Account & App's block. The list is asked for each time it's shown, since
 * it changes without this app hearing of it. This device has no Sign out
 * here: the one under This Computer does that, and forgets the server too.
 */
export function WhereSignedIn({ serverName, ask, end, now, phone = false }: SignInsProps & { serverName: string; phone?: boolean }) {
  const [answer, setAnswer] = useState<SignInsAnswer | null>(null);
  useEffect(() => {
    let alive = true;
    void ask().then((said) => {
      if (alive) setAnswer(said);
    });
    return () => {
      alive = false;
    };
  }, [ask]);
  const save = useSave();
  const [ending, setEnding] = useState<string | null>(null);
  const signOut = async (id: string) => {
    setEnding(id);
    const done = await save.run(end(id));
    setEnding(null);
    if (done) setAnswer((held) => (held?.kind === "list" ? { ...held, signIns: held.signIns.filter((one) => one.id !== id) } : held));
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
          {signInRows(answer.signIns, now, phone).map((row) => (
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
      {save.phase.kind === "problem" ? <Note tone="problem">{save.phase.words}</Note> : null}
    </Block>
  );
}
