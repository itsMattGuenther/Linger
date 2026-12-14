import { useState } from "react";
import { addressReach, signInAddress } from "../../../lib/link";
import { thisDevice } from "../../core/phone";
import { HEADINGS } from "../../core/settings";
import { Button } from "../../kit";
import { Actions, Block, Note } from "./parts";

/**
 * Signing in on another computer or a phone (#1059): the server's address and
 * your username, which the app already holds and a member had no way to find.
 * Nothing here asks the server anything.
 */
export interface ElsewhereProps {
  /** The server's address as the app keeps it, its `baseUrl`. */
  server: string;
  /** Your username there. */
  username: string;
  /** Put words on the clipboard: true when they went, false when it refused. */
  copy: (text: string) => Promise<boolean>;
}

/** Account & App's block: what to type, where, and a Copy address button. */
export function SignInElsewhere({ server, username, copy, phone = false }: ElsewhereProps & { phone?: boolean }) {
  const address = signInAddress(server);
  const [said, run] = useCopyAddress(copy, address);
  return (
    <Block
      heading={HEADINGS.elsewhere}
      lead={
        <>
          {phone ? "On your computer or another phone, enter " : "On another computer or your phone, enter "}
          <span className="nx-set-address">{address}</span> and sign in as <span className="nx-set-address">@{username}</span>.
        </>
      }
    >
      <ReachNote server={server} phone={phone} />
      <Actions start>
        <CopyAddressButton said={said} onClick={run} />
      </Actions>
      <RefusedNote said={said} />
    </Block>
  );
}

/**
 * The same on a server's card in Servers, in one line under who you are there.
 * A server Linger hasn't reached has no username to show, so its card carries
 * the button (`CopyAddressButton`) by its Sign out, and the notes on their own.
 */
export function SignInElsewhereLine({ server, username, copy, phone = false }: ElsewhereProps & { phone?: boolean }) {
  const address = signInAddress(server);
  const [said, run] = useCopyAddress(copy, address);
  return (
    <div className="nx-set-server-elsewhere">
      <p className="nx-set-server-elsewhere-line">
        <span>
          Sign in elsewhere with <span className="nx-set-address">{address}</span> as <span className="nx-set-address">@{username}</span>
        </span>
        <CopyAddressButton said={said} onClick={run} size="sm" />
      </p>
      <ReachNote server={server} phone={phone} />
      <RefusedNote said={said} />
    </div>
  );
}

/** How the last Copy address went: not pressed yet, copied, or refused by the clipboard. */
export type CopySaid = "copied" | "refused" | null;

/** Copy one address, and remember how it went. */
export function useCopyAddress(copy: (text: string) => Promise<boolean>, address: string): [CopySaid, () => void] {
  const [said, setSaid] = useState<CopySaid>(null);
  const run = () => {
    void copy(address).then(
      (ok) => setSaid(ok ? "copied" : "refused"),
      () => setSaid("refused"),
    );
  };
  return [said, run];
}

/** Copy address, and Copied once it has, as the invite links' Copy does. */
export function CopyAddressButton({ said, onClick, size }: { said: CopySaid; onClick: () => void; size?: "sm" }) {
  return (
    <Button size={size} icon={said === "copied" ? "check" : undefined} onClick={onClick}>
      {said === "copied" ? "Copied" : "Copy address"}
    </Button>
  );
}

/**
 * The clipboard said no: the address is on screen to select instead. A card
 * whose address shows nowhere else selectable (a server not reached, whose
 * name is its address in a heading) gives it here.
 */
export function RefusedNote({ said, address }: { said: CopySaid; address?: string }) {
  if (said !== "refused") return null;
  return address === undefined ? (
    <Note tone="problem">Couldn't reach the clipboard. Select the address and copy it yourself.</Note>
  ) : (
    <Note tone="problem">
      Couldn't reach the clipboard. Select the address and copy it yourself: <span className="nx-set-address">{address}</span>
    </Note>
  );
}

/**
 * An address that works in fewer places than everywhere: this device's own,
 * or one on a home network, which a phone away from home can't reach.
 */
export function ReachNote({ server, phone }: { server: string; phone: boolean }) {
  const reach = addressReach(server);
  if (reach === "device") return <Note>{`That's ${thisDevice(phone)}'s own address. Other devices can't use it.`}</Note>;
  if (reach === "home") return <Note>That's a home network address. It works on the same Wi-Fi, not away from home.</Note>;
  return null;
}
