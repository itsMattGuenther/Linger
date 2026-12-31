# Linger — Wire Protocol v1

All REST under `/api/v1`. Gateway at `/api/v1/gateway` (WSS).
Content type `application/json` unless noted. Timestamps are Unix milliseconds (i64).
IDs are lowercase hex UUIDv7 strings.

**Rule: every type crossing this boundary is defined in `crates/linger-core` and exported
to TypeScript via `ts-rs`. The frontend never hand-writes a wire type.**

---

## 1. Errors

Every non-2xx response:

```json
{ "error": { "code": "INVITE_EXPIRED", "message": "That invite has expired.",
             "retry_after_ms": null } }
```

`code` is a stable SCREAMING_SNAKE identifier the client switches on. `message` is
human-readable and safe to display. Never leak internals in `message`.

`retry_after_ms` is set when waiting is the answer, which is every `RATE_LIMITED`:
how long until the same request would be taken. A response that sets it also
carries HTTP's own `Retry-After` header, the same wait in whole seconds rounded up,
for tools other than the app. The app reads `retry_after_ms`.

Standard codes: `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `RATE_LIMITED`,
`VALIDATION_FAILED`, `INVITE_INVALID`, `INVITE_EXPIRED`, `QUOTA_EXCEEDED`,
`FILE_TOO_LARGE`, `UNSUPPORTED_MEDIA`, `CONFLICT`, `INTERNAL`,
`DISPLAY_NAME_TAKEN` (§2, #574), `DEVICE_LINK_INVALID` and `DEVICE_LINK_USED`
(§2, "Adding another device", #1086).

Codes are additive: a newer server may send one an older client has never heard of.
The client reads an unknown code as `INTERNAL` and shows `message` as it is, which is
why every `message` is a whole sentence for a person.

---

## 2. Auth

Access token: JWT, EdDSA, 15 min TTL, sent as `Authorization: Bearer <jwt>`.
Refresh token: opaque, 30 days, **rotating**. Reuse of a consumed refresh token revokes
the entire token family and forces re-login.

Some things end every sign-in an account has at once: a password change (§5), a reset
from the command line, and removal (§5). Each revokes every refresh family the account
has, and refuses every access token minted before it, at once rather than when it
expires: on REST (`UNAUTHENTICATED`) and at the gateway's `identify` and `resume`
(`invalid_session { reason: "unauthenticated" }`). A password change and removal also
close the account's open gateway sessions (§8). A reset from the command line runs
while the server is stopped (`docs/host-guide.md`), which has closed them already. Each
access token carries the account's `token_generation`
(the `gen` claim), and ending every sign-in adds one to it, so a token whose number is
smaller is refused (#496). It is a count rather than a time on purpose: token times are
whole seconds, and a time could not tell a token minted just before a password change
from the fresh one minted just after it. Clients treat the token as opaque and never read
it.

**One sign-in, and what ends it** (#1085). A **sign-in** is one refresh token family:
signing in, joining, setting up, a sign-in link, a password change and being let in by
another device (#1086, below) each start one, and renewing keeps it. Its id is the family's, a UUIDv7, so it also says when it began. Each
access token names the sign-in it came from (the `fam` claim), and works only while that
sign-in has a live refresh token. So ending one refuses its access tokens at once, as ending
them all does. A token with no `fam`, from a server before #1085, is refused like one that
has run out, so each app renews once when its server is updated. One sign-in ends when its
device signs out (`POST /auth/logout`), when somebody signs it out from another device
(`DELETE /me/sign-ins/:id`, §5), or when a refresh token it has used is presented again.
However it ends, all of it goes at once: its refresh tokens, its access tokens, its phone's
notifications (§5), its open gateway sessions (§8), and, for an iPhone, the share window's
own sign-in (below). The person's other sign-ins carry on.

**A token is refused when the server says so, not when its 15 minutes are up.** An app that's
told `UNAUTHENTICATED`, or `unauthenticated` at the gateway, renews, however much time its
token has left, and only a refused renewal means the sign-in is over.

```
POST /auth/register     { invite_code, username, display_name, password, device? }
                     →  { access_token, refresh_token, expires_in, user }

POST /auth/login        { username, password, device? }
                     →  { access_token, refresh_token, expires_in, user }

POST /auth/refresh      { refresh_token, device? }
                     →  { access_token, refresh_token, expires_in }

POST /auth/logout       { refresh_token }              → 204

POST /auth/share-sign-in { refresh_token }
                     →  { refresh_token }               # the share window's own sign-in (#820)

GET  /auth/invite/:code → { valid, server_name, expires_at }  # unauthenticated preview

GET  /auth/sign-in-link/:code
                     →  { valid, server_name, username, made_by, expires_at }  # unauthenticated
POST /auth/sign-in-link { code, new_password, device? }
                     →  { access_token, refresh_token, expires_in, user }
```

The two sign-in link endpoints are §5's "Sign-in links" (#581), and the ones under
`device-link` are "Adding another device", below.

**`device`** (#1085) is the kind of device the app is running on, and the only thing about
it the server is told or keeps:

```ts
type DeviceKind = "windows" | "mac" | "linux" | "iphone" | "android" | "other"
```

It's there so a person can tell their own sign-ins apart (§5, "Where you're signed in").
There's no iPad word: the app has no iPad version, and one running the iPhone's says
`iphone`. A word the server doesn't know is taken as `other` and never refused, so a newer
app on a new kind of device still signs in, and an app reads a word it doesn't know the same
way. Left out, the sign-in has no kind. A refresh sets it, which is how a sign-in from before
#1085 gets one, and a refresh that leaves it out keeps what was there. The sign-in a password
change answers with keeps it too. It's in the body rather than a header because a server from
before would refuse a header it doesn't name (CORS) and ignores a field it doesn't know.

**The share window's own sign-in** (#820). On an iPhone, sharing to Linger
happens in a small program of its own inside the share sheet (SPEC §4.15),
which uploads and posts as you. It can't use the app's refresh token: two
programs renewing one family would spend a token twice, and that revokes the
family and signs you out. So the app asks for a family of its own for it:
`POST /auth/share-sign-in` with the app's current refresh token answers with
the first refresh token of a **new family** for the same person, which the
window renews with `POST /auth/refresh` like any other. The token asked with
proves the sign-in and **isn't spent**: it stays the app's. It's asked with a
refresh token rather than an access token so a leaked 15-minute token can't be
turned into a 30-day sign-in. A token that's unknown, expired or of somebody
removed is `UNAUTHENTICATED`; one already spent is a replay, refused the same
way, and its sign-in ends, as at `POST /auth/refresh`. One person gets
`RATE_SHARE_SIGN_IN` (10 an hour); past it, `RATE_LIMITED` with
`retry_after_ms`, and nothing is stored. The server keeps which sign-in asked, and
the window's is **part of it** (#1085): it's the same kind of device, has no line of its own
in the person's list (§5), and ends whenever the phone's does. What ends every sign-in (a
password change, a reset, removal) ends it, and `POST /auth/logout` with its
token ends it alone. A share window signed in before #1085 isn't tied to its phone
until the app next asks for a new one, which an app from #1085 on does once at the start and
then every 14 days, however often the window renews (an hour
later if it has just renewed, and may be sending). A server from before it answers `NOT_FOUND`, and the app
says the server needs updating to share from the share sheet.

### Adding another device (#1086, SPEC §4.23)

A device that's signed in shows a code, a new one uses it, and the first is asked whether to
let it in. The new device sends no password, and a code alone never lets anybody in: that
takes the yes.

```
POST   /me/device-link          → { code, expires_at }       # a new code, in place of your last; 20/hour
GET    /me/device-link          → DeviceLinkState            # what became of it
DELETE /me/device-link          → 204                        # stop showing it
POST   /auth/device-link/answer { refresh_token, code, allow }         → 204
POST   /auth/device-link/claim  { code, ticket, device }               # no sign-in; 10/minute an address
                                → { number, server_name, username, expires_at }
POST   /auth/device-link/wait   { ticket } → DeviceLinkWait            # no sign-in
```

```ts
type DeviceLinkState =                       // to the device showing the code
  | { state: "waiting" }                     // nothing has used it
  | { state: "asked"; device: DeviceKind; number: number }   // something has: say yes or no
  | { state: "approved" }                    // yes, and the new device hasn't collected its sign-in
  | { state: "in" }                          // it has
  | { state: "gone" }                        // none: run out, stopped, refused, or never made
type DeviceLinkWait =                        // to the new device
  | { state: "waiting" }
  | { state: "refused" }                     // no
  | { state: "gone" }                        // run out, stopped, or its maker's sign-in ended
  | { state: "in"; auth: AuthResponse }      // yes: the same answer as POST /auth/login
```

- **The code** is eight letters and digits from 31 (`DEVICE_LINK_ALPHABET`: no `i`, `l`,
  `o`, `0` or `1`, which people mix up), shown to people in two halves, `k7qf-m2xd`.
  Capitals, spaces and the dash don't count. It works for 15 minutes
  (`DEVICE_LINK_TTL_MINS`) from being made, and everything about it ends then: the
  question, the ticket and the answer.
- **A code belongs to the sign-in that made it** (the `fam` claim, above), which has one at
  a time: making another ends the last. Only that sign-in can watch it, stop it or answer
  for it. Any other, the same person's included, is told `DEVICE_LINK_INVALID`, because the
  person has to be looking at the screen that shows the number.
- **Using it** (`claim`) works once, for the first ticket to ask, whatever happens next. Everybody
  after is told `409 DEVICE_LINK_USED`, and their app says to press Don't allow on the other
  device: somebody who read the code off a shared screen may have been quicker. A code
  that's made up, run out, stopped or refused is `422 DEVICE_LINK_INVALID`. `number` is two
  digits, 10 to 99, shown on both devices for the person to compare; `device` is §2's word,
  and only what the new device says it is.
- **The ticket** is the new device's own: 32 random bytes as 64 hex characters, made before it
  first asks, and anything else is `422 VALIDATION_FAILED`. It's what `wait` is asked with.
  The device makes it so that a lost reply to `claim` can be asked for again: the same
  ticket is told the same thing, the same number included, whatever has been answered since,
  and `wait` says where it has got to. With a ticket from the server, a device that never
  heard its own would be told that somebody else had the code.
- **The answer** proves itself with the refresh token, which isn't spent, for the reason
  `POST /auth/share-sign-in` does, and with the same refusals: a token already spent is a
  replay, and ends that sign-in. The app sends nothing else with that token while it's on
  its way. Before anything has used the code it's `409 CONFLICT`. Saying the same thing
  twice is fine. A no after a yes still counts until the new device has its sign-in, and
  then it's `409 CONFLICT`: the way to end it is `DELETE /me/sign-ins/:id` (§5).
- **The sign-in is made when the new device asks** (`wait`), not at the yes, so a device that
  has gone away leaves nothing behind. In the one transaction that makes it, the server
  looks again that the sign-in that made the code is still going. So a password change, a
  removal, or signing the maker out either comes first, and the new device is told `gone`,
  or comes after, and treats the new sign-in like any other. After that the two have
  nothing to do with each other.
- **An answer lost on the way is given again.** Asked with the same ticket, the server hands
  over the same sign-in, never a second, until the code's time is up or that sign-in ends.
  A new device whose Cancel is pressed after an answer was lost asks once more, and signs
  out of what it's given. If that's lost too, the sign-in stays in the person's list (§5).
- **Both ask every two seconds**, and only while somebody can see the screen that shows the
  answer. Neither `GET /me/device-link` nor `wait` is limited. `claim` is
  (`RATE_DEVICE_LINK_CLAIM`, an address), counted before the code is looked at, and so is
  making one (`RATE_DEVICE_LINK_CREATE`, a person).
- **`expires_at` is by the server's clock**, which can be minutes away from a device's, so the app
  never compares the two. It counts 15 minutes of its own from when it got the code, to know
  whether to go back to it, and asks the server what became of it.
- **All of it is in memory.** Codes and tickets are held as hashes. The one thing held as it
  is, is the answer with a sign-in in it, until its code's time is up. A server that
  restarts forgets every code, which both sides read as `gone`.

A server from before #1086 answers `NOT_FOUND` to all of them. The app says the server needs
an update, and shows its address and your username to sign in with as before. The link a code
is shown as is §2.2's.

A new account (from `POST /auth/register` or `POST /setup`) starts with a
name style whose fill is the hued palette color the fewest active people on
the server wear, ties going around the color wheel in steps of seven (SPEC
§4.5). Slate is never handed out. Everything else in the style is the default.

`POST /auth/register` announces the new account on the gateway: it fans out
`user.update` carrying the new `User`, which is "here is this person, whether or not
you had them" (§8). Without it a client that is already connected has no card to draw
the newcomer with, and would not see them until it reconnected.

### 2.2 Shareable links

These exist so a person has one thing to paste into the client, which parses them
and calls the endpoints above. The origin is the server; everything else is the
client's business.

People tap links, though, so the server answers the first two in a browser with one
small page (#578), outside `/api/v1` and only on the app's host, never the media
host. `GET /invite/:code` (and `/invite?code=`) says which server the invite is for
and how long it has left, in words ("about 6 days": the page can't know the reader's
time zone), then three steps: get the app (Windows, Linux and Android from the
project's latest release, the iPhone from the App Store), paste this link into **Server or link**, make your
account. A used-up, revoked or made-up code says the invite doesn't work, an expired
one that it has run out, and neither names the server (`404`), as
`GET /auth/invite/:code` doesn't. `GET /setup?token=` (and `/setup/:token`) is the
same page with a warning not to share the link; a wrong token, or a server already
set up, says so (`404`). `GET /sign-in/:code` (and `/sign-in?code=`) is the same page
for a sign-in link: whose account it is, who made it, how long it has left, and a
warning not to share it, with "choose a new password" as the last step. A used link
says it has been used, and any other dead one that it doesn't work (`404`), neither
naming anybody. Opening the page doesn't use the link. Only an invite-shaped code (lowercase base32) or a hex token
is ever looked up or written into the page.

`GET /add/:code` (and `/add?code=`) is where a phone's camera lands from the square code of
"Adding another device" (#1086, above): **Open in Linger** first, since the phone may have
it already, then where to get it, and the link to copy and paste. It looks nothing up, so
the page is the same for a good code, a dead one and a made-up one, and whoever opens it
learns nothing about whose it is. It doesn't use the code. Something that couldn't be a
code (`device_link_code`) is a `404`.

The page is inert: its one style sheet and one script (the Copy button) are fixed,
and their hashes are its whole `Content-Security-Policy`
(`default-src 'none'; style-src 'sha256-…'; script-src 'sha256-…'; base-uri 'none';
form-action 'none'; frame-ancestors 'none'`). It loads no fonts or images and
nothing from anywhere else, and is sent with `Cache-Control: no-store`,
`Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` and `X-Robots-Tag: noindex`.
The link it shows starts with `https://` + `LINGER_DOMAIN`, or, on a server without
one, the address the browser used. It isn't a directory and isn't sign-up: the code
is still the only way in.

Under the link, for somebody who already has the app, the page offers **Open in
Linger** (#607): the same link as a `linger://` one, with "Nothing happened? Paste
the link instead." under it, since a computer without Linger does nothing with it.
It carries the server and the code or token, and nothing else:

```
linger://invite?server=linger.example&code=CODE
linger://setup?server=linger.example&token=TOKEN
linger://sign-in?server=linger.example&code=CODE     (#581, on a sign-in link's page)
linger://add?server=linger.example&code=CODE         (#1086, on the page that adds a device)
linger://shared                                      (#785, the iPhone's share extension)
```

`server` is the host (and port) of an `https://` server, or the whole origin of one
reached over plain `http://` (`http%3A%2F%2F127.0.0.1%3A8420`); everything in it but
letters, digits and `-._~` is percent-encoded. The desktop installers, the Linux
menu entries and the phone app's intent filter register the scheme. The app reads
the link strictly (`client/src-tauri/src/deep_link.rs`): exactly one shape, those
two parameters once each, a host the paste box would accept, a code of letters and
digits (for `add`, eight of its alphabet with no dash), a hex token, or it's dropped. It turns it into the `https://` link above and
puts that in the **Server or link** box, with the paste box's own rules after that
(an invite still makes a new account). Nothing is contacted until the person presses
Continue, so a page can't make the app reach any server by itself.

`linger://shared` comes from no page (#785, SPEC §4.15): the iPhone's share
extension opens it to bring Linger forward after leaving a share in the app's
inbox. It carries nothing, and is read just as strictly: exactly that, or
dropped. It only makes the list look in the inbox; it never names a file or a
server.

```
https://linger.example/setup?token=…   first-run link, printed to the console
https://linger.example/invite/CODE     an invite (?code=CODE is also accepted)
https://linger.example/sign-in/CODE    a sign-in link (§5, #581; ?code=CODE too)
https://linger.example/add/CODE        adds one of your devices (above, #1086; ?code=CODE too)
https://linger.example/message/ID      a message's link (#993, below): pasted, it's the server's address
linger.example                         no path: sign in to an existing account
```

An app from before sign-in links reads one as a bare address and goes to signing in,
which is harmless: the link is still unused. One from before #1086 does the same with an
`/add/` link pasted or typed, and drops a `linger://add` one, so **Open in Linger** brings
it forward and fills in nothing. The page says what to do then: paste the link, and if
Linger asks for a password, update it first.

**A message's link** (SPEC §4.7, #993). **Copy link** in a message's menu copies
`https://linger.example/message/ID`, where `ID` is the message's id as the wire writes
it, 32 lowercase hex digits. The app builds it from the address it signed in with, as it
builds an invite link. The id is all it carries: the room comes from asking for the
message (`GET /messages/:id`, §4), so a link into a DM doesn't say which DM. A message id
is a UUIDv7, which holds the moment it was made, so the link says roughly when the
message was written to whoever holds it, and nothing else. **A board's post or reply
(SPEC §4.21, #991) has this same link**, to the message that opens the post or to the
reply, with nothing added: the message it leads to carries `title` or `post_id`, which is
how the app knows to open the board at that post (§4, "Links to posts and replies").

**It's for moving around a server from inside it**, pasted in that server's
conversations. Clicked there, the app asks the server for the message and opens the room
or DM at it (SPEC §4.7). It has no `linger://` form, and nothing outside the app opens a
message: on any other server, in a browser or in an app from before message links, it's
an ordinary link. Pasted in the **Server or link** box, it reads as the server's address,
as it always has.

`GET /message/:id` answers a browser with a plain page, under the same rules as an
invite's (inert, the same headers, only on the app's host), so a click from outside
doesn't end on an error. It **looks nothing up** and is **the same page, byte for byte,
for every link**, whatever the id, whether the message is there, who can read it, or
whether it was deleted. It says only that this is a link to a message on a Linger server,
and that it opens from inside Linger: no button, no `linger://` link, and nothing about
the message, the server or anybody.

`username`: `[a-z0-9_]{2,24}`, unique, immutable after creation.
`display_name`: 1–32 chars after trimming, mutable, stored trimmed. Any script,
emoji, accents, spaces and punctuation. The server refuses (never cleans up) a name
that holds any of the following (#296), each with its own sentence, checked in this
order:

1. a control character, line break or tab (category Cc, U+2028, U+2029);
2. a direction control: U+202A–U+202E, U+2066–U+2069, U+200E, U+200F, U+061C;
3. an invisible character: any format character (category Cf, e.g. U+200B, U+2060,
   U+FEFF, U+00AD), and U+034F, U+17B4, U+17B5. Allowed where they are part of the
   writing: U+200D between two emoji (a family, 🏳️‍🌈), U+200C/U+200D between two
   letters or marks of a script that spells with them (Arabic, Syriac, N'Ko, Mandaic,
   the Indic scripts through Sinhala, Myanmar, Khmer, Mongolian, Adlam), and the tag
   characters U+E0020–U+E007F after 🏴 (the England, Scotland and Wales flags);
4. a letter carrying more than 2 accent marks (U+0300–U+036F, U+1AB0–U+1AFF,
   U+1DC0–U+1DFF, U+20D0–U+20FF, U+FE20–U+FE2F), or more than 4 combining marks of
   any kind (categories Mn, Me), counted from the last character that is not one;
5. nothing visible at all: only whitespace, marks, or blank letters (U+115F, U+1160,
   U+3164, U+FFA0, U+2800, U+1D159).

The limits are `MAX_ACCENT_MARKS_PER_LETTER` and `MAX_MARKS_PER_LETTER` in
`linger-core::limits`. They apply when a name is set or changed: a name saved before
them is left as it is, and a `PATCH /me` whose `display_name` is the saved name
unchanged is not held to them.

A display name that passes those must also not look like anybody else's (#574). The
server refuses it with `409 DISPLAY_NAME_TAKEN` "Someone here already goes by a name
that looks like that. Try something a little different." when it looks the same as
the display name or the username of any other active member. Removed members don't
count, and nor does the person's own name, so saving it again or changing only its
capitals is fine.

"Looks the same" (`linger-server::names`): each name is put in NFKC, every
Default_Ignorable_Code_Point is dropped, every run of whitespace or blank letters
(rule 5) becomes one space, and none is left at the ends. That gives `n`. Its three
shapes are `skeleton(n)`, `skeleton(lower(n))` and `skeleton(lower(skeleton(n)))`,
where `skeleton` is UTS #39's confusables skeleton. Two names look the same when any
shape of one is a shape of the other. The three cover `Ilya` beside `llya` (a
capital I is taken for an l), `Matt` beside `matt`, and a Cyrillic `Маtt` beside
`matt`.

The check runs in the transaction that saves the name, so two people can't both get
look-alikes at once. `POST /auth/register` checks it after the invite, so somebody
without a good invite learns nothing about who is here, and a refusal leaves the
invite's use and the username unspent. `POST /setup` makes the first account, so
there is nobody to look like. Like the rules above, it applies when a name is set or
changed: two names saved before it that look alike both stay.

**Direction controls in other short text** (#488). The direction controls in rule 2
come in two kinds. The embeddings, overrides and isolates (U+202A–U+202E,
U+2066–U+2069) turn the text after them around: a file named `invoice` + U+202E +
`fdp.exe` reads "invoiceexe.pdf", and one left open turns the app's own words beside
it around too. The three marks (U+200E, U+200F, U+061C) only move the punctuation and
numbers beside them, and people writing Hebrew or Arabic use them on purpose: "בחוץ!"
draws its "!" at the start of the line without U+200F after it. A display name
refuses all of them. Everywhere else the app draws short text beside its own words,
the server **takes them out** on the way in, before trimming and counting, and stores
the rest:

- an upload's `filename` (§6) loses all of them, the marks too, and so does the name
  in a file's `Content-Disposition`, for a name stored before this. A file's name is
  what the trick is aimed at, and nobody needs a mark in one;
- every text in a status: `line`, `away_message`, `reading`, `listening`, `working_on`
  and each field's `label` and `value` (§5), and the `away_message` of a
  `presence.update` (§8);
- a room's `name`, `topic` and `motd`, and the server's `name`, at setup too (§3, §2.1);
- a poll's `question` and `choices` (§4).

All but the file name lose only the embeddings, overrides and isolates, and keep the
marks. Taken out rather than refused, because nobody can see them: a refusal would ask
somebody to delete a character they can't find, and they mostly arrive by pasting (a
song title, a file from somebody's disk). A message's `body` keeps everything:
somebody writing a paragraph in Hebrew or Arabic may want any of them, and a client
keeps each message's words to themselves. Text stored before this keeps them, so a
client draws all of the above isolated from the words around it, and a file's name
without them (`docs/design/system.md`, principle 10).

`password`: minimum 8 characters. Do not impose composition rules, do not expire
passwords, and do not ask for a hint. The floor was 12 until 2026-08-21; it came
down because the client remembers the password in the OS keyring, so the length
was friction paid on every fresh install and bought very little. 8 with no
composition rules is the NIST SP 800-63B floor and the honest answer here.

Refresh-token reuse (presenting an already-rotated token) revokes the token's whole
family — every token descended from the same login — and forces re-login on that
device chain. Logout likewise revokes the presented token's family.

The server keeps a rotated token only until its own 30 days are up, then deletes it
(#520). Reuse is caught for those 30 days. A token presented after them is refused
as expired, the same `UNAUTHENTICATED`, and no longer revokes its family.

When renewal fails, a client ends its saved sign-in only if refresh is rejected with
`UNAUTHENTICATED` or `FORBIDDEN`. A temporary server error, rate limit, or transport
failure leaves the saved token in place and reports the failure to the caller. A
later request can try again; clients must not loop on refresh or infer token
revocation from `INTERNAL`. This applies both at startup and during normal use.

Sign-in and sign-up are limited per address (#495): `POST /auth/login` 5 a minute
(`RATE_LOGIN_PER_IP`), `POST /auth/register` 60 an hour by default, all at once if
need be. The host sets the sign-up figure with `LINGER_SIGNUPS_PER_HOUR`, or turns
it off; the sign-in figure is the brake on guessing passwords and isn't a setting.
Past either, the answer is `RATE_LIMITED` with `retry_after_ms`. The address is the
connection's own; from a proxy the server trusts (`LINGER_TRUSTED_PROXIES`, by
default the same machine or a private network), it is the last `X-Forwarded-For`
entry, never an earlier one. An IPv6 address counts by its /64, so every address in
one home connection's block shares one allowance (#546). Checking a password is slow on purpose and the server
does only a few at once (`LINGER_PASSWORD_CHECKS_AT_ONCE`, default 4), so a sign-in,
sign-up, first-run setup or password change that can't get a turn within 5 seconds
is also `RATE_LIMITED`. `POST /auth/register` checks the invite before it touches
the password: a bad invite is refused straight away, and a sign-up refused for any
reason has not used up its invite.

The three share a code, and each has its own `message`, which says what is
happening and, with the wait from `retry_after_ms` in words, when to try again
(#538). The app shows `message` as it comes, so an app from before a new sentence
shows it too:

- sign-ups from the address used up: *"Lots of people have joined from your network
  in the last hour, so this server is pausing new sign-ups from it. Try again in
  about 10 minutes. If your group is joining together, the host can raise this
  limit."*
- sign-in tries from the address used up: *"Too many sign-in tries from your network
  in the last minute. Try again in 12 seconds."*
- no turn to check a password: *"The server is busy letting other people in. Try
  again in a moment."*

### 2.1 First-run setup

On boot with zero users, the server generates a one-time setup token and prints a
setup URL to stdout (ARCHITECTURE §9). The token dies on use or restart. There are
no env-var bootstrap credentials.

```
GET  /setup/:token      → { valid }                            # unauthenticated
POST /setup             { token, server_name, username,
                          display_name, password, device? }
                     →  { access_token, refresh_token, expires_in, user }
```

`POST /setup` creates the host account (`is_host: true`), names the server, and
consumes the token. Once any user exists, both endpoints return `NOT_FOUND`. `device` is
the kind of device the host's app is on (§2).

---

## 3. The server and rooms

```
GET  /server             → { name, accent_key, icon_key, member_count, created_at,
                             storage_used_bytes, storage_limit_bytes, file_expiry_days,
                             file_expiry_when_full?, voice?, screens?, screen_sound?,
                             screen_quality?, push?, push_relay?, message_links?, health? }
PATCH /server            (host or co-host) { name?, accent_key?, icon_key? }   # accent_key from PALETTE

GET  /rooms              → Room[]                       # public rooms only
POST /rooms              (host or co-host) { slug, name, topic? }         → Room
PATCH /rooms/:id         (host or co-host) { name?, topic?, position?, motd?, reactions_off? }   → Room
POST /rooms/:id/archive  (host or co-host)                                → Room

GET  /boards             → Room[]                       # boards (§3.2)
POST /boards             (host or co-host) { slug, name, topic? }         → Room

GET  /dms                → Room[]                       # the DMs you are in
POST /dms                { user_ids }                   → Room
POST /dms/:id/leave                                     → 204   # a group DM you're in (§3.1)
```

```ts
type RoomKind = "room" | "dm" | "board"   // board: SPEC §4.21, §3.2

type Room = {
  id: string; slug: string; name: string; topic: string | null;
  kind: RoomKind; member_ids: string[] | null;
  position: number; archived_at: number | null;
  last_message_id: string | null;   // client compares to read marker; never a motd line
  motd?: { text: string; set_by: string; set_at: number };   // left out when none
  reactions_off?: true;             // the host turned reactions off here (§4); left out when on
  someone_left?: true;              // a DM somebody has left (§3.1, #565); left out otherwise
  deleted_member_ids?: UserId[];    // a DM whose other person deleted their account (§5, #650): not in member_ids, named so the app can say "Deleted account"; left out otherwise
  yourself?: true;                  // your DM with yourself (§3.1, #1129); left out otherwise
}
```

**`GET /rooms` never returns a DM and `GET /dms` never returns a room**, and neither
returns a board, which has a list of its own (§3.2). They are two lists because they are
two things: rooms are the server's, in an order the host sets,
and everybody sees the same ones; a DM is yours, and the set of them is different for
every person on the server. Keeping them apart means a surface that draws rooms cannot
accidentally draw somebody's DM by forgetting a filter — it never had it to begin with.

`kind` says which one you are holding. `member_ids` is the people in a DM, and it is
`null` for a room — a room's members are everybody, and a list of every account on the
server is a different thing wearing the same field. A DM's `slug` and `name` are
generated and are not for drawing: a DM is named by who is in it (SPEC §4.13), so a
client draws `member_ids` and ignores both. The `dm-` slug prefix is reserved and
`POST /rooms` refuses it.

**A room's message of the day** (`motd`, SPEC §4.1, #464) is what's happening now; the
topic is what the room is about. `PATCH /rooms/:id { motd }` sets it, trimmed and
without the direction controls that turn text around (§2), up to
`linger-core::limits::MAX_MOTD_CHARS` (300) characters, longer is `VALIDATION_FAILED`;
`""` clears it, and leaving `motd` out leaves it alone. Setting it also writes a line in
the room, in the same transaction: a `Message` from whoever set it, with the words as
its body, `created_at` equal to `set_at`, and `motd: true` (§4). Both arrive as frames,
`room.update` then `message.create`. Clearing writes no line, and neither do the same
words set again, which change nothing at all, `set_at` included: a client keys "folded
on this device" by `set_at`, so only a new message of the day opens the strip again. A
DM has none (`NOT_FOUND`, as for anything else a host would do to a DM), and an archived
room takes no new one (`VALIDATION_FAILED`).

The line is never a room's `last_message_id`, so it never makes a room look new, and a
client neither notifies nor marks a mention for it. A room with no message of the day,
and every server from before this, leaves `motd` out.

**The storage figures** are read-only and every member sees them; the status bar
draws the first two (SPEC §5.6). `storage_used_bytes` counts stored objects *and*
uploads still in flight, because a slot already handed out is not space anybody else can
have. `storage_limit_bytes` is the pool ceiling. `file_expiry_days` is how long a file
stands before the server sweeps it, or `null` when no age rule takes files.
`file_expiry_when_full` (#583, optional, always sent by a server that has it) is `true`
when old files go only once the server needs the room: past 90% of
`storage_limit_bytes`, the oldest go first until it is under 80%. `file_expiry_days` is
then `null`, which a client from before reads as "kept for good", the nearest thing it
knows. Both `null` and `false` is a server that keeps files for good. Starred files,
files on pinned messages and the server's emoji pictures (§5, "Custom emoji") never
expire whatever these say (SPEC §4.10).

They are not on `PATCH /server`. Both knobs are environment variables set in the
deployment (`LINGER_POOL_BYTES`, `LINGER_FILE_EXPIRY_DAYS`), not rows a host edits from
inside the app — see `docs/decisions.md`.

**`health`** is for the host alone (#582): not a co-host, not a member, and a server
from before it leaves it out. `{ backups, last_backup_at, backup_overdue,
disk_nearly_full, file_space_nearly_full }`: whether the server makes its nightly copy
of the database (`LINGER_BACKUPS`), when the newest copy that checked out was made
(`null` before the first), whether it has run three days without one (always `false`
with backups off), whether less than a tenth of the disk under its data folder is free,
and whether uploads take 90% or more of `storage_limit_bytes` (under `when-full`, only
when nothing is left that could go: every file starred, pinned or not yet sent). The app says each of the
last three in words at the foot of the host's list while it is true, and never as a
figure. Nothing in it is a count of anything.

`health.bucket` is there only when the host set `LINGER_BACKUP_S3_*` (#614), and left out
by a server from before it: `{ name, last_sent_at, overdue }`, the bucket's name, when
the newest copy in it got there by the bucket's own clock (`null` before the server has
looked, a few minutes after it starts, or when none has), and whether the server has run
three days without a copy reaching it. The app says the last in words at the foot of the
host's list too, unless the copy itself is overdue, which says it already.

**`voice`** says whether this server carries voice: it has a voice address, set or worked
out from its domain (§8, "Voice forwarding"). `false` means nobody can join voice here, and the app says so
rather than offering a call. A server from before the field leaves it out, which a client
reads as "maybe" (#306).

**`screens`** says whether this server passes shared screens on (§8, "Screen sharing",
#360): `true` when it carries voice, since only people in a room's voice share or watch,
and its host hasn't turned screens off (`LINGER_SCREENS=off`, docs/host-guide.md). A server from before it leaves it out, and the app offers neither Share nor Watch
there.

**`screen_sound`** says whether it passes a shared screen's sound on too (§8, "The
computer's sound", #736): `true` exactly when `screens` is. A server from before it leaves
it out, and the app offers no "Share the computer's sound" there.

**`screen_quality`** is the biggest option a share may be (§8, "The server holds each
share to a ceiling", #1031): `low`, `high`, `best` or `original`, its host's
`LINGER_SCREEN_QUALITY`, `original` unless set. An app offers Share's options up to it.
A server from before it leaves it out, and the app offers Low and High, sent as they were
then.

**`push`** says whether this server sends phone notifications (§5, "Phone notifications",
#830): `false` when its host set `LINGER_PUSH=off`. **`push_relay`** is the relay it sends
them through, when `push` is `true`: `https://push.linger.im` unless the host set
`LINGER_PUSH_RELAY`. A phone seals its push address with that relay, since only the relay
that sealed one can open it. A server from before leaves both out, and the phone app says
the server needs an update before it can notify.

**`message_links`** says this server answers a message's link (#993): its page
(`GET /message/:id`, §2.2) and `GET /messages/:id` (§4). Always `true` on a server that
has them. A server from before leaves it out, and the app offers no Copy link there and
draws a link shaped like a message's as any other link, with no card. Until the server
has said either way, the app draws no card for one, and a click on one asks
`GET /messages/:id`; a server from before answers that `405` (it has `PATCH` and `DELETE`
on that path, and no `GET`), and the app then opens the link in the browser and keeps
nothing about the message. It doesn't ask by itself: each click asks once, until the
server has said (§9).

### 3.1 DMs

```
GET  /dms                → Room[]
POST /dms   { user_ids } → Room
POST /dms/:id/leave      → 204
```

`POST /dms` is **create-or-find**: the same set of people always gives the same DM, so
asking twice is not how you end up with two conversations with the same three people
(SPEC §4.13). `user_ids` is everybody *else* — the caller is always a member and does
not name themselves, except to ask for the DM with only them in it (below). Naming
yourself beside somebody else, or the same person twice, is `VALIDATION_FAILED`, and so
is an empty list. Up to eight people in total. An id that is not a member of this server
is `NOT_FOUND`. A DM somebody has left is never found this way (below).

**Your DM with yourself** (SPEC §4.13, #1129). `POST /dms { user_ids: [<your own id>] }`,
that id and no other, finds or makes the DM with only the caller in it: one for each person
on each server, by the same rule as any set of people. An empty list stays an error, so a
client that lost its list of people can't open this one by accident. A server that takes it
says `ready.self_dm` (§8); without it, a client doesn't offer it, since an older server
answers `VALIDATION_FAILED`.

It carries `yourself: true`, and that is how a client knows it. `member_ids` is only the
caller there, but it is in a DM whose other person was removed from the server too, and
the two must never be taken for each other. It is a DM in every other way. Its frames go to the caller's own sessions, which is what
carries a message from one device to the other, and nobody else is sent anything about it.
Its author is its only reader, so nobody gets a push notification for it. An app from before
this draws it among its group DMs as "just you", and can read and write in it.

`POST /dms/:id/leave` refuses it (below). When the caller's account is deleted, it is deleted
whole, its messages and files with it, whatever they chose for the rest of what they wrote.

**Membership is fixed at creation.** There is no endpoint to add somebody: a different
set of people is a different DM. Adding one later would mean deciding what they can read
of what was already said, and that decision is a permission system in its first
disguise (AGENTS rule 10). The one change is leaving, which only goes one way.

**Leaving a group DM** (SPEC §4.13, #565). `POST /dms/:id/leave` takes the caller out of
a group DM they are in, and answers `204`. A group is a DM made for three or more
people, or one somebody has already left, so a group that shrinks to two stays a group.

| Refusal | When |
|---|---|
| `404 NOT_FOUND` "No such room on this server." | a DM the caller isn't in (as for any room they can't see), or a room, which nobody leaves |
| `422 VALIDATION_FAILED` "A DM with one person can't be left. It's their row in your list." | a one-to-one DM |
| `422 VALIDATION_FAILED` "Your DM with yourself can't be left." | your DM with yourself |

One transaction does all of it:

- **The caller stops being a member**, so everything that asks whose (`GET /dms`,
  `ready`, messages, search, Media, the export, typing, voice, `room.focus`) stops
  answering them about it, exactly as for a DM they were never in.
- **The DM stops matching its people.** `POST /dms` with the same set makes a new DM,
  so nobody is pulled back into one they left, and the DM carries `someone_left: true`
  from now on, so an app can tell it apart from a DM it would find by its people.
- **The caller's read position and notification rules for it go.**
- **The people still in it get a line**, a `Message` from whoever left with the body
  "left" and `left: true` (§4). Like the line saying somebody joined voice it is never a
  room's `last_message_id`, search passes over it, it can't be edited or reacted to, and
  an app neither notifies nor sounds for it. An app from before the field shows it as
  them saying "left".

Frames, in this order. If the caller was in the DM's voice, each of their seats there
gets `voice.removed` and the people still in it the `voice.state` without them (§8).
Then **every session of the caller gets `dm.remove { room_id }`**, and nothing about
the DM after it. Then the people still in it get `room.update`, with the new
`member_ids`, and the line's `message.create`. An app from before `dm.remove` ignores
it, as any unknown frame (§9): it keeps showing the DM until it next signs in afresh,
and everything it asks about it is `NOT_FOUND`.

**The last person to leave deletes the conversation.** Nobody is left who could read it,
and nobody can be added. Every message in it is deleted as `DELETE /messages/:id`
deletes one (a tombstone, its body emptied), its reactions and link cards go, its files
are swept straight away rather than at the sweeper's next pass (§6), and no line is
written.

Everything else about a DM is a room. `GET /rooms/:id/messages`, `POST` to it,
reactions, uploads, typing and presence all work unchanged and are addressed by the
same `room_id`. **A non-member gets `NOT_FOUND` from every one of them** — not
`FORBIDDEN`, which would confirm the DM exists. There is nothing a non-member can ask
that distinguishes "a DM you are not in" from "no such room".

### 3.2 Boards (SPEC §4.21, #987)

```
GET  /boards             → Room[]
POST /boards             (host or co-host) { slug, name, topic? }   → Room
```

A board is a `Room` with `kind: "board"`, a room whose messages are posts and replies
(§4, "Posts and replies") rather than one stream. Like a room it is the server's:
everybody can read it and write on it, `member_ids` is `null`, and it sits in the order
the host sets. Its `slug` and `name` keep a room's rules, and share their slugs: one
slug is one room or one board. `position` is shared too, so an app draws boards among
the rooms by it. A board's `last_message_id` is the newest post or reply on it.

**Boards have a list of their own**: `GET /boards`, and `ready.boards` (§8). A board is
never in `GET /rooms`, `ready.rooms` or `GET /dms`. An app from before boards can't read
a `Room` whose `kind` it doesn't know, and one in `ready.rooms` would cost it the whole
`ready` (§9). A list it doesn't know is a field it ignores.

What a host does to a room works on a board: `PATCH /rooms/:id { name?, topic?,
position?, reactions_off? }` and `POST /rooms/:id/archive`. An archived board can be read
and takes no new post or reply (`VALIDATION_FAILED`). What a board doesn't have:

| Asked of a board | Answer |
|---|---|
| `PATCH /rooms/:id { motd }` | `422 VALIDATION_FAILED` "A board has no message of the day. Pin a post instead.", unless `motd` is empty once trimmed (its direction controls removed first, as for a room's), which changes nothing, so the rest of the `PATCH` goes through |
| `POST /rooms/:id/polls` | `422 VALIDATION_FAILED` "Polls are for rooms." |
| `voice.join` | ignored, as any client frame that breaks a rule (§8); a board never has a `voice.state` |
| `DELETE /rooms/:id/voice/:user_id` | `404 NOT_FOUND` |
| `POST /rooms/:id/messages` with neither `title` nor `post_id` | `422 VALIDATION_FAILED` (§4, "Posts and replies") |
| `GET /rooms/:id/messages` with neither `post` nor `around` | `422 VALIDATION_FAILED` "Name a post." |

**Being in a board** is `room.focus` with its id, whether its list or one of its posts is
on screen (SPEC §4.21), and `room.enter`, `room.leave` and `room.occupancy` say so as for
a room. Typing on a board names the post (§8). A `room.focus` or `typing.start` naming a
board from a session that didn't say `boards: true` is ignored, as one naming a room it
can't see is.

**Only an app that says it knows boards gets them.** It says so in `identify`
(`boards: true`, §8), in `GET /search` and `GET /media` (`boards=true`, §6), in
`GET /messages/:id` (§4) and `GET /reports` (§5, "Report and block") (`boards=true`), and
when a phone registers (`boards: true`, §5, "Phone notifications"). For anything that
didn't say so, the server leaves every board out: none in `ready`, no frame that names
one, no search hit, Media item, linked message or report from one, and no phone
notification from one. §9 says why, and what an older app shows. A server from before
boards answers `GET /boards` with `404`, leaves `ready.boards` out and ignores those
fields, so an app finds no boards there
and offers none, New board included.

---

## 4. Messages

```
GET  /rooms/:id/messages?before=<id>&after=<id>&limit=<1..100>   → Message[]
GET  /rooms/:id/messages?around=<id>&limit=<1..100>              → Message[]
POST /rooms/:id/messages   { body, reply_to?, attachment_ids?, nonce? }  → Message
GET    /messages/:id                                             → Message   # a message's link (#993)
PATCH  /messages/:id       { body }                              → Message
DELETE /messages/:id                                             → 204
POST   /messages/:id/pin                                         → Message
DELETE /messages/:id/pin                                         → Message
PUT    /messages/:id/reactions/:key                              → 204
DELETE /messages/:id/reactions/:key                              → 204
```

`before`/`after` are message IDs, not timestamps. UUIDv7 sorts chronologically, so
pagination is a range scan. Results are always newest-first.

`around` is the same range scan run from the middle: it returns that message
plus as much either side of it as `limit` allows — the older half carries the
message itself and gets the odd one. **The two halves are capped separately and
neither borrows from the other**, so a window near an edge comes back short
rather than growing the other side. That is what makes each half readable on its
own: fewer than `⌈limit/2⌉` at or before the message means the start of the
room, and fewer than `⌊limit/2⌋` after it means the newest message. It exists for search (SPEC §4.12): a hit
six months back is thousands of messages behind the newest, and reaching it by
paging is dozens of round trips for history nobody asked to read. It cannot be
combined with `before` or `after` (`VALIDATION_FAILED`), and a message that is
not in the room named in the path is `NOT_FOUND`.

A client holding a window from `around` is **not** at the newest message, and
that is the thing to get right: folding a live message frame into it would
leave a gap in the middle of the history with nothing to show that it is there.
Read forwards to the end of the room, or open the room again.

**One message, for its link** (SPEC §4.7, #993). `GET /messages/:id` answers one message
as it is now, edited or deleted, with the room it's in (`room_id`). The app asks it to
draw a message's link as a card and to open one (§2.2). **Only somebody who can read the
message gets it**, by the same check every list of messages makes (§3.1): a message in a
DM the asker isn't in, and an id that names no message, both get `404 NOT_FOUND` "No such
message on this server.", word for word, so the answer never tells somebody outside a DM
that something is there. **Every route that takes a message id from the caller answers
the same way** (#993 review): editing, deleting, pinning and reacting to it, voting in it
and closing it as a poll, a read marker at it, a page `around` it, a reply to it and a
report of it. Each checks the message first, and a message the asker can't see is that
same `404`, whatever the route would have said next. What's the same is the answer, not
how long it takes, which this doesn't promise: what keeps a DM's message from a stranger
is its id, mostly random and not something to guess, not the time an answer takes. A
deleted message is its tombstone (`deleted_at` set, the body
empty, no files), so a link says it was deleted rather than going quiet. On a board it
takes `boards=true`, as search and Media do (§3.2): without it, a message on a board is
that same `404`, which is what an app from before boards asks, and that app draws the
link as one it can't open. Nothing here sends a frame: an app drawing a linked message
keeps it fresh from the `message.update` and `message.delete` frames it already gets.

`body` is 1–8000 chars after trimming (`linger-core::limits::MAX_MESSAGE_CHARS`);
empty or oversize bodies are `VALIDATION_FAILED` — **except** that a message
carrying at least one attachment may have an empty body. Handing somebody a
photo without typing a caption over it is the ordinary way to share a photo.

A body with nothing visible in it counts as empty (#512), by the rule a display
name is held to (§2, rule 5): only whitespace, format characters (category Cf, e.g.
U+200B, U+2060, U+FEFF), control characters, marks, and blank letters (U+115F,
U+1160, U+3164, U+FFA0, U+2800, U+1D159). Sent or edited, it gets the answer a
blank one gets, `VALIDATION_FAILED` "Say something."; it used to be taken and drew
as an empty row. Beside visible text those characters are kept as written. A
caption is not held to this: a message with an attachment has something to show.

`attachment_ids` are finished uploads (§6). Each must belong to the author, be
in the `complete` state, and not already be on another message; at most
`linger-core::limits::MAX_ATTACHMENTS_PER_MESSAGE` per message. Reusing
somebody else's attachment id is `FORBIDDEN`, and reusing one that is already
posted is `CONFLICT`.

A post is all or nothing: the message, the links it holds, its files and the
sender's read marker are saved in one transaction (#524). A post that fails
left nothing behind, so sending it again doesn't post it twice, and its files
are still free to send.

`nonce` is what makes sending again safe when the post did land and only its
answer was lost on the way back (#524). Asking a poll takes one the same way (below). It is a one-time key the client makes
up for each send (the app uses a UUID) and sends again, unchanged, with every
retry of that send: 1–64 letters, digits, `-` or `_`
(`linger-core::limits::MAX_NONCE_CHARS`), or `VALIDATION_FAILED`. When the same
person already posted with the same key in the last week
(`linger-core::limits::NONCE_KEPT_MS`), the answer is that message as it is
now, edited or deleted since or not, with a success status, and nothing else
happens: no second message, no second `message.create`, the read marker isn't
moved, and the files named in the retry aren't looked at (they're on that
message already). A deleted message's key stays spent, so a retry answers
with its tombstone and can't bring it back. The key is checked before whether
the room is archived, since it was posted while it wasn't. The same key from
two people is two messages. The same person's key used in another room is
`CONFLICT`: one send lands in one room.

Keys are remembered for a week, not for the message's life: a retry only comes
from a client still holding the unsent message. Each post that carries a key
clears out the keys older than that. A post without `nonce` is always a new
message, which is what a client from before the field gets; a server from
before it ignores the field, so a new client there is as it always was.

`reply_to` must reference a message in the same room. Pin/unpin is any member;
there is no pin hierarchy.

```ts
type Message = {
  id: string; room_id: string; author_id: string;
  body: string;                                // markdown source, unrendered
  reply_to: string | null;
  attachments: Attachment[];
  reactions: { key: string; count: number; user_ids: string[] }[];
  pinned_at: number | null;
  edited_at: number | null;
  deleted_at: number | null;                   // tombstone; body is "" when set
  created_at: number;
  motd?: true;                                 // the line saying the message of the day was set (§3)
  voice_join?: true;                           // the line saying somebody joined voice (§8, #473)
  poll?: Poll;                                 // the poll this message asks (#474), below
  poll_closed?: PollClosed;                    // on the line a closing poll leaves (#474), below
  left?: true;                                 // the line saying its author left a group DM (§3.1, #565)
  screen_share?: true;                         // the line saying its author shared their screen (§8, #746)
  title?: string;                              // on a board, the message that opens a post: its title (below, #987)
  post_id?: string;                            // on a board, a reply: the message that opens its post (below, #987)
}
```

**Reactions** (SPEC §4.8, #485). A reaction's `key` is one emoji, as the picker gives it
(`"👍"`, `"👍🏽"`, `"👩🏽‍💻"`, `"🇨🇦"`), or `emoji:<id>` for one of the server's own (§5
"Custom emoji"), its id written as 32 hex digits. It goes in the path escaped, as any
path segment is. Each group is one emoji, in the order each was first left, with
`user_ids` in the order people reacted; a client draws the emoji and `count`. Adding
your own twice is one, and taking back one you never left is `204` too.

| Refusal | When |
|---|---|
| `422 VALIDATION_FAILED` "A reaction is one emoji." | the key is words, two emoji, a lone skin tone or joiner (the twelve names reactions had before #485 included) |
| `404 NOT_FOUND` "That emoji isn't on this server." | `emoji:<id>` names no emoji this server has, or writes the id another way |
| `404 NOT_FOUND` "That message is gone." | the message is deleted, or a delete landed just ahead of the reaction (#1004) |
| `422 VALIDATION_FAILED` "Nobody can react to that line." | the line a closing poll leaves, or one saying somebody joined voice, left a group DM or shared their screen |
| `403 FORBIDDEN` "Reactions are off in this room." | the host turned them off (§3); taking one back is still allowed |
| `409 CONFLICT` "This message has six different reactions, the most it can hold. Add yours to one of them." | it has `MAX_REACTIONS_PER_MESSAGE` (6) different emoji already, and this isn't one of them |

Removing one of the server's emoji removes every reaction with it, and no frame is sent
per message: an app stops drawing a reaction whose emoji isn't in the set (`emoji.update`,
§8). A room whose `reactions_off` is set shows no reactions and no way to add one, but
keeps them: turning it back on shows them again. A DM is never off. Reactions never
notify, sound, or make a room look new (`reaction.update`, §8).

Reactions left before the trial (#168) were stored under twelve names; migration 0015
made each the emoji it drew.

Edits are only permitted by the author, and never on a message-of-the-day line
(`VALIDATION_FAILED`): it says what the message was set to, then (§3). An app from
before the field shows the line as an ordinary message from whoever set it. Nor on a
line saying somebody joined voice (`voice_join`, §8): nobody typed it. Its body is
"joined voice" and its author whoever joined, so an app from before the field shows it
as them saying so; it is never a room's `last_message_id`, search passes over it, and a
client neither notifies nor sounds for it. The line saying somebody left a group DM
(`left`, §3.1) is the same in every way, with the body "left"; whoever left can't reach
it to edit it anyway. So is the line saying somebody shared their screen
(`screen_share`, §8 "Screen sharing"), with the body "shared their screen".

**Polls** (SPEC §4.18, #474). A question the host or a co-host asks a room, which everybody
in it answers with a click.

```
POST /rooms/:id/polls      (host or co-host) { question, choices, multi, closes_in_days, nonce? } → Message
PUT  /messages/:id/vote    { choices: number[] }                                       → Message
POST /messages/:id/close   (whoever asked)                                             → Message
```

```ts
type Poll = {
  question: string;
  choices: { text: string; voter_ids: string[] }[];   // in the order written; votes name choices by place
  multi: boolean;                                      // people may pick more than one
  closes_at: number;                                   // when it closes on its own
  closed_at: number | null;
  closed_by: string | null;                            // null when it closed on its own
};
type PollClosed = { poll_id: string; question: string; winners: string[] };   // winners: most votes; [] when nobody voted
```

- **Asking** is the host or a co-host (`FORBIDDEN` for anybody else), in a room, never a DM
  (`NOT_FOUND`), and not an archived one. Question and choices lose the direction
  controls that turn text around (§2). The question is trimmed, 1 to
  `MAX_POLL_QUESTION_CHARS` (300); `MIN_POLL_CHOICES` to `MAX_POLL_CHOICES` (2 to 10)
  choices, each trimmed, 1 to `MAX_POLL_CHOICE_CHARS` (80), none the same as another
  ignoring case; `closes_in_days` is one of `POLL_DAYS` (1, 3, 7, 14, 28). Anything else is
  `VALIDATION_FAILED`. It is a `Message` from whoever asked, sent as `message.create`, and it
  is a room's `last_message_id` like anything said. Its body is the question and the choices
  as a Markdown list, so an app from before polls shows them as words, and search finds them.
  A client neither notifies nor sounds for one, whoever it names. It can't be edited.
  `nonce` is the ask's one-time key, exactly as a message's (above, #524): the same rules,
  the same week, kept in the same place, so asked again with its key, a poll that was
  asked is answered with that poll and nothing is asked twice.
- **Voting** is anybody who can see the room, whoever asked included: the choices' places,
  replacing any vote before, `[]` taking it back; more than one only when `multi`; at most
  `RATE_POLL_VOTE` (20 in 10 s). A poll that is closed, or whose `closes_at` has passed, takes
  no votes (`VALIDATION_FAILED`); a deleted one is `NOT_FOUND`. The poll as it stands goes to
  the room as `message.update`, which never makes a room look new. Votes aren't secret, and
  there is no count field anywhere: a client that needs one counts `voter_ids`.
- **Closing** early is whoever asked, and nobody else, the host included (`FORBIDDEN`).
  Otherwise the server closes it when `closes_at` comes, whether anybody is online or not, at
  most half a minute late; `closed_by` is then null. Either way, one transaction sets
  `closed_at` and writes a line in the room from whoever asked: body "Poll closed: “Which
  faction…?” Horde won." ("Horde and Alliance tied.", "Nobody voted."), `poll_closed` set.
  The room gets the poll as it ended (`message.update`), then the line (`message.create`).
  The line is never a room's `last_message_id`, search passes over it, it can't be edited, and
  a client neither notifies nor sounds for it. A deleted poll never closes and leaves no line. Deletes are
permitted by the author, the host or
a co-host, except that a co-host can't delete the host's messages (`FORBIDDEN`, §5).
Deleted messages become tombstones; they are not removed, so reply chains survive.
The files a deleted message carried are not kept (#502): the delete removes them, a
tombstone's `attachments` is always empty, and their URLs answer `404` from the moment
the delete does. Its reactions and link cards go in the same transaction (#1004), as
they do when a whole post, a DM or an account is deleted, and a reaction that arrives
just behind the delete is `NOT_FOUND` "That message is gone." rather than one left on
the tombstone. So is an edit or a pin just behind it. **Nothing `PATCH /messages/:id`,
its pin or its reaction routes say about a message goes out after its
`message.delete`** (#1003): each of them, and the delete, writes, reads back what it
changed and sends its frames before the next write can start, so one a moment ahead of
a delete is heard before it, never after.

**Posts and replies** (SPEC §4.21, #987). On a board, every message is one of two
things. A message with `title` **opens a post**, and its id is the post's id. A message
with `post_id` is **a reply** in that post. Nothing else is written on a board: none of
the lines the server writes in a room (a message of the day, a voice join, a poll
closing) happens on one.

They are messages, not a type of their own, for the reason a DM is a room (`RoomKind`,
§3.1): a post and a reply carry files, link cards and reactions, are edited, deleted,
pinned and reported, and reach Media, search and the export the way any message does,
so every surface that handles a message handles them, and two fields are the whole
difference. A second type would be a second path through every one of those surfaces.

```
GET   /rooms/:id/posts?before=<cursor>&limit=<1..100>                     → Post[]
GET   /rooms/:id/posts/:post_id                                           → Post
GET   /rooms/:id/messages?post=<post_id>&before|after|around=<id>&limit=… → Message[]
POST  /rooms/:id/messages   { title, body, attachment_ids?, nonce? }      → Message   # starts a post
POST  /rooms/:id/messages   { post_id, body, reply_to?, attachment_ids?, nonce? }   → Message   # a reply
PATCH /messages/:id         { body?, title? }                             → Message
DELETE /rooms/:id/posts/:post_id         (host or co-host)                → 204       # the post and every reply
PUT   /rooms/:id/posts/:post_id/read     { last_read_id }                 → 204       # your place in it (below)
```

- **Starting a post** is a `POST` with `title`, by anybody on the server. The title is
  trimmed and loses the direction controls that turn text around (§2), then is one line
  of 1 to `linger-core::limits::MAX_POST_TITLE_CHARS` (120) characters with something
  visible in it, by the rule a body is held to (above): no line break, tab or other
  control character, and neither of Unicode's line and paragraph separators. Otherwise
  it's `VALIDATION_FAILED`: "Give the post a title.", "A post's title is one line." or
  "A post's title is at most 120 characters." The body keeps every rule a message's does, files and `nonce` included,
  so starting a post again after its answer was lost never starts two. A post doesn't
  start with a quote: `reply_to` with `title` is `VALIDATION_FAILED`.
- **Replying** is a `POST` with `post_id`, the id of a message that opens a post on this
  board, by anybody on the server. An id that opens no post here is `NOT_FOUND`, and a
  post whose opening was deleted takes no reply (`VALIDATION_FAILED` "That post was
  deleted.").
- **A reply can quote** (Matt, 2026-12-03): `reply_to` names an earlier message in the
  same post, its opening or a reply, exactly as `reply_to` names a message in a room, and
  the app draws the quote the same way. One in another post or room is
  `VALIDATION_FAILED` "A reply quotes something in its own post." A quote only draws the
  quote: replies stay one list in the order they were posted, nothing nests under
  anything, and a quote never moves a post or starts one.
- **Exactly one of the two, and only on a board.** Both, or neither, on a board is
  `VALIDATION_FAILED`, and so is either one in a room or a DM.
- **Reading a post** is `GET /rooms/:id/messages` with `post`: its opening and its
  replies, paged as a room's messages are, newest first. The opening is the post's oldest
  message, so reading back to it is reading to the start. `around` may leave `post` out on
  a board: the answer is the window around that message in its own post, which is how a
  link to a reply opens (#993) before the app knows which post it's in. `post` anywhere
  but a board is `VALIDATION_FAILED`, and on a board a `post` that opens no post there is
  `NOT_FOUND`, as is `around` with a `post` the message isn't in.
- **Editing** is the author's alone, as for any message. `title` is taken only on the
  message that opens a post, by the rules above; `body` and `title` may each be left out,
  but not both. Changing the title sets `edited_at`, as any edit does.
- **Deleting** goes as for any message: the author, the host or a co-host, never a
  co-host deleting the host's. Deleting the message that opens a post empties its `title`
  with its body and takes its files; the post's replies stay, and it takes no new one.
- **Deleting a whole post** (Matt, 2026-12-03) is `DELETE /rooms/:id/posts/:post_id`, the
  host's or a co-host's (`FORBIDDEN` for anybody else, the person who started it included,
  who deletes their opening instead). A co-host can't when any message in the post is the
  host's (`FORBIDDEN` "Only the host can delete a post with the host's messages in it.");
  an id that opens no post listed here is `NOT_FOUND`. One transaction deletes the opening
  and every reply, each as `DELETE /messages/:id` deletes a message (a tombstone, its
  body and title emptied, its files swept at once rather than at the sweeper's next pass,
  §6), takes everybody's place in the post (below), and writes no line. The post is then
  in no list, and a link to anything in it reads as deleted. Open apps hear it as one
  `post.delete` (§8), not a `message.delete` for each message or a `post.update`.
- **Pinning** on a board is for the message that opens a post, and pins the post. Any
  member pins and unpins, as anywhere. Pinning a reply is `VALIDATION_FAILED` "Pin the
  post instead."
- **Reactions** work as on any message, and a board's `reactions_off` as a room's.

**A board's posts.** `GET /rooms/:id/posts` lists them. On a room it's
`VALIDATION_FAILED` "Only a board has posts.", and on a DM it's what anything else on a
DM is.

```ts
type Post = {
  id: string;                 // the message that opens it
  room_id: string;            // its board
  title: string;              // "" once its opening is deleted
  author_id: string;          // who started it
  created_at: number;
  pinned_at: number | null;
  deleted_at: number | null;  // its opening was deleted; its replies stay
  newest_id: string;          // its newest message still there: a reply, or `id` while it has none
  newest_author_id: string;
  newest_at: number;
  cursor: string;             // opaque; hand back as `before`
  read_id?: string | null;    // the asker's place in it (below); only in answers to GET, never in post.update
}
```

**The order is one rule** (SPEC §4.21): newest activity first, by `newest_id`, with every
pinned post ahead of the rest, the pinned ones newest activity first too. A page holds up
to `limit` posts in that order, pinned or not, so the pinned posts can take more than one
page, and a page can end among them and the next go on into the rest. **Activity** is a post
started or a reply posted, and `newest_id` is the newest of those still there. An edit, a
reaction or a pin never moves a post, and a deleted reply stops counting, so deleting the
newest moves its post back to where the reply before put it. Nothing else goes into the
order, and there is no parameter to ask for another: no replies counted, no reactions
weighed, nobody's reading watched (SPEC §2, "no algorithmic ordering").

**Paging** is keyset, like `/media` (§6): pass the last post's `cursor` back as `before`,
and never parse, build or compare one. The order moves while somebody pages, so a post can
come again on a later page or be missed; `post.update` (§8) says where each post is now,
and a client keeps one row per post, the newest it has heard of. A post whose opening is
deleted and that has no reply left is in no list. `GET /rooms/:id/posts/:post_id` answers
one post as it is now, for an app opening it from a link, a search hit or a notification
without its row, and is `NOT_FOUND` for an id that opens no post listed here.

**`Post` has no count, and must never get one** (AGENTS rule 3): no replies counted, no
people. `newest_id` is a position, as a room's `last_message_id` is, which an app compares
with `read_id`, the asker's place in the post (below), to make a row bold.

**Block** (§5, "Report and block") stays the client's on a board. A post's place in the
list is the same for everybody, so a reply from somebody you blocked still moves it; your
app draws their post or reply as a single grey line, doesn't make anything bold for it,
and doesn't name them as a row's last reply. A post they started is named by its board,
never its title, wherever a reply in it is named: a search hit carries who started its
post for that (`post_author_id`, §6), and the server words a phone's notification itself
(§5, "Phone notifications").

**Links to posts and replies** (SPEC §4.21, #991). A post's link is the link to the message
that opens it, and a reply's is its own, in the shape every message's link has
(`https://linger.example/message/ID`, §2.2, #993), followed from inside the server as
any is. Any member can follow one, as any member can read a board, and the message it leads to
carries `title` or `post_id`, which is how the app knows to open the board at that post.
`GET /messages/:id` (above) takes `boards=true`, as search and Media do: without it, a
message on a board is answered as one the asker can't see, so an app from after #993 but
before boards draws the link as it draws any it can't open. The card and the opening are
a message's (SPEC §4.7) with the board's words (SPEC §4.21): nothing on the wire changes
for them. A reply's card names its post, whose title only the opening carries, so the app
asks `GET /messages/:id` about the opening too, its `post_id`, as about any linked message.

**Read markers**

```
PUT /rooms/:id/read      { last_read_id }     → 204
GET /read                → { [room_id]: last_read_id }
```

The client sends this at most once per 5 seconds per room, debounced. **No count is ever
returned by the server.** There is no unread-count endpoint and one must not be added.

A marker only moves forward. A `PUT` naming a message earlier than the one held answers
`204` and changes nothing, so a device that comes back with an older position can't pull
back what another of your devices has read. Posting a message moves its author's marker
to it: something you said is something you've seen, on every device (#454). A server from
before these leaves both to the client, which has always moved its own copy forward only.

`ready` doesn't carry markers, so a client asks `GET /read` on every fresh `ready`, not
only the first: a session that started over has missed whatever was read elsewhere
meanwhile, and the room's `last_message_id` in `ready` would make it look new (#453).
Where the two disagree, the later position wins. The phone app sends a marker still
waiting out its 5 seconds the moment it leaves the screen, since Android stops its timers
and its network soon after (SPEC §4.15).

**A marker that moves is told to its owner's open sessions** (#647), so a device that
stays connected, and so never sees a fresh `ready`, still stops showing what you read
elsewhere as new. A `PUT` that moves it sends `read.update` `{ room_id, last_read_id }`
(§8) to every session that person has open, the one that asked included, and to nobody
else. A `PUT` that changes nothing sends nothing, so however often an app asks, the
frames are bounded by the messages there are to read. A post sends no `read.update`:
its `message.create` already reaches the author's sessions, and a client moves its own
place to a message of its own. **Where somebody has read to is theirs alone.** No frame
or endpoint tells anybody else, and this is not read receipts and must not become them.
A server from before it never sends the frame, and a client catches up on its next fresh
`ready` as before.

**On a board, each post keeps each person's place in it** (SPEC §4.21, Matt, 2026-12-03).
`PUT /rooms/:id/posts/:post_id/read { last_read_id }` moves the caller's place in that post
to a message in it, and answers `204`. It only moves forward, as a room's marker does: an
earlier message changes nothing and sends nothing. A message from another post is
`VALIDATION_FAILED`, and a post not listed here `NOT_FOUND`. The app sends it as it reads,
at most once per 5 seconds per post, and at once as the phone app leaves the screen.

`Post.read_id` is the asker's place, in every answer to `GET /rooms/:id/posts` and
`GET /rooms/:id/posts/:post_id`: the newest message in the post they've read. In a post
they've never opened it's the newest message in it from before their account was made,
or `null` when there's none, so somebody new to a server isn't handed every post ever
written as new. It's theirs alone, so `post.update`, which goes to everybody, leaves it
out, and an app keeps the one it holds. A post is new to somebody while its `newest_id` is
past their `read_id`, and "you left off here" in a post goes after `read_id`. A place that
moves is told to its owner's open sessions as `read.update` with the post's `post_id`
(§8), and to nobody else, as a room's is. Starting a post or replying moves the author's
place in that post to it and sends no `read.update`, as posting in a room doesn't. Places
are stored for each person and each post they've opened, and go when the post is deleted
whole. Never a count: a place is a message id.

**The board keeps a place of its own as well, for its row in the list.** It is the room
marker every room has: `PUT /rooms/:id/read` naming a message on the board, carried by
`GET /read` and `read.update` as a room's. The row is bold while the board's
`last_message_id` is past it. The app moves it to the board's newest message while the
board's list of posts is on screen, where the posts still new are bold, and only then:
opening one post from a link, a search hit or a notification leaves it, so the row stays
bold for news on another post. Posting on a board moves the author's place in that post,
never the board's. So the app moves the board's place itself when a post or reply of
yours arrives and nothing else on the board was new for you: left where it was, the
board's `last_message_id` in the next `ready` would be your own reply, and the row would
be bold for something you said (#990). With news on the board still unseen it moves
nothing, and the row stays bold for that. An app from before boards finds the board's
entry in `GET /read` and never looks it up (§9).

---

## 5. Users, styling, statuses

```
GET   /users              → User[]              # all members of this server
GET   /users/:id          → User
GET   /me                 → User
PATCH /me                 { display_name?, style?, status?, entrance_sound?, time_zone? } → User
PATCH /me/password        { current_password, new_password }
                       →  { access_token, refresh_token, expires_in, user }
POST  /me/delete          { password, everything? }  → 204   # never the host

GET    /me/sign-ins       → { sign_ins: SignIn[] }  # where you're signed in (#1085)
DELETE /me/sign-ins/:id   → 204                     # sign one of them out

GET  /me/notify-rules     → NotifyRule[]
PUT  /me/notify-rules     { target_user_id, room_id | null }   → 204
DELETE /me/notify-rules   { target_user_id, room_id | null }   → 204

GET  /users/removed       → User[]                  # host or co-host
POST /users/:id/remove    → 204                     # host or co-host
POST /users/:id/restore   → 204                     # host or co-host
POST /users/:id/delete    { everything? } → 204     # the host only, removed people only
PUT    /users/:id/cohost  → User                    # the host only: make a co-host
DELETE /users/:id/cohost  → User                    # the host only: not a co-host
POST /users/:id/sign-in-link → { code, user_id, expires_at }  # the host only, 10/hour
GET  /me/sign-in-links    → SignInLinkMade[]        # the links made for you, newest first

GET    /me/blocks           → UserId[]                         # who you've blocked
PUT    /me/blocks/:user_id  → 204
DELETE /me/blocks/:user_id  → 204

POST   /reports             { message_id } | { user_id }, note? → 201 Report   # 10/hour
GET    /reports?boards=     → Report[]                          # host or co-host, open ones
DELETE /reports/:id         → 204                               # host or co-host: dealt with
```

### Changing your password

`PATCH /me/password` checks `current_password` (`FORBIDDEN` when it doesn't match) and
ends every sign-in the account has, the one that asked included (§2): every refresh
family, every access token, and every open gateway session, which gets
`invalid_session { reason: "unauthenticated" }` and is closed. The usual reason to
change a password is that somebody else might have it, and anything that outlived the
change would be theirs to keep.

The device that asked carries on. The answer is a fresh sign-in, the same shape as
`POST /auth/login`'s, in a new refresh family with the same `device` (§2): the client
swaps it in for the tokens it held and reconnects the gateway with it. A token refused while the answer is on its way
is expected, and a client waits for the answer rather than spend its old refresh token,
which is revoked and would sign it out.

A server from before #496 answered 204 with no body, revoked only the refresh tokens,
and closed nothing. A client that gets 204 signs in again with the new password.

An app from before #496 (0.4.10 and earlier) ignores the body and signs in again with
the new password, which leaves the fresh family unused until it expires. It doesn't
wait, though. Its own connection is closed like every other, and its reconnect asks
for a token, by the second ask at the latest renewing with the refresh token the change
just revoked. That is refused, and the app signs itself out. Whichever lands last, that or its own sign-in,
decides whether it stays signed in, so the person may have to sign in again with the
new password. The server closes that connection too, on purpose. The only thing that
could pick it out is the access token it identified with, which is usually older than
the one the change was made with, and a thief holding that same token would be spared
along with it.

### Where you're signed in (#1085, SPEC §4.22)

`GET /me/sign-ins` answers the caller's own sign-ins that are still going (§2), and nobody
can ask for anybody else's, the host included:

```ts
type SignIn = {
  id: string;                  // the sign-in, for DELETE
  device: DeviceKind | null;   // null until its app has said
  signed_in_at: number;        // when it began
  last_used_at: number;        // when it last renewed its tokens
  this_one: boolean;           // the one asking
}
```

This one is first, then the rest, the last used first. An app renews when it next asks the
server for something after its 15 minutes are up, so `last_used_at` is at most 15 minutes
before the last thing it asked for. Hearing from the gateway alone doesn't move it. An
iPhone's share window (§2) isn't in it while its phone's sign-in goes on, and its use counts
as the phone's. Once the phone's has run out (30 days with the app unopened, and only sharing
used) the window's is the way in that's left, so it is listed. The server keeps nothing else
about a device: no name, model, address or place, and has none to answer with.

`DELETE /me/sign-ins/:id` ends one, whole and at once (§2), and answers 204. Its app finds
its token refused, can't renew it, and goes to the sign-in screen. Once begun it finishes,
whether or not whoever asked waits for the answer. An id that isn't one of the caller's own,
or that has ended already, is `NOT_FOUND`. The caller may name their own, which
is signing out. Both take the ordinary access token and no password: somebody holding a
signed-in device can already read and write as that person, and all this lets them do is sign
a device out, which its owner undoes by signing in.

A server from before #1085 answers `NOT_FOUND` to `GET`, and the app says the server needs an
update.

### Deleting an account (#650, SPEC §4.19)

Both app stores require that somebody who made an account in the app can delete it
there. An account lives on one server, so the server does the deleting and the app asks
it to; an app signed in to several servers deletes from one at a time.

`POST /me/delete` deletes your own. `password` is checked first (`FORBIDDEN`, "That
password doesn't match.", when it doesn't), so a borrowed, unlocked phone can't. **The
host can't** (`FORBIDDEN`): the server would have nobody in charge, and the host runs the
machine and can wipe the whole server instead. A co-host can, and stops being one.

`POST /users/:id/delete` is the host deleting the account of **somebody they removed**,
who can't sign in to do it (the host only, not a co-host, as for sign-in links; it can't
be undone). Somebody still on the server is `VALIDATION_FAILED`: they delete their own,
or the host removes them first. A deleted account, or no such account, is `NOT_FOUND`.

`everything` is the person's choice, "Also delete everything I wrote", and absent is
off:

- **Off**, what they wrote stays and loses its name: messages and the files on them,
  reactions, poll votes. It still points at their id, which the app draws as "Deleted
  account" (`ready.deleted_users`, `user.remove`'s `deleted`).
- **On**, every message they wrote becomes a tombstone, as `DELETE /messages/:id`
  makes one, and the files on them go with it (the sweep after the delete takes them).
  So do their reactions, their votes in polls still open, and a message of the day they
  set. A closed poll keeps how it came out (SPEC §4.18), so a vote in one stays,
  nameless. The quiet lines saying they joined voice, left a DM or shared their screen
  stay: they carry no words of theirs.

**The `users` row stays, emptied, and keeps the name taken.** Everything else that
points at an account (messages, files, invites, emoji, polls, reports) would stop the
row's delete, and the links that cascade would take the reports about the person with
them. So it is kept as a stand-in: display name, password, style, status and its fields,
and time zone are cleared, `deactivated_at` and `deleted_at` are set, and
the username stays. A mention is stored as the text `@username`, and a newcomer who took
the name would inherit every old mention of the person who left, so it is never free
again. Each deleted person keeps their own stand-in, so two people's messages never run
together.

In the same transaction, what was theirs alone goes: sign-ins (every refresh token row and
the kind of device on it, and every access token through `token_generation`, §2), sign-in links made for them,
read positions, notification rules they set and those set about them, the blocks they
made, their send keys (`message_nonces`). Their invites are revoked. **Two things stay
on purpose.** Blocks *of* them: whoever blocked them chose not to see what they wrote,
and that doesn't change because they left. Reports, both ways, for the host: deleting an
account must not be a way to erase the reports about it. Server emoji they added stay,
as on removal: they're the server's.

DMs: a **group DM** is left as `POST /dms/:id/leave` leaves one (§3.1), with the line
saying so, or deleted when nobody who could read it is left. A **one-to-one DM** stays
the friend's, with what was said in it, as it does when somebody is removed; when nobody
who could read it is left (the friend removed or deleted too), it is deleted the same
way.

Then, after the commit: their gateway sessions are closed with `invalid_session {
reason: "unauthenticated" }`, their uploads in progress and unsent files go, their
export goes, and `user.remove { user_id, deleted: true }` goes to everybody. With
`everything`, everybody also gets `message.delete` for each message, `reaction.update`
for each reaction that came off, `message.update` for each open poll, and `room.update`
for a room whose message of the day went. Those can number thousands, so they go out
paced, about a thousand a second, rather than at once: the gateway's bus holds 1024
frames, and a burst bigger than that would cut every session off (§8, "Resume"). An app
that missed one has it at its next fresh `ready` or the next time it loads the room.

A deleted account can't sign in (`UNAUTHENTICATED`, as a wrong password), is in no list
(`GET /users`, `GET /users/removed`, the roster), and is `NOT_FOUND` to
`GET /users/:id`, remove, restore and delete.

### Sign-in links (#581)

The way back in for a member who forgot their password, without the host stopping the
server to run `reset-password`. `POST /users/:id/sign-in-link` (the host only) answers
a `SignInLink`: a 26-character code of the invite alphabet, the account it is for, and
when it stops working, 24 hours on (`SIGN_IN_LINK_TTL_HOURS`). The app turns it into
`https://<server>/sign-in/<code>` (§2.2) and the host sends it however they send
invites. The code is in that answer and nowhere else: the server keeps only its sha256.

- **Only the host makes one.** Whoever holds a link can sign in as that person, so it
  stays with the person who runs the server. A co-host asking gets the same `FORBIDDEN`
  a member does ("Only the host can do that."). The host can make one for anybody else,
  a co-host included.
- **Never for the host** (`FORBIDDEN`), the host's own asking included: a locked-out
  host uses `reset-password` on the machine, which is the proof of owning it. Nor for
  somebody who isn't a member now (`NOT_FOUND`). Ten an hour
  (`RATE_SIGN_IN_LINK_CREATE`).
- **One works at a time.** Making a link cancels any unused one for the same person.
- **Once.** `POST /auth/sign-in-link { code, new_password }` checks the link before the
  password is hashed, then, in one transaction, marks the link used, sets the password
  and ends every sign-in the account had (§2), and closes its gateway sessions, exactly
  as a password change does. The answer is a fresh sign-in, the same shape as
  `POST /auth/login`'s. It shares `POST /auth/login`'s per-address allowance. A used link
  is `FORBIDDEN` "That sign-in link has been used. If that wasn't you, ask the host for
  a new one."; any other dead one (run out, cancelled, made up, for somebody since
  removed) `FORBIDDEN` "That sign-in link doesn't work any more. Ask the host for a new
  one." A password under the minimum is `VALIDATION_FAILED` and leaves the link unused.
- `GET /auth/sign-in-link/:code` needs no sign-in, like an invite's preview, so the app
  can say whose account it is before asking for a password: `{ valid, server_name,
  username, made_by, expires_at }`, where `made_by` is the maker's display name. A link
  that doesn't work is `{ valid: false }` with everything else `null`.
- **The person is told.** `GET /me/sign-in-links` lists the last five links made for
  you, newest first: `{ made_by, made_at, expires_at, used_at, cancelled_at }`, never
  the code. Settings shows the newest under your password, so a link you didn't ask for
  doesn't go unnoticed.
- **Removal** cancels every unused link made for the person.

A server from before #581 answers `NOT_FOUND` to all four. The app then says the server
needs updating when a host asks for a link, and shows nothing under your password.

### Co-host (SPEC §4.16, #424)

One switch per person, `is_cohost` on `User`. A co-host can call every endpoint marked
"host or co-host", and gets `reports.changed` and `GET /reports` like the host. Three
things stay the host's alone, and nothing else is split off:

- **Making and clearing co-hosts.** `PUT /users/:id/cohost` turns it on and
  `DELETE /users/:id/cohost` turns it off. Neither carries a body; both answer the
  person as they are now and fan out `user.update` to everybody, so their own app learns
  it can show them the host's controls (or stop). Setting it to what it already is
  changes nothing and answers the same. Anybody but the host gets `FORBIDDEN`, co-hosts
  included. The host naming themselves is `VALIDATION_FAILED`, and somebody who isn't a
  member now (never was, or removed) is `NOT_FOUND`.
- **Making sign-in links** (§5, "Sign-in links", #581). A co-host gets the same
  `FORBIDDEN` a member does.
- **Acting on the host.** A co-host can't remove the host, take them out of voice,
  delete their messages or revoke their invites: each is `FORBIDDEN`.

Removing a co-host turns the switch off, and `restore` brings them back as a member.
A server that updates to #424 has no co-hosts until its host names one (migration
`0010_cohost.sql`); a server from before it leaves `is_cohost` out, which reads as false.

### Removing a member

`remove` sets `deactivated_at`; `restore` clears it. Neither carries a body. The host or a
co-host can remove anybody but themselves (that answers `FORBIDDEN`), and a co-host
can't remove the host. There is no ban and no ban list:
usernames are unique and immutable, the account row survives, and registration is
invite-only, so the host is already the only way back in. Nothing durable enough to ban
by (an address, a device id) is stored anywhere in Linger, and nothing is going to be.

Deactivation is enforced in four places, because setting the column alone leaves a
removed member sitting in the room:

- **The bearer extractor** reads it on every authenticated request, so a removed
  member's existing access token stops working immediately. That is one primary-key read
  per request, and it is the deliberate answer to the alternative — letting the token
  lapse on its own, which would leave up to fifteen minutes in which somebody the host
  just removed can still post.
- **Refresh rotation** refuses a deactivated user, so no new access tokens are minted
  for the remaining 30 days of the refresh window.
- **The gateway** closes every live session that user has open, with
  `invalid_session { reason: "unauthenticated" }`, and the socket ends. The token is
  checked once at identify and never again, so an open socket would otherwise keep
  receiving fan-out forever.
- **`GET /users`** and the roster query filter deactivated accounts, so they leave the
  roster on their own.

Removal also ends every sign-in the user has (§2: every refresh family, and every access
token minted before it) and revokes every invite they created, in the same transaction
as the column. Their messages are untouched; removing a person is not deleting what they
wrote. What they had on its way into a message is deleted (#503): their uploads still
going up and the finished uploads they never posted, which nobody else could see, delete
or send, and which held the pool. Files on their messages stay, and so does the picture
of an emoji they added, which is the server's.

`restore` is not an undo. It clears the column and nothing else: the revoked invites stay
revoked and the revoked sign-ins stay revoked, an access token from before the removal
included, so the person signs in again with their password. `GET /users/removed` is
how the host finds somebody to restore — a removed member is absent from every other
surface by design.

Both endpoints announce themselves on the gateway: `remove` fans out `user.remove`, and
`restore` fans out `user.update`, which is "here is this person, whether or not you had
them" (§8).

`PATCH /me` semantics: absent fields are unchanged; `style` and `status` replace the
whole object when present. `entrance_sound` is ignored, whatever it holds: personal
entrance sounds were cut (#974, SPEC §4.1), and an app up to 0.5.5 sends `null` there
whenever it saves a look.

A `status` that clears the away message the saved one had (from a message to `null` or
`""`) also **ends away on every one of the person's gateway sessions** (#653, §8). A
save that keeps the away, or sets one, leaves presence alone: setting away is the
device's own `presence.update`.

`time_zone` is "Show my local time" (#604, SPEC §4.6): a time-zone name turns it on or
moves it, and `""` turns it off. Absent or `null` leaves it as it is, so an app from
before it never turns it off by saving a status. The server checks the name's shape
(1–3 parts split by `/`, each of ASCII letters, digits, `_`, `-` or `+`, starting with a
letter, at most `MAX_TIME_ZONE_CHARS` = 64; `VALIDATION_FAILED` otherwise) and keeps no
zone database: an app that doesn't know a zone shows no time. The app sends this
computer's zone, and moves it when the computer's clock says somewhere else.

```ts
type User = {
  id: string; username: string; display_name: string;
  is_host: boolean;
  is_cohost: boolean;                 // a co-host the host named (#424); never with is_host
  style: Style;
  status: UserStatus | null;
  entrance_sound: string | null;      // always null: entrance sounds were cut (#974)
  last_seen_at: number | null;
  time_zone?: string;                 // "America/Chicago" when they show their local time (#604); absent when off
}

// One of the 16 named palette keys defined in linger-core::PALETTE. See SPEC §5.4.
// ember rust amber brass lime fern mint teal
// cyan  sky  azure indigo violet orchid rose slate
type ColorKey = string;

type Style = {
  font_key: string;                   // must be in linger-core::FONTS
  weight: 400 | 500 | 700;
  italic: boolean;
  fill: { kind: "solid"; color: ColorKey }
      | { kind: "gradient"; from: ColorKey; to: ColorKey };   // angle is fixed at 92°
  effect: "none" | "shimmer" | "glow";
  msg_font_key: string | null;
}

type UserStatus = {
  line: string | null;                // <= 240 chars
  reading: string | null;             // <= 80; the field labelled "Reading" (#270)
  listening: string | null;           // <= 80; the field labelled "Listening to"
  working_on: string | null;          // <= 80; the field labelled "Working on"
  fields: StatusField[] | null;       // <= 3, in order; absent from servers before #270
  image_id: string | null;            // always null; accepted and ignored (#269)
  image_url: string | null;           // always null; server-owned
  away_message: string | null;        // <= 240 chars; supersedes `line` when set
  away_since: number | null;
}

type StatusField = {
  label: string;                      // 1–24 chars: a suggestion, or the person's own
  value: string;                      // 1–80 chars
}
```

`msg_font_key` retains the existing `FONTS` validation for compatibility with
older clients. The current client offers only the four sans-serif faces for
message bodies and renders other saved keys with its default body face. This
is a rendering fallback; it does not migrate stored styles or change the wire
format.

**A status has no image** (SPEC §4.6, #269). `image_id` and `image_url` stay in
`UserStatus` so apps from before the removal keep reading and saving statuses, and
they are **always null** on the way out. On the way in the server accepts an
`image_id` and ignores it: nothing is checked or stored for it, so a save from an
older app that still names a picture succeeds with the rest of the status and no
picture. Send null for both. Taking the two fields out of the wire is a later,
breaking protocol change.

A server that had status pictures loses them when it updates: migration
`0006_no_status_image.sql` clears every one. The files they pointed at are finished
uploads on no message, so the expiry sweeper takes them after the file expiry window
like any upload that was never posted (SPEC §4.10).

**Status fields** (SPEC §4.6, #270). A status has up to three short fields,
each a `label` and a `value`, in the order the card shows them. The app
suggests Listening to, Reading, Working on, Playing and Watching, and takes
any label typed; the server doesn't keep a list. It checks every field: at
most three (`VALIDATION_FAILED` for a fourth), each label 1–24 characters and
each value 1–80, counted after trimming, neither holding a control character
(a tab, a line break), and no label twice, ignoring case. It stores them
trimmed, and without the direction controls that turn text around (§2),
which every text in a status loses. An empty value is refused rather than dropped: an app leaves out a
field nobody filled in. A web address in a value is the app's to draw as a
link; on the wire a value is plain text.

Older apps keep working, both ways:

- **Reading.** Every status still carries `reading`, `listening` and
  `working_on`, each the value of the field whose label is exactly "Reading",
  "Listening to" or "Working on" (case and spelling as written), or null. A
  field with any other label is only in `fields`. A server from #270 on always
  sends `fields`, `[]` when there are none.
- **Saving with `fields`** (an app from #270 on): the list is the whole set,
  and replaces what was there. `reading`, `listening` and `working_on` in the
  same request are checked like values and otherwise ignored; the server fills
  them from the fields. Send them filled from your fields anyway, so a server
  from before #270, which ignores `fields`, keeps the three it knows.
- **Saving without `fields`**, or with `fields: null` (an app from before
  #270): the three keys change only the fields with those labels, and every
  other field stays where it is. For each of "Listening to", "Reading" and
  "Working on": a non-empty value replaces that field's value in its place, or
  adds a field with that label at the end if there is none; an empty or null
  value removes that field. Replacing and removing happen before adding. A
  value that would make a fourth field is refused with `VALIDATION_FAILED`
  ("Your status already has three fields…") and nothing is saved, because the
  older app can't show the field it would push out. The three keys are held to
  a value's rules: 80 characters, no control characters.

A server that updates to #270 turns each status's three old values into
fields with those labels, in the order Listening to, Reading, Working on
(migration `0007_status_fields.sql`), so every status reads back unchanged.

### Report and block (SPEC §4.15, T-1605)

Both stores require them in an app where people post things. Among friends who
trust each other they should be rare, so they are the least that does the job.

**Block** is one person's private list. `PUT` adds somebody and `DELETE` takes
them off; both answer 204 whether or not that changed anything. Blocking yourself
is `VALIDATION_FAILED`, and an id that isn't a member of this server is
`NOT_FOUND`. Nobody else can read the list, and the person blocked is never told:
nothing they can call answers any differently.

The server enforces two things itself: a `knock` from somebody you've blocked is
answered 204, as any knock is, and goes nowhere; and no phone notification crosses a
block, either way (below, "Phone notifications"). Everything else is the client's.
A blocked person's messages still arrive, live and in history, and the client
draws each one as a single grey line you can open (SPEC §4.15). They don't chime,
light a DM, or show in Media or Search. That is deliberate: in a room of friends,
a reply to a message that vanished reads as somebody talking to nobody.

A change reaches every session of the person who made it as
`block.update { user_id, blocked }`, so a block made on a phone holds on the
computer at once. Nobody else's session hears of it.

**Report** goes to the host and any co-hosts, and nobody else; a self-hosted
server has nobody else to send it to. A report names a message (`message_id`: one the reporter can
read, and not their own) or a person (`user_id`: anybody but yourself). The
`note` is optional, up to 1000 characters. The server keeps the message's words as
they were when it was reported (`excerpt`), so the host still sees what was
reported after it has been edited or deleted. A report about a DM shows the host
and the co-hosts that one message, which is what the reporter is asking for.
Anything else in a DM stays out of their sight. Ten reports an hour per reporter
(`RATE_REPORT_PER_HOUR`).

`GET /reports` answers the open reports, newest first, to the host and the
co-hosts; anybody else gets `FORBIDDEN`. A report about a message on a board (#987) is
in it only with `boards=true`, as in search and Media: an app from before boards would
name the board as a place it doesn't have.

A co-host never sees a report about themselves: their `GET /reports` leaves it out, and
their `DELETE /reports/:id` on it is 404, as for one that doesn't exist. The person
reported isn't told, co-host or not. The host sees every report.

```ts
type Report = {
  id: string;
  reporter_id: string;
  user_id: string;          // who it's about
  message: { id: string; room_id: string; excerpt: string; created_at: number } | null;
  note: string | null;
  created_at: number;
}
```

`DELETE /reports/:id` closes one: the host or a co-host dealt with it, by
deleting the message, removing the person, or letting it go. A closed report
isn't listed again, and nothing reopens it.

Whenever the open reports change (one sent, one closed), every session the host
and each co-host has open gets `reports.changed`, with nothing in it, and the
client asks `GET /reports` again. Who that is gets read from the database each
time, so somebody just made a co-host hears the next one. A client also asks
when its own `user.update` says it has just become a co-host. There is **no
count** anywhere (AGENTS rule 3): the list shows one quiet row while any report
is open, never how many.

### Phone notifications (SPEC §4.15, #830)

A phone asks its server to notify it, and the server sends each notification,
encrypted to that phone, through a relay that passes it to Apple's or Google's push
service. Only those can wake a closed app, and only with keys from Linger's own Apple
and Google accounts, which the relay holds (`push.linger.im`, #887) and hosts never
do.

```
POST   /push/devices         { refresh_token, sealed_token, public_key, auth_secret, settings,
                               boards? }          → PushDevice
GET    /push/devices/:id                          → PushDevice
PATCH  /push/devices/:id     { sealed_token?, settings?, boards? }  → PushDevice
DELETE /push/devices/:id                          → 204
```

```ts
type PushSettings = {
  mentions: boolean;   // somebody names you
  dms: boolean;        // somebody writes in a DM or group DM you're in
  knocks: boolean;     // somebody knocks on your row
  follows: boolean;    // somebody you follow posts (notify rules, above)
  rooms: { room_id: string; choice: "wakes" | "every" }[];   // a room not listed is off
}
type PushDevice = { id: string; settings: PushSettings }
```

**A phone is one sign-in.** `refresh_token` is that sign-in's current refresh token
(§2), and names it: the phone is removed when the sign-in ends, whatever ends it
(signing out, being signed out from another device, a new password, removal, deleting the
account, a refresh token used twice, or 30 days unopened). Registering again from the same sign-in replaces what it sent before
and keeps its `id`. One that isn't a live sign-in of the caller's is `VALIDATION_FAILED`.
`GET`, `PATCH` and `DELETE` take only the caller's own phones; anybody else's, and one
that's gone, is `NOT_FOUND`, which tells the phone to register again. `DELETE` is "Nothing"
on that phone: the server forgets it, and answers 204 whether or not it was there. With
the host's `LINGER_PUSH=off` (`GET /server`'s `push` is `false`), `POST` and `PATCH` are
`CONFLICT`, the server keeps no phone's details, and it never contacts a relay. Sixty
changes an hour per person (`RATE_PUSH_DEVICE`).

**What the phone hands over**, the least that reaches it:

- `sealed_token`: its push address from Apple (an APNs device token) or Google (an FCM
  registration token), sealed by the relay in `GET /server`'s `push_relay`. The phone
  asks the relay itself ("The relay", below), so the host never sees the real address,
  and only that relay can open the sealed one. Printable ASCII, no spaces, at most 1,024
  characters (`MAX_PUSH_SEALED_CHARS`). A phone whose address changes `PATCH`es the new
  one sealed.
- `public_key` and `auth_secret`, base64url: an uncompressed P-256 public key (65 bytes)
  and 16 random bytes, RFC 8291's `ua_public` and `auth_secret`. A phone keeps one pair per
  server, so no two servers can tell they reach the same phone, and knows which server a
  notification is from by which key opens it.
- `settings`: each room listed once, at most 500 (`MAX_PUSH_ROOMS`), and every one a room
  on this server, never a DM: `dms` covers those.

**Who is notified about a message.** A phone whose owner can see the conversation (any
room, or a DM they're in), didn't write the message, hasn't blocked its author and isn't
blocked by them, and isn't using Linger anywhere at that moment, for the first of these its
switches let through:

1. `mention`: the message names them (`@username`), where the app draws it as a mention.
   The server reads a body with a copy of the app's parser (`crates/linger-server/src/markdown.rs`),
   so a handle in a code span, an address or a link's target is no mention on either.
2. `dm`: it's in a DM or group DM they're in.
3. `follow`: they have a notify rule for its author, for this room or every room.
4. `room`: they chose this room. `wakes` is the room's first message after an hour with
   none (`PUSH_WAKE_AFTER_MS`), not counting the lines below. `every` is any message, once
   a burst: after one, the room is quiet on that phone until its owner's read marker
   reaches the message they were told about, or 15 minutes pass (`PUSH_EVERY_QUIET_MS`).

Only a new message posted with `POST /rooms/:id/messages` notifies. A poll, a reaction, a
new MOTD, an edit, and the lines the server writes (a voice join, a screen share, a poll
closing, somebody leaving a group DM) never do. There is no `@everyone` to match.

**A knock** (§7) reaches the knocked person's phones that hear `knocks`, if no block
stands between the two and they aren't using Linger anywhere.

**Using Linger** is having a session whose socket is open and says `around`, in a room or
not (§8, "Each session speaks for itself"). Idle and away don't count, and neither does a
socket that dropped and is waiting out its grace period. A phone app is a session while
it's open, so it sends `presence.update { state: "idle" }` as it goes to the background,
and its notifications start at once rather than when its socket is noticed gone.

**What the server sends the relay.** `POST <push_relay>/send`, no redirects followed, ten
seconds at most, after the message is saved and `message.create` has gone out; posting
never waits on it. Eight go to the relay at once, server-wide, and a message's
notifications are all handed over within 30 seconds of it, waiting for a turn included
(`PUSH_SEND_WITHIN_MS`), or dropped. **Right before each one goes**, the server asks again
whether it should (#890): the phone is still registered, at the address and with the key it
was encrypted for, its sign-in is live, the switch that let it through is on, no block
stands between its owner and the author, and its owner isn't using Linger. A phone signed
out while its notification waited gets nothing.

```ts
type RelaySend = {
  token: string;       // the phone's sealed_token, as it registered it
  payload: string;     // the encrypted notification, base64url without padding
  ttl: number;         // seconds Apple or Google may hold it for a phone that's off
  collapse?: string;   // a later one with the same value replaces this one
}
```

`ttl` is a day for a message (`PUSH_KEEP_SECS`) and ten minutes for a knock
(`PUSH_KNOCK_KEEP_SECS`). `collapse` is set for a `room` notification and a `knock`. A
room's is the first 16 bytes of SHA-256 over the phone's `auth_secret` and the room's id,
as hex, so it is the same for one phone and one room and says nothing about which room to
anybody else. A knock's is the same over the `auth_secret`, the bytes `knock` and the
knocker's id, so a person's next knock replaces their last, and never another person's.
A mention, a DM and a follow stack. A server from before knocks had one sends none, and
an iPhone then keeps each knock.

The relay answers 2xx when Apple or Google took it, and 404 or 410 when the phone's address
is gone (the app removed, the phone reset, or a sealed address it can't open). Then the
server forgets that phone, unless it has registered a new address since, and it registers
again the next time it's opened. Anything else
is dropped, and never retried: a notification late enough to need a retry is one nobody
wants. The server logs the status, never the notification or its address.

**The relay** (`push-relay/`, #887) is Linger's, at `https://push.linger.im`: a Cloudflare
Worker holding the keys from Linger's Apple and Google accounts. It keeps nothing between
requests and logs nothing.

```
POST <push_relay>/seal   { service, address }             → { token }      # from a phone
POST <push_relay>/send   { token, payload, ttl, collapse? } → 204          # from a server
```

```ts
type SealRequest = {
  service: "apns" | "apns_sandbox" | "fcm";   // a TestFlight or App Store iPhone build,
                                              // one run from Xcode, or Android
  address: string;     // APNs: the device token in hex, 64 to 200 characters
                       // FCM: the registration token, letters, digits and :_-, 20 to 512
}
type SealResponse = { token: string }   // "v1." and base64url; at most 1,024 characters
```

**Sealing** encrypts the service and address with AES-256-GCM under a key only the relay
holds, with a fresh nonce each time, so one address sealed twice is two tokens nobody can
tell apart. A token that's been changed, or sealed with another key, doesn't open. The
phone app's own page may call it (it answers `tauri://localhost` and `tauri.localhost`'s
CORS preflight); nothing else gets an answer a page can read. Thirty a minute per network
address, which the rate limit counts as a hash. A shape it doesn't take is 400; a body over
8 KB, 413; past the limit, 429.

**Sending** checks the `RelaySend` (`payload` base64url, at most 3,072 characters;
`ttl` a whole number of seconds up to four weeks; `collapse` letters, digits, `_` and
`-`, at most 64) and answers 400 for anything else and 413 for a body over 8 KB. A token
it can't open is 410, and so is one spelled any other way than the relay wrote it (padded,
spaced, `+` for `-`). Then sixty a minute per phone, counted as a hash of its address, so
every token for it, from every server, shares one allowance; past it, 429. A relay whose
own key is broken answers 500, never 410, so no server forgets a phone for the relay's
fault. To
Apple it goes as an alert, `mutable-content: 1` so the iPhone's notification extension
decrypts it before it shows, with `"Linger"` / `"Open Linger to see it."` as what shows if
the extension can't, `payload` as `p`, the `ttl` as `apns-expiration`, `collapse` as
`apns-collapse-id`, and never a badge. To Google it goes as a data message, `data.p`,
high priority, with the `ttl` and `collapse` as `collapse_key`; the app shows it itself.
Apple's `410`, `BadDeviceToken` or `DeviceTokenNotForTopic`, and Google's `UNREGISTERED`,
`SENDER_ID_MISMATCH` or a bad `message.token`, are 410, the phone gone. Anything else
from them is 502.

**The encryption** is RFC 8291 with RFC 8188's `aes128gcm` coding, in one record: a fresh
P-256 key pair and salt for every notification, a record size of 4096, the server's
public key as the key id, and the words padded with zeros to a multiple of 256 bytes, so
the length says little about the message. The relay, Apple and Google can't read it; the
host's server wrote it, so it is never called end-to-end. Inside is JSON:

```ts
type PushPayload = {
  v: 1;                // a phone ignores a version it doesn't know
  kind: "mention" | "dm" | "knock" | "follow" | "room";
  title: string;       // "Sam in #general"; a DM's "Sam"; "Sam knocked"
  body: string;        // the start of the message, formatting off, 140 characters then "…"
  user_id: string;     // who wrote, or knocked
  room_id?: string;    // where to open; left out for a knock
  message_id?: string;
  post_id?: string;    // on a board: the post to open it in (#987); left out elsewhere
}
```

`body` is what a desktop banner says (`client/src/lib/notify-rules.ts`). Files sent with no
words are "Sent a photo", "Sent videos", "Sent files" and the like, never how many. A
knock's is "Just saying hi.".

**Boards** (SPEC §4.21, #987). A board counts as a room in every rule above: a mention,
a follow (for that board, or every room) and a board chosen in `rooms` notify about its
posts and replies as about a room's messages, and only a new post or reply does. A reply
to somebody's post is not a reason of its own: it notifies them only as anything else
would, and a mention is read from the message's words, never from a post's title.
`title` names the post, "Sam in “WoW dungeon guides”", or "Sam in a deleted post" when
its opening was deleted before the notification went out. A post started by somebody the
phone's owner blocked is named by its board instead, "Sam in WoW guides" (#1002): its
title is their words, so this one `title` differs by phone. `room_id` is the board, and
`post_id` is the post, so a tap opens the post at that message. A board chosen as
`every` goes quiet after one as a room does, until its owner's place in the post they were
told about reaches that message (§4, "Read markers"), or 15 minutes pass.

**A phone gets nothing from a board unless its app said `boards: true`.** A `POST` sets it
from what it says, left out being no, and a `PATCH` changes it only when it names it. An app from before
boards never says it, and couldn't open a board if it were told about one (§9). For the
same reason, **using Linger** (above) counts for a board only sessions that said
`boards: true`: somebody with an older app open is told nothing about a board there, so
their phone still hears about it.

**Older apps and servers.** A server from before has no `push` in `GET /server`, and a
phone app says it needs an update before it can notify. An app from before never
registers, so its sign-ins get nothing. Desktop is unchanged by any of it.

### Custom emoji (SPEC §4.8, #359)

A server's own emoji: pictures the host or a co-host adds for everybody on the server,
written `:name:` in a message and drawn as the picture.

```
GET    /emoji                                        → CustomEmoji[]   # any member, by name
POST   /emoji        { name, attachment_id }         → CustomEmoji     # host or co-host
PATCH  /emoji/:id    { name }                        → CustomEmoji     # host or co-host
DELETE /emoji/:id                                    → 204             # host or co-host
```

```ts
type CustomEmoji = {
  id: string; name: string;
  url: string;          // the picture, on the media origin like an attachment's (§6)
  animated: boolean;    // a GIF: it stays animated
  created_by: string; created_at: number;
}
```

**Adding one** makes a finished upload into an emoji: the app uploads the picture
through `POST /uploads` like any file (§6), so its type is what its bytes say and nothing
hidden in it survives the re-encoding, then names it here. The checks, in order:

| Refusal | When |
|---|---|
| `422 VALIDATION_FAILED` "An emoji's name is 2 to 32 lowercase letters, digits or underscores." | the name isn't `[a-z0-9_]{2,32}` (`linger-core::limits::emoji_name_ok`) |
| `422 VALIDATION_FAILED` "A server has room for 200 emoji. Remove one to add another." | it has `MAX_CUSTOM_EMOJI` (200) already |
| `404 NOT_FOUND` "No such upload." | the upload isn't finished, or isn't the caller's |
| `409 CONFLICT` "That picture is on a message. Upload it again to make it an emoji." | the upload went out on a message |
| `409 CONFLICT` "That picture is already an emoji." | it is one already |
| `415 UNSUPPORTED_MEDIA` "An emoji is a PNG, GIF, WebP or JPEG picture." | anything else |
| `422 VALIDATION_FAILED` "An emoji's picture can be at most 256 KB and 512 pixels wide or tall." | `MAX_EMOJI_BYTES`, `MAX_EMOJI_EDGE` |
| `409 CONFLICT` "There's already an emoji called :name:." | the name is taken |

A plain member gets `403 FORBIDDEN` from the three that change the set. A rename is held
to the same name rule and the same clash (its own name again is none); an unknown id is
`404 NOT_FOUND` "No such emoji." Removing an emoji removes its picture.

**Everybody hears every change** as the whole set, in `emoji.update` (§8), and `ready`
carries it too. There are no per-room or per-person emoji, and nobody's emoji are for
sale (AGENTS rule 13).

**A message keeps the text.** `:name:` is stored as typed, so search and export see
`:name:`, a renamed emoji leaves older messages saying the old name, and a removed one
reads as its name. An app draws `:name:` as the picture only when it is one of the
message's own server's emoji, never inside code, and reads it as `:name:` to a screen
reader. A reaction with one is kept by its id instead (§4), so a rename keeps it and a
removal takes it.

**The picture is the emoji's.** It never expires (§3), `DELETE /uploads/:id` on it is
`409 CONFLICT` "That picture is one of the server's emoji. Remove the emoji instead.",
and putting it on a message is `409 CONFLICT` "That picture is one of the server's
emoji." It doesn't show in the media collection and isn't in anybody's export.

### Palette validation (server-side, mandatory)

There is no runtime color clamping, because there are no arbitrary colors. The server
validates that every `ColorKey` and `font_key` is a member of `linger-core::PALETTE` and
`linger-core::FONTS` respectively, and rejects anything else with `VALIDATION_FAILED`.

Contrast safety is structural. The palette is defined once, at one lightness for the dark
themes and one for Daylight, the light theme (SPEC §5.3, §5.4):

```
oklch(0.76 0.13 <hue>)     // slate: chroma 0.02
oklch(0.50 0.13 <hue>)     // Daylight; seven hues' chroma capped, slate 0.025
```

A key on the wire is the same either way: which shade it's drawn in is the reader's
theme, never anything sent.

Every entry holds ≥4.5:1 against the background, and its evening version, by construction.
A property test asserts this across all 16 keys and must run in CI — it is the guard
against someone "improving" a palette value later.

---

## 6. Uploads, media, search

```
POST /uploads              { filename, size_bytes, mime }
                        →  { upload_id, attachment_id, method, url,
                             headers, part_size_bytes, parts? }

POST /uploads/:id/complete { parts?: [{ number, etag }] }   → Attachment
DELETE /uploads/:id                                         → 204
```

Client PUTs bytes **directly to the returned URL**, never through the app server.
Files over 8 MB use multipart with per-part URLs, which is what makes uploads resumable.

Server rejects at slot creation: `size_bytes > 500 MB` (`FILE_TOO_LARGE`), more than
1 GB of the caller's own uploads still going up (`QUOTA_EXCEEDED`, #503), server pool
over quota (`QUOTA_EXCEEDED`), or a mime not on the allowlist in `linger-core::media`
(`UNSUPPORTED_MEDIA`). The two `QUOTA_EXCEEDED` refusals differ only in `message`: the
first says it is the caller's uploads, not the server's storage, and clears as they
finish or are thrown away. A slot reserves its declared size from the moment it is
handed out, so a client that gives up on an upload should `DELETE` it. Server
re-validates real size and sniffs actual MIME at complete — never trust the declared
values. A file whose bytes disagree with its declared type is
`UNSUPPORTED_MEDIA`; a file that is not the size it said it would be is
`VALIDATION_FAILED`. An image that can't be decoded, or that would take more memory to
re-encode than the server allows (ARCHITECTURE §8), is `UNSUPPORTED_MEDIA` with "That
image can't be read." A video or sound file the server can't copy without its tags
(#651) is `UNSUPPORTED_MEDIA` with "That video can't be read." or "That sound file can't
be read.", and every video and sound file on a server without ffmpeg is
`UNSUPPORTED_MEDIA` with "This server can't take videos or sound files until its host
installs ffmpeg."

`upload_id` and `attachment_id` are the same identifier. An upload is an attachment that
has not arrived yet, and there is nothing to remember about one that the attachment does
not already hold.

**Parts.** `part_size_bytes` is 8 MB. At or under that the upload is a single PUT to
`url` and `parts` is absent; above it, `parts` lists one signed URL per part, numbered
from 1, and `url` is the first of them. The layout is a pure function of `size_bytes`, so
a client that resumes recomputes exactly the plan it was given. Each successful PUT
answers with an `ETag` (which CORS exposes), and those etags may be handed back at
complete; the server checks them against what actually landed.

Each part is exactly its planned length: `part_size_bytes` for every part but the last,
and what is left over for the last (the whole file, for a one-part upload). Send each
part as one body of that length; a browser sets `Content-Length` from it. A longer part
is refused when it is PUT, on both backends. On S3 a shorter one is too, because the
length is signed into the URL and the bucket answers any other with `403`. A part
longer than planned that reaches the store anyway makes complete fail with
`VALIDATION_FAILED`, and that refusal is final.

**Resuming.** Re-PUTting a part replaces it. Completing with parts missing is
`VALIDATION_FAILED` and **leaves the slot alive**: send the missing parts and complete
again. So does `RATE_LIMITED` ("The server is busy with other pictures…", with
`retry_after_ms`), which an image gets when the server has been working on two others
for longer than it can wait (ARCHITECTURE §8): complete again after `retry_after_ms`. Any
other refusal at complete is final — the parts are discarded and the slot cannot be
retried, because resending the same bytes under the same declaration cannot make them
acceptable.

**A slot that hears nothing for an hour is released** (#503): when no part has arrived
for an hour, or none has since the slot was handed out an hour ago, its space is given
back and its parts are discarded. After that `complete` is `NOT_FOUND`, and so is a part
PUT to the server's own listener; the client starts again with a new slot. A bucket may
still take a part from a link it signed, but nothing will ever use it, and the server
deletes it once the slot's links have expired.

`DELETE /uploads/:id` throws an upload away, finished or not, along with its bytes; one
that never finished is released, as above, and `complete` on it is `NOT_FOUND`. It is
`CONFLICT` once the attachment is on a message; delete the message instead. It is
`CONFLICT` for a picture that is one of the server's emoji too (§5, "Custom emoji"):
remove the emoji, which takes its picture with it. A finished upload that is never posted
is deleted after a week, or after the file expiry window if that is shorter, and even
with expiry off (#503); an emoji's picture never is.

**Serving.** `Attachment.url` (and `poster_url` and `display_url`) point at the object store, on the media
origin — a host of its own, `cdn.<LINGER_DOMAIN>` by default, which serves `/objects/...`
and nothing else. On a server with `LINGER_DOMAIN` set these URLs are absolute; on one
without, there is only one origin and they are root-relative, resolved against the server
the client is talking to. The URL is the secret: an object key contains a UUIDv7, and the
request is not authenticated, which is what lets an `<img>` tag work. Only image, video
and audio types on the `linger-core::media` inline list are served with their own content
type; everything else is served as `application/octet-stream` with
`Content-Disposition: attachment`, and every response carries
`X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`
(ARCHITECTURE §7). A file on a deleted message is `404`, like one that never existed. A
file the server sends itself goes out with `Cache-Control: private, max-age=31536000,
immutable`: the client's own cache may keep it, a shared cache may not, because a file can
still be deleted (ARCHITECTURE §8).

**Ranges.** A file stored on the server's own disk can be fetched a piece at a time,
which is how a video player seeks and how a browser resumes a download. One byte range
per request is served: `Range: bytes=a-b`, `bytes=a-` or `bytes=-n` (the last `n` bytes)
answers `206 Partial Content` with `Content-Range: bytes a-b/<length>` and the piece's own
`Content-Length`, and carries every header the whole file does. A range that starts at or
past the end is `416` with `Content-Range: bytes */<length>`, no body, and
`Cache-Control: no-store`. Anything else —
several ranges, a malformed header, or a `Range` under an `If-Range` (the server hands out
no validator for one to match) — gets the whole file with `200`. Every file response says
`Accept-Ranges: bytes`. On S3 the route is a redirect and the bucket answers ranges
itself. Export archives (§7) are served the same way.

A client should treat these URLs as opaque and use them as given. Nothing else on the
media origin answers, and the API does not answer there.

```ts
type Attachment = {
  id: string; filename: string; mime: string; size_bytes: number;
  url: string;                       // separate CDN origin, see ARCHITECTURE §7
  width: number | null; height: number | null; duration_ms: number | null;
  blurhash: string | null; poster_url: string | null;
  display_url?: string;              // an image's smaller copy, for lists; see below
  starred_at: number | null;
  uploader_id: string; created_at: number;
}
```

`mime`, `filename` and `size_bytes` on a finished attachment describe what the server
**stored**, not what the client declared. Images are re-encoded on upload, which strips
EXIF and can change the format (a WebP comes back as a PNG, with its extension corrected).
A photo is turned the way its EXIF Orientation says before that, so `width` and `height`
are as it is seen, and a client draws the stored picture as it is (#569). A video's
`width` and `height` are as it plays, the same size as its poster: a phone stores a
portrait video on its side with a quarter turn to play it at, and the server swaps them
for it (#658). A video stored before that keeps the size it was stored with. Video and
sound files are copied without their tags (#651), in the same container, so their
`size_bytes` is usually a little smaller than what was sent.
The stored `filename` has no folders in it, and no control characters, double quotes,
backslashes or direction controls (§2).

**Display copies (#382).** An image's `display_url` is the picture to draw where it is
shown small: in a conversation and on a media tile. An engine that decodes the full
picture holds all of it in memory, about 50 MB for a phone photo, however small it is
drawn. When the stored image is over 960 px on its longest side, `display_url` is a copy
the server made, 960 px on its longest side, JPEG for a JPEG and PNG for anything else.
Otherwise it is `url` itself, and so is an animated GIF's, which a still copy would stop.
`url` is still the whole picture, for the image viewer and for downloads. Video, audio
and other files have no `display_url`. An older server leaves it out, and so does this one
for an image uploaded before it had copies, until its background pass has made that
image's: either way, draw `url`. A copy is not counted in the pool, is not in an export
(§7), where the original is, and goes when its file goes.

**Media**

```
GET /media?kind=image|video|audio|file|link|pin
          &author=<user_id>&since=<ms>&until=<ms>&leaving=true&boards=true
          &before=<cursor>&limit=<1..100>               → MediaItem[]
PUT    /media/:attachment_id/star                        → 204
DELETE /media/:attachment_id/star                        → 204
```

Everything shared on the server, in one list: uploads, links people typed, and
pinned messages. `since`/`until` are Unix ms and inclusive; a range that ends
before it starts is `VALIDATION_FAILED` rather than an empty answer.

**Order.** Starred first, then newest first. Only an upload can be starred, so
everything starred comes ahead of every link and pin.

**`boards=true`** says the app knows boards (§3.2, #987), and only then are files and links
posted on a board, and pinned posts, in the list. Without it they are left out, which is
what an app from before boards asks: it would show each as from "an archived room" (§9).
A server from before boards ignores the parameter, and has none to leave out.

**`leaving=true`** is "Leaving soon" (#583): only the uploads that would go next, in the
same order and with the same paging. Never a starred file or one on a pinned message,
and never a link or a pin. Under `when-full` (§3), nothing until the file space is past
80% of `storage_limit_bytes`, then the oldest files that add up to a tenth of it; under
an age rule, the files within 30 days of their date; with expiry off, nothing. A server
from before #583 ignores the parameter and answers with everything, so a client asks
only a server that sends `file_expiry_when_full`.

**Paging** is keyset, not offset: pass the last item's `cursor` back as
`before`. A cursor is opaque — do not parse it, build one, or compare two. All
the links in one message share a page, so a page may hold slightly more than
`limit` items; a page that comes back empty is the end.

```ts
type MediaKind = "image" | "video" | "audio" | "file" | "link" | "pin"

type LinkPreview = {
  url: string; domain: string;
  title: string | null;
  icon: string | null;              // small data: URI, never a remote address
}

type MediaItem = {
  kind: MediaKind;
  cursor: string;                   // opaque; hand back as `before`
  author_id: string; created_at: number;
  message_id: string | null; room_id: string | null;
  attachment: Attachment | null;    // set iff kind is image|video|audio|file
  link: LinkPreview | null;         // set iff kind is link
  excerpt: string | null;           // the message's text, shortened
  starred_at: number | null;
  post_id?: string;                 // on a board: the post it's in, so it opens there (#987)
}
```

`PUT`/`DELETE /media/:attachment_id/star` take an **attachment** id: a star is
what keeps a file from being swept at 365 days, and a link or a pin has no
object to keep. Anyone may star anything — the collection belongs to the server,
not to a reader, so there is no per-person star. An id that is not a finished
upload sitting on a message is `NOT_FOUND`.

**Link cards**

```
POST /links/preview   { urls: string[] }   → LinkPreview[]
```

One card per URL asked about, in the order asked, at most 16 per call. The
client asks about the links it is drawing; the server answers from its cache and
fetches whatever is missing or stale (a week for a success, an hour for a
failure).

A card's title is the page's `og:title`, or its `<title>`, from the first
256 KB of the page. A **YouTube video** is the exception (#300): its page is
far bigger than that, with the title a long way in, so the server asks
YouTube's oEmbed address instead (`https://www.youtube.com/oembed?url=…`) and
reads only the `title` from the answer, never a thumbnail or a player. A video
is a `watch?v=` link on `youtube.com` (with or without `www.`, `m.` or
`music.`), a `youtu.be` link, or a `/shorts/`, `/live/` or `/embed/` one, with
an eleven-character id. The request goes through the same guard as every
other fetch. A YouTube video's card that has no title is asked about again
after an hour rather than a week, so cards remembered before this, and videos
oEmbed couldn't name at the time, get their titles.

**The client never fetches a preview itself, and neither does the reader's
browser.** If it did, every site anyone linked would collect the IP of everyone
who scrolled past the message — a remote favicon `<img>` alone would do it. So
the host's IP does the looking, once per URL for everybody, and `icon` comes
back inline as a `data:` URI. Treat a card as text to draw, and never turn its
`url` into a request the reader makes without them clicking it.

A URL the server will not fetch — a private or loopback address, a port, a
scheme other than `http(s)` — still answers with a card made of its domain.
Refusing would only make a client ask again forever, and a link to `192.168.1.1`
in a message is far more likely to be somebody's router than an attack. The
fetch itself resolves the name, refuses the whole name if **any** address it
answers with is private, pins the connection to the address it checked, follows
at most three redirects with the same check on every hop, and caps both time and
bytes (ARCHITECTURE §7).

**A message's link to this server is never fetched** (#993). A URL on the server's own
name (`LINGER_DOMAIN`, any letter case, a trailing dot or not) whose path starts
`/message/` (§2.2) answers with the card made of its domain, and nothing is fetched or
kept for it, nor answered from a card kept before: asking itself would only get the page
that shows nothing, and a card is no way to say what a message holds. The app doesn't
ask about its own server's message links here at all, and draws them from
`GET /messages/:id` (§4); an app from before them asks, and gets that domain-only card.
A message's link to another Linger server is that server's page to this one, and is
looked at like any page: it says nothing about the message either.

**Search**

```
GET /search?q=<words>&room_id=<room_id>&author_id=<user_id>&boards=true
           &before=<cursor>&limit=<1..50>              → SearchHit[]
```

Messages containing every word in `q` (SPEC §4.12). Newest first, always — there
is no relevance ordering and no parameter to ask for one.

`q` is **words, not a query language.** The server takes the searchable runs out
of it and looks for all of them; a run inside double quotes is one phrase, those
words in that order. Nothing else is syntax: `AND`, `OR`, `NEAR`, `*`, `(` and
`^` are characters to tokenize like any other, so no input is a parse error and
none of it can be made to mean something the person typing did not intend. A
control character (NUL, escape, a C1 code) splits words the way a space does.
Matching is on whole words with simple English endings folded together, so
`photo` finds `photos`.

A `q` that holds no searchable characters — empty, blank, or only punctuation
or control characters — is `VALIDATION_FAILED`, not every message on the server. Terms past the twelfth
are ignored rather than refused, and a `q` over 200 characters is
`VALIDATION_FAILED`. `room_id` or `author_id` naming something that is not here
is `NOT_FOUND`, because "no results" and "no such room" send a reader looking in
different places. The rate limit is `RATE_SEARCH`: 30 per person per minute.

**Paging** is keyset, like `/media`: pass the last hit's `cursor` back as
`before`. A cursor is opaque — do not parse one, build one, or compare two. A
page that comes back empty is the end.

```ts
type SearchSnippetPart = { text: string; matched: boolean }

type SearchHit = {
  message_id: string; room_id: string; author_id: string;
  created_at: number;
  cursor: string;                    // opaque; hand back as `before`
  snippet: SearchSnippetPart[];      // in order; draw `matched` runs emphasised
  matched_filenames: string[];       // set when the match was a file's name
  post_id?: string;                  // on a board: the post it's in (#987)
  post_title?: string;               // that post's title, "" once it's deleted
  post_author_id?: string;           // who started that post (#1002)
}
```

A hit is **not** a `Message`. A result list draws who, where, when and a few
words; opening one fetches the real message from its room, which is the moment
its attachments and reactions are worth sending.

`snippet` arrives already cut into runs rather than as a string with markers in
it, because any marker is a character a message could contain. Draw the runs in
order and emphasise the matched ones in the reader's presentation — there is
nothing to parse and nothing to escape. It is empty when the message said
nothing, which happens when a photo was posted with no caption and the match was
its filename.

**A deleted message is not searchable** — neither its words nor the names of the
files it was carrying, and it never comes back as a hit. That is the same rule
the export follows (§7).

**Boards** (SPEC §4.21, #987). With `boards=true`, which says the app knows boards
(§3.2), posts and replies are searched like any message, and `room_id` may name a board.
A post's title is searched with its opening message's words, as if it were their first
line, so it can be what a snippet shows, and a deleted post's title goes with it. Each hit
on a board says which post it's in (`post_id`, `post_title`) and who started it
(`post_author_id`), and the app opens that post at that message. A post somebody you
blocked started is named by its board, not its title (§4, "A board's posts"): the server
sends the same hit to everybody, and the app holds the list of who you blocked. Without
`boards=true` nothing on a board is a hit, and a `room_id` that names a board is
`NOT_FOUND` as a room that isn't there is, which is what an app from before boards asks:
it would call each one "in an archived room" (§9). A server from before boards ignores
the parameter.

---

## 7. Invites, export, knock

```
GET    /invites          → Invite[]
POST   /invites          { expires_in_hours?, max_uses? }   → Invite
DELETE /invites/:code                                       → 204

POST /export             → { job_id }                        # any member, 1/hour
GET  /export/:job_id     → { job_id, state, progress, url?, expires_at? } # the asker's own only
POST /knock              { target_user_id }                 → 204   # 3/hour per target
GET  /voice/ice          → { servers: IceServer[], ttl_secs } # the voice relay, for you
DELETE /rooms/:id/voice/:user_id → 204   # host or co-host: take them out of that room's voice (#423)
```

```ts
type IceServer = { urls: string[]; username: string | null; credential: string | null }
```

**Invites.** `max_uses` left out is one use: an invite is single-use unless the
host asks otherwise (ARCHITECTURE §7). `"max_uses": null` is no limit, and a
number is that many uses; `0` is `VALIDATION_FAILED`. A plain JSON parser reads
a missing field and `null` alike, so the server tells them apart on purpose,
and a client asking for no limit must send the `null` rather than leave the
field out (#246). `expires_in_hours` left out or `null` is never. An `Invite`
comes back with `max_uses: null` when it has no limit. `DELETE /invites/:code`
is for whoever made the invite, the host or a co-host; a co-host can't revoke
the host's invites (§5, "Co-host").

**Voice relay** (SPEC §4.14, T-1403). What a client puts in its peer connections'
ICE configuration before joining voice: the host's STUN and TURN addresses, with a
password made for the asking member on the spot. The password is coturn's
time-limited scheme — `username` is `<unix expiry>:<user id>` and `credential` is
`base64(HMAC-SHA1(shared secret, username))` — so the server stores nothing and
the relay looks nothing up; both hold the secret and both compute. The expiry is
a day from now (`ttl_secs` at least), rounded up to the hour, so a member asking
again within the hour gets the same username and password: the relay's
per-person limit on relay ports counts a person, not a request (#501).
`ttl_secs` is how long the password has left. A client asks again on every join,
so it only has to outlast one call. The relay carries the encrypted stream, which
it cannot read, to this server's voice address and nowhere else (#501).

A host with no relay answers `{ servers: [], ttl_secs: 0 }`. That is not an
error: voice then works between machines on one network and nowhere else, and
the client joins anyway. The endpoint needs a signed-in member and answers the
same for all of them; there is no host-only view of it. It allows 20 asks a
minute per member and answers `RATE_LIMITED` past that (#501); a client that
gets no answer joins without the relay, as it would on a server with none.

**Export** (SPEC §4.11, T-801). `state` is `queued | running | complete |
failed`; `progress` is `0.0`–`1.0`; `url` appears once `state` is `complete`
and points at the **media origin**, the host uploads are served from, because
an archive of the whole server has no more business being same-origin with the
app than an upload does. It is served like an upload, byte ranges included
(§6), so a browser can resume a download that broke off.

As with attachment URLs (§6), a server without `LINGER_DOMAIN` returns a
root-relative export URL. The client resolves it against that server's origin
before handing it to the system browser, never against the WebView's origin.

Asking about somebody else's job is `NOT_FOUND`, not `FORBIDDEN` — which of the
two it was is not the asker's business. A member has one archive at a time:
starting a new export deletes the previous one's bytes, so an old `url` stops
working. The rate limit is about the host's disk and CPU, not about permission;
there is no host approval anywhere in this flow and there must never be one.
For the same reason, one archive builds at a time across the whole server: a
job waits in `queued` (progress `0.0`) until the one ahead of it finishes, so a
client must not treat a long `queued` as a failure.

**An archive lasts a week** (#504). `expires_at` (unix ms) comes with `url`:
when the server deletes the archive, a week after it finished. After that the
`url` is a `404`, and so is asking about the job. Removing a member deletes
their archive and job at once. A server from before archives expired leaves
`expires_at` out, and a client must not invent one. A job cut off by a server
restart is `failed` from the next start, and the member can ask again.

**Boards in an archive** (SPEC §4.21, #987). Every board is in every member's archive, as
every room is, archived ones included. A board's page lists its posts in the order
`GET /rooms/:id/posts` gives them (pinned first, then newest activity), each with its
title, who started it and who replied last, and each post has a page of its own with its
opening and its replies, in a folder named after the board (`rooms/<slug>/<post id>`).
The markdown and the data follow the pages: each post has its own, and in the data a
board's conversation says it is one (`kind: "board"`), the board's own file holds every
message on it, and each message carries the
`title` that opens a post or the `post_id` of the post it replies in, as on the wire. A
deleted post's title is gone, as its words are. A board is read as one moment of it
(#1005): a post started, replied to or deleted while the archive builds is in all of the
board's files or in none of them.

`POST /export` is refused with `QUOTA_EXCEEDED` (HTTP 507) when the server's
disk can't hold the archive, with a `message` that says so in words; nothing is
started, the member's current archive is kept, and the refusal doesn't count as
their export for the hour, so they can ask again once there's room. A job that passed that check
and waited in `queued` is checked again when its turn comes, and is `failed` if
the room has gone. Like a rate-limit refusal, this is not permission: it keeps a
full disk from stopping the server.

**Knock** (SPEC §4.9, T-1101). One member nudges one member. The target has to
be a member of this server — a stranger and somebody the host removed are both
`NOT_FOUND` — and knocking yourself is `VALIDATION_FAILED`. The rate limit is
`RATE_KNOCK_PER_TARGET`: three per hour **per target**, so knocking five
different people is five separate buckets. A refused knock is `RATE_LIMITED`
with `retry_after_ms` set to how long until the next knock at that person is
allowed; the client says when that is in words (#268).

The server writes nothing. A knock is not a row, and there is no endpoint that
lists knocks, because there is nothing to list. All it does is put one `knock`
frame on the target's sessions (every session that person has open, and nobody
else's — see §8's fan-out rules), and wakes their phone if it hears knocks and they
aren't using Linger anywhere (§5, "Phone notifications"). Apple or Google keep that
for ten minutes at most. Nothing else waits for them: it is a tap on the shoulder,
not a voicemail.

The frame carries `from_user_id` and nothing else. No id, no body, nothing to
reply to and nothing to dismiss — a knock that a client could mark as read
would be a message, and §4.9 exists to avoid making anybody write one.

---

## 8. Gateway

`wss://<host>/api/v1/gateway`. JSON frames.

```ts
type Frame = { op: string; d: unknown; s?: number }
```

`s` is a monotonically increasing sequence number, present on server→client frames only.

A client→server frame is one WebSocket text message of at most `MAX_CLIENT_FRAME_BYTES`
(256 KiB) of JSON, twice `MAX_VOICE_PAYLOAD_BYTES`: the biggest frame a client sends is
`voice.answer`, and JSON writes the line breaks in its `sdp` longer than they are. A
bigger message ends the connection at once, before `identify` as after, and nothing in
it is read: the server stops at the header that gives its size, or, for a message sent
in pieces, at the piece that takes it past the cap (#517). Server→client frames have no
such cap.

### Handshake

```
S→C  { "op": "hello",  "d": { "heartbeat_interval_ms": 30000 } }
C→S  { "op": "identify", "d": { "token": "<access_jwt>", "client": "linger-desktop/0.1.0",
                                "boards"?: true } }
S→C  { "op": "ready",  "d": { "session_id", "user", "users": User[],
                              "rooms": Room[], "dms": Room[], "boards"?: Room[],
                              "presence": PresenceEntry[],
                              "voice"?: VoiceRoomState[],
                              "emoji"?: CustomEmoji[],
                              "reactions"?: true, "self_dm"?: true,
                              "deleted_users"?: UserId[] },
                              "s": 0 }
```

`identify.boards` is `true` from an app that knows boards (§3.2, #987), and the session
keeps it through every resume. Only such a session gets `ready.boards`, every board on
the server, `[]` when there are none, and only it is sent frames that name a board (Fan-out
rules, below). A server from before boards ignores the field and leaves `ready.boards`
out, which an app reads as a server with no boards to offer.

`ready.deleted_users` is every account deleted on this server (§5, #650). None of them
is in `users`; a client draws what they left as "Deleted account" rather than the
"someone" a removed member's messages get. A server from before leaves it out, which a
client reads as none.

`ready.emoji` is the server's own emoji, the whole set (§5, "Custom emoji"); a server
from before them leaves it out, which a client reads as none.

`ready.reactions` is `true` from a server that takes any emoji as a reaction (§4,
#485). A server from before leaves it out, and a client offers no reactions there: it
would refuse anything but the twelve names reactions used to have.

`ready.self_dm` is `true` from a server that takes a DM with only you in it (§3.1,
#1129). A server from before leaves it out, and a client keeps you out of its People
there, since your row would open a DM the server refuses.

`VoiceRoomState` is `{ room_id, peers: VoicePeer[] }`. New servers include
`ready.voice` for occupied rooms visible to this member, including their DMs.
Older servers omit it. Clients render these names without joining voice or
playing arrival sounds. Subsequent `voice.state` events replace each list as
usual. The snapshot is captured after subscribing to events, as with presence,
so changes during sign-in are replayed rather than lost.

### Heartbeat

Client sends `{ "op": "heartbeat", "d": { "s": <last_seq> } }` every
`heartbeat_interval_ms` ± jitter. Server replies `{ "op": "heartbeat_ack" }`. Two missed
acks → client reconnects.

### Resume

```
C→S  { "op": "resume", "d": { "session_id", "token", "s": <last_seq> } }
S→C  { "op": "resumed", "d": { "replayed": <n> } }    # then replays missed frames
S→C  { "op": "invalid_session", "d": { "reason": "expired" } }   # → re-identify
```

A session outlasts its socket by 120 seconds (`RESUME_WINDOW_MS`), and keeps what a
resume replays (#678): every frame it sent in the last 120 seconds while a socket is
attached, and every frame since while none is, up to 5,000
(`RESUME_BUFFER_MAX_FRAMES`, there for a flood rather than a busy call). The 120
seconds while attached cover a socket that died before the server noticed, which its
liveness timeout (2.5 heartbeats) does sooner.

A replay is whole or it isn't given. When a frame the client hasn't had (one after its
`s`) is no longer kept, the resume is refused with `expired` and **the session ends
then**, as one whose window ran out: its voice seat goes and the room is told at once.
The client identifies afresh and refetches. Until #678 a session kept the newest 500
frames, which a busy call could send inside the window, and a resume replayed what was
left. The client found the hole and started afresh anyway (a gap in `s` always means
that), while its old seat sat out the rest of the window in the call, silent, and took
a place in a full one.

A session belongs to the sign-in whose token opened it, and only that one can resume it
(#1085): ending a sign-in closes every session it has, and no other device of the same
person's can take one over. Signing out and a new password end the session with the sign-in,
so an app never has a good token from one sign-in and a live session from another.

### `invalid_session`

The server's way of saying a session is over. It is a control frame (no `s`), and the
socket ends after it. The reasons:

| reason | when | the client |
|---|---|---|
| `unauthenticated` | `identify` or `resume` with a token that is not good: a bad signature, expired, naming no sign-in, or of a sign-in that has ended, alone or with every other the account had (§2). Also sent to an open session when that happens: the account was removed, its password changed, or this device was signed out, here or from another one. | Gets a fresh access token and identifies. If renewal is refused, the sign-in is over. |
| `unknown user` | `identify` for an account that is removed (§5). | Nothing works until the host restores the account. |
| `expired` | `resume` of a session the server no longer holds: the 120 seconds passed, or the server restarted. Or of one that isn't this sign-in's (#1085), which is left alone. Or of one it can't replay whole, which ends then (#678, "Resume" above). | Identifies afresh. |

A `resume` with a token from before a password change, or of a sign-in that has ended, is
refused with `unauthenticated` even when the session it names is live, and the session is
left alone (#496, #1085).

### Client → server

| op | payload | notes |
|---|---|---|
| `presence.update` | `{ state, away_message? }` | Where you are, and nothing about what you are doing (SPEC §4.3). `away_message` is held to `PATCH /me`'s rule, 240 characters; told at most `RATE_PRESENCE` times (below) |
| `room.focus` | `{ room_id \| null }` | fires on focus; `null` = left the room. Told at most `RATE_ROOM_FOCUS` times (below) |
| `typing.start` | `{ room_id, post_id? }` | server rate-limits to 1 per 4s per room, and on a board to 1 per 4s per post and 3 per 4s per board (`RATE_TYPING_PER_BOARD`), per person; ignored in an archived room, which takes no messages. On a board `post_id` names the post being replied in, and one without it there is ignored, as is one with `post_id` anywhere else (#987) |
| `voice.join` | `{ room_id, controls?: { muted, deafened }, forwarding: true }` | join or update your own controls; moving leaves the old room. `forwarding` says this client takes voice through the server (#197); a join without it is refused (#306). At most `RATE_VOICE_SEAT` with `voice.leave` (below) |
| `voice.leave` | `{}` | no room id: you are in at most one |
| `voice.answer` | `{ sdp }` | the answer to the server's latest `voice.offer` |
| `voice.restart` | `{}` | start this session's connection to the server afresh; the server sends a new `voice.offer` |

The gateway has no way to answer a client frame, so a frame that breaks a rule is
**ignored, whole**, and nothing it says is told to anybody. The rules are the ones REST
keeps for the same thing: a room the sender can't see, an away message over its cap,
typing where no message can go (#497).

**`presence.update`** goes to everybody connected, and the state it sets is in every
`ready` until it changes, so the server keeps two rules for it (#497):

- **The away message is held to the rule `PATCH /me` holds it to**: at most 240
  characters (`MAX_STATUS_LINE_CHARS`). A frame with a longer one is ignored whole: its
  `state` doesn't change either, and nobody is told anything.
- **A burst is told as a few, then the newest.** One that changes nothing is told to
  nobody. Changes are told at most `RATE_PRESENCE` times per person: five, and then one
  every two seconds. Past that, a change is held back, not dropped: when the person's
  turn comes, the server tells whatever is newest then, once, however many changes came
  in between. The server has the newest from the start, so a `ready` in between already
  carries it. An app sends a handful an hour, and never sees the limit.

**`room.focus`, `voice.join` and `voice.leave`** each make the server tell many people
something, so a burst from one app is cut short the same way (#527): a few, then the
newest, never dropped.

- **Moves are told at most `RATE_ROOM_FOCUS` times per person**: ten, then one a second.
  Each can be a `room.leave`, a `room.enter`, two `room.occupancy` and a
  `presence.update` to everybody. The move itself happens when the frame arrives, so a
  `ready` has it at once and a `presence.update` after it lands in order. Only the
  telling waits: at the person's turn, everybody is told where they are by then, once.
  A room they passed through on the way hears nothing.
- **Joins and leaves are taken at most `RATE_VOICE_SEAT` times per session**: ten, then
  one a second, mute and deafen changes included. Each seat taken or left makes the
  forwarding server offer everybody in that voice room a fresh connection. Past the limit
  the newest request waits for the session's turn and is taken then, so a burst ends
  where its last frame said, with one round of offers. A session that left or moved while
  it waited, and ends up back in the seat it had, still gets a fresh `voice.offer`: its
  app closed the old connection.

**Each session speaks for itself** (#653). Somebody signed in on a phone and a computer
is two sessions, and the server keeps what each one's `presence.update` and `room.focus`
said apart. What everybody is told, in `presence.update`, `room.*` and every `ready`, is
worked out from all of them, in this order:

1. **Away** on any session is `away`, in no room, with the away message set most
   recently.
2. Otherwise, **in a room** on any session is `in_room`, in the room moved into most
   recently.
3. Otherwise, **around** on any session is `around`.
4. Otherwise every session is idle, and so is the person: `idle`.

With no session open they are `offline`. A frame changes only its own session's part.
Moving ends that session's idle, but not its away, so a phone opening a room can't undo
the away set on the computer. Away ends when the session that set it sends another
state, or closes, or when a `PATCH /me` clears the away saved on the person's status
(§5): that ends it on every session, so I'm back on the phone ends an away the computer
set. The app saves the status before it sends its own frame, so with one device the
frame that follows changes nothing and nobody is told twice. A `presence.update` saying
`in_room` or `offline` counts as `around`: where somebody is comes from `room.focus`,
and offline from their last session's part going.

**A short drop tells nobody anything** (#654). A session's part goes at once when its
socket closes with a goodbye (a WebSocket close frame, which the app sends when it
closes its connection, as on signing out of a server or quitting), or when the server ends the
session (`invalid_session`, above). A socket that drops without a
goodbye leaves its part in place for `PRESENCE_GRACE_MS` (5 seconds), counted as it
was, and nobody is told anything meanwhile, the way a voice seat waits out a drop
(SPEC §4.14). If the session isn't resumed by then, its part goes, and everybody is told
what that changed: `offline`, out of their room, if it was their last. If it is resumed
in time, nothing anybody is told changes. The app says where it is again on every
`ready` and `resumed`, counting from `around` in no room and sending only where it
differs, so what the session said before the drop stands until its first
`presence.update` or `room.focus`. That frame starts its part again from `around` in no
room, and saying the same as before tells nobody anything. A session that says nothing
by the end of the grace period is `around` in no room from then. A socket a resume has
already replaced (#451) isn't the session's last, and its closing changes nothing.
`identify` and `resume` carry no presence of their own.

The frames are the same as with one session; only what goes in them is worked out
differently. A change that moves somebody is told as a move (`room.leave`, `room.enter`,
`room.occupancy`, then `presence.update`) under `RATE_ROOM_FOCUS`, whichever frame
caused it: away on the computer takes them out of the room open on the phone. A change
that tells everybody nothing new is told to nobody.

### Server → client

| op | payload |
|---|---|
| `message.create` | `Message` |
| `message.update` | `Message` |
| `message.delete` | `{ id, room_id }` |
| `reaction.update` | `{ message_id, key, count, user_ids }` — one emoji's reactions on a message as they now are; `count` 0 means none are left. It never notifies, sounds, or makes a room look new (#485) |
| `presence.update` | `PresenceEntry` |
| `room.occupancy` | `{ room_id, user_ids }` |
| `room.enter` | `{ room_id, user_id, entrance_sound }`: somebody came into a room you're in. `entrance_sound` is always null (#974), and no app acts on it now |
| `room.leave` | `{ room_id, user_id }` |
| `user.update` | `User` — the current state of this person, **whether or not the client already had them**. A display name, style or status change, and equally somebody who was not on the roster a moment ago: the client's fold appends when the id is unknown |
| `user.remove` | `{ user_id, deleted? }` — this person is off the server. The mirror of `user.update`, and it names an id rather than carrying a `User` because there is no state left to describe: `User` has no `deactivated_at` field and is not going to grow one to carry a tombstone. `deleted: true` when the account was deleted rather than removed (§5, #650), so the client labels what they left "Deleted account"; left out for a removal and by servers from before |
| `room.create` / `room.update` | `Room` — a DM's `room.create` reaches its members and nobody else, which is how the other members find out it exists |
| `dm.remove` | `{ room_id }` — **sent to the sessions of the person who left that group DM and nobody else's** (§3.1, #565): it's gone from their list. Nothing about the DM reaches them after it |
| `typing` | `{ room_id, user_id, post_id? }`: `post_id` on a board, the post they're writing in (#987) |
| `post.update` | `Post` (§4, "Posts and replies"): a post on a board as it now is, **sent only to sessions that said `boards: true`** (#987). It follows each message frame that changed it: a post started, a reply posted or deleted, the title edited, the post pinned or unpinned, its opening deleted. A client moves the post's row to where it now goes, keeping the `read_id` it holds (the frame never carries one), and takes the row out when its `deleted_at` is set and its `newest_id` is its own `id`, as no reply is left |
| `post.delete` | `{ id, room_id }`: the host or a co-host deleted that post and every reply in it at once (§4, "Deleting a whole post", #987), **sent only to sessions that said `boards: true`**. A client takes the post out of the board's list, shows every message of it that it holds as deleted, and an open post says it was deleted. No `message.delete` comes for its messages |
| `knock` | `{ from_user_id }` — **sent to that one person's sessions and nobody else's** (SPEC §4.9) |
| `block.update` | `{ user_id, blocked }` — **sent to the blocker's own sessions and nobody else's** (§5, "Report and block") |
| `read.update` | `{ room_id, last_read_id, post_id? }`: **sent to the reader's own sessions and nobody else's** (§4, #647): your place in that room moved forward, on this device or another. With `post_id`, it's your place in that post on a board (§4, #987). A client moves its copy forward only. A position, never a count |
| `reports.changed` | `{}` — **sent to the host's and the co-hosts' sessions and nobody else's**: the open reports changed, so ask `GET /reports` again |
| `emoji.update` | `{ emoji: CustomEmoji[] }` — the server's emoji changed (one added, renamed or removed, §5): the whole set every time, to everybody |
| `voice.state` | `{ room_id, peers: [{ session_id, user_id, controls?, forwarded? }] }` — who is in voice in that room, whole every time |
| `voice.offer` | `{ sdp, tracks: [{ mid, session_id }], bitrate? }` — the forwarding server's offer, **addressed to one session**, whole every time somebody joins or leaves. `bitrate` is what to send the microphone at, in bits a second (#431) |
| `voice.removed` | `{ room_id }` — **addressed to one session**: the host or a co-host took it out of that room's voice (#423), or its person left that group DM (§3.1), just before the room's `voice.state` without it. It says why; leaving is the `voice.state`, which an app from before this frame acts on the same |

```ts
type PresenceEntry = {
  user_id: string;
  state: "in_room" | "around" | "idle" | "away" | "offline";
  room_id: string | null;
  away_message: string | null;
}
```

### Voice

The server's part in voice is **taking each client's voice once and passing it on to
everyone else in the room** (SPEC §4.14, #197). It forwards the packets without decoding
or keeping them. Until #306 there was also a mesh, where the server only introduced
clients to each other (`voice.signal`) and each sent to every other; it is gone, and so is
that frame. A client that still sends one is ignored, as any unknown frame is (§9).

```ts
type VoiceControls = { muted: boolean; deafened: boolean }
type VoicePeer   = { session_id: string; user_id: string; controls?: VoiceControls | null; forwarded?: boolean;
                     screen?: ScreenShare | null; watching?: string | null }
type ScreenShare = { fps: 30 | 60 }
```

**A seat is a session, not a person.** Each client has its own connection to the server,
and one person signed in on a laptop and a desktop is two of them. Session ids survive a
resume and change on a fresh `identify`.

**Controls are self-reported, not remote commands.** Repeating `voice.join`
for your current room with `controls` changes only your own session's state;
it does not leave/rejoin or rebuild the connection. The server normalizes
`deafened: true` to `muted: true`. Unchanged reports produce no frame. Missing
controls on a join mean unknown, not an open microphone; repeating a join
without them does not erase known state. Reports are held in memory, survive
resume with the seat, and disappear on leaving. They use the ordinary
membership-filtered `voice.state`, including inside DMs.

**The host or a co-host can take somebody out of a room's voice** (#423, #424): `DELETE /rooms/:id/voice/:user_id`,
for somebody who walked away with their microphone on. Every seat that person has in that
room ends (a laptop and a desktop are two); each of those sessions gets `voice.removed`, and
then the room gets its `voice.state` without them. It isn't a ban: they can join again. It is
the one thing anybody can do to somebody else's voice, and it isn't a remote mute: their
microphone is closed by their own app leaving, and nothing turns anybody's microphone on.
Only in a room the host can see, so a DM's call is as private as the DM; never the one
asking (422, they have Leave); for a co-host never the host (403); 404 when the person
isn't in that room's voice.

Old servers ignore the extra join field and old clients ignore the extra peer field. New
clients still enforce local controls on an old server, but cannot show others' state. Mic
activity and output-device health are not inferred from these two booleans. Nor is
push-to-talk: a client whose push-to-talk key is up sends silence but reports
`muted: false`, because not holding the key isn't muting (SPEC §4.14, #232).

**Joining puts a quiet line in the room** (SPEC §4.14, #473). A `voice.join` that gives a
session a new seat (arriving, or moving here from another room; not a repeated join that
only changes controls) starts a wait of `linger-core::limits::VOICE_JOIN_LINE_AFTER_MS`
(10 s). If the session still holds that same seat when it ends, the server writes a
`Message` in the room from that person, body "joined voice", `voice_join: true`, and sends
it as `message.create` to the room's members, a DM's only to its people. It doesn't when
that person already has a join line in that room from the last
`VOICE_JOIN_LINE_EVERY_MS` (ten minutes), counted from the lines stored, so a restart
forgets nothing; the check and the write are one statement, so two of somebody's
devices joining together write one line. Nor in an archived room. A seat left inside
the wait writes nothing, and leaving never writes a line.

**`voice.state` is the whole list every time**, never a delta. It is sent to a room's
members whenever anybody joins, leaves or changes controls, and a client can act on the
newest one it has without replaying what came before. Getting it twice is harmless;
missing one is not, which is why it is a snapshot.

**Leaving is implicit as well as explicit.** A session that ends leaves the voice room
it was in and the others are told — as are the others of a session whose resume
window lapses, which is what stops a dead client sitting in the list looking connected.
A session that *resumes* keeps its seat: it is the same client, and it replays whatever
it missed, the server's latest offer included. A client that gets a fresh `ready`
instead has no seat, whatever it had before, and no `voice.state` without it is coming:
the new session was never in the list. It closes its microphone on the `ready` itself,
and doesn't take a seat again on its own (#589). A client signing out sends
`voice.leave` before it closes the socket, so the room isn't left waiting out the window.

### Voice forwarding (#197)

A server with a voice address **forwards voice**: each client sends its voice once, to the
server, and the server passes it on to everyone else in the room. It is the only way voice
travels (#306). The address is `LINGER_VOICE_ADDRESS`, or with that unset, the first
public address `LINGER_DOMAIN` looks up to, once, at startup (#440). A server without one
(the setting is `off`, or there's no domain to look up, or it gives only private
addresses) carries no voice at all: every `voice.join` there is refused, and `GET /server`
says `voice: false` (§3).

- **Who gets a seat.** A `voice.join` that carries `forwarding`, true or false, on a
  server that forwards. Every app from 0.4.1 sends it; 0.4.1 to 0.4.3 send `false` when
  their Settings said "the old way", and are forwarded anyway. A join without it is an app
  from before 0.4.1, which spoke only the mesh: it is refused, and the room carries on as
  it was. A refused join, like any voice frame that doesn't fit, gets no answer.
- **Everybody is marked `forwarded: true`** in `voice.state`. Nobody needs it to know
  anything now, but apps 0.4.1 to 0.4.3 read it to know they're forwarded, and without
  it would wait for a mesh nobody offers. A server from before #306 leaves it out for a
  room on the mesh; a current app that finds its own seat unmarked leaves voice and says
  the server needs an update.
- **The server makes every offer; the client only answers.** On joining, the server
  sends `voice.offer`: one m-line for the client to send its microphone on, and one
  receiving m-line per other person in the room. `tracks` names whose voice each
  receiving m-line carries, by `mid`; the one m-line it doesn't name is the microphone's.
  When somebody joins or leaves, everybody else gets a new offer, whole. Only one offer
  is out per session at a time: a change while one is out waits for its `voice.answer`.
- **An answer is for the offer that's out** (#1015). Only one offer is out per connection,
  but a restart can cross one on its way: an offer from the connection the restart
  replaced can reach the app after it restarted, and the app answers it. So the server
  applies an answer only if it has the m-lines of the offer that's out (the same number,
  and no place where the two name different `mid`s; a line without one counts as the
  same), and ignores any other: the offer stays out, for the answer behind it. Two things
  start a session's connection afresh by themselves, with a new `voice.offer`, as
  `voice.restart` does: an answer that is for the offer that's out and doesn't apply, and
  an offer left unanswered for 10 s (its answer lost, or an offer the app couldn't apply).
  The server does this only once in a row, and not again until an answer applies on the
  fresh connection or the app restarts it: if the fresh offer goes unanswered too, nothing
  is agreed on that connection and it never comes up, so the app's own restart is next.
  Like a restart, each fresh start re-offers the room, and a connection that was still
  carrying voice drops for as long as a new one takes to come up. The fresh offer has an
  ICE username fragment of its own, so an app from 0.5.1 on answers it on a new connection
  (the rule below); an app from before would take it up on its old one and go silent, so
  the safety net is for apps from 0.5.1, while ignoring an answer to another offer helps
  every app.
- **Full ICE, one address.** The server's offer carries one host candidate, its voice
  address, on one UDP port (3479 by default) that carries every
  voice connection. The client needs no candidates from the server and sends none: the
  server learns where a client is from the checks that client sends, and a client that
  can't reach UDP goes through the TURN relay to that address. The server checks each
  connection itself every few seconds. It is not ICE-lite, which would count a connection
  alive only while the client sends checks, and a client's WebRTC stack may send none while
  voice flows both ways (#210).
- **What the server sees.** Voice is encrypted on the wire (DTLS-SRTP) but each hop ends
  at the server, which forwards packets without decoding them. It stores nothing. It
  could, in principle, listen: SPEC §4.14 says so, and #200 is the layer that would stop it.
- **A failed connection is restarted, not left.** A client sends `voice.restart` when its
  connection to the server has heard nothing for a few seconds (the app: 3 s for ICE to
  call it disconnected, and still so 2 s later), when it fails, or when its gateway socket
  resumes while it's in voice, the plainest sign the network under it changed (#656). The
  server starts that session's connection afresh and sends a new `voice.offer`. Its seat,
  and what the room sees, don't change. A client that isn't in voice is ignored. The app
  keeps one restart in flight at a time, until the new offer is answered, asks again if
  none comes within 3 s, and never sends two closer than that. A `voice.offer` in a
  resume's replay is for the connection the restart replaces, so the app doesn't answer it.
  Each connection the server starts has an ICE username fragment (`a=ice-ufrag`) of its
  own; an offer with a different one from the connection a client holds is from a fresh
  start, and the client answers it on a new connection, never by renegotiating the old one.
- **Limits.** `voice.answer`'s `sdp` is at most `MAX_VOICE_PAYLOAD_BYTES`; anything
  larger is dropped. Answers and restarts are rate-limited per session
  (`RATE_VOICE_SIGNAL`), loosely, because a busy room re-offers everybody each time
  somebody comes or goes. A room holds `MAX_VOICE_PEERS` (60). An app sends voice only
  while its person is talking (Opus DTX, its "still here" frames left unsent too), so the
  server forwards little but the people talking. An app from before 0.4.9 sends silence
  as well; the server reads it and passes none of it on (a packet of `SILENCE_MAX`, 3
  bytes, or fewer is silence).
- **The six loudest at once** (#197). A room passes on at most `LOUDEST` (6) voices at a
  time, so however many talk, the server's work stops growing at six. Every offer
  negotiates the audio level header extension (RFC 6464, `urn:ietf:params:rtp-hdrext:ssrc-audio-level`,
  in `str0m`'s standard set), and the app from 0.4.9 puts each frame's level on its
  packet (`level::dbov`). A voice holds a seat while it's passed on: a free seat goes to
  the first voice that needs one; with all six taken, a newcomer takes the quietest
  holder's seat only when it is 6 dB louder, a holder silent for 200 ms counting as
  silent; a seat is free again after 500 ms of silence (`linger-sfu`'s `floor`). A
  voice with no level, from an app before 0.4.9, counts as the quietest. Nothing changes
  on the wire for a listener: a voice without a seat simply sends nothing for a while, as
  a pause does.
- **Quality is the room's** (#431). Every `voice.offer` carries `bitrate`: 128,000 in a
  room of up to twenty sessions, 96,000 from twenty-one, back to 128,000 once the room is
  down to sixteen (`linger-sfu`'s `SMALL_ROOM_BITS`, `BIG_ROOM_BITS`, `BIG_ROOM`,
  `SMALL_AGAIN`). A room's size changes only when somebody joins or leaves, and both send
  everybody in it a new offer, so the newest offer is always right. The app sends its
  microphone at that rate from its next frame, held to 16,000–128,000 whatever a server
  says; Opus changes rate between packets with nothing renegotiated. An app from before
  0.4.9 ignores it and lets Opus choose (about 51 kbit/s), and a server from before leaves
  it out, which an app takes the same way. The forwarding server's work doesn't change
  with it, since it passes packets on unopened; the host's upload does.

### Screen sharing (#360)

Somebody in a room's voice can share their screen, and anybody else in that room's voice
can watch it (SPEC §4.20). The pictures don't travel on the gateway or on voice's UDP
port: each share and each watcher has a **screen socket**, a WebSocket of its own at
`/api/v1/screen` on the server's address. The sharing app turns the screen into video
itself (WebCodecs, or the desktop app's own encoder) and sends it there; the server passes
each frame on, unopened, to the people watching; their apps play it. Which part of an app
opens the socket is the app's business: the Windows app's Rust shell opens a share's
itself where its graphics card encodes (#1030), with the same hello, frames, sound and
rules, and the server can't tell it from a page's. A share can carry the computer's sound too, on the
same socket (#736, below). Nothing is stored. `docs/decisions.md` has why it isn't a
WebRTC track.

**Who is sharing and watching is in `voice.state`.** Each `VoicePeer` gains:

- `screen: { fps }`, while that session shares, at 30 or 60 frames a second;
- `watching: session_id`, the session whose screen it is watching.

Both are left out otherwise, and by a server from before this. A share or a watch
starting, switching or ending sends the room a new `voice.state`, whole, as joining does.
That is all an app needs to tell everybody in that voice a share started (SPEC §4.20,
#746): a live `voice.state` whose peer has a `screen` it didn't have before, never a
`ready`'s list or a resume's replay.

**Sharing puts a quiet line in the room** (SPEC §4.20, #746), as joining voice does. A
share the server has taken starts a wait of
`linger-core::limits::SCREEN_SHARE_LINE_AFTER_MS` (10 s). If the same share is still
going when it ends (the same session, room and socket: not stopped, nor shared again,
in between), the server writes a `Message` in the room from that person, body "shared
their screen", `screen_share: true`, and sends it as `message.create` to the room's
members, a DM's only to its people. It doesn't when that person already has a share line
in that room from the last `SCREEN_SHARE_LINE_EVERY_MS` (ten minutes), counted from the
lines stored, with the check and the write one statement, so two of somebody's computers
sharing together write one line; nor in an archived room. The line says who, never what:
the server never learns what's shared (hard rule 2). Like a join line it is never a
room's `last_message_id`, search passes over it, it can't be edited or reacted to, and an
app neither notifies nor sounds for it. An app that knows the field says "is sharing
their screen", with Watch, while that person's newest share line is theirs and they
still share in that voice; an app from before it shows them saying "shared their
screen".

**A screen socket is one session's, and lives inside its seat.** Its first message, text,
within `linger-core::limits::SCREEN_HELLO_MS` (10 s), says who it is and what for:

```ts
type ScreenCodec = "vp8" | "avc1" | "av1"   // VP8, H.264 in Annex B, or AV1 (#1032)
type ScreenHello =
  | { op: "share"; token: string; session_id: string; fps: 30 | 60; encode: ScreenCodec[]; sound?: boolean }
  | { op: "watch"; token: string; session_id: string; target: string; decode: ScreenCodec[]; sound?: boolean }
```

`token` is an access token (§2) and `session_id` the gateway session it belongs to, from
`ready`. The server checks that the token is good and still signed in, and that the
session is that sign-in's (#1085) and has a voice seat. Then:

- **`share`**: at most `MAX_SCREENS_PER_ROOM` (3) sessions share in one room at a time;
  `fps` is 30 or 60; `encode` names the formats the app can make, best first, and needs at
  least one the server knows. A name the server doesn't know is left out of either list,
  as servers have done since 0.5.3 (#711), so an app may name a newer format to any of
  them (`av1`, #1032). A session that already shares is sharing again: its old
  socket closes (4006) and the new one takes over, at the new `fps`. `sound: true` says
  the share carries the computer's sound (below); left out, it carries none.
- **`watch`**: `target` is a session sharing in the same room's voice, not this one.
  `decode` names the formats the app can play. A session that already watches moves its
  watching here, and its old socket closes (4006). `sound: true` asks for the share's
  sound, if it has some; left out, none is sent.

A hello that doesn't pass closes the socket with a code and nothing else happens:

| Code | Why |
|---|---|
| 4001 | The token isn't good, or that sign-in ended |
| 4002 | That session has no voice seat, or isn't that sign-in's |
| 4003 | Three people are sharing in that room already |
| 4004 | Nothing to watch there: the target isn't sharing in this room |
| 4005 | The hello wasn't one: not JSON, too late, an unknown `op` or `fps`, no format |
| 4006 | Another socket took over this session's share or watching |
| 4007 | The share or the watching ended: the seat left voice, or the session ended |
| 4008 | This server doesn't pass screens on: it carries no voice, or its host set `LINGER_SCREENS=off` |
| 4009 | Too many screen sockets started by that person in a minute (`RATE_SCREEN_HELLO`) |

**Frames are binary messages**, the same shape both ways: a 12-byte header, then one
encoded frame as WebCodecs made it (`EncodedVideoChunk`).

| Bytes | |
|---|---|
| 0 | Version, `1` (a sound packet's is `2`, below) |
| 1 | Format: `1` VP8, `2` H.264 (Annex B, parameter sets on every key frame), `3` AV1 (one temporal unit of OBUs with their sizes, the sequence header on every key frame, #1032) |
| 2 | Flags: bit 0 set on a key frame, the others `0` |
| 3 | `0` |
| 4–11 | When the frame was captured, in microseconds on the sharer's clock, big-endian |

A watcher draws each picture by this stamp (#1029), so a sharing app stamps every frame
with when it was captured, later for each newer picture. A key frame made again from a
picture already sent (for somebody who starts watching) keeps that picture's stamp, and a
watcher that has shown it doesn't show it twice.

The server reads bytes 0–2 and passes the message on as it came. Anything else on a share
socket is dropped, as is a frame over the share's biggest (`ScreenCeiling::frame_bytes`:
1 MiB, `MAX_SCREEN_FRAME_BYTES`, at Low and High; 4 MiB at Best and Original, #1031), one
with an unknown version or format, or one in a format the server didn't ask for. The
socket itself takes messages up to twice that, so a frame over the limit is dropped
rather than closing the share; a sharing app doesn't send one, and makes its next frame a
key frame.

**The server picks the formats** (#360). For each share it works out, from its watchers'
`decode` and the sharer's `encode`:

1. The first of the sharer's formats that **every** watcher can play: everybody gets that.
2. Otherwise each watcher gets the first of the sharer's formats it can play, and the
   sharer makes each of those.
3. A watcher that can play none of them gets none, and is told so.

With nobody watching the sharer is asked for nothing, and makes nothing.

**Text messages carry the rest**, JSON, `{ op, … }`:

```ts
// To a share socket
type ScreenShareSays =
  | { op: "want"; codecs: ScreenCodec[]; sound?: true } // make exactly these from now on; [] is nothing
  | { op: "keyframe"; codec: ScreenCodec }    // make the next frame of this format a key frame
  | { op: "alive" }                            // still here (below)
// To a watch socket
type ScreenWatchSays =
  | { op: "showing"; target: string | null; codec: ScreenCodec | null; sound?: true }
  | { op: "alive" }                            // still here (below)
  | { op: "behind" }                           // your line couldn't keep up: skipped forward
// From a watch socket
type ScreenWatchAsks =
  | { op: "watch"; target: string; decode?: ScreenCodec[] }   // watch another share here
  | { op: "keyframe" }                                        // my player lost its place
  | { op: "sound"; on: boolean }                              // send me the sound, or stop
```

`want` comes right after a good `share` hello, and again whenever the answer changes.
`showing` comes right after a good `watch` hello and whenever what this socket shows
changes: `codec: null` with a `target` is a share this app can't play; `target: null` is
the share ending, after which the socket stays open with nothing on it until the app
closes it or sends `watch`. The app ignores ops it doesn't know (§9).

**Key frames.** A watcher is sent nothing until a key frame in its format arrives. The
server asks for one whenever a watcher starts getting a format, falls behind, or sends
`keyframe`, at most once every `SCREEN_KEYFRAME_EVERY_MS` (500 ms) for each format of a
share. A sharing app also makes one at least every 10 seconds of its own accord. A
frame the app skips before encoding it (its line to the server, or the computer, behind)
leaves nothing missing, so the next one isn't made a key frame for it.

**A watcher that falls behind is skipped forward.** The server holds at most
`SCREEN_WATCH_QUEUE` frames (60), or the bytes its options allow (`watch_bytes`: 4 MiB,
`MAX_SCREEN_WATCH_BYTES`, up to High; 8 MiB to Best; 12 MiB to Original), waiting to go
to one watcher. Past that, it drops that watcher's frames until the next key frame. It asks
for one on that watcher's behalf only once the watcher has room for it again (a free
place in its queue, and under half its bytes): a watcher that stays behind, a phone on a
weak line, would otherwise have every key frame asked for twice a second, which costs
everybody else's picture its detail. The share and the other watchers don't wait.

**The server holds each share to a ceiling.** A share sends at most its ceiling's bits
over a second, with some bytes to spare for key frames, whatever the app asks for; frames
past it are dropped, and its watchers wait for the next key frame. The ceiling is the
biggest option the server allows (`screen_quality`, `ScreenQuality::ceiling`, #1031),
taken when the share starts:

| Server allows | Bits a second | To spare | Biggest frame |
|---|---|---|---|
| `low` or `high` | 10 Mbit/s (`SCREEN_MAX_BITS_PER_SECOND`) | 2 MiB (`SCREEN_BURST_BYTES`) | 1 MiB |
| `best` | 20 Mbit/s | 8 MiB | 4 MiB |
| `original` | 30 Mbit/s | 8 MiB | 4 MiB |

A server kept to `low` turns away a hello at 60 fps (4005), and takes 30. The apps aim
lower, each option at the rate for the size the picture is sent at, not the option's
name, so a 1080p screen shared at Original size goes at 1080p's rate:

| Option | Hello's `fps` | Size | Rate the app asks of its encoder |
|---|---|---|---|
| Low quality | 30 | Fits 1280×720 | up to 2.5 Mbit/s, sharpness kept over frames |
| High quality | 60 | Fits 1920×1080 | up to 8 Mbit/s (6 on a server that doesn't say `screen_quality`), frames kept over sharpness |
| Best quality | 60 | Fits 2560×1440 | up to 12 Mbit/s, H.264 from the graphics card alone |
| Original size | 60 | Up to 3840×2160 | up to 20 Mbit/s, H.264 from the graphics card alone |

An app offers Best and Original only where the server says it allows them and the
computer's graphics card makes H.264 that big; those frames can be up to 4 MiB, which
only such a server takes. A watcher's decoder set up for `avc1.42E02A` plays the bigger
pictures too (measured in Chromium and WebKit); the encoder is asked for the H.264 level
the picture needs (5.1 to 1440p at 60, 5.2 past it).

**Still there.** A screen that isn't changing sends nothing and a watcher asks nothing,
so the server says `alive` on every screen socket every `SCREEN_ALIVE_MS` (5 s), and
sends a WebSocket ping, which web engines answer by themselves. A socket that has
answered nothing for `SCREEN_ALIVE_MISSED` of those (30 s), a pong included, or whose
sending has been stuck as long, is taken as gone: its share or watching ends as if it had
closed. An app that has heard nothing on a screen socket for 15 s, `alive` included,
takes its line as dropped and connects again, as after any drop. A line that died without
closing otherwise looked, for minutes, like a still slide.

**Behind.** A watcher skipped forward because its own line couldn't keep up (its queue
full, or its bytes) is told `behind`, and its app says so on its screen for a while.
Nobody else is told: not the sharer, whose share isn't what's slow, and not the room.

**Ending.** A share ends when its socket closes, its session leaves voice or ends, or a
newer share takes over; watching ends the same way, or when the share does. A session
leaving voice closes both its sockets (4007). Nothing of either outlives its seat, and
neither survives a server restart, as voice doesn't. A seat that leaves voice in the
moment between a hello's check and the share or watching starting is checked again once
it has started, and closes it (4002).

**The computer's sound (#736).** A share can carry what the sharing computer plays, less
everything Linger itself plays: a video, a game, a clip in a slide, never the call's own
voices or chimes, which would come back to everybody late. The desktop apps send it,
captured by their shell: on Windows with Windows' process loopback, which leaves out
Linger's own process and the web engine's under it, and on Linux through PipeWire, every
program's output linked to a recording of Linger's but those of Linger's own processes
and those that play another's sound on (#1034) (`client/src-tauri/src/screen_sound/`). Every app can play it.

- **The server says it passes sound on**, in `GET /server`'s `screen_sound: true`
  (exactly when it passes screens on), and on a share socket, in `want`: `sound: true`
  means "send the sound too", said when the share's hello had `sound: true` and somebody
  watching it has asked for sound. Left out, nobody wants it, and the app sends none. A
  server from before this says neither, so an app never sends sound to one.
- **A watcher asks for it** with `sound: true` in its hello, and turns it off and on
  again with `{ op: "sound", on }`: its own sound button. The server sends sound only to
  a watcher that asked, so an app from before this is never sent a message it can't
  read. `showing` says `sound: true` whenever the share carries sound, asked for or not,
  so an app can say what it isn't playing.
- **A sound packet is a binary message**, on the share socket in and the watch socket out,
  with a 12-byte header like a frame's and one Opus packet after it: 48 kHz, two
  channels, 20 ms, about 128 kbit/s.

| Bytes | |
|---|---|
| 0 | `2`, a sound packet: no frame has this version, so a server or an app that knows only frames drops it |
| 1 | Format: `1` Opus |
| 2 | Flags, `0` |
| 3 | `0` |
| 4–11 | When the sound was captured, in microseconds on the same clock as the share's frames, big-endian |

The time stamp lets a watcher line sound up with the picture. Today's apps play the sound
as it comes, through a small buffer of 80 to 160 ms that drops what comes late rather than
falling behind, and use the stamp to tell a lost packet from a pause. They draw the
picture by its frames' stamps, 80 ms behind the quickest frame of the last few seconds
(#1029): about as far behind as the sound, so the two line up.

- **The server passes sound on as it came**, read only for its first two bytes and its
  length. A sound packet is dropped when the share's hello didn't say `sound: true`, when
  it is over `MAX_SCREEN_SOUND_BYTES` (4 KiB), when it arrives on a watch socket, or when
  it would take the share over its ceiling: sound counts toward
  `SCREEN_MAX_BITS_PER_SECOND` with the frames. It never waits for a key frame. Each
  watcher has its own short line for sound, `SCREEN_SOUND_QUEUE` packets (a fifth of a
  second): once that is full the next packet is dropped rather than queued, and nobody is
  told, the picture's `behind` being about the picture.

**Hard rule 2 holds here too.** Nothing in a hello, a frame, a sound packet or
`voice.state` names a window or an application; the operating system's picker is the
app's only way to choose what to share, and its choice reaches the app as pictures
alone. The sound is the computer's whole mix less Linger's own, as sound alone: the app
never learns, and could not send, which program made it.

**Limits.** Hellos are rate-limited per person (`RATE_SCREEN_HELLO`, past which the
socket closes with 4009), and `watch` and `keyframe` messages per socket
(`RATE_SCREEN_ASK`). A text message over 2 KiB closes the socket (4005).

### Fan-out rules

**Every frame that names a room is filtered by that room's membership.** A public room's
members are everybody on the server, so this changes nothing for rooms; a DM's members
are the people in it, and nobody else's session is sent the frame at all. It is not a
client-side decision and never was one — a client that receives a frame has already been
told the thing.

- **A frame that names a room the receiver cannot see is not sent.** That covers
  `message.create`, `message.update`, `message.delete`, `reaction.update`,
  `room.occupancy`, `room.enter`, `room.leave`, `room.create`, `room.update`,
  `typing`, `voice.state`, `post.update` and `post.delete`. The server resolves the audience when it publishes; there is no filtering
  left for anybody downstream to forget.
- **A board is seen by every session that said `boards: true`** in `identify` (§3.2,
  #987), and by no other. A board's members are everybody, as a room's are, but a session
  from an app that doesn't know boards can't see one, so every frame above that names a
  board, and `read.update` for one, never reaches it. `presence.update` isn't filtered:
  somebody in a board is `in_room` with its id to everybody, and an app that doesn't hold
  that room shows them as around (§9).
- **A new frame type is members-only until somebody says otherwise.** The mapping from
  frame to room is exhaustive in `linger-server`, so a frame added later does not
  compile until its author has said whether it names a room. Defaulting the other way is
  how a leak gets added by somebody who was not thinking about DMs at all.
- **Being in a DM is being `around`, to everybody.** A `presence.update` (and the
  `ready` snapshot) for somebody standing in a DM says `state: "around"`,
  `room_id: null` to every receiver, the DM's own members included, and no
  `room.enter`, `room.leave` or `room.occupancy` is sent for a DM at all (SPEC §4.13).
  It is rewritten, not withheld: dropping the frame would make that person appear
  offline, which is a worse answer and a slower leak. Servers before 0.4.1 sent members
  the DM's id and outsiders `in_room` with `room_id: null`; a 0.4.1 client shows either
  as around.
- `room.enter` is sent only to clients currently in that room, *and* only to members
  of it. The receiving client applies its own mute rules and quiet hours before playing
  anything (SPEC §4.1).
- `user.update` and `user.remove` go to every connected client. They are about a person,
  not a place.
- `knock` is an **addressed** frame: it goes to every session the target
  has open and to no other member, the sender included. The address is not on
  the wire — the receiver is the only one who gets the frame, so a field naming
  them would carry nothing (SPEC §4.9, T-1101).
- `block.update` and `reports.changed` are addressed too: the first to the
  sessions of the person who blocked or unblocked, the second to the host's and
  every co-host's.
  Neither names a room.
- `read.update` is addressed to the sessions of the person whose place moved (§4,
  #647). It names a room they can see, but it goes by address, never to the room:
  nobody else learns where somebody has read to.
- `dm.remove` is addressed to the sessions of whoever left that group DM (§3.1). It
  names a room, but a room they are no longer in, so a membership check would drop it;
  it is published to them by address instead, after they are out of the DM's audience,
  so the frames about it from then on (the line, the new `member_ids`) never reach them.

---

## 9. Versioning

```
GET /health              → { ok, version, oldest_client }  # no sign-in
```

`ok` says the server is up and its database answers; `version` is the release
it runs, like `0.4.4` (`wire::Health`). It needs no account, so the app uses it
to check a pasted address is a Linger server, and a host's app compares
`version` with the newest release to say when their server is behind (#314).
Every server since 0.2 answers with these two fields.

`oldest_client` (#793) is the oldest app release the server works with, like
`0.4.1`: `linger_core::OLDEST_CLIENT`, a constant hosts can't change, since it's
about what the code can do. It's named for the client, not the app, because no
wire field is named for an app: none could ever carry what apps anybody has
open (hard rule 2, checked by `client/src/next/privacy.test.ts`). A server from before it leaves it out. The app
compares it with its own version; the server never learns which version an app
runs (no telemetry). An app older than it:

- **doesn't connect to that server.** It asks before trading a saved sign-in at
  launch, so a break in signing in can't end a sign-in the updated app will use;
  the sign-in is kept, untouched. While running, it asks again whenever the
  connection comes back or a try to get it back fails, which is what a server
  restarting after an update looks like, and lets go of the server without
  signing out. Your other servers keep working.
- **says so in plain words**: the server's row dimmed with "needs a newer Linger",
  and at the list's foot "Casa da Ribeira needs a newer Linger" / "It works with
  Linger 0.5.4 or newer.", with Update now on a copy that updates itself, how the
  new one comes on an Arch copy, and where on a phone (Google Play, the App Store).
- **says it before asking for a password** when adding a server or signing in:
  the paste box asks `/health` first, whatever was pasted.

A version that isn't a plain release number (`1.2.3`, or `v1.2.3`), on either
side, never blocks; neither does a `/health` that can't be reached or read.
Only apps from the release that added the field read it, so the first real use
is a break after that.

The path carries the major version. Within v1, additive changes only: new optional
fields, new `op` values, new error codes. Clients must ignore unknown fields and unknown
`op` values rather than erroring.

A break of the wire as a whole, such as an endpoint renamed or a field that means
something else, means `/api/v2` and a client that speaks both during a transition window.
A narrower break, one thing an older app or server can't do (the mesh voice before
0.4.1 was one, #306), follows the rules below.

### Which apps and servers work together

**Decided by Matt, 2026-10-19 (#315).** An app and the server it talks to are on
different releases most of the time. Hosts update their servers when they get to it,
an Android app installed from a release never updates itself, and an app store holds
every update for review.

- **Before 1.0, one release back** (Matt, 2026-12-09). Each release works with the
  release before it, both ways, wherever it can: a new app with the last release's
  server, and the last release's app with a new server. Nothing older is promised, so
  the release after 0.5.5 works with 0.5.5 and is designed and tested against it alone.
  A new feature may need the app and the server both updated, but an app that isn't
  updated yet keeps working, with fewer features, and is never broken by a server that
  is. The update notice covers the rest.
- **From 1.0, a promise, counted from 1.0.** An app works with every server released in
  the 12 months before it or the two releases before it, whichever reaches further back,
  and a server works with every app from the same window. A slow year still covers the
  last release, and a busy month still covers a year. The window counts from 1.0 and
  never covers a 0.x release, but 1.0 itself still works with the release before it, as
  above: a 0.5.5 app keeps everything it had on a 1.0 server, and a 1.0 app on a 0.5.5
  server, with none of what 1.0 adds (Matt, 2026-12-10).
- **The app asks the server what it can do, not which version it is.** A feature that
  needs the server is announced by the server, in `GET /server` or `ready`, the way
  `voice` (#306) and the list of deleted accounts (#650) are. An app that doesn't find
  it hides the feature or says the server needs an update, and never tries it and
  fails. `version` above is for telling a host their server is behind (#314), never for
  turning a feature on.
- **A break is rare, chosen, and said ahead.** Something that can't work both ways may
  only leave behind versions outside the window (before 1.0, anything older than the
  release before), and the release before it says so in
  its notes (`docs/releasing.md`). Anybody whose app meets it is told in plain words, the
  server needs an update and to ask the host, or this app needs one, rather than a
  feature quietly not working. An app too old for a server is told by the server's
  `oldest_client` (above, #793), raised by the change that leaves older apps behind.
- **One version number for the app and the server.** One release is a new app and a new
  server, from the same tag, and its notes say when something new needs the server
  updated. Releasing them apart would give each its own number, and every rule above
  would have to be written out for both.

**A shared screen's sound (#736)** works both ways like this, wherever the sharing
app, the server and the watching app are from before it or after:

| Sharing app | Server | Watching app | What happens |
|---|---|---|---|
| new, sound on | new | new, sound on | The sound plays for that watcher |
| new, sound on | new | new, sound off | No sound sent to it; the server tells the sharer when nobody wants any, and it sends none |
| new, sound on | new | old | The picture as before; the watcher never asks for sound, so none is sent to it |
| new, sound on | old | either | The picture as before; the app finds no `screen_sound` and offers no switch, and no `want` ever says `sound`, so none is sent |
| new, sound off, or old | new | new | The picture as before; the watcher is told there's no sound (`showing` without it), and its button doesn't show |
| old | old | new | The picture as before; no sound is asked for or said |

A new watcher's `{ op: "sound" }` is ignored by an old server (an `op` it doesn't know,
above), and an old server drops any sound packet as a frame of an unknown version.

**Share's bigger options (#1031)** work both ways like this:

| Sharing app | Server | What happens |
|---|---|---|
| new | new | Options up to the server's `screen_quality`; Best and Original where the card makes them |
| new | old | No `screen_quality`: Low and High, at today's rates and frame sizes, which the old server takes as before |
| old | new, `high` or more | Low and High as before, inside the server's ceiling |
| old | new, kept to `low` | Low as before; High's hello at 60 fps is turned away (4005), and the old app says the server didn't take the share |

A watcher's app, old or new, plays the bigger pictures, since its decoder takes them.

**AV1 (#1032)** works both ways like this. Only the desktop apps' shells make it, where
the graphics card encodes it, and only an app whose engine plays it on the graphics card
asks for it: one on Chromium's engine (the Windows app, Android), whose answer holds to
that. The Linux app never does, since it plays shared screens on the processor (#730),
nor do the iPhone's and a Mac's WebKit, which needn't.

| Sharing app | Server | Watching apps | What happens |
|---|---|---|---|
| new, card makes AV1 | new | all play AV1 | AV1, at two thirds of H.264's rate |
| new, card makes AV1 | new | any doesn't | As before: the next of the sharer's formats every watcher plays, H.264 most often, for everybody |
| new, card makes AV1 | old | any | The old server leaves `av1` out of both lists: H.264, as before |
| old, or no AV1 on the card | either | any | As before |

**A share starting (#746)** works both ways too. The sound for a share starting, Watch
in the voice bar and Watch staying lit are an app's own, drawn from `voice.state`, so
they work on any server that passes screens on. The line in the conversation is the
server's: a server from before it writes none, and an app from before it shows the line
as an ordinary message from whoever shared, "shared their screen".

**A message's link (#993)** works both ways because it is an ordinary `https://` link
with a page behind it, and adds no frame and no field to `Message`. **An app from before
shows it as a plain link.** That was checked against 0.5.5's code on 2026-12-03, not
guessed. Everything that handles a link is unchanged from 0.5.5 to the commit before
this one (`git diff v0.5.5`), so the app's link code was run as it is there:

- **In a message** (run), the link is found like any other (`linkTargets`,
  `client/src/lib/markdown.ts`) and drawn as words and a link card under them. The app
  asks the server for the card (`POST /links/preview`), which answers with its own
  domain and nothing else (§6), so the card reads as a link to the server's address. A
  message that is nothing but the link shows only that card (`cardOnly`), as for any
  link with a card. It never shows anything of the linked message, wherever it is.
- **Clicking it** (read) hands it to the browser (`openExternal`), which opens the page
  (§2.2): a link to a message on a Linger server, which opens from inside Linger.
- **Pasted in the Server or link box** (run), it reads as the server's address
  (`parsePastedLink` answers `server`), so it goes to signing in there, which is what a
  new app does too.
- **Nothing else changes for it.** It has no Copy link, and the server sends it nothing
  new.

| App | Server | What happens |
|---|---|---|
| new | new | Copy link, the card, and the link opening the message, as SPEC §4.7 says |
| new | old | No `message_links` in `GET /server`, so no Copy link and no card: a link shaped like a message's is any other link, and goes to the browser. Clicked before the app has the server's answer, each click asks `GET /messages/:id` once, which a 0.5.5 server answers `405` with no body (checked against its router on 2026-12-03: `PATCH` and `DELETE` only on that path), and the link goes to the browser all the same |
| old | new | A plain link to the server's address, opening the page |
| old | old | As before |

`OLDEST_CLIENT` doesn't move.

**Your DM with yourself (#1129)** works both ways because an app offers it only where
`ready.self_dm` says to, and because it is a DM like any other to an app that doesn't
know it. Read from the code before this change, not run against an older app:

| App | Server | What happens |
|---|---|---|
| new | new | You're in People, and your row opens it, as SPEC §4.13 says |
| new | old | No `ready.self_dm`, so you aren't in People, as before |
| old | new | Once made from a newer app, it's a row among the group DMs called "just you", as a DM whose friend was removed is. It can be read and written in, and lights up when you write from another device |
| old | old | As before |

**Boards (#987)** work both ways because the server leaves them out for any app that
doesn't say it knows them (§3.2). What an older app does with one was checked against
0.5.5's code on 2026-12-03, not guessed, and the parts it turns on are the same back to
0.4.1, the oldest app a server works with:

- **An app from before boards can't read a board.** Every frame reaches the app through
  its gateway client in Rust (`client/src-tauri/src/gateway.rs`, `apply`), which reads it
  as linger-core's `ServerFrame` and passes on nothing it can't read whole. `RoomKind` has
  been `room | dm` since 0.4.1, with nothing to fall back on, so a `Room` with
  `kind: "board"` can't be read: "unknown variant `board`, expected `room` or `dm`" (run
  against 0.5.5's linger-core). A `room.create` or `room.update` for a board would be
  dropped with its `s` still counted, which is harmless. A board in `ready.rooms` would
  not be: the whole `ready` is dropped, so no session starts, every frame after it is
  dropped as coming before `ready`, and the first `heartbeat_ack` shows the server as
  connected. The app would sit on a server with no rooms and nobody on it, and so would
  everybody on an older app, not only whoever would open the board. (The parsing was run;
  what follows it was read in the code.)
- **A field it doesn't know is ignored**, since no wire type refuses unknown fields, so
  `ready.boards` reaches it as nothing (run as well).
- **Anything else about a board would mislead it** (read in the code). A mention in a
  reply would bring a banner titled "Sam in #a room" (`client/src/lib/notify.ts`), and a
  search hit or a Media tile from a board says "in an archived room" (`inWhere`,
  `client/src/next/core/search.ts`). Opening any of them opens a tab with nothing in it,
  since the app holds no such room. So no frame, hit, tile or phone notification about a
  board goes to it.
- **Presence and read markers need nothing.** Somebody `in_room` with a room an app
  doesn't hold is shown as around (`noteFor`, `client/src/next/core/list.ts`), so
  `presence.update` isn't filtered. A board's entry in `GET /read` is kept and never
  looked up.

Showing boards read-only in an older app was the other way, and isn't open: the app can't
hold a room of a kind it doesn't know, and sending a board as a room would draw its posts
and replies as one stream with the titles gone, under a message box whose every send the
server would refuse.

| App | Server | What happens |
|---|---|---|
| new | new | Boards, as SPEC §4.21 says |
| new | old | No `ready.boards`, so no boards and no New board; everything else as before |
| old | new | No boards anywhere, and everything else as before. Somebody in a board shows as around, and a link to a post shows as #993 says an older app shows a message's link |
| old | old | As before |

`OLDEST_CLIENT` doesn't move, so nobody is turned away for boards. Nothing tells somebody
on an older app that boards exist, since it can't be told about one; the release's notes
say boards need the app and the server updated.
