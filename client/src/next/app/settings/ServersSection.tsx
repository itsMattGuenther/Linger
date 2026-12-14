import type { CSSProperties } from "react";
import type { User } from "../../../generated/User";
import { addressReach, signInAddress } from "../../../lib/link";
import { Button, Card, IconButton, Name, SettingRow, Switch } from "../../kit";
import { CopyAddressButton, ReachNote, RefusedNote, SignInElsewhereLine, useCopyAddress } from "./SignInElsewhere";

export interface ServerEntry {
  /** The server's address, which is its identity here. */
  id: string;
  name: string;
  /** The host's accent, a palette key, or null (HOST-9). */
  accent: string | null;
  /**
   * You, on that server: a different you on each (MULTI-9). Null for a saved
   * server Linger hasn't reached since it started (#1040): there's no you to
   * show, and it can only be moved or signed out of.
   */
  me: User | null;
  /** Per-server quiet (MULTI-7): present only once it's built. */
  quiet?: boolean;
  /** Its own list window (MULTI-7): present only once it's built. */
  ownWindow?: boolean;
}

export interface ServersProps {
  servers: readonly ServerEntry[];
  /** Move a server up or down your list (MULTI-4). The order is yours; nothing reshuffles. */
  onMove: (id: string, delta: -1 | 1) => void;
  onQuiet?: (id: string, quiet: boolean) => void;
  onOwnWindow?: (id: string, own: boolean) => void;
  /** Sign out of one server; the others stay (SIGN-8). */
  onSignOut: (id: string) => void;
  /** Profile, for who you are on one server (#719). */
  onProfile?: (id: string) => void;
  /**
   * Put a server's address on the clipboard, to sign in to it on another
   * computer or a phone (#1059): true when it went.
   */
  copyAddress: (text: string) => Promise<boolean>;
  onAddServer: () => void;
}

/** A server's color, through the generated palette: a key, never a value. */
export function accentStyle(key: string | null): CSSProperties | undefined {
  return key && /^[a-z]{2,16}$/.test(key) ? ({ "--server": `var(--name-${key})` } as CSSProperties) : undefined;
}

/** Servers, with more than one: each its own account, in your order (MULTI-1, MULTI-4, MULTI-7). */
export function ServersSection({ servers, onAddServer, ...card }: ServersProps & { phone?: boolean }) {
  return (
    <section className="nx-set-block">
      <ul className="nx-set-servers" aria-label="Your servers, in order">
        {servers.map((server, index) => (
          <li key={server.id}>
            <ServerCard server={server} first={index === 0} last={index === servers.length - 1} {...card} />
          </li>
        ))}
      </ul>
      <div className="nx-set-actions" data-start="yes">
        <span className="nx-set-buttons">
          <Button icon="plus" onClick={onAddServer}>
            Add a server
          </Button>
        </span>
      </div>
    </section>
  );
}

/**
 * One server's card: who you are there, its switches, and where to sign in
 * to it elsewhere (#1059). A server not reached yet (#1040) shows only what's
 * known about it, its address, which its name already is, with a Copy
 * address button by its Sign out, and where that address works.
 */
function ServerCard({
  server,
  first,
  last,
  onMove,
  onQuiet,
  onOwnWindow,
  onSignOut,
  onProfile,
  copyAddress,
  phone,
}: Omit<ServersProps, "servers" | "onAddServer"> & { server: ServerEntry; first: boolean; last: boolean; phone?: boolean }) {
  const address = signInAddress(server.id);
  const [said, copy] = useCopyAddress(copyAddress, address);
  return (
    <Card>
      <div className="nx-set-server" style={accentStyle(server.accent)}>
        <div className="nx-set-server-head">
          <span className="nx-set-server-mark" aria-hidden="true" />
          <h3 className="nx-set-server-name">{server.name}</h3>
          <span className="nx-set-server-move">
            <IconButton icon="up" label={`Move ${server.name} up`} size="sm" disabled={first} onClick={() => onMove(server.id, -1)} />
            <IconButton icon="down" label={`Move ${server.name} down`} size="sm" disabled={last} onClick={() => onMove(server.id, 1)} />
          </span>
        </div>
        {server.me === null ? (
          <>
            <p className="nx-set-server-you" data-unreached="">
              Can't reach it yet. Linger keeps trying.
            </p>
            {said === "refused" || addressReach(server.id) !== null ? (
              <div className="nx-set-server-elsewhere" data-alone="">
                <ReachNote server={server.id} phone={phone === true} />
                <RefusedNote said={said} address={address} />
              </div>
            ) : null}
          </>
        ) : (
          <>
            <p className="nx-set-server-you">
              You're <Name person={server.me} size="inline" /> here
            </p>
            <SignInElsewhereLine server={server.id} username={server.me.username} copy={copyAddress} phone={phone} />
          </>
        )}
        {onQuiet && server.quiet !== undefined ? (
          <SettingRow
            title="Quiet"
            description="No chimes, no bold, no arrival cards. Knocks still reach you."
            control={<Switch label={`Quiet, for ${server.name}`} checked={server.quiet} onChange={(on) => onQuiet(server.id, on)} />}
          />
        ) : null}
        {onOwnWindow && server.ownWindow !== undefined ? (
          <SettingRow
            title="Own window"
            description="A buddy list of its own, for a busy night or a second screen."
            control={<Switch label={`Own window, for ${server.name}`} checked={server.ownWindow} onChange={(on) => onOwnWindow(server.id, on)} />}
          />
        ) : null}
        <div className="nx-set-server-foot">
          {onProfile && server.me !== null ? (
            <Button size="sm" icon="tag" onClick={() => onProfile(server.id)}>
              Edit your profile on {server.name}
            </Button>
          ) : null}
          {server.me === null ? <CopyAddressButton said={said} onClick={copy} size="sm" /> : null}
          <Button size="sm" variant="danger" icon="leave" onClick={() => onSignOut(server.id)}>
            Sign out of {server.name}
          </Button>
        </div>
      </div>
    </Card>
  );
}
