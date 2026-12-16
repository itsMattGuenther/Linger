//! Numeric limits shared by client and server, so validation logic never drifts.
//! Sources: SPEC §4 and ARCHITECTURE §7 (rate limits).

/// 500 MB per file (SPEC §4.10).
pub const MAX_FILE_BYTES: u64 = 500 * 1024 * 1024;
/// 50 GB default per-server pool; host-configurable (SPEC §4.10).
pub const DEFAULT_POOL_BYTES: u64 = 50 * 1024 * 1024 * 1024;
/// Files over this use multipart upload, which is what makes uploads resumable.
pub const MULTIPART_THRESHOLD_BYTES: u64 = 8 * 1024 * 1024;
/// When the pool is this full, the sweeper starts taking the oldest files
/// nobody starred or pinned (`LINGER_FILE_EXPIRY_DAYS=when-full`, #583), in
/// percent of `LINGER_POOL_BYTES`.
pub const WHEN_FULL_START_PERCENT: u64 = 90;
/// ...and keeps taking them until it is down to this.
pub const WHEN_FULL_TARGET_PERCENT: u64 = 80;
/// How many finished uploads one message may carry.
pub const MAX_ATTACHMENTS_PER_MESSAGE: usize = 10;
/// Filenames are stored and echoed in a download header, so they are bounded.
pub const MAX_FILENAME_CHARS: usize = 200;

/// User-status fields (SPEC §4.6).
pub const MAX_STATUS_LINE_CHARS: usize = 240;
/// A field's value.
pub const MAX_STATUS_FIELD_CHARS: usize = 80;
/// A field's label, chosen from the app's suggestions or typed (#270).
pub const MAX_STATUS_LABEL_CHARS: usize = 24;
/// A status is a small card, not a bio: three fields at most (#270).
pub const MAX_STATUS_FIELDS: usize = 3;
/// A time-zone name a person shares on their card (#604), like
/// `America/Chicago`. The longest real one is about 32 characters.
pub const MAX_TIME_ZONE_CHARS: usize = 64;

/// Message body cap, chars after trim (PROTOCOL §4).
pub const MAX_MESSAGE_CHARS: usize = 8_000;

/// A post's one-time key (`wire::CreateMessageRequest::nonce`, PROTOCOL §4,
/// #524): at most this many letters, digits, `-` or `_`. The app sends a
/// UUID, which is 36.
pub const MAX_NONCE_CHARS: usize = 64;
/// How long the server remembers a post's one-time key (PROTOCOL §4, #524).
/// A retry only comes from an app still showing the unsent message, and the
/// app forgets that when it closes, so this only has to outlast a laptop
/// asleep over a weekend with Retry on its screen. A week does, and a week of
/// keys is a small table where every key ever sent would not be.
pub const NONCE_KEPT_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// A room's message of the day, chars after trim (PROTOCOL §3, #464). It sits
/// whole under the room's header, so it is a few sentences, not a page.
pub const MAX_MOTD_CHARS: usize = 300;

/// How long somebody stays in a room's voice before the room gets a line
/// saying they joined (SPEC §4.14, #473). A misclick on Join, or a join that
/// ends at once, leaves nothing behind.
pub const VOICE_JOIN_LINE_AFTER_MS: u64 = 10_000;

/// At most one join line per person per room this often (#473), however many
/// times they join in between: somebody joining and leaving over and over
/// can't fill a room with lines.
pub const VOICE_JOIN_LINE_EVERY_MS: i64 = 10 * 60 * 1000;

/// How long a screen share lasts before the room gets a line saying
/// somebody is sharing (SPEC §4.20, #746). A misclick on Share, or stopping
/// at once to pick another window, leaves nothing behind.
pub const SCREEN_SHARE_LINE_AFTER_MS: u64 = 10_000;

/// At most one share line per person per room this often (#746), however
/// many times they share in between, as for joining voice: stopping to pick
/// another window and sharing again doesn't add a second line.
pub const SCREEN_SHARE_LINE_EVERY_MS: i64 = 10 * 60 * 1000;

/// A post's title on a board, chars after trim (PROTOCOL §4, SPEC §4.21,
/// #987): a row's worth in the board's list, where it is read whole.
pub const MAX_POST_TITLE_CHARS: usize = 120;

/// A poll's question, chars after trim (PROTOCOL §4, #474): as long as a
/// message of the day, since it is read whole at the top of the card.
pub const MAX_POLL_QUESTION_CHARS: usize = 300;
/// One of a poll's choices, chars after trim: a row's worth.
pub const MAX_POLL_CHOICE_CHARS: usize = 80;
/// A poll has at least two choices, or there is nothing to choose.
pub const MIN_POLL_CHOICES: usize = 2;
/// And at most ten, so the card stays a card.
pub const MAX_POLL_CHOICES: usize = 10;
/// How long a poll may run before it closes on its own, in days: a day, three,
/// a week (the app's default), two weeks or four (Matt, 2026-10-10). Every
/// poll closes.
pub const POLL_DAYS: [u32; 5] = [1, 3, 7, 14, 28];

/// Link cards and the media grid (SPEC §4.4/§5.6, PROTOCOL §6).
///
/// A message with a dozen URLs in it is a link dump, and the stream renders one
/// restrained line per link — so only the first few become cards, and the rest
/// stay plain links in the text.
pub const MAX_LINKS_PER_MESSAGE: usize = 4;
/// How many URLs one `POST /links/preview` may ask about.
pub const MAX_LINK_PREVIEW_BATCH: usize = 16;
/// A card is one line. A title longer than this is cut, not wrapped.
pub const MAX_LINK_TITLE_CHARS: usize = 140;
/// The message text a media item carries, shortened.
pub const MAX_MEDIA_EXCERPT_CHARS: usize = 140;
/// How long a fetched preview stands before the server looks again.
pub const LINK_PREVIEW_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;
/// A refusal is remembered for less time, so a site that was briefly down gets
/// another chance without every reader re-triggering the fetch meanwhile.
pub const LINK_PREVIEW_RETRY_MS: i64 = 60 * 60 * 1000;
/// Caps on what a preview fetch will pull down (the SSRF guard's other half).
pub const MAX_LINK_PAGE_BYTES: u64 = 256 * 1024;
pub const MAX_LINK_ICON_BYTES: u64 = 32 * 1024;
/// A YouTube oEmbed answer (#300) is a few hundred bytes of JSON; anything
/// much bigger isn't one.
pub const MAX_LINK_OEMBED_BYTES: u64 = 16 * 1024;
pub const LINK_FETCH_TIMEOUT_MS: u64 = 5_000;
/// Redirects are followed by hand so every hop is checked again.
pub const MAX_LINK_REDIRECTS: usize = 3;
/// Ceiling on `GET /media?limit=` (PROTOCOL §6).
pub const MAX_MEDIA_PAGE: u32 = 100;

/// How many people can be in one DM, counting the person who made it
/// (SPEC §4.13, PROTOCOL §3.1).
///
/// A DM has no host and its members are fixed when it is made, so it stays a
/// conversation on the side: a group that wants to be bigger is a room, where
/// the host decides who is in it. The floor of two is what stops a DM with only
/// yourself in it, which is a text file wearing a conversation's clothes.
pub const MIN_DM_MEMBERS: usize = 2;
pub const MAX_DM_MEMBERS: usize = 8;
/// A report's note to the host, in characters (PROTOCOL §5).
pub const MAX_REPORT_NOTE_CHARS: usize = 1_000;

/// Search (SPEC §4.12, PROTOCOL §6).
///
/// A query longer than this is a paste, not a search, and every extra token is
/// another term the index has to intersect.
pub const MAX_SEARCH_QUERY_CHARS: usize = 200;
/// Terms beyond this are ignored rather than refused: a long query still
/// answers, it is simply the first few words that decide the answer.
pub const MAX_SEARCH_TERMS: usize = 12;
/// How much of a message a hit shows, in words. A result list is scanned, not
/// read — a snippet long enough to need reading is the room's job.
pub const SEARCH_SNIPPET_TOKENS: u32 = 16;
/// Ceiling on `GET /search?limit=` (PROTOCOL §6).
pub const MAX_SEARCH_PAGE: u32 = 50;

/// Access tokens are short-lived JWTs; refresh tokens rotate (ARCHITECTURE §7).
pub const ACCESS_TOKEN_TTL_SECS: u64 = 15 * 60;
pub const REFRESH_TOKEN_TTL_DAYS: i64 = 30;

/// Identity fields (PROTOCOL §2).
pub const USERNAME_PATTERN: &str = "^[a-z0-9_]{2,24}$";
pub const ROOM_SLUG_PATTERN: &str = "^[a-z0-9-]{1,32}$";
pub const MAX_DISPLAY_NAME_CHARS: usize = 32;
/// Accent marks (the combining diacritics every script shares, U+0300–U+036F
/// and its kin) one letter of a display name may carry (#296). Two covers
/// every language that writes them decomposed, Vietnamese included; a third
/// is where "zalgo" text starts, the kind that paints over the lines around it.
pub const MAX_ACCENT_MARKS_PER_LETTER: usize = 2;
/// Combining marks of any kind (Unicode categories Mn and Me) one letter of a
/// display name may carry (#296). Higher than the accent cap because some
/// scripts write a letter with three or four marks on it (Tibetan's stacked
/// consonants, Hebrew with its points); four is the ceiling Unicode's own
/// security guidance suggests (UTS #39 §5.4).
pub const MAX_MARKS_PER_LETTER: usize = 4;
/// Minimum only. No composition rules, no expiry (PROTOCOL §2). The client
/// keeps the password in the OS keyring, so a long floor is friction on every
/// fresh install rather than security anybody gets.
pub const MIN_PASSWORD_CHARS: usize = 8;
pub const INVITE_CODE_CHARS: usize = 12;
/// A sign-in link's code (#581): 26 characters of the invite alphabet, 130
/// random bits. Longer than an invite's, because a sign-in link sets the
/// password of an account that already exists.
pub const SIGN_IN_LINK_CHARS: usize = 26;
/// How long a sign-in link works (#581): a day, enough to get it to somebody
/// over another app and for them to use it, and short enough that one lying
/// in a chat history is soon useless.
pub const SIGN_IN_LINK_TTL_HOURS: i64 = 24;
/// The letters and digits a code for adding a device is made of (#1086): no i,
/// l, o, 0 or 1, because people read it off one screen and type it on another.
pub const DEVICE_LINK_ALPHABET: &[u8; 31] = b"abcdefghjkmnpqrstuvwxyz23456789";
/// How many of them. Short enough to type, and about 40 bits: with a code
/// good for 15 minutes, a limit on tries ([`RATE_DEVICE_LINK_CLAIM`]) and a
/// yes still needed, guessing one gets nobody in.
pub const DEVICE_LINK_CHARS: usize = 8;
/// How long one works. Long enough to go and get the app first.
pub const DEVICE_LINK_TTL_MINS: i64 = 15;

/// Somebody's typing of a code for adding a device, as the code it means:
/// capitals, spaces and the dash it's shown with don't count. `None` for
/// anything that can't be one.
#[must_use]
pub fn device_link_code(typed: &str) -> Option<String> {
    // Many times what a code needs, dashes and all, and nothing is read past it.
    if typed.len() > 64 {
        return None;
    }
    let code: String = typed
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| c.to_ascii_lowercase())
        .collect();
    let good =
        code.len() == DEVICE_LINK_CHARS && code.bytes().all(|b| DEVICE_LINK_ALPHABET.contains(&b));
    good.then_some(code)
}

/// A client's answer to the forwarding server's offer (SPEC §4.14, PROTOCOL
/// §8). The answer carries a few hundred bytes for every other person in the
/// room, so a room of 60 answers in tens of kilobytes; 16 KB, enough for 25,
/// would have dropped the answers of the last people into a raid (#197).
pub const MAX_VOICE_PAYLOAD_BYTES: usize = 128 * 1024;

/// How many people can be in one voice room (#197): a 40-person raid and the
/// people around it. Each person sends once, only while talking (silence isn't
/// sent), and hears everybody else through the server.
pub const MAX_VOICE_PEERS: usize = 60;

/// How many people can share their screen in one voice room at once (#360,
/// SPEC §4.20). Everybody watches one at a time, and the host's upload
/// carries a copy of each share to each of its watchers.
pub const MAX_SCREENS_PER_ROOM: usize = 3;
/// How long a screen socket has to say what it is for (PROTOCOL §8).
pub const SCREEN_HELLO_MS: u64 = 10_000;
/// The biggest frame a screen socket carries at Low and High, header
/// included, as every server has since #360. A 1080p key frame of a busy
/// screen is a few hundred kilobytes. Best and Original take bigger ones
/// (`ScreenQuality::ceiling`, #1031).
pub const MAX_SCREEN_FRAME_BYTES: usize = 1024 * 1024;
/// The biggest text message on a screen socket. A hello, the largest, is an
/// access token and a few names.
pub const MAX_SCREEN_TEXT_BYTES: usize = 2 * 1024;
/// The least time between two key frames the server asks of one share, in
/// one format. A key frame costs many ordinary ones, and a room of watchers
/// arriving or catching up at once wants one between them.
pub const SCREEN_KEYFRAME_EVERY_MS: u64 = 500;
/// Frames waiting to go to one watcher before the server gives up on them
/// and skips that watcher forward to the next key frame: a second at 60
/// frames a second, two at 30.
pub const SCREEN_WATCH_QUEUE: usize = 60;
/// The most bytes waiting to go to one watcher before it is skipped forward,
/// whatever the count of frames: a watcher whose line stalls without closing
/// must not hold a minute of a share in the server's memory. About three
/// seconds at the share ceiling. Up to High; more for the bigger options
/// (`ScreenCeiling::watch_bytes`).
pub const MAX_SCREEN_WATCH_BYTES: usize = 4 * 1024 * 1024;
/// The most one share sends, on average over a second, whatever its app
/// asks for, on a server that allows up to High. The apps aim for 2.5 Mbit/s
/// at Low and 8 at High (6 to a server from before #1031). Best and
/// Original have their own (`ScreenQuality::ceiling`).
pub const SCREEN_MAX_BITS_PER_SECOND: u64 = 10_000_000;
/// What a share may send above that at once, for a key frame, up to High.
pub const SCREEN_BURST_BYTES: u64 = 2 * 1024 * 1024;
/// How often the server tells a screen socket it's still there (`alive`)
/// and asks back (a WebSocket ping). A screen that isn't changing sends
/// nothing and a watcher asks nothing, so without it a line that died
/// without closing looked the same as a still slide, for minutes.
pub const SCREEN_ALIVE_MS: u64 = 5_000;
/// How many of those go by with nothing back, a pong included, before the
/// server takes the socket as gone and lets its share or watching go: half a
/// minute. The apps take half as long with nothing from the server.
pub const SCREEN_ALIVE_MISSED: u32 = 6;
/// The biggest sound packet a screen socket passes on, header included
/// (#736). One Opus packet of 20 ms is a few hundred bytes at the 128 kbit/s
/// the apps send, and libopus never makes one over 1,275.
pub const MAX_SCREEN_SOUND_BYTES: usize = 4 * 1024;
/// Sound packets waiting to go to one watcher before the next is dropped
/// rather than queued (#736): a fifth of a second. Sound that late is no
/// use to anybody, and waiting for it would hold the watcher's picture back.
pub const SCREEN_SOUND_QUEUE: usize = 10;

/// Gateway (PROTOCOL §8).
pub const HEARTBEAT_INTERVAL_MS: u64 = 30_000;
/// How long a session outlasts its socket, waiting for its app to resume.
/// While a socket is attached, the session also keeps each frame it sends for
/// this long, so a socket that died before anybody noticed still has what it
/// missed to replay (#678).
pub const RESUME_WINDOW_MS: u64 = 120_000;
/// The most frames a session keeps for a resume, whatever their age (#678).
/// It is there for a flood, not for a busy call. A busy call sends each
/// person a few frames a second, and a session holds at most twice the window
/// of them (the window while attached, then the window while not), so this is
/// room for about twenty a second. Until #678 a session kept the newest 500
/// and nothing else, which a busy call could send inside the window, so
/// somebody back from a drop of a minute or two came back out of voice.
pub const RESUME_BUFFER_MAX_FRAMES: usize = 5_000;

/// How long a session's presence outlasts a socket that drops without a
/// goodbye (PROTOCOL §8, #654). Nobody is told anything meanwhile, and an app
/// that resumes in time changes nothing anybody sees: a phone switching
/// networks doesn't show its person going offline and coming back. A socket
/// closed with a goodbye (a WebSocket close frame) is offline at once.
pub const PRESENCE_GRACE_MS: u64 = 5_000;

/// The biggest frame a client may send the gateway, in bytes of JSON (PROTOCOL
/// §8, #517). The server takes in a frame whole before it can look inside, so
/// without a cap of its own a socket that never identifies could make it hold
/// the WebSocket library's default, 64 MB. The largest frame an app sends is
/// `voice.answer`, whose `sdp` is capped at [`MAX_VOICE_PAYLOAD_BYTES`]; JSON
/// adds a little to that (a line break is written as four characters, not
/// two), so twice the cap is room to spare and still small. It is tied to that
/// cap so the two can't drift apart. Frames the server sends aren't capped.
pub const MAX_CLIENT_FRAME_BYTES: usize = MAX_VOICE_PAYLOAD_BYTES * 2;

/// Rate limits (ARCHITECTURE §7). Format: (events, per_seconds).
/// A server's own emoji (SPEC §4.8, #359): pictures the host or a co-host adds
/// for everybody on it, written `:name:` in a message.
pub const MAX_CUSTOM_EMOJI: usize = 200;
/// A custom emoji's name, between the colons: `[a-z0-9_]`, this long.
pub const EMOJI_NAME_MIN_CHARS: usize = 2;
pub const EMOJI_NAME_MAX_CHARS: usize = 32;
/// A custom emoji's picture: PNG, GIF (animated or not), WebP or JPEG, at
/// most this big and this wide or tall. The app shrinks a still picture to
/// emoji size before it uploads, so a host never has to.
pub const MAX_EMOJI_BYTES: u64 = 256 * 1024;
pub const MAX_EMOJI_EDGE: u32 = 512;
pub const EMOJI_MIMES: [&str; 4] = ["image/png", "image/gif", "image/webp", "image/jpeg"];

/// Whether `name` is a custom emoji's name: lowercase letters, digits and
/// underscores, [`EMOJI_NAME_MIN_CHARS`] to [`EMOJI_NAME_MAX_CHARS`] long.
/// The server holds every name to it; the app shapes a picture's file name
/// into one so the host rarely has to type.
#[must_use]
pub fn emoji_name_ok(name: &str) -> bool {
    (EMOJI_NAME_MIN_CHARS..=EMOJI_NAME_MAX_CHARS).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// The most different reactions one message holds (SPEC §4.8, #485). Past
/// it, anybody can still add theirs to one that's there.
pub const MAX_REACTIONS_PER_MESSAGE: usize = 6;
/// A reaction is the emoji itself, or this and the id of one of the server's
/// own emoji (`emoji:<32 hex>`): by id, so renaming it keeps its reactions
/// and removing it takes them.
pub const CUSTOM_REACTION_PREFIX: &str = "emoji:";

pub const RATE_LOGIN_PER_IP: (u32, u64) = (5, 60);
/// Sign-ups from one address in an hour (#495), unless the host sets
/// `LINGER_SIGNUPS_PER_HOUR`: sixty at once, then one a minute. A raid's
/// worth of friends on one connection can join in one go, and so can
/// `examples/voice_load.rs`, which signs up 49 from one machine. A script
/// that keeps going is held to one a minute. The invite is checked before
/// the password is hashed, so an attempt without a good invite costs one
/// read; this bounds what somebody holding a good one can make the server do.
/// A bigger group behind one address (a school, or a phone network that puts
/// many people on one) is why a host can raise it.
pub const DEFAULT_SIGNUPS_PER_HOUR: u32 = 60;
pub const RATE_MESSAGE_SEND: (u32, u64) = (10, 10);
pub const RATE_UPLOAD_SLOTS: (u32, u64) = (20, 3_600);
pub const RATE_INVITE_CREATE: (u32, u64) = (10, 86_400);
/// Sign-in links the host may make in an hour (#581).
pub const RATE_SIGN_IN_LINK_CREATE: (u32, u64) = (10, 3_600);
/// Sign-ins for the iPhone's share window one person may get in an hour
/// (#820). The app asks for one now and then and when the last is lost: a
/// handful an hour is plenty, and an app asking in a loop can't fill the
/// table with sign-ins.
pub const RATE_SHARE_SIGN_IN: (u32, u64) = (10, 3_600);
/// Codes for adding a device one person may make in an hour (#1086).
pub const RATE_DEVICE_LINK_CREATE: (u32, u64) = (20, 3_600);
/// Tries at using one, per address. Nobody adding their own device comes near
/// it, and at this rate a stranger would be guessing for centuries.
pub const RATE_DEVICE_LINK_CLAIM: (u32, u64) = (10, 60);
pub const RATE_KNOCK_PER_TARGET: (u32, u64) = (3, 3_600);
/// Reports one person may send in an hour (PROTOCOL §5, "Report and block"):
/// plenty for a real problem, and not a way to bury the host.
pub const RATE_REPORT_PER_HOUR: (u32, u64) = (10, 3_600);
pub const RATE_EXPORT: (u32, u64) = (1, 3_600);
/// Full-text search is cheap per query and not free, and it is the one endpoint
/// a client can fire on every keystroke. Thirty a minute leaves room for
/// search-as-you-type without leaving the index open to a loop.
pub const RATE_SEARCH: (u32, u64) = (30, 60);
/// Link previews are cached server-side, so this only bounds the misses.
pub const RATE_LINK_PREVIEW: (u32, u64) = (60, 60);
pub const RATE_TYPING_PER_ROOM: (u32, u64) = (1, 4);
/// Typing on a board is limited per post (`RATE_TYPING_PER_ROOM`), so moving
/// to reply in another post shows at once, and per board too, per person
/// (PROTOCOL §8, #987): a few switches in a burst, and not one typing line
/// for every post on a board in four seconds.
pub const RATE_TYPING_PER_BOARD: (u32, u64) = (3, 4);
/// Presence changes from `presence.update` told to everybody, per person
/// (PROTOCOL §8, #497). Each one goes to everybody connected, so a burst is
/// told as these few, then as the newest once the limit allows. An app sends
/// a handful an hour: idle, back, away.
pub const RATE_PRESENCE: (u32, u64) = (5, 10);
/// Moves told to everybody, per person (`room.focus`, PROTOCOL §8, #527).
/// Each can send a `room.leave`, a `room.enter`, two `room.occupancy` and a
/// `presence.update` to everybody connected. Past it the move still happens
/// at once, and everybody is told where the person is by their next turn:
/// somebody clicking through rooms faster than this is told a moment late,
/// never wrong.
pub const RATE_ROOM_FOCUS: (u32, u64) = (10, 10);
/// `voice.join` and `voice.leave` per session (PROTOCOL §8, #527). Each seat
/// taken or left makes the forwarding server offer everybody in that voice
/// room a fresh connection, and a mute or deafen tells the whole room. An
/// evening's joining, moving and muting stays well inside it; past it, the
/// newest request is taken at the session's next turn.
pub const RATE_VOICE_SEAT: (u32, u64) = (10, 10);
/// Voice answers and restarts, per session (PROTOCOL §8). Loose, because a
/// busy room re-offers everybody each time somebody comes or goes, and each
/// offer wants an answer; a limit tight enough to be interesting would break
/// an ordinary evening.
pub const RATE_VOICE_SIGNAL: (u32, u64) = (300, 10);
/// Relay passwords per person (`GET /voice/ice`, #501). The app asks once
/// for each join, so twenty a minute is somebody hopping rooms as fast as
/// they can click, and a loop gets no further.
pub const RATE_VOICE_ICE: (u32, u64) = (20, 60);
/// Screen socket hellos per person (#360): a share started, or a screen
/// watched or switched to, each one. An evening's sharing and watching
/// stays well inside it.
pub const RATE_SCREEN_HELLO: (u32, u64) = (30, 60);
/// `watch` and `keyframe` messages per watch socket (#360).
pub const RATE_SCREEN_ASK: (u32, u64) = (20, 10);
/// Votes per person (#474): plenty for changing your mind, too few to make a
/// room's every app redraw a poll many times a second.
pub const RATE_POLL_VOTE: (u32, u64) = (20, 10);
/// Read-marker updates are debounced client-side to once per 5s per room.
pub const READ_MARKER_DEBOUNCE_MS: u64 = 5_000;

// ---------------------------------------------------------------------------
// Phone notifications (SPEC §4.15, PROTOCOL §5, #830)
// ---------------------------------------------------------------------------

/// Changes to one person's phone notifications in an hour: registering a
/// phone, changing its switches, removing it. A Settings screen sends one
/// per switch flipped; an app asking in a loop can't keep the relay or the
/// database busy.
pub const RATE_PUSH_DEVICE: (u32, u64) = (60, 3_600);
/// The longest sealed push address the server keeps for a phone. The relay
/// makes it and only the relay reads it (#887); a few hundred characters
/// covers Apple's and Google's addresses sealed, with room to spare.
pub const MAX_PUSH_SEALED_CHARS: usize = 1_024;
/// How many rooms one phone can choose a room setting for. More than any
/// server's rooms, and a bound on what one request writes.
pub const MAX_PUSH_ROOMS: usize = 500;
/// How much of a message a phone notification carries before it trails off:
/// the same as a desktop banner (`client/src/lib/notify-rules.ts`).
pub const PUSH_EXCERPT_CHARS: usize = 140;
/// "When it wakes up" (#830): a room's first message after this long with
/// none.
pub const PUSH_WAKE_AFTER_MS: i64 = 60 * 60_000;
/// "Every message" (#830): after one notification a room stays quiet on that
/// phone until it's opened, or until this long has passed.
pub const PUSH_EVERY_QUIET_MS: i64 = 15 * 60_000;
/// How long Apple or Google keep a notification for a phone that's switched
/// off or out of signal, in seconds. A message is worth hearing about later
/// that day; a knock is a tap on the shoulder, and stale in minutes.
pub const PUSH_KEEP_SECS: u32 = 24 * 60 * 60;
pub const PUSH_KNOCK_KEEP_SECS: u32 = 10 * 60;
/// How long the server keeps trying to hand one message's notifications to
/// the relay, waiting for a turn included. Past it they're dropped: a slow
/// relay costs notifications, never a pile of them arriving late.
pub const PUSH_SEND_WITHIN_MS: u64 = 30_000;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_device_code_is_read_however_it_was_typed() {
        for typed in [
            "k7qfm2xd",
            "k7qf-m2xd",
            "K7QF-M2XD",
            " k7qf m2xd ",
            "k7qf--m2xd",
        ] {
            assert_eq!(
                device_link_code(typed).as_deref(),
                Some("k7qfm2xd"),
                "{typed}"
            );
        }
        for not_one in [
            "",
            "k7qfm2x",
            "k7qfm2xdd",
            // Letters and digits that are never in one.
            "k7qfm2xi",
            "k7qfm2xl",
            "k7qfm2xo",
            "k7qfm2x0",
            "k7qfm2x1",
            "k7qfm2x/",
            "k7qfm2é",
            &"-".repeat(65),
        ] {
            assert_eq!(device_link_code(not_one), None, "{not_one}");
        }
    }

    #[test]
    fn an_emoji_name_is_lowercase_letters_digits_and_underscores() {
        for good in [
            "ok",
            "party_parrot",
            "cat2",
            "a_b_c",
            &"x".repeat(EMOJI_NAME_MAX_CHARS),
        ] {
            assert!(emoji_name_ok(good), "{good}");
        }
        for bad in [
            "",
            "x",
            "Party",
            "party-parrot",
            "party parrot",
            ":ok:",
            "émoji",
            &"x".repeat(EMOJI_NAME_MAX_CHARS + 1),
        ] {
            assert!(!emoji_name_ok(bad), "{bad}");
        }
    }
}
