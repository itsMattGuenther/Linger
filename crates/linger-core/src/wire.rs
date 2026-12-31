//! REST wire types (PROTOCOL §§1–7). Timestamps are Unix milliseconds (i64).
//!
//! Everything here derives `ts_rs::TS` and is exported to `client/src/generated/`.
//! Optionality convention: protocol fields declared `T | null` are `Option<T>`.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::id::{
    AttachmentId, EmojiId, ExportId, MessageId, PushDeviceId, ReportId, RoomId, SignInId, UploadId,
    UserId,
};

// NOTE on 64-bit integers: ts-rs maps i64/u64 to `bigint`, but JSON.parse hands
// the frontend plain numbers. Every 64-bit value on this wire (Unix ms, byte
// sizes, sequence numbers) fits in the 2^53 safe-integer range, so such fields
// carry `#[ts(type = "number")]` (or `"number | null"`). Keep doing this for
// new fields — a stray `bigint` in the bindings is a defect.

// ---------------------------------------------------------------------------
// Errors (PROTOCOL §1)
// ---------------------------------------------------------------------------

/// Stable machine-readable error identifiers the client switches on.
/// Additive within v1: new codes may be appended, never removed or renamed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[ts(export)]
pub enum ErrorCode {
    Unauthenticated,
    Forbidden,
    NotFound,
    RateLimited,
    ValidationFailed,
    InviteInvalid,
    InviteExpired,
    QuotaExceeded,
    FileTooLarge,
    UnsupportedMedia,
    Conflict,
    Internal,
    /// A display name that looks the same as another member's display name or
    /// username (#574). Its own code, rather than `Conflict`, so the app can
    /// say so on the name field. An app from before it reads an unknown code
    /// as `Internal` and still shows the sentence.
    DisplayNameTaken,
    /// A code for adding a device (#1086) that lets nobody in: made up, run
    /// out, stopped or refused. Its own code, rather than `NotFound`, which is
    /// what a server from before it answers for the whole endpoint.
    DeviceLinkInvalid,
    /// A code for adding a device that something has used already. Apart from
    /// the one above because it means something else: somebody may have read
    /// the code off a screen and got there first.
    DeviceLinkUsed,
}

/// Body of every non-2xx response: `{ "error": { code, message, retry_after_ms } }`.
/// `message` is human-readable and safe to display — never leak internals into it.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ErrorEnvelope {
    pub error: ErrorBody,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ErrorBody {
    pub code: ErrorCode,
    pub message: String,
    #[ts(type = "number | null")]
    pub retry_after_ms: Option<u64>,
}

// ---------------------------------------------------------------------------
// Styling (SPEC §4.5, PROTOCOL §5)
// ---------------------------------------------------------------------------

/// One of the 16 named palette keys in `crate::PALETTE`. The wire carries the
/// *name* (`"azure"`), never a color value — contrast safety is structural.
/// The server validates membership; client-side validation alone is a defect.
// Note: serde serializes single-field tuple structs as the inner value, so this
// travels as a bare string ("azure") with no attribute needed.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ColorKey(pub String);

impl ColorKey {
    /// Membership check against the canonical palette.
    #[must_use]
    pub fn is_valid(&self) -> bool {
        crate::palette::is_valid_color_key(&self.0)
    }
}

/// A name fill: one palette color, or a gradient of any two. The gradient angle
/// is fixed at 92° and is deliberately not on the wire (SPEC §4.5).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "lowercase")]
#[ts(export)]
pub enum Fill {
    Solid { color: ColorKey },
    Gradient { from: ColorKey, to: ColorKey },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum NameEffect {
    None,
    Shimmer,
    Glow,
}

/// How a user renders their own display name (and optionally their message font).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Style {
    /// Must be a member of `crate::FONTS`; server-validated.
    pub font_key: String,
    #[ts(type = "400 | 500 | 700")]
    pub weight: u16,
    pub italic: bool,
    pub fill: Fill,
    pub effect: NameEffect,
    /// Optional message-body font override from the same curated set. This is the
    /// *only* message styling that exists (SPEC §4.5) — no colors, no sizes.
    pub msg_font_key: Option<String>,
}

impl Default for Style {
    fn default() -> Self {
        Self {
            font_key: "geist-sans".into(),
            weight: 500,
            italic: false,
            fill: Fill::Solid {
                color: ColorKey("slate".into()),
            },
            effect: NameEffect::None,
            msg_font_key: None,
        }
    }
}

// ---------------------------------------------------------------------------
// Users and statuses (SPEC §4.6, PROTOCOL §5)
// ---------------------------------------------------------------------------

/// One of a status's short fields (SPEC §4.6, #270): a label the person chose,
/// from the app's suggestions or typed, and what they wrote beside it.
///
/// Both are checked by the server: the label is 1–24 characters and the value
/// 1–80, trimmed, with no control characters (`limits::MAX_STATUS_LABEL_CHARS`,
/// `MAX_STATUS_FIELD_CHARS`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct StatusField {
    pub label: String,
    pub value: String,
}

/// The labels of the three fields a status had before labels were chosen
/// (#270), in the order a card shows them. A field whose label is exactly one
/// of these is also carried under its old key, so apps from before keep
/// reading and saving it (PROTOCOL §5).
pub const STATUS_LABEL_LISTENING: &str = "Listening to";
pub const STATUS_LABEL_READING: &str = "Reading";
pub const STATUS_LABEL_WORKING_ON: &str = "Working on";

/// A user's status: a small card, not a bio field. The away message supersedes
/// `line` when set.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct UserStatus {
    pub line: Option<String>,
    /// The value of the field labelled exactly "Reading", for apps from
    /// before labelled fields (#270, PROTOCOL §5). Filled by the server.
    pub reading: Option<String>,
    /// The value of the field labelled exactly "Listening to" (#270).
    pub listening: Option<String>,
    /// The value of the field labelled exactly "Working on" (#270).
    pub working_on: Option<String>,
    /// Up to three labelled fields, in the order they show (SPEC §4.6, #270).
    ///
    /// A server that knows fields always sends a list, empty when there are
    /// none; an older server leaves it out. On the way in, a list is the whole
    /// set and `reading`, `listening` and `working_on` beside it are ignored.
    /// Null or missing is a save from an app that predates fields: the server
    /// applies its three classic values to the fields with those labels and
    /// keeps every other field (PROTOCOL §5).
    #[serde(default)]
    pub fields: Option<Vec<StatusField>>,
    /// Always null. A status has no picture any more (#269, PROTOCOL §5).
    ///
    /// Kept on the wire so an app from before the removal still reads and
    /// saves statuses: the server accepts an id here and ignores it, checking
    /// and storing nothing. Taking the field out is a later protocol change.
    pub image_id: Option<AttachmentId>,
    /// Always null, like `image_id` and for the same reason (#269).
    ///
    /// Server-owned like `away_since`: whatever a client sends is ignored.
    #[serde(default)]
    pub image_url: Option<String>,
    pub away_message: Option<String>,
    #[ts(type = "number | null")]
    pub away_since: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct User {
    pub id: UserId,
    pub username: String,
    pub display_name: String,
    pub is_host: bool,
    /// A co-host the host named (#424, PROTOCOL §5): everything the host can
    /// do in the app except make or clear co-hosts and act on the host.
    /// Never true for the host. A server from before co-hosts leaves it out,
    /// which reads as false.
    #[serde(default)]
    pub is_cohost: bool,
    pub style: Style,
    pub status: Option<UserStatus>,
    /// Always null. Personal entrance sounds were cut (#974, SPEC §4.1); the
    /// field stays so an older app finds what it always has (PROTOCOL §9).
    pub entrance_sound: Option<String>,
    #[ts(type = "number | null")]
    pub last_seen_at: Option<i64>,
    /// Where their clock is, as a time-zone name like `America/Chicago`, when
    /// they turned on "Show my local time" (#604, SPEC §4.6). Their card says
    /// what time it is for them. Left out when it's off, and by a server from
    /// before it; an app from before it ignores it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub time_zone: Option<String>,
}

// ---------------------------------------------------------------------------
// Auth (PROTOCOL §2)
// ---------------------------------------------------------------------------

/// What an app says it's running on when it signs in and each time it renews
/// (PROTOCOL §2, #1085), so somebody can tell their own sign-ins apart. This
/// is all a server keeps about a device: there is no name, no model, no
/// address and no place, and no field to put one in.
///
/// The phone app on an iPad says `iphone`: it's the iPhone app, and can't
/// reliably tell.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum DeviceKind {
    Windows,
    Mac,
    Linux,
    Iphone,
    Android,
    /// Anything else, and any kind a newer app names that this build doesn't
    /// know: a word the server can't place must never stop somebody signing
    /// in.
    #[serde(other)]
    Other,
}

impl DeviceKind {
    /// The word on the wire, which is also how the database keeps it.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Windows => "windows",
            Self::Mac => "mac",
            Self::Linux => "linux",
            Self::Iphone => "iphone",
            Self::Android => "android",
            Self::Other => "other",
        }
    }

    /// The kind a stored word means; one this build doesn't know is
    /// [`DeviceKind::Other`], as it is on the wire.
    #[must_use]
    pub fn from_word(word: &str) -> Self {
        match word {
            "windows" => Self::Windows,
            "mac" => Self::Mac,
            "linux" => Self::Linux,
            "iphone" => Self::Iphone,
            "android" => Self::Android,
            _ => Self::Other,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RegisterRequest {
    pub invite_code: String,
    pub username: String,
    pub display_name: String,
    pub password: String,
    /// What this app is running on (#1085), for the person's own list of
    /// where they're signed in. Left out by an app from before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub device: Option<DeviceKind>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LoginRequest {
    pub username: String,
    pub password: String,
    /// What this app is running on (#1085), for the person's own list of
    /// where they're signed in. Left out by an app from before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub device: Option<DeviceKind>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AuthResponse {
    pub access_token: String,
    pub refresh_token: String,
    /// Access-token lifetime in seconds.
    #[ts(type = "number")]
    pub expires_in: u64,
    pub user: User,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RefreshRequest {
    pub refresh_token: String,
    /// What this app is running on (#1085), read by `POST /auth/refresh`
    /// alone: it names a sign-in from before this, and one whose app says
    /// something new. Left out, the sign-in keeps what it had.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub device: Option<DeviceKind>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RefreshResponse {
    pub access_token: String,
    pub refresh_token: String,
    #[ts(type = "number")]
    pub expires_in: u64,
}

/// A sign-in of its own for the iPhone's share window (PROTOCOL §2, #820):
/// the refresh token of a new family for the same person, which the window
/// renews with `POST /auth/refresh` like any other. Its own family, so the
/// window and the app never spend each other's token.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ShareSignInResponse {
    pub refresh_token: String,
}

/// First-run setup (PROTOCOL §2.1): creates the host account and names the server.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SetupRequest {
    pub token: String,
    pub server_name: String,
    pub username: String,
    pub display_name: String,
    pub password: String,
    /// What this app is running on (#1085), for the person's own list of
    /// where they're signed in. Left out by an app from before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub device: Option<DeviceKind>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SetupPreview {
    pub valid: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ChangePasswordRequest {
    pub current_password: String,
    pub new_password: String,
}

/// `POST /me/delete` (#650, PROTOCOL §5): delete your own account on this
/// server. The password is asked for so that a borrowed, unlocked phone can't
/// do it.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeleteAccountRequest {
    pub password: String,
    /// "Also delete everything I wrote": messages and the files on them,
    /// reactions, and votes in polls still open. Off, all of that stays and
    /// loses its name. Absent is off.
    #[serde(default)]
    pub everything: bool,
}

/// `POST /users/:id/delete` (#650, PROTOCOL §5): the host deletes the account
/// of somebody they removed, who can't sign in to do it themselves.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeleteRemovedRequest {
    /// The same choice as [`DeleteAccountRequest::everything`], made on the
    /// person's behalf. Absent is off.
    #[serde(default)]
    pub everything: bool,
}

/// `PATCH /me`: absent fields unchanged; `style`/`status` replace whole objects
/// (PROTOCOL §5).
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct UpdateMeRequest {
    pub display_name: Option<String>,
    pub style: Option<Style>,
    pub status: Option<UserStatus>,
    /// Ignored, a string included. Personal entrance sounds were cut (#974);
    /// an app up to 0.5.5 sends `null` here whenever it saves your look.
    pub entrance_sound: Option<String>,
    /// "Show my local time" (#604): a time-zone name turns it on or moves
    /// it, `""` turns it off. Absent or null leaves it as it is, so an app
    /// from before it never turns it off by saving something else.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub time_zone: Option<String>,
}

/// Unauthenticated invite preview (`GET /auth/invite/:code`).
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct InvitePreview {
    pub valid: bool,
    pub server_name: Option<String>,
    #[ts(type = "number | null")]
    pub expires_at: Option<i64>,
}

/// A sign-in link the host made for somebody who forgot their password
/// (`POST /users/:id/sign-in-link`, #581). The code is shown this once: the
/// server keeps only its hash.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SignInLink {
    pub code: String,
    pub user_id: UserId,
    #[ts(type = "number")]
    pub expires_at: i64,
}

/// Unauthenticated preview of a sign-in link (`GET /auth/sign-in-link/:code`).
/// Everything but `valid` is `None` when it doesn't work.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SignInLinkPreview {
    pub valid: bool,
    pub server_name: Option<String>,
    /// The account the link sets a new password for.
    pub username: Option<String>,
    /// Who made it, by display name.
    pub made_by: Option<String>,
    #[ts(type = "number | null")]
    pub expires_at: Option<i64>,
}

/// `POST /auth/sign-in-link`: use a sign-in link to set a new password.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct UseSignInLinkRequest {
    pub code: String,
    pub new_password: String,
    /// What this app is running on (#1085), for the person's own list of
    /// where they're signed in. Left out by an app from before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub device: Option<DeviceKind>,
}

/// Where you're signed in (`GET /me/sign-ins`, PROTOCOL §5, #1085): your own
/// sign-ins on this server that are still going, this one first, then the
/// rest by when each was last used.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SignIns {
    pub sign_ins: Vec<SignIn>,
}

/// One of your own sign-ins.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SignIn {
    pub id: SignInId,
    /// What it's running on, or null for an app that has never said. A newer
    /// server may send a kind this app doesn't know.
    pub device: Option<DeviceKind>,
    #[ts(type = "number")]
    pub signed_in_at: i64,
    /// When its app last renewed, which one that's open does about every 15
    /// minutes.
    #[ts(type = "number")]
    pub last_used_at: i64,
    /// The sign-in this was asked with.
    pub this_one: bool,
}

/// A code that adds another of your own devices (`POST /me/device-link`,
/// PROTOCOL §2, #1086). It works once, for 15 minutes, and does nothing until
/// the device that made it says yes. The server keeps only its hash.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeviceLink {
    /// Eight characters, as a link carries them. People are shown them in two
    /// halves with a dash between, which is ignored wherever a code is read,
    /// as capitals and spaces are.
    pub code: String,
    #[ts(type = "number")]
    pub expires_at: i64,
}

/// Where the newest code this sign-in made has got to
/// (`GET /me/device-link`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "state", rename_all = "lowercase")]
#[ts(export)]
pub enum DeviceLinkState {
    /// Nothing has used it yet.
    Waiting,
    /// A device used it, and the question is whether to let it in.
    Asked {
        /// What it says it's running on. Only what it sent: `number` is what
        /// ties the question to the device in somebody's hand.
        device: DeviceKind,
        /// From 10 to 99, and on both screens.
        number: u8,
    },
    /// Let in, and not here to collect its sign-in yet.
    Approved,
    /// Signed in.
    In,
    /// None to speak of: never made, run out, stopped or refused, or made by
    /// another of your sign-ins.
    Gone,
}

/// `POST /auth/device-link/answer`: the yes or no to a device that used your
/// code. Proved with the refresh token of the sign-in that made it, which isn't
/// spent, so a leaked access token can't become a sign-in of somebody's own.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AnswerDeviceLinkRequest {
    pub refresh_token: String,
    pub code: String,
    pub allow: bool,
}

/// `POST /auth/device-link/claim`: a new device using a code, once.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ClaimDeviceLinkRequest {
    pub code: String,
    /// What it asks `POST /auth/device-link/wait` with from here on: 32 random
    /// bytes as 64 hex characters. The new device makes it, so that when the
    /// reply is lost it can ask again and be known for the same one.
    pub ticket: String,
    /// What it's running on, for the question on the other device, and for the
    /// sign-in it may get.
    pub device: DeviceKind,
}

/// What a new device is told once it has used a code, and told again if it asks
/// again with the same ticket.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DeviceLinkClaim {
    /// The number the other device is showing beside its question.
    pub number: u8,
    pub server_name: String,
    /// Whose account it would be signed in to.
    pub username: String,
    #[ts(type = "number")]
    pub expires_at: i64,
}

/// `POST /auth/device-link/wait`: has anybody said yes yet?
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct WaitDeviceLinkRequest {
    pub ticket: String,
}

/// What a waiting device is told (`POST /auth/device-link/wait`).
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "state", rename_all = "lowercase")]
#[ts(export)]
pub enum DeviceLinkWait {
    Waiting,
    /// The other device said no.
    Refused,
    /// Run out or stopped, or what made it was signed out meanwhile.
    Gone,
    /// Yes: a sign-in of this device's own. The same one again however often
    /// it's asked for, until the code's time is up, in case an answer was lost
    /// on the way.
    In {
        auth: Box<AuthResponse>,
    },
}

/// A sign-in link somebody made for you (`GET /me/sign-in-links`), so one you
/// didn't ask for doesn't go unnoticed. Never the code.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SignInLinkMade {
    pub made_by: UserId,
    #[ts(type = "number")]
    pub made_at: i64,
    #[ts(type = "number")]
    pub expires_at: i64,
    /// When it was used to set a new password.
    #[ts(type = "number | null")]
    pub used_at: Option<i64>,
    /// When it stopped working before then: a newer link, or the person
    /// being removed.
    #[ts(type = "number | null")]
    pub cancelled_at: Option<i64>,
}

// ---------------------------------------------------------------------------
// The server and its rooms (PROTOCOL §3)
// ---------------------------------------------------------------------------

/// `GET /health` (PROTOCOL §9): whether the server is up with its database
/// answering, which release it runs, and the oldest app release it works
/// with. It needs no sign-in, so the app can probe an address before anybody
/// has an account, it tells a host their server is behind the newest release
/// (#314), and it tells an app too old for this server so before the app
/// tries anything that would fail (#793). Every server since 0.2 answers with
/// `ok` and `version`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Health {
    pub ok: bool,
    /// The server's release, like `0.4.4`: the version its image was built as.
    pub version: String,
    /// The oldest app release this server works with, like `0.4.1`
    /// (`linger_core::OLDEST_CLIENT`). The app compares it with its own version and
    /// doesn't connect when it's older (#793); the server never learns which
    /// version an app runs. Always sent; a server from before this field
    /// leaves it out, which the app reads as "any". Named for the client, not
    /// the app: no wire field is named for an app, so none could ever carry
    /// what apps anybody has open (hard rule 2, `privacy.test.ts`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub oldest_client: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ServerInfo {
    pub name: String,
    pub accent_key: Option<ColorKey>,
    pub icon_key: Option<String>,
    pub member_count: u32,
    #[ts(type = "number")]
    pub created_at: i64,
    /// Bytes of uploads this server is holding — everything stored plus
    /// everything mid-upload, because a slot already spoken for is not space
    /// anybody else can have. The status bar draws it (SPEC §5.6).
    #[ts(type = "number")]
    pub storage_used_bytes: u64,
    /// The ceiling those bytes are measured against (`LINGER_POOL_BYTES`).
    #[ts(type = "number")]
    pub storage_limit_bytes: u64,
    /// How many days a file stands before the server sweeps it, or `null`
    /// when no age rule takes files: expiry off, or `when-full` (below).
    /// Starred and pinned files never expire, so this is the answer for
    /// everything else (SPEC §4.10).
    pub file_expiry_days: Option<u32>,
    /// `true` when old files go only once the server needs the room
    /// (`LINGER_FILE_EXPIRY_DAYS=when-full`, the default, #583): nothing goes
    /// while there is room, and past 90% of `storage_limit_bytes` the oldest
    /// nobody starred or pinned go first. `file_expiry_days` is then `null`,
    /// which an app from before reads as "kept for good", the nearest thing it
    /// knows. Always sent; a server from before leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub file_expiry_when_full: Option<bool>,
    /// Whether this server carries voice: its host set `LINGER_VOICE_ADDRESS`
    /// and voice goes through the server (#197). Without it nobody can join
    /// voice here, and the app says so before anybody tries (#306). Always
    /// sent; a server from before this field leaves it out, which the app
    /// reads as "maybe".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub voice: Option<bool>,
    /// Whether this server passes shared screens on (#360, SPEC §4.20):
    /// exactly when it carries voice, since only people in a room's voice
    /// share or watch. A server from before leaves it out, and the app offers
    /// neither Share nor Watch there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screens: Option<bool>,
    /// Whether this server passes a shared screen's sound on too (#736,
    /// SPEC §4.20): exactly when it passes screens on. A server from before
    /// leaves it out, and the app offers no "Share the computer's sound"
    /// there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screen_sound: Option<bool>,
    /// The biggest option a share may be here (#1031, SPEC §4.20): its
    /// host's `LINGER_SCREEN_QUALITY`, `original` (every option) unless set.
    /// The apps offer Share's options only up to it, and send the bigger
    /// frames and rates Best and Original need only to a server that says
    /// it. A server from before leaves it out, and the apps offer Low and
    /// High, sent as they were then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screen_quality: Option<crate::screen::ScreenQuality>,
    /// Whether this server sends phone notifications (SPEC §4.15, #830):
    /// `false` when its host set `LINGER_PUSH=off`. Always sent; a server
    /// from before leaves it out, and the phone app says the server needs an
    /// update before it can notify.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub push: Option<bool>,
    /// The relay this server sends notifications through, when `push` is
    /// on: `https://push.linger.im` unless the host set `LINGER_PUSH_RELAY`.
    /// A phone seals its push address with this relay (PROTOCOL §5, "Phone
    /// notifications"), since only the relay that sealed one can open it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub push_relay: Option<String>,
    /// Whether this server answers a message's link (#993, PROTOCOL §2.2):
    /// its page and `GET /messages/:id`. Always `true` on a server that has
    /// them. A server from before leaves it out, and the app offers no Copy
    /// link there and draws a link shaped like one as any other link.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub message_links: Option<bool>,
    /// What the host alone is told about the machine the server runs on
    /// (#582): its backups and how full its disk is. Left out for everybody
    /// else, co-hosts included, and by a server from before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub health: Option<ServerHealth>,
}

/// The host's view of the machine (#582): only what needs them, said only
/// while it's true. The app turns each into a quiet line at the list's foot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ServerHealth {
    /// Whether the server makes its nightly copy of the database
    /// (`LINGER_BACKUPS`).
    pub backups: bool,
    /// When the newest copy that checked out was made, or `null` before the
    /// first.
    #[ts(type = "number | null")]
    pub last_backup_at: Option<i64>,
    /// The server has run for three days without making a copy that checked
    /// out. Always `false` with backups off.
    pub backup_overdue: bool,
    /// Less than a tenth of the disk under the server's data folder is free.
    pub disk_nearly_full: bool,
    /// Uploads take 90% or more of `storage_limit_bytes`.
    pub file_space_nearly_full: bool,
    /// The bucket the nightly copies also go to (#614,
    /// `LINGER_BACKUP_S3_*`). Left out when the host hasn't named one, and
    /// by a server from before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bucket: Option<BackupBucketHealth>,
}

/// How the copies sent to the host's bucket stand (#614).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BackupBucketHealth {
    /// The bucket's name, as the host set it, so Settings can say where.
    pub name: String,
    /// When the newest copy in the bucket got there, as the bucket says, or
    /// `null` before the server has looked (a few minutes after it starts)
    /// or when no copy has reached it.
    #[ts(type = "number | null")]
    pub last_sent_at: Option<i64>,
    /// The server has run for three days without a copy reaching the
    /// bucket.
    pub overdue: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CreateRoomRequest {
    pub slug: String,
    pub name: String,
    pub topic: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct UpdateRoomRequest {
    pub name: Option<String>,
    pub topic: Option<String>,
    pub position: Option<i32>,
    /// A new message of the day, or `""` to clear it (#464). Left out, it stays
    /// as it is. Setting it also puts a line in the room (`Message::motd`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub motd: Option<String>,
    /// Turn the room's reactions off (`true`) or back on (`false`) (#485).
    /// Left out, they stay as they are. Hidden, not deleted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reactions_off: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct UpdateServerRequest {
    pub name: Option<String>,
    pub accent_key: Option<ColorKey>,
    pub icon_key: Option<String>,
}

/// A room, a DM (SPEC §4.13), or a board (SPEC §4.21).
///
/// One type rather than three, because a DM *is* a room in every way except
/// who it is fanned out to, and a board is a room whose messages open posts
/// and reply in them: same messages, same files, same reactions, same
/// presence. A second type would mean a second code path through every
/// surface that draws a conversation, and the second path is the one
/// somebody forgets.
///
/// An app from before boards can't read `board` (PROTOCOL §9), so the server
/// never sends one to an app that didn't say it knows them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum RoomKind {
    Room,
    Dm,
    Board,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Room {
    pub id: RoomId,
    pub slug: String,
    pub name: String,
    pub topic: Option<String>,
    /// Which of the two this is. A client draws a `Dm` by who is in it, not by
    /// its `slug` or `name` — both are generated for a DM and mean nothing.
    pub kind: RoomKind,
    /// The people in a DM, and `None` for a room.
    ///
    /// `None` rather than "everybody, listed": a room's members are every
    /// account on the server, and putting that list here would be a copy of the
    /// roster that goes stale the moment somebody joins. The absence is the
    /// information.
    pub member_ids: Option<Vec<UserId>>,
    pub position: i32,
    #[ts(type = "number | null")]
    pub archived_at: Option<i64>,
    /// The client compares this to its read marker for the "left off here" line
    /// and the label-weight change. No count is ever computed server-side.
    ///
    /// A message-of-the-day line is never it (`Message::motd`): setting one
    /// doesn't make a room look new to anybody (#464).
    pub last_message_id: Option<MessageId>,
    /// The room's message of the day, when it has one (SPEC §4.1, #464).
    /// Left out when it has none, and by a server from before it, which a
    /// client reads the same way. A DM never has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub motd: Option<Motd>,
    /// `true` when the host turned reactions off here (#485): the room shows
    /// none and takes no new ones. Left out when they're on, by a server from
    /// before the switch, and on every DM, which has no host and is never off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reactions_off: Option<bool>,
    /// `true` on a DM somebody has left (#565, PROTOCOL §3.1). It is a group
    /// whatever its size now, and `POST /dms` never finds it by its people
    /// again, so an app doesn't offer it as "the DM with these people" either.
    /// Left out on every other room and DM, and by a server from before
    /// leaving, which an app reads the same way.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub someone_left: Option<bool>,
    /// The people in this DM whose accounts were deleted (#650, PROTOCOL §5).
    /// Only a one-to-one DM keeps one: a group's is left as it is deleted. Not
    /// in `member_ids`, which is who can read it; this is so the app can call
    /// the DM "Deleted account" rather than "just you". Left out when there are
    /// none, and by a server from before, which an app reads the same way.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub deleted_member_ids: Option<Vec<UserId>>,
    /// `true` on your DM with yourself (#1129, PROTOCOL §3.1). Said rather
    /// than read from `member_ids`, which is only you as well in a DM whose
    /// other person was removed from the server. Left out on everything else.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub yourself: Option<bool>,
}

/// A room's message of the day (SPEC §4.1, #464): what's happening now, set by
/// the host or a co-host and shown whole under the room's header. It is not the
/// topic, which says what the room is about and rarely changes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Motd {
    pub text: String,
    pub set_by: UserId,
    /// When it was set. A client keys "folded away on this device" by it, so
    /// a new message of the day opens again for everybody who folded the last.
    #[ts(type = "number")]
    pub set_at: i64,
}

/// Ask for a DM with these people (PROTOCOL §3.1).
///
/// `user_ids` is everybody *else*: the caller is always a member. The one time
/// they name themselves is alone, for the DM with only them in it (#1129), so
/// a client that lost its list of people can't open that one by accident.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CreateDmRequest {
    pub user_ids: Vec<UserId>,
}

// ---------------------------------------------------------------------------
// Messages (PROTOCOL §4)
// ---------------------------------------------------------------------------

/// One emoji's reactions on a message (SPEC §4.8, #485): drawn as the emoji and
/// `count`, the way Discord and Slack do. A message carries at most
/// `MAX_REACTIONS_PER_MESSAGE` of these, in the order each was first left.
///
/// `key` is the emoji itself (`"👍"`), or `emoji:<id>` for one of the
/// server's own (`CustomEmoji::id`). `user_ids` is in the order people
/// reacted, for the names a pill shows on hover.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReactionGroup {
    pub key: String,
    pub count: u32,
    pub user_ids: Vec<UserId>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Message {
    pub id: MessageId,
    pub room_id: RoomId,
    pub author_id: UserId,
    /// Markdown source, unrendered. Empty string on tombstones.
    pub body: String,
    pub reply_to: Option<MessageId>,
    pub attachments: Vec<Attachment>,
    pub reactions: Vec<ReactionGroup>,
    #[ts(type = "number | null")]
    pub pinned_at: Option<i64>,
    #[ts(type = "number | null")]
    pub edited_at: Option<i64>,
    /// Tombstone marker: deleted messages are kept so reply chains survive.
    #[ts(type = "number | null")]
    pub deleted_at: Option<i64>,
    #[ts(type = "number")]
    pub created_at: i64,
    /// `true` on the line the server writes when somebody sets the room's
    /// message of the day (#464), whose body is the message and whose author is
    /// who set it. Left out on every other message. An app that doesn't know
    /// the field shows it as an ordinary message from them.
    ///
    /// It never makes a room look new, never notifies, and can't be edited.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub motd: Option<bool>,
    /// `true` on the line the server writes when somebody joins the room's
    /// voice and stays (#473): its author is who joined, its body "joined
    /// voice". Left out on every other message, so an app that doesn't know
    /// the field shows it as that person saying "joined voice".
    ///
    /// Like a message-of-the-day line it never makes a room look new, never
    /// notifies, and can't be edited.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub voice_join: Option<bool>,
    /// The poll this message asks (#474), left out on every other message.
    /// Its body is the question and the choices as words, for an app that
    /// doesn't know the field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub poll: Option<Poll>,
    /// On the line written when a poll closes (#474): which poll, and how it
    /// came out. Its body says the same in words. Like a message-of-the-day
    /// line it never makes a room look new, never notifies, and can't be
    /// edited.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub poll_closed: Option<PollClosed>,
    /// `true` on the line the server writes when somebody leaves a group DM
    /// (#565): its author is who left, its body "left". Left out on every
    /// other message, so an app that doesn't know the field shows it as that
    /// person saying "left".
    ///
    /// Like the line saying somebody joined voice it never makes a DM look
    /// new, never notifies, and can't be edited or reacted to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub left: Option<bool>,
    /// `true` on the line the server writes when somebody shares their
    /// screen in the room's voice and keeps sharing (#746): its author is who
    /// shares, its body "shared their screen". Left out on every other
    /// message, so an app that doesn't know the field shows it as that
    /// person saying "shared their screen". An app that knows it says
    /// "is sharing their screen", with Watch, while they still are.
    ///
    /// It never says what is shared (hard rule 2). Like the line saying
    /// somebody joined voice it never makes a room look new, never notifies,
    /// and can't be edited or reacted to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screen_share: Option<bool>,
    /// On a board, the message that opens a post (SPEC §4.21, #987): the
    /// post's title, and its id is the post's id. `""` once the opening is
    /// deleted, so a tombstone still says it opened a post. Left out on every
    /// other message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
    /// On a board, a reply: the message that opens the post it's in (#987).
    /// Left out on every other message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub post_id: Option<MessageId>,
}

/// A post on a board (SPEC §4.21, PROTOCOL §4, #987): the message that opens
/// it, and where it stands in the board's list.
///
/// **It has no count, and must never get one** (AGENTS rule 3): no replies
/// counted, no people. `newest_id` is a position, as a room's
/// `last_message_id` is, which an app compares with `read_id` to make a row
/// bold.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Post {
    /// The message that opens it.
    pub id: MessageId,
    /// Its board.
    pub room_id: RoomId,
    /// `""` once its opening is deleted.
    pub title: String,
    /// Who started it.
    pub author_id: UserId,
    #[ts(type = "number")]
    pub created_at: i64,
    #[ts(type = "number | null")]
    pub pinned_at: Option<i64>,
    /// Its opening was deleted; its replies stay.
    #[ts(type = "number | null")]
    pub deleted_at: Option<i64>,
    /// Its newest message still there: a reply, or `id` while it has none.
    /// What the board's order is by.
    pub newest_id: MessageId,
    pub newest_author_id: UserId,
    #[ts(type = "number")]
    pub newest_at: i64,
    /// Opaque; hand it back as `before`.
    pub cursor: String,
    /// The asker's place in it: the newest message in the post they've read,
    /// or, in a post they've never opened, the newest from before their
    /// account was made, or `null`. Only in answers to `GET`, never in
    /// `post.update`, which goes to everybody: where somebody has read to is
    /// theirs alone.
    //
    // The outer `Option` is whether it was sent at all, the inner one the
    // place, as `CreateInviteRequest::max_uses` reads `null` apart from
    // left out.
    #[serde(
        default,
        deserialize_with = "sent",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub read_id: Option<Option<MessageId>>,
}

/// A poll (SPEC §4.18, #474): a question the host or a co-host asks a room,
/// carried by the message that asks it (`Message::poll`).
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Poll {
    pub question: String,
    /// In the order they were written. A vote names choices by their place
    /// here, which never changes: a poll can't be edited.
    pub choices: Vec<PollChoice>,
    /// People may pick more than one.
    pub multi: bool,
    /// When it closes on its own, if nobody closes it sooner.
    #[ts(type = "number")]
    pub closes_at: i64,
    /// Null while it's open.
    #[ts(type = "number | null")]
    pub closed_at: Option<i64>,
    /// Who closed it, which can only be who asked. Null while it's open, and
    /// when it closed on its own.
    pub closed_by: Option<UserId>,
}

/// One of a poll's choices, and who picked it.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PollChoice {
    pub text: String,
    /// Who picked it, in the order they did. Votes aren't secret. There is
    /// no count: a client that needs one counts these (AGENTS rule 3).
    pub voter_ids: Vec<UserId>,
}

/// The line a room gets when one of its polls closes (#474), so somebody
/// two weeks on sees how it came out without scrolling back to it.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PollClosed {
    /// The poll's message, to jump to.
    pub poll_id: MessageId,
    pub question: String,
    /// The choice, or the choices tied, with the most votes. Empty when
    /// nobody voted.
    pub winners: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CreatePollRequest {
    pub question: String,
    /// Two to ten, each said once.
    pub choices: Vec<String>,
    pub multi: bool,
    /// How long until it closes on its own: one of `POLL_DAYS`.
    pub closes_in_days: u32,
    /// The ask's one-time key, as `CreateMessageRequest::nonce` (#524): the
    /// same rules, and the same week. Sent again with the same key, a poll
    /// that was asked is answered with that poll, and nothing is asked twice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub nonce: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct VoteRequest {
    /// The places of the choices picked, replacing any vote before. Empty
    /// takes the vote back; at most one unless the poll is pick-any.
    pub choices: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CreateMessageRequest {
    pub body: String,
    pub reply_to: Option<MessageId>,
    pub attachment_ids: Option<Vec<AttachmentId>>,
    /// On a board, start a post with this title (SPEC §4.21, #987). Exactly
    /// one of this and `post_id` on a board, and neither anywhere else.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
    /// On a board, reply in the post this message opens (#987).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub post_id: Option<MessageId>,
    /// A one-time key the app makes up for this send, and sends again,
    /// unchanged, with every retry of it (#524). When the same person already
    /// posted with this key in the last week (`limits::NONCE_KEPT_MS`), the
    /// answer is the message saved then, as it is now, and nothing is posted:
    /// a retry of a post whose answer was lost on the way back can't post it
    /// twice. 1–64 letters, digits, `-` or `_` (`limits::MAX_NONCE_CHARS`);
    /// the app sends a UUID.
    ///
    /// Left out, every post is a new message, as before the field. A server
    /// from before it ignores it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub nonce: Option<String>,
}

/// `PATCH /messages/:id`. `body` and `title` may each be left out, but not
/// both: `title` is only for the message that opens a post (#987), and an app
/// from before boards always sends `body`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct EditMessageRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub body: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
}

/// `PUT /rooms/:id/read` body. There is no unread-count endpoint and one must
/// never be added (SPEC §4.2).
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct UpdateReadMarkerRequest {
    pub last_read_id: MessageId,
}

/// `GET /read` response: room id → last read message id.
pub type ReadMap = HashMap<RoomId, MessageId>;

// ---------------------------------------------------------------------------
// Uploads and media (PROTOCOL §6)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Attachment {
    pub id: AttachmentId,
    pub filename: String,
    pub mime: String,
    #[ts(type = "number")]
    pub size_bytes: u64,
    /// Served from a separate origin (ARCHITECTURE §7) — uploads are hostile.
    pub url: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    #[ts(type = "number | null")]
    pub duration_ms: Option<u64>,
    pub blurhash: Option<String>,
    pub poster_url: Option<String>,
    /// An image as it is drawn small, in a conversation or on a media tile
    /// (#382, PROTOCOL §6): a copy 960 px on its longest side, or `url`
    /// itself for a smaller image or an animated GIF. Absent for anything
    /// that isn't an image, from an older server, and for an image from
    /// before copies until the server has made its: draw `url`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub display_url: Option<String>,
    #[ts(type = "number | null")]
    pub starred_at: Option<i64>,
    pub uploader_id: UserId,
    #[ts(type = "number")]
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CreateUploadRequest {
    pub filename: String,
    #[ts(type = "number")]
    pub size_bytes: u64,
    pub mime: String,
}

/// One pre-signed part of a multipart upload.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct UploadPart {
    pub number: u32,
    pub url: String,
}

/// Where and how the client PUTs bytes — directly to the object store, never
/// through the app server (ARCHITECTURE §8).
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct UploadSlot {
    pub upload_id: UploadId,
    pub attachment_id: AttachmentId,
    pub method: String,
    pub url: String,
    pub headers: HashMap<String, String>,
    #[ts(type = "number")]
    pub part_size_bytes: u64,
    pub parts: Option<Vec<UploadPart>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CompletedPart {
    pub number: u32,
    pub etag: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CompleteUploadRequest {
    pub parts: Option<Vec<CompletedPart>>,
}

/// Which part of the media collection an item belongs to (SPEC §4.4).
///
/// The first four come from an upload's stored type (`media::kind_of`). The
/// last two are properties of a message rather than of a file: a `link` is a
/// URL somebody typed, a `pin` is a message the room decided to keep.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum MediaKind {
    Image,
    Video,
    Audio,
    File,
    Link,
    Pin,
}

/// The one line a link renders as (SPEC §5.6): favicon, title, domain. Not a
/// billboard, and never a remote fetch from the reader's machine — the server
/// fetches this once, for everybody, and `icon` arrives as a `data:` URI so
/// looking at a message cannot tell a website who read it.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LinkPreview {
    pub url: String,
    /// Host, minus a leading `www.` — the third of the three things shown.
    pub domain: String,
    /// `None` when the fetch was refused, failed, or found no title. The card
    /// still draws: a domain on its own is an honest link card.
    pub title: Option<String>,
    /// A small `data:` URI, or `None`. Never a remote URL.
    pub icon: Option<String>,
}

/// What the media grid renders: one thing somebody shared, plus the moment it
/// came from, so every item links back to its message (SPEC §4.4).
///
/// Exactly one of `attachment` and `link` is set, decided by `kind`: a `pin`
/// carries neither and leans on `excerpt`. The flat shape is deliberate — the
/// grid sorts and filters over the fields every item has, and only reaches for
/// the payload once it knows which cell it is drawing.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MediaItem {
    pub kind: MediaKind,
    /// Paging cursor and React key: the attachment id for a file, the message
    /// id for a link or a pin. Opaque — hand it back as `before`.
    pub cursor: String,
    /// Who shared it. The uploader for a file, the message's author otherwise.
    pub author_id: UserId,
    #[ts(type = "number")]
    pub created_at: i64,
    pub message_id: Option<MessageId>,
    pub room_id: Option<RoomId>,
    /// Set iff `kind` is image | video | audio | file.
    pub attachment: Option<Attachment>,
    /// Set iff `kind` is link.
    pub link: Option<LinkPreview>,
    /// The message's text, shortened. Present for pins and links, and for a
    /// file posted with a caption.
    pub excerpt: Option<String>,
    /// Starred items sort first and never expire (SPEC §4.4). Only an
    /// attachment can be starred — a link or a pin has no object to keep.
    #[ts(type = "number | null")]
    pub starred_at: Option<i64>,
    /// On a board, the post it's in, so it opens there (#987). Left out
    /// elsewhere.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub post_id: Option<MessageId>,
}

/// `POST /links/preview` body: the URLs a client is about to draw cards for.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct LinkPreviewRequest {
    pub urls: Vec<String>,
}

// ---------------------------------------------------------------------------
// Search (SPEC §4.12, PROTOCOL §6)
// ---------------------------------------------------------------------------

/// One run of the snippet a hit shows, and whether it is what was searched for.
///
/// The snippet arrives already cut into pieces rather than as a string with
/// markers in it, because a marker is a character a message could contain. A
/// client draws the pieces in order and gives the matched ones whatever
/// emphasis the reader's presentation allows — there is nothing to parse and nothing
/// to escape.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SearchSnippetPart {
    pub text: String,
    pub matched: bool,
}

/// One message that matched (SPEC §4.12).
///
/// It is deliberately not a `Message`: a result list shows who, where, when and
/// a few words, and clicking one opens the room and goes to the message, which
/// is the moment the real thing is fetched. Sending the whole message here
/// would mean sending its attachments and reactions for every hit on a page
/// nobody has clicked yet.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SearchHit {
    pub message_id: MessageId,
    pub room_id: RoomId,
    pub author_id: UserId,
    #[ts(type = "number")]
    pub created_at: i64,
    /// Paging cursor: hand it back as `before`. Opaque — do not parse one,
    /// build one, or compare two.
    pub cursor: String,
    /// A few words either side of the match, in order. Empty for a message
    /// that matched only on the name of a file attached to it and said
    /// nothing, which is the one case where there is no text to show.
    pub snippet: Vec<SearchSnippetPart>,
    /// The filenames on the message, when the match was one of them. Lets a
    /// hit say *why* it is a hit when the words are not in the text.
    pub matched_filenames: Vec<String>,
    /// On a board, the post it's in (#987). Left out elsewhere.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub post_id: Option<MessageId>,
    /// That post's title, `""` once it's deleted. Left out elsewhere.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub post_title: Option<String>,
    /// Who started that post (#1002). Left out elsewhere. A post somebody
    /// you blocked started is named by its board, never its title, and
    /// the app keeps the list of who you blocked (PROTOCOL §5, "Block").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub post_author_id: Option<UserId>,
}

// ---------------------------------------------------------------------------
// Presence (SPEC §4.3, PROTOCOL §8) — shared by REST `ready` and the gateway
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum PresenceState {
    #[serde(rename = "in_room")]
    InRoom,
    Around,
    Idle,
    Away,
    Offline,
}

/// Where somebody is, and nothing about what they are doing.
///
/// There was an `activity` field here that carried a resolved foreground
/// application. It is gone (Matt, 2026-08-28 — `docs/decisions.md`): a status
/// is the place to say what you are doing, and it is the place because a person
/// chose to type it. Do not add this field back, and do not add one for a
/// window title — that was never in this type and never will be.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PresenceEntry {
    pub user_id: UserId,
    pub state: PresenceState,
    pub room_id: Option<RoomId>,
    pub away_message: Option<String>,
}

// ---------------------------------------------------------------------------
// Invites, notify rules, export (PROTOCOL §§5, 7)
// ---------------------------------------------------------------------------

/// A server's own emoji (SPEC §4.8, PROTOCOL §5 "Custom emoji", #359): a
/// picture the host or a co-host added, written `:name:` in a message and drawn
/// as the picture by every app on the server. The message keeps the text, so
/// search and export see `:name:`, and a removed emoji reads as its name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CustomEmoji {
    pub id: EmojiId,
    /// Between the colons: `[a-z0-9_]`, 2–32 characters, one per server.
    pub name: String,
    /// The picture, on the media origin like an attachment's (§6).
    pub url: String,
    pub animated: bool,
    pub created_by: UserId,
    #[ts(type = "number")]
    pub created_at: i64,
}

/// `POST /emoji`: a finished upload of the caller's, not on a message, made
/// into an emoji called `name`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CreateEmojiRequest {
    pub name: String,
    pub attachment_id: AttachmentId,
}

/// `PATCH /emoji/:id`: a new name.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RenameEmojiRequest {
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Invite {
    pub code: String,
    pub created_by: UserId,
    #[ts(type = "number | null")]
    pub expires_at: Option<i64>,
    pub max_uses: Option<u32>,
    pub uses: u32,
    #[ts(type = "number | null")]
    pub revoked_at: Option<i64>,
    #[ts(type = "number")]
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CreateInviteRequest {
    pub expires_in_hours: Option<u32>,
    /// How many people can join with the invite. Left out, it is one: invites
    /// are single-use by default (ARCHITECTURE §7). `null` is no limit, which a
    /// host has to ask for. A number is that many.
    //
    // A plain `Option` reads a missing field and `null` as the same `None`,
    // which left no way to ask for no limit (#246). The outer `Option` is
    // whether the field was sent at all; the inner one is the limit.
    #[serde(
        default,
        deserialize_with = "sent",
        skip_serializing_if = "Option::is_none"
    )]
    #[ts(optional)]
    pub max_uses: Option<Option<u32>>,
}

/// Reads a field that was sent, `null` included, as `Some`. With
/// `#[serde(default)]`, a field that was not sent stays `None`.
fn sent<'de, D, T>(de: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(de).map(Some)
}

/// "Always notify me when [person] posts" — per person, per room (`room_id: None`
/// means all rooms). The notification setting people actually want (SPEC §4.2).
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct NotifyRule {
    pub target_user_id: UserId,
    pub room_id: Option<RoomId>,
}

// ---------------------------------------------------------------------------
// Report and block (SPEC §4.15, PROTOCOL §5, T-1605)
// ---------------------------------------------------------------------------

/// `POST /reports`: a message, or a person, for the host to look at. Exactly
/// one of `message_id` and `user_id`; a message names its author itself.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReportRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub message_id: Option<MessageId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub user_id: Option<UserId>,
    /// For the host, up to `MAX_REPORT_NOTE_CHARS`. Blank is none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
}

/// The message a report is about, as it was when it was reported: an edit or
/// a delete afterwards doesn't take away what the host was asked to see.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReportedMessage {
    pub id: MessageId,
    pub room_id: RoomId,
    /// Its words when it was reported.
    pub excerpt: String,
    #[ts(type = "number")]
    pub created_at: i64,
}

/// One open report, as the host sees it (`GET /reports`). There is no count
/// of them anywhere (AGENTS rule 3).
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Report {
    pub id: ReportId,
    pub reporter_id: UserId,
    /// Who it's about: the message's author, or the person named.
    pub user_id: UserId,
    pub message: Option<ReportedMessage>,
    pub note: Option<String>,
    #[ts(type = "number")]
    pub created_at: i64,
}

// ---------------------------------------------------------------------------
// Phone notifications (SPEC §4.15, PROTOCOL §5, #830)
// ---------------------------------------------------------------------------

/// What one phone wants to hear about from this server. Each kind is its own
/// switch; "only when somebody mentions me" is `mentions` alone, and
/// "nothing" is no phone registered at all (`DELETE /push/devices/{id}`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PushSettings {
    /// Somebody names you (`@username`).
    pub mentions: bool,
    /// Somebody writes in a DM or group DM you're in.
    pub dms: bool,
    /// Somebody knocks on your row (SPEC §4.9).
    pub knocks: bool,
    /// Somebody you asked to hear from posts (`notify_rules`, SPEC §4.2).
    pub follows: bool,
    /// Rooms you chose to hear from; every room not listed is off. Never a
    /// DM: `dms` covers those.
    pub rooms: Vec<PushRoom>,
}

/// One room a phone hears from, and how much.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PushRoom {
    pub room_id: RoomId,
    pub choice: PushRoomChoice,
}

/// How much of one room reaches a phone. Off is the room not being listed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum PushRoomChoice {
    /// The first message after an hour with none (`PUSH_WAKE_AFTER_MS`).
    Wakes,
    /// Any message, once a burst: then quiet until the room is opened, or
    /// `PUSH_EVERY_QUIET_MS` has passed.
    Every,
}

/// `POST /push/devices`: a phone asks this server for notifications.
///
/// `refresh_token` says which sign-in the phone is (PROTOCOL §2): signing
/// out of it, or anything that ends it, removes the phone. The rest comes
/// from the phone and the relay, and the server reads none of it but the
/// key: `sealed_token` is the phone's push address locked by the relay, and
/// `public_key` and `auth_secret` are what RFC 8291 encrypts to, base64url.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RegisterPushDeviceRequest {
    pub refresh_token: String,
    pub sealed_token: String,
    /// An uncompressed P-256 point, 65 bytes.
    pub public_key: String,
    /// 16 bytes.
    pub auth_secret: String,
    pub settings: PushSettings,
    /// The app knows boards (#987): only then does the phone hear about
    /// them. Left out is no, which is every app from before boards.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub boards: Option<bool>,
}

/// `PATCH /push/devices/{id}`: new switches, or a new sealed address when
/// Apple or Google gave the phone a new one. Either or both.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct UpdatePushDeviceRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sealed_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub settings: Option<PushSettings>,
    /// Whether the app knows boards (#987). Left out, it stays as it was.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub boards: Option<bool>,
}

/// A phone registered for notifications, as its owner sees it. Its keys and
/// sealed address go in and never come back out.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PushDevice {
    pub id: PushDeviceId,
    pub settings: PushSettings,
}

/// Why a notification was sent: the one switch that let it through.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum PushKind {
    Mention,
    Dm,
    Knock,
    Follow,
    Room,
}

/// What a phone reads once it has decrypted a notification (RFC 8291). The
/// server writes the words, so the phone shows them without asking anybody
/// anything. Nothing outside the encryption says any of it.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PushPayload {
    /// 1. A phone ignores a version it doesn't know.
    pub v: u32,
    pub kind: PushKind,
    /// "Sam in #general", "Sam" for a DM, "Sam knocked".
    pub title: String,
    /// The start of the message, with its formatting taken off.
    pub body: String,
    /// Who wrote, or knocked.
    pub user_id: UserId,
    /// Where to open. Left out for a knock.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub room_id: Option<RoomId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub message_id: Option<MessageId>,
    /// On a board, the post to open it in (#987). Left out elsewhere.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub post_id: Option<MessageId>,
}

/// Which push service a phone's address belongs to (#887): Apple's, for an
/// iPhone build from TestFlight or the App Store; Apple's sandbox, for one
/// run from Xcode; or Google's, for Android.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PushService {
    Apns,
    ApnsSandbox,
    Fcm,
}

/// `POST <relay>/seal` (PROTOCOL §5): a phone hands the relay its push
/// address, straight from Apple or Google, and gets back a token only the
/// relay can open. The phone gives its servers the token, never the address.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SealRequest {
    pub service: PushService,
    /// An APNs device token in hex, or an FCM registration token.
    pub address: String,
}

/// The relay's answer to [`SealRequest`]: the sealed address. A new one every
/// time, even for the same address, so no two servers can tell they reach the
/// same phone.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SealResponse {
    pub token: String,
}

/// What a server sends the relay (`POST <relay>/send`, PROTOCOL §5): an
/// encrypted notification and the sealed address to deliver it to. The relay
/// can't read `payload`, and nothing else here says who or what it's about.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RelaySend {
    /// The phone's sealed push address, as the phone registered it.
    pub token: String,
    /// The RFC 8291 `aes128gcm` body, base64url without padding.
    pub payload: String,
    /// How long Apple or Google may hold it for a phone that's off, in
    /// seconds.
    pub ttl: u32,
    /// A notification with the same `collapse` replaces the one before
    /// instead of stacking. Different for every phone and room, so it says
    /// nothing about which room it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub collapse: Option<String>,
}

// ---------------------------------------------------------------------------
// Export (SPEC §4.11, PROTOCOL §7)
// ---------------------------------------------------------------------------

/// Where an export has got to.
///
/// Building the archive is a background job, because a server with a year of
/// photos in it cannot answer inside one request. `queued` is the moment
/// between the row existing and the task picking it up.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum ExportState {
    Queued,
    Running,
    Complete,
    Failed,
}

/// The answer to `POST /export`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ExportStarted {
    pub job_id: ExportId,
}

/// The answer to `GET /export/:job_id`.
///
/// `url` is on the media origin — the host uploads are served from — so an
/// archive is no more same-origin with the app than an upload is
/// (ARCHITECTURE §7). It appears only once there is something to download;
/// asking before then is not an error, it is `running`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ExportJob {
    pub job_id: ExportId,
    pub state: ExportState,
    /// 0.0–1.0.
    pub progress: f32,
    pub url: Option<String>,
    /// When the server deletes the archive and `url` stops working (unix
    /// ms). Set alongside `url`: an archive is something to download, not
    /// something the server keeps (SPEC §4.11, #504). A server from before
    /// archives expired leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub expires_at: Option<i64>,
}

// ---------------------------------------------------------------------------
// Knock (SPEC §4.9, PROTOCOL §7)
// ---------------------------------------------------------------------------

/// The body of `POST /knock`: who you are nudging.
///
/// There is no message field and there is never going to be one. A knock that
/// carries words is a message, and a message is the thing SPEC §4.9 is trying
/// not to make you write.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct KnockRequest {
    pub target_user_id: UserId,
}

// ---------------------------------------------------------------------------
// Voice relay (SPEC §4.14, PROTOCOL §7, T-1403)
// ---------------------------------------------------------------------------

/// One STUN or TURN server a client should hand its peer connections.
///
/// The shape WebRTC's `RTCIceServer` has, and nothing more. `username` and
/// `credential` are set for TURN and absent for plain STUN; a TURN credential
/// is short-lived (see [`IceServers::ttl_secs`]) and computed, never stored,
/// so there is no account behind it to leak.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct IceServer {
    pub urls: Vec<String>,
    pub username: Option<String>,
    pub credential: Option<String>,
}

/// The answer to `GET /voice/ice`: what to put in a peer connection's ICE
/// configuration right now.
///
/// Empty when the host runs no relay. That is a real deployment — voice then
/// works between machines on one network and nowhere else — so the client
/// joins anyway rather than refusing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct IceServers {
    pub servers: Vec<IceServer>,
    /// How long the TURN credentials in `servers` stay valid from now, in
    /// seconds: a day or a little more, since they hold for the hour (#501).
    /// Zero when there are none. A client asks again on every join, so this
    /// only has to cover one call.
    pub ttl_secs: u64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_envelope_matches_protocol_shape() {
        let env = ErrorEnvelope {
            error: ErrorBody {
                code: ErrorCode::InviteExpired,
                message: "That invite has expired.".into(),
                retry_after_ms: None,
            },
        };
        let json = serde_json::to_value(&env).unwrap();
        assert_eq!(json["error"]["code"], "INVITE_EXPIRED");
        assert!(json["error"]["retry_after_ms"].is_null());
    }

    #[test]
    fn a_device_is_one_word_and_a_new_one_is_still_a_device() {
        for kind in [
            DeviceKind::Windows,
            DeviceKind::Mac,
            DeviceKind::Linux,
            DeviceKind::Iphone,
            DeviceKind::Android,
            DeviceKind::Other,
        ] {
            let json = serde_json::to_string(&kind).unwrap();
            assert_eq!(json, format!("\"{}\"", kind.as_str()));
            assert_eq!(serde_json::from_str::<DeviceKind>(&json).unwrap(), kind);
            assert_eq!(DeviceKind::from_word(kind.as_str()), kind);
        }
        let newer: LoginRequest =
            serde_json::from_str(r#"{"username":"matt","password":"x","device":"watch"}"#).unwrap();
        assert_eq!(newer.device, Some(DeviceKind::Other));
        assert_eq!(DeviceKind::from_word("watch"), DeviceKind::Other);
        let older: LoginRequest =
            serde_json::from_str(r#"{"username":"matt","password":"x"}"#).unwrap();
        assert_eq!(older.device, None);
    }

    #[test]
    fn fill_is_kind_tagged() {
        let solid: Fill = serde_json::from_str(r#"{"kind":"solid","color":"azure"}"#).unwrap();
        assert_eq!(
            solid,
            Fill::Solid {
                color: ColorKey("azure".into())
            }
        );

        let grad = Fill::Gradient {
            from: ColorKey("teal".into()),
            to: ColorKey("violet".into()),
        };
        let json = serde_json::to_value(&grad).unwrap();
        assert_eq!(json["kind"], "gradient");
        assert_eq!(json["from"], "teal");
    }

    #[test]
    fn default_style_is_valid_by_construction() {
        let style = Style::default();
        assert!(crate::is_valid_font_key(&style.font_key));
        if let Fill::Solid { color } = &style.fill {
            assert!(color.is_valid());
        } else {
            panic!("default fill must be solid");
        }
    }

    #[test]
    fn presence_states_serialize_lowercase() {
        assert_eq!(
            serde_json::to_string(&PresenceState::InRoom).unwrap(),
            "\"in_room\""
        );
        assert_eq!(
            serde_json::to_string(&PresenceState::Around).unwrap(),
            "\"around\""
        );
    }
}
