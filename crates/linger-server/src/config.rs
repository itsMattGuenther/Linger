//! Server configuration. Environment variables only — a server is configured by
//! its compose file, not a config-file format to document and version.

use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::time::Duration;

use linger_core::limits::{
    DEFAULT_POOL_BYTES, DEFAULT_SIGNUPS_PER_HOUR, MAX_FILE_BYTES, PRESENCE_GRACE_MS,
    PUSH_SEND_WITHIN_MS, RESUME_BUFFER_MAX_FRAMES, SCREEN_ALIVE_MS, SCREEN_SHARE_LINE_AFTER_MS,
    VOICE_JOIN_LINE_AFTER_MS,
};
use linger_core::screen::ScreenQuality;

use crate::auth::{DEFAULT_PASSWORD_CHECKS_AT_ONCE, MAX_PASSWORD_CHECKS_AT_ONCE};

/// Where uploaded objects live (ARCHITECTURE §8).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Storage {
    /// Filesystem under the data dir. Default; correct for a home server.
    Local,
    /// Any S3-compatible endpoint (R2 recommended for cloud: zero egress).
    S3,
}

/// Everything the S3 backend needs, all of it from the environment.
///
/// There is no default that could work: a bucket nobody named is not a bucket,
/// so `LINGER_STORAGE=s3` without these is a startup error rather than a server
/// that boots and then cannot take a single file.
#[derive(Clone)]
pub struct S3Config {
    /// `LINGER_S3_BUCKET`.
    pub bucket: String,
    /// `LINGER_S3_REGION` — default `us-east-1`, which is also what MinIO
    /// answers to. Cloudflare R2 wants `auto`.
    pub region: String,
    /// `LINGER_S3_ENDPOINT` — the S3 API host. Unset means real AWS, and the
    /// endpoint is derived from the region.
    pub endpoint: String,
    /// `LINGER_S3_PATH_STYLE` — `bucket.host` (virtual-host) or `host/bucket`
    /// (path). Defaults to path style when an endpoint is configured, because
    /// that is what MinIO and every other self-hosted implementation expect,
    /// and to virtual-host on real AWS.
    pub path_style: bool,
    /// `LINGER_S3_ACCESS_KEY_ID`.
    pub access_key_id: String,
    /// `LINGER_S3_SECRET_ACCESS_KEY`.
    pub secret_access_key: String,
}

// The secret is a secret. Debug output of `Config` gets logged, and a key that
// only leaks into a log file is still a key that leaked.
impl std::fmt::Debug for S3Config {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("S3Config")
            .field("bucket", &self.bucket)
            .field("region", &self.region)
            .field("endpoint", &self.endpoint)
            .field("path_style", &self.path_style)
            .field("access_key_id", &self.access_key_id)
            .field("secret_access_key", &"<redacted>")
            .finish()
    }
}

/// Where the nightly copy of the database also goes, when the host names a
/// bucket for it (#614): `LINGER_BACKUP_S3_*`, the same settings as
/// `LINGER_S3_*` under their own names, plus where in the bucket the copies
/// go. Its own settings, not the files' bucket, so a host whose files stay on
/// this disk can still send the copies away, and a host on S3 can keep them
/// apart from the files (or point both at one bucket, and the prefix keeps
/// them out of the way).
#[derive(Debug, Clone)]
pub struct BackupBucketConfig {
    /// The bucket, its address and the keys to it.
    pub s3: S3Config,
    /// `LINGER_BACKUP_S3_PREFIX`: where in the bucket the copies go, default
    /// `backups/`. Always ends in `/`; empty means the bucket's top level.
    pub prefix: String,
}

#[derive(Debug, Clone)]
pub struct Config {
    /// `LINGER_DATA_DIR` — holds `linger.db` and `objects/`. Default `./data`.
    pub data_dir: PathBuf,
    /// `LINGER_BIND` — default `0.0.0.0:8420` (the reverse proxy terminates TLS).
    pub bind: SocketAddr,
    /// `LINGER_DOMAIN` — public domain of this server; used in absolute URLs.
    pub domain: Option<String>,
    /// `LINGER_MEDIA_DOMAIN` — the origin uploaded files are served from.
    /// Defaults to `cdn.<LINGER_DOMAIN>`; `None` only when this server has no
    /// domain at all (ARCHITECTURE §7).
    pub media_domain: Option<String>,
    /// `LINGER_STORAGE` — `local` (default) or `s3`.
    pub storage: Storage,
    /// Set iff `storage` is [`Storage::S3`].
    pub s3: Option<S3Config>,
    /// `LINGER_POOL_BYTES` — the storage ceiling for the whole server, default
    /// 50 GB (SPEC §4.10). Accepts a plain byte count or a size like `250GB`.
    pub pool_bytes: u64,
    /// `LINGER_FILE_EXPIRY_DAYS` — what takes a file nobody starred or
    /// pinned (SPEC §4.10, #583): the server needing the room (`when-full`,
    /// the default), an age in days, or nothing (`off`). A starred or pinned
    /// file never goes whatever this says.
    pub file_expiry: FileExpiry,
    /// `LINGER_TURN_SECRET` (+ `LINGER_TURN_URLS`) — the voice relay. `None`
    /// means no relay: somebody on a network that blocks the voice port can't
    /// join a call, and the server says so at startup (SPEC §4.14, T-1403).
    pub turn: Option<TurnConfig>,
    /// `LINGER_VOICE_ADDRESS` (+ `LINGER_VOICE_BIND`): voice forwarding
    /// (#197). `None` means this server carries no voice at all (#306), and
    /// says so at startup and in its info.
    pub voice_forwarding: Option<VoiceForwarding>,
    /// `LINGER_VOICE_ADDRESS` left unset on a server with a domain (#440):
    /// where to listen once the domain's own address has been looked up at
    /// startup, for [`public_address`] to choose from. The host already
    /// pointed the domain at this machine, so that address is where clients
    /// can send voice, and nobody has to type an IP. `None` when an address
    /// is set, when it is `off`, and on a server with no domain.
    pub voice_from_domain: Option<SocketAddr>,
    /// How long somebody stays in a room's voice before the room gets a line
    /// saying they joined (#473): `VOICE_JOIN_LINE_AFTER_MS`. Not an
    /// environment variable; there is nothing for a host to tune. Tests
    /// shorten it rather than wait.
    pub voice_line_after: Duration,
    /// How long a screen share lasts before the room gets a line saying
    /// somebody is sharing (#746): `SCREEN_SHARE_LINE_AFTER_MS`. Not an
    /// environment variable, like `voice_line_after`. Tests shorten it
    /// rather than wait.
    pub share_line_after: Duration,
    /// How long a session's presence outlasts a socket that dropped without
    /// a goodbye, waiting for its app to resume (#654): `PRESENCE_GRACE_MS`.
    /// Not an environment variable, like `voice_line_after`. Tests shorten it
    /// rather than wait.
    pub presence_grace: Duration,
    /// The most frames a session keeps for its app to resume from (#678):
    /// `RESUME_BUFFER_MAX_FRAMES`. Not an environment variable, like
    /// `voice_line_after`. Tests make it small rather than send thousands.
    pub resume_frames: usize,
    /// How often a screen socket is told it's still there and asked back
    /// (#360): `SCREEN_ALIVE_MS`. Not an environment variable, like
    /// `voice_line_after`. Tests shorten it rather than wait.
    pub screen_alive: Duration,
    /// How many typing lines one person gets per board in a burst, and how
    /// fast that refills (#987): `RATE_TYPING_PER_BOARD`. Not an environment
    /// variable, like `voice_line_after`. Tests slow its refill to nothing,
    /// so what they count can't depend on how fast the machine is.
    pub typing_per_board: (u32, u64),
    /// `LINGER_TRUSTED_PROXIES`: whose `X-Forwarded-For` the per-address
    /// limits believe (#495). Default: loopback and private networks.
    pub trusted_proxies: TrustedProxies,
    /// `LINGER_SIGNUPS_PER_HOUR`: how many sign-ups one address may make in
    /// an hour, all at once if need be (#495). Default
    /// [`DEFAULT_SIGNUPS_PER_HOUR`]; `None` (`off`) is no limit per address.
    pub signups_per_hour: Option<u32>,
    /// `LINGER_PASSWORD_CHECKS_AT_ONCE`: how many passwords the server
    /// hashes or checks at the same time (#495). Default
    /// [`DEFAULT_PASSWORD_CHECKS_AT_ONCE`]; each one holds about 19 MB.
    pub password_checks_at_once: usize,
    /// `LINGER_BACKUPS`: whether the server copies its database into
    /// `data/backups/` once a day (`crate::backup`, #582). On unless set to
    /// `off`.
    pub backups: bool,
    /// `LINGER_BACKUP_S3_*`: a bucket each nightly copy is also sent to
    /// (#614). `None`, the default, keeps the copies on this machine.
    pub backup_bucket: Option<BackupBucketConfig>,
    /// `LINGER_SCREENS`: whether people in voice can share their screens
    /// (#360, SPEC §4.20). On unless set to `off`: a host's way to turn it
    /// off without an update, should it ever need to be.
    pub screens: bool,
    /// `LINGER_SCREEN_QUALITY`: the biggest option a share may be (#1031,
    /// SPEC §4.20), and with it what a share may send. Every option
    /// (`original`) unless set: a host on home internet, whose upload a big
    /// share crowds, can keep shares smaller.
    pub screen_quality: ScreenQuality,
    /// `LINGER_PUSH` and `LINGER_PUSH_RELAY`: the relay phone notifications
    /// go through (SPEC §4.15, #830), or `None` when the host set
    /// `LINGER_PUSH=off`. Then the server never contacts a relay, takes no
    /// phone's details, and forgets any it had. On by default, through
    /// [`DEFAULT_PUSH_RELAY`].
    pub push_relay: Option<reqwest::Url>,
    /// How long one message's notifications may take to reach the relay,
    /// waiting for a turn included (#830): `PUSH_SEND_WITHIN_MS`. Not an
    /// environment variable, like `voice_line_after`. Tests shorten it
    /// rather than wait.
    pub push_within: Duration,
}

/// The relay Linger's phone apps are registered with (#887). Only it holds
/// the keys Apple and Google take notifications for the app from.
pub const DEFAULT_PUSH_RELAY: &str = "https://push.linger.im";

/// What takes a shared file nobody starred or pinned (`LINGER_FILE_EXPIRY_DAYS`,
/// SPEC §4.10). The sweeper (`crate::expiry`) does the taking.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileExpiry {
    /// `when-full`, the default (#583): nothing goes while the pool has room.
    /// Past 90% of `LINGER_POOL_BYTES`, the oldest go until it's under 80%.
    /// A year-old photo on a half-empty server stays.
    WhenFull,
    /// A number of days: a file goes that long after it was shared, however
    /// much room there is. The rule before #583, kept for a host who wants it.
    After(u32),
    /// `off`: nothing goes. A full pool refuses new uploads instead.
    Off,
}

impl FileExpiry {
    /// The age rule's days, when there is one.
    #[must_use]
    pub fn days(self) -> Option<u32> {
        match self {
            Self::After(days) => Some(days),
            Self::WhenFull | Self::Off => None,
        }
    }
}

/// Where the voice forwarding server listens, and where clients are told to
/// reach it (#197). One UDP port carries every voice connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VoiceForwarding {
    /// `LINGER_VOICE_BIND`, default `0.0.0.0:3479`.
    pub bind: SocketAddr,
    /// `LINGER_VOICE_ADDRESS`: this server's public IP, with the port if it
    /// isn't the bound one (a router forwarding 3479 to another port, say).
    pub public: SocketAddr,
}

/// The UDP port voice forwarding binds when `LINGER_VOICE_BIND` isn't set.
pub const DEFAULT_VOICE_PORT: u16 = 3479;

/// The relay that lets two people on different networks hear each other
/// (SPEC §4.14, T-1403).
///
/// Nothing about a call passes through Linger's server, but two clients
/// behind two home routers cannot find each other without help: a STUN
/// server tells each its public address, and a TURN server carries the
/// packets when even that is not enough (carrier-grade NAT, a strict office
/// network). Both are coturn, run by the host beside this server. The only
/// thing this server does is hand a member a short-lived password for it,
/// computed from `secret` — which coturn also holds — so nothing is stored
/// and nothing is looked up (see `crate::turn`).
#[derive(Clone, PartialEq, Eq)]
pub struct TurnConfig {
    /// Shared with coturn (`static-auth-secret`). Never logged.
    pub secret: String,
    /// The `turn:` / `stun:` URIs a client is told to use.
    pub urls: Vec<String>,
    /// How long a handed-out password stays valid, at least (`crate::turn`
    /// rounds it up to the hour). coturn checks it whenever an app opens a
    /// relay port with it, and the app asks for one when it joins voice,
    /// not when its connection restarts mid-call, so it has to outlast the
    /// longest call anybody will have.
    pub ttl_secs: u64,
}

// Same reason `S3Config` has one: `Config` is logged, and a relay secret in a
// log file is a relay anybody with the file can use.
impl std::fmt::Debug for TurnConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TurnConfig")
            .field("secret", &"<redacted>")
            .field("urls", &self.urls)
            .field("ttl_secs", &self.ttl_secs)
            .finish()
    }
}

/// Fewer characters than this is a secret somebody typed rather than
/// generated, guarding a relay that is open to the internet on a well-known
/// port. `openssl rand -hex 32` is 64.
pub const MIN_TURN_SECRET_LEN: usize = 16;

/// A day: longer than any call. A few hours would cut a member removed from
/// the server off sooner, but would also leave a relayed call that drops
/// after those hours unable to come back, because a restarted connection
/// opens its relay port with the password from the join (`restart_forward`
/// in the desktop app's voice engine). And all a password can still do is
/// send to this server's own voice port through a few relay ports
/// (deploy/compose.yaml, #501).
pub const DEFAULT_TURN_TTL_SECS: u64 = 24 * 60 * 60;

/// Where to point a client on first run — see [`Config::setup_origin`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupOrigin {
    /// The base URL, with no trailing slash.
    pub url: String,
    /// Whether an *installed* desktop client can reach that URL. False means
    /// http, which only a development build is allowed to talk to.
    pub reachable: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("LINGER_BIND is not a valid socket address: {0}")]
    Bind(String),
    #[error("LINGER_VOICE_BIND is not a valid socket address: {0}")]
    VoiceBind(String),
    #[error("LINGER_VOICE_ADDRESS must be this server's public IP address, optionally with a port, got {0:?}")]
    VoiceAddress(String),
    #[error("LINGER_STORAGE must be 'local' or 's3', got {0:?}")]
    Storage(String),
    #[error("LINGER_STORAGE=s3 needs {0} set")]
    S3Missing(&'static str),
    #[error("LINGER_S3_PATH_STYLE must be 'true' or 'false', got {0:?}")]
    S3PathStyle(String),
    #[error("LINGER_MEDIA_DOMAIN is a bare hostname, not a URL: got {0:?}")]
    MediaDomainNotAHost(String),
    #[error(
        "LINGER_POOL_BYTES is {0:?}. It wants a size: a plain number of bytes, or one \
         with a unit on it like 250GB, 500MB or 2TB."
    )]
    PoolBytes(String),
    #[error(
        "LINGER_FILE_EXPIRY_DAYS is {0:?}. It wants `when-full` (the default: old files go \
         only when the server needs the room), a whole number of days, or `off` to keep \
         every file forever."
    )]
    FileExpiryDays(String),
    #[error(
        "LINGER_POOL_BYTES is {0:?}, which is smaller than the 500 MB one file may be. \
         A server that cannot hold a single upload refuses every one of them."
    )]
    PoolTooSmall(String),
    #[error(
        "LINGER_MEDIA_DOMAIN is {0:?}, which is also LINGER_DOMAIN. Uploaded files are \
         served from their own host so a hostile file cannot touch the app (ARCHITECTURE \
         §7); pointing both names at one origin gives that up. Use cdn.{0} — the default \
         if you leave LINGER_MEDIA_DOMAIN unset."
    )]
    MediaDomainIsAppDomain(String),
    #[error(
        "LINGER_TURN_SECRET is shorter than {MIN_TURN_SECRET_LEN} characters. The relay is \
         open to the internet on a well-known port and this is its only lock; generate one \
         with `openssl rand -hex 32` and give the same value to coturn."
    )]
    TurnSecretShort,
    #[error(
        "LINGER_TURN_SECRET is set but there is no LINGER_DOMAIN and no LINGER_TURN_URLS, so \
         there is no address to hand clients for the relay. Set LINGER_DOMAIN (the relay is \
         `turn:<domain>:3478` by default) or list the URIs in LINGER_TURN_URLS."
    )]
    TurnUrlsUnknown,
    #[error("LINGER_TURN_URLS has an entry that is not a turn:, turns: or stun: URI: {0:?}")]
    TurnUrl(String),
    #[error("LINGER_TURN_URLS is set but LINGER_TURN_SECRET is not; a relay needs both")]
    TurnSecretMissing,
    #[error(
        "LINGER_TRUSTED_PROXIES has {0:?} in it. Each entry is an IP address, a range like \
         100.64.0.0/10, or `private` for loopback and private networks (the default), \
         separated by commas."
    )]
    TrustedProxies(String),
    #[error(
        "LINGER_SIGNUPS_PER_HOUR is {0:?}. It wants how many people may sign up from one \
         address in an hour, a whole number from 1 up (the default is \
         {DEFAULT_SIGNUPS_PER_HOUR}), or `off` for no \
         limit per address. 0 is refused because it reads both ways: nobody, or no limit."
    )]
    SignupsPerHour(String),
    #[error(
        "LINGER_PASSWORD_CHECKS_AT_ONCE is {0:?}. It wants a whole number from 1 to \
         {MAX_PASSWORD_CHECKS_AT_ONCE} (the default is {DEFAULT_PASSWORD_CHECKS_AT_ONCE}). Each password check holds about \
         19 MB of memory and a CPU core while it runs, so 16 at once can take about 300 MB."
    )]
    PasswordChecksAtOnce(String),
    #[error(
        "LINGER_BACKUPS is {0:?}. Leave it out (or write `on`) for the server's nightly \
         copy of its database in data/backups, or write `off` if you back it up another way."
    )]
    Backups(String),
    #[error(
        "LINGER_SCREENS is {0:?}. Leave it out (or write `on`) so people in voice can share \
         their screens, or write `off` to turn that off."
    )]
    Screens(String),
    #[error(
        "LINGER_SCREEN_QUALITY is {0:?}. Leave it out (or write `original`) so people can share \
         at every size up to their screen's own, or write `best` (up to 1440p), `high` (up to \
         1080p) or `low` (720p) to keep shares smaller, and the upload they take with them."
    )]
    ScreenQuality(String),
    #[error(
        "LINGER_PUSH is {0:?}. Leave it out (or write `on`) so phones signed in here get the \
         notifications their owners choose, through {DEFAULT_PUSH_RELAY}, or write `off` so \
         this server never sends any."
    )]
    Push(String),
    #[error(
        "LINGER_PUSH_RELAY is {0:?}. It wants the relay's address, starting https://, with no \
         ? or # part. Leave it out for {DEFAULT_PUSH_RELAY}, the relay Linger's phone apps work \
         with."
    )]
    PushRelay(String),
    #[error(
        "{missing} isn't set, but other LINGER_BACKUP_S3_ settings are. The nightly copy goes \
         to a bucket only when LINGER_BACKUP_S3_BUCKET, LINGER_BACKUP_S3_ACCESS_KEY_ID and \
         LINGER_BACKUP_S3_SECRET_ACCESS_KEY are all set. Set the missing one, or remove the \
         LINGER_BACKUP_S3_ lines to keep the copies on this machine only."
    )]
    BackupS3Missing { missing: &'static str },
    #[error("LINGER_BACKUP_S3_PATH_STYLE must be 'true' or 'false', got {0:?}")]
    BackupS3PathStyle(String),
    #[error(
        "LINGER_BACKUPS is off, but LINGER_BACKUP_S3_BUCKET is set. With backups off there is \
         no nightly copy to send. Remove LINGER_BACKUPS=off to send the copies to the bucket, \
         or remove the LINGER_BACKUP_S3_ lines."
    )]
    BackupS3WithBackupsOff,
}

impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        let data_dir = std::env::var("LINGER_DATA_DIR")
            .map_or_else(|_| PathBuf::from("./data"), PathBuf::from);

        let bind_raw = std::env::var("LINGER_BIND").unwrap_or_else(|_| "0.0.0.0:8420".to_string());
        let bind = bind_raw
            .parse()
            .map_err(|_| ConfigError::Bind(bind_raw.clone()))?;

        let storage = match std::env::var("LINGER_STORAGE").as_deref() {
            Err(_) | Ok("local") => Storage::Local,
            Ok("s3") => Storage::S3,
            Ok(other) => return Err(ConfigError::Storage(other.to_string())),
        };

        let s3 = match storage {
            Storage::Local => None,
            Storage::S3 => Some(Self::s3_from_env()?),
        };

        // An empty one is unset: `.env` hands over a line left blank (#440).
        let domain = std::env::var("LINGER_DOMAIN")
            .ok()
            .filter(|value| !value.trim().is_empty());
        let media_domain =
            media_domain(domain.as_deref(), std::env::var("LINGER_MEDIA_DOMAIN").ok())?;

        let turn = turn_config(
            domain.as_deref(),
            std::env::var("LINGER_TURN_SECRET").ok(),
            std::env::var("LINGER_TURN_URLS").ok(),
        )?;

        let (voice_forwarding, voice_from_domain) = voice_setting(
            std::env::var("LINGER_VOICE_ADDRESS").ok(),
            std::env::var("LINGER_VOICE_BIND").ok(),
        )?
        .with_domain(domain.as_deref());

        let backups = backups(std::env::var("LINGER_BACKUPS").ok())?;

        Ok(Self {
            data_dir,
            bind,
            domain,
            media_domain,
            storage,
            s3,
            pool_bytes: pool_bytes(std::env::var("LINGER_POOL_BYTES").ok())?,
            file_expiry: file_expiry(std::env::var("LINGER_FILE_EXPIRY_DAYS").ok())?,
            turn,
            voice_forwarding,
            voice_from_domain,
            voice_line_after: Duration::from_millis(VOICE_JOIN_LINE_AFTER_MS),
            share_line_after: Duration::from_millis(SCREEN_SHARE_LINE_AFTER_MS),
            presence_grace: Duration::from_millis(PRESENCE_GRACE_MS),
            resume_frames: RESUME_BUFFER_MAX_FRAMES,
            screen_alive: Duration::from_millis(SCREEN_ALIVE_MS),
            typing_per_board: linger_core::limits::RATE_TYPING_PER_BOARD,
            trusted_proxies: trusted_proxies(std::env::var("LINGER_TRUSTED_PROXIES").ok())?,
            signups_per_hour: signups_per_hour(std::env::var("LINGER_SIGNUPS_PER_HOUR").ok())?,
            password_checks_at_once: password_checks_at_once(
                std::env::var("LINGER_PASSWORD_CHECKS_AT_ONCE").ok(),
            )?,
            backups,
            backup_bucket: backup_bucket(|name| std::env::var(name).ok(), backups)?,
            screens: screens(std::env::var("LINGER_SCREENS").ok())?,
            screen_quality: screen_quality(std::env::var("LINGER_SCREEN_QUALITY").ok())?,
            push_relay: push_relay(
                std::env::var("LINGER_PUSH").ok(),
                std::env::var("LINGER_PUSH_RELAY").ok(),
            )?,
            push_within: Duration::from_millis(PUSH_SEND_WITHIN_MS),
        })
    }

    fn s3_from_env() -> Result<S3Config, ConfigError> {
        fn required(name: &'static str) -> Result<String, ConfigError> {
            std::env::var(name)
                .ok()
                .filter(|value| !value.trim().is_empty())
                .ok_or(ConfigError::S3Missing(name))
        }

        let bucket = required("LINGER_S3_BUCKET")?;
        let region = std::env::var("LINGER_S3_REGION").unwrap_or_else(|_| "us-east-1".to_string());
        let endpoint = std::env::var("LINGER_S3_ENDPOINT")
            .ok()
            .filter(|value| !value.trim().is_empty());
        let path_style = match std::env::var("LINGER_S3_PATH_STYLE").as_deref() {
            Ok("true") => true,
            Ok("false") => false,
            Ok(other) => return Err(ConfigError::S3PathStyle(other.to_string())),
            Err(_) => endpoint.is_some(),
        };

        Ok(S3Config {
            bucket,
            region: region.clone(),
            endpoint: endpoint.unwrap_or_else(|| format!("https://s3.{region}.amazonaws.com")),
            path_style,
            access_key_id: required("LINGER_S3_ACCESS_KEY_ID")?,
            secret_access_key: required("LINGER_S3_SECRET_ACCESS_KEY")?,
        })
    }

    /// Path of the one SQLite file that (with `objects/`) is the entire server.
    #[must_use]
    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("linger.db")
    }

    /// Root of locally stored uploads.
    #[must_use]
    pub fn objects_dir(&self) -> PathBuf {
        self.data_dir.join("objects")
    }

    /// Scratch space for uploads on their way through.
    ///
    /// Even with S3, an upload has to touch this disk once: the server cannot
    /// sniff a type or strip EXIF from bytes it has never seen. Parts are
    /// gathered here, cleaned in place, and pushed to the bucket, and nothing
    /// is left behind afterwards.
    #[must_use]
    pub fn staging_dir(&self) -> PathBuf {
        self.data_dir.join("staging")
    }

    /// Where this server is reachable from outside, for URLs it hands the
    /// client (upload slots, attachment links).
    ///
    /// A configured `LINGER_DOMAIN` means the documented deployment has Caddy
    /// terminating TLS in front (ARCHITECTURE §9), so it is `https`. Without
    /// one we are a bare bind address with no name and no certificate, and the
    /// only honest answer is a root-relative URL the client resolves against
    /// whatever address it reached us on.
    #[must_use]
    pub fn public_origin(&self) -> String {
        match &self.domain {
            Some(domain) => format!("https://{domain}"),
            None => String::new(),
        }
    }

    /// Where uploaded files are served from — a different host from the app
    /// (ARCHITECTURE §7 "user content is hostile").
    ///
    /// An upload is somebody else's bytes. Served from the app's own origin it
    /// would be same-origin with the app; served from `cdn.<domain>` it is a
    /// stranger, and a stranger is what it is. `/objects` answers on this host
    /// and nowhere else, and the rest of the server answers everywhere else —
    /// see `routes::media_origin_gate`.
    ///
    /// A server with no `LINGER_DOMAIN` has no second name to use, so it falls
    /// back to the one origin it has. That is honest for a box on a LAN and it
    /// is what every test server runs as; the split needs DNS.
    #[must_use]
    pub fn media_origin(&self) -> String {
        match &self.media_domain {
            Some(domain) => format!("https://{domain}"),
            None => self.public_origin(),
        }
    }

    /// The address to print on first run, and whether an installed client can
    /// actually reach it.
    ///
    /// These are two separate facts because they disagree exactly when it
    /// matters. A shipped desktop build's content-security policy allows
    /// `https` and nothing else, so a server with no `LINGER_DOMAIN` — no
    /// name, no certificate — is unreachable from every installed copy, even
    /// though the server itself runs fine and every test server runs this way.
    /// Printing a link that cannot work, with nothing said about it, is how a
    /// host spends an evening on a problem the server already knew about.
    ///
    /// With no domain the address is `localhost` rather than the bind address:
    /// `0.0.0.0` means "listen on everything" and is not somewhere anybody can
    /// visit, and a development build on the same machine is the one client
    /// that *can* reach a plain-http server. A bind address with a real IP in
    /// it was chosen deliberately, so it is left alone.
    #[must_use]
    pub fn setup_origin(&self) -> SetupOrigin {
        match &self.domain {
            Some(domain) => SetupOrigin {
                url: format!("https://{domain}"),
                reachable: true,
            },
            None => {
                let host = if self.bind.ip().is_unspecified() {
                    format!("localhost:{}", self.bind.port())
                } else {
                    self.bind.to_string()
                };
                SetupOrigin {
                    url: format!("http://{host}"),
                    reachable: false,
                }
            }
        }
    }

    /// The hostname `/objects` is served on, when it is a host of its own.
    #[must_use]
    pub fn media_host(&self) -> Option<&str> {
        self.media_domain.as_deref()
    }

    /// The URL an uploaded object is served from.
    #[must_use]
    pub fn object_url(&self, key: &str) -> String {
        format!("{}/objects/{key}", self.media_origin())
    }
}

/// Read `LINGER_POOL_BYTES`: a plain byte count, or a number with a unit on it.
///
/// The unit is the concession. The default written out is `53687091200`, and a
/// host who wants a quarter of that has to be able to type `250GB` and be
/// right — asking somebody to multiply by 1024 three times to change one
/// number in a compose file is how the number ends up wrong.
///
/// Kept a free function so it can be tested without touching the process
/// environment, which every other test in the workspace is also using.
fn pool_bytes(configured: Option<String>) -> Result<u64, ConfigError> {
    let Some(raw) = configured.filter(|value| !value.trim().is_empty()) else {
        return Ok(DEFAULT_POOL_BYTES);
    };
    let text = raw.trim();
    let upper = text.to_ascii_uppercase();
    // Longest suffix first: `GB` has to win over `B`.
    let (digits, scale) = [
        ("TB", 1u64 << 40),
        ("GB", 1 << 30),
        ("MB", 1 << 20),
        ("KB", 1 << 10),
    ]
    .into_iter()
    .find_map(|(suffix, scale)| upper.strip_suffix(suffix).map(|rest| (rest, scale)))
    .or_else(|| upper.strip_suffix('B').map(|rest| (rest, 1)))
    .unwrap_or((upper.as_str(), 1));

    let count: u64 = digits
        .trim()
        .parse()
        .map_err(|_| ConfigError::PoolBytes(text.to_string()))?;
    let bytes = count
        .checked_mul(scale)
        .ok_or_else(|| ConfigError::PoolBytes(text.to_string()))?;
    // A pool that cannot hold one file is a server that refuses every upload
    // with "storage is full", which reads as a broken server rather than a
    // misconfigured one.
    if bytes < MAX_FILE_BYTES {
        return Err(ConfigError::PoolTooSmall(text.to_string()));
    }
    Ok(bytes)
}

/// Read `LINGER_FILE_EXPIRY_DAYS`: `when-full` (the default), a whole number
/// of days, or off.
///
/// `off` and `0` are the same answer and both are spelled out, because a host
/// turning expiry off should not have to guess which one this build wants.
/// `when-full` is taken with an underscore or none too, since it is typed
/// from memory.
fn file_expiry(configured: Option<String>) -> Result<FileExpiry, ConfigError> {
    let Some(raw) = configured.filter(|value| !value.trim().is_empty()) else {
        return Ok(FileExpiry::WhenFull);
    };
    let text = raw.trim().to_ascii_lowercase();
    match text.as_str() {
        "off" | "never" => return Ok(FileExpiry::Off),
        "when-full" | "when_full" | "whenfull" => return Ok(FileExpiry::WhenFull),
        _ => {}
    }
    match text.parse::<u32>() {
        Ok(0) => Ok(FileExpiry::Off),
        Ok(days) => Ok(FileExpiry::After(days)),
        Err(_) => Err(ConfigError::FileExpiryDays(raw.trim().to_string())),
    }
}

/// Read `LINGER_BACKUPS`: on unless it says `off` (#582).
fn backups(configured: Option<String>) -> Result<bool, ConfigError> {
    let Some(raw) = configured.filter(|value| !value.trim().is_empty()) else {
        return Ok(true);
    };
    let text = raw.trim();
    if text.eq_ignore_ascii_case("off") {
        Ok(false)
    } else if text.eq_ignore_ascii_case("on") {
        Ok(true)
    } else {
        Err(ConfigError::Backups(text.to_string()))
    }
}

/// `LINGER_SCREENS` (#360): on unless `off`, and anything else a startup error.
fn screens(configured: Option<String>) -> Result<bool, ConfigError> {
    let Some(raw) = configured.filter(|value| !value.trim().is_empty()) else {
        return Ok(true);
    };
    let text = raw.trim();
    if text.eq_ignore_ascii_case("off") {
        Ok(false)
    } else if text.eq_ignore_ascii_case("on") {
        Ok(true)
    } else {
        Err(ConfigError::Screens(text.to_string()))
    }
}

/// `LINGER_SCREEN_QUALITY` (#1031): `original` unless set, one of the four
/// options' names in any case, and anything else a startup error.
fn screen_quality(configured: Option<String>) -> Result<ScreenQuality, ConfigError> {
    let Some(raw) = configured.filter(|value| !value.trim().is_empty()) else {
        return Ok(ScreenQuality::Original);
    };
    let text = raw.trim();
    match text.to_ascii_lowercase().as_str() {
        "low" => Ok(ScreenQuality::Low),
        "high" => Ok(ScreenQuality::High),
        "best" => Ok(ScreenQuality::Best),
        "original" => Ok(ScreenQuality::Original),
        _ => Err(ConfigError::ScreenQuality(text.to_string())),
    }
}

/// `LINGER_PUSH` and `LINGER_PUSH_RELAY` (#830): the relay, unless push is
/// `off`. Anything but `on` or `off` is a startup error, and so is a relay
/// that isn't an `https` address: a notification is encrypted, but the
/// sealed address beside it shouldn't cross a network in the open either.
fn push_relay(
    configured: Option<String>,
    relay: Option<String>,
) -> Result<Option<reqwest::Url>, ConfigError> {
    if let Some(raw) = configured.filter(|value| !value.trim().is_empty()) {
        let text = raw.trim();
        if text.eq_ignore_ascii_case("off") {
            return Ok(None);
        }
        if !text.eq_ignore_ascii_case("on") {
            return Err(ConfigError::Push(text.to_string()));
        }
    }
    let raw = relay
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_PUSH_RELAY.to_string());
    let text = raw.trim();
    // An address and nothing else: a query, a fragment or a password would
    // swallow the `/send` added after it (#890).
    match reqwest::Url::parse(text) {
        Ok(url)
            if url.scheme() == "https"
                && url.host_str().is_some()
                && url.query().is_none()
                && url.fragment().is_none()
                && url.username().is_empty()
                && url.password().is_none() =>
        {
            Ok(Some(url))
        }
        _ => Err(ConfigError::PushRelay(text.to_string())),
    }
}

/// Read `LINGER_BACKUP_S3_*` (#614) through `read`, which answers one
/// variable's value: off unless something is set, then all three of the
/// bucket and its keys, or a startup error naming the one that's missing.
/// A setting left blank in `.env` counts as unset (#440).
fn backup_bucket(
    read: impl Fn(&str) -> Option<String>,
    backups: bool,
) -> Result<Option<BackupBucketConfig>, ConfigError> {
    const NAMES: [&str; 7] = [
        "LINGER_BACKUP_S3_BUCKET",
        "LINGER_BACKUP_S3_ACCESS_KEY_ID",
        "LINGER_BACKUP_S3_SECRET_ACCESS_KEY",
        "LINGER_BACKUP_S3_ENDPOINT",
        "LINGER_BACKUP_S3_REGION",
        "LINGER_BACKUP_S3_PATH_STYLE",
        "LINGER_BACKUP_S3_PREFIX",
    ];
    let value = |name: &str| {
        read(name)
            .map(|raw| raw.trim().to_string())
            .filter(|text| !text.is_empty())
    };
    if NAMES.iter().all(|name| value(name).is_none()) {
        return Ok(None);
    }
    let required =
        |name: &'static str| value(name).ok_or(ConfigError::BackupS3Missing { missing: name });
    let bucket = required("LINGER_BACKUP_S3_BUCKET")?;
    let access_key_id = required("LINGER_BACKUP_S3_ACCESS_KEY_ID")?;
    let secret_access_key = required("LINGER_BACKUP_S3_SECRET_ACCESS_KEY")?;
    if !backups {
        return Err(ConfigError::BackupS3WithBackupsOff);
    }
    let region = value("LINGER_BACKUP_S3_REGION").unwrap_or_else(|| "us-east-1".to_string());
    let endpoint = value("LINGER_BACKUP_S3_ENDPOINT");
    let path_style = match value("LINGER_BACKUP_S3_PATH_STYLE").as_deref() {
        Some("true") => true,
        Some("false") => false,
        Some(other) => return Err(ConfigError::BackupS3PathStyle(other.to_string())),
        None => endpoint.is_some(),
    };
    Ok(Some(BackupBucketConfig {
        s3: S3Config {
            bucket,
            region: region.clone(),
            endpoint: endpoint.unwrap_or_else(|| format!("https://s3.{region}.amazonaws.com")),
            path_style,
            access_key_id,
            secret_access_key,
        },
        prefix: backup_prefix(value("LINGER_BACKUP_S3_PREFIX").as_deref()),
    }))
}

/// `LINGER_BACKUP_S3_PREFIX` as a key prefix: `backups/` when unset, no
/// leading slash (S3 keys don't start with one), always a trailing one, and
/// `/` alone for the bucket's top level.
fn backup_prefix(configured: Option<&str>) -> String {
    let Some(text) = configured else {
        return "backups/".to_string();
    };
    let inner = text.trim_matches('/');
    if inner.is_empty() {
        String::new()
    } else {
        format!("{inner}/")
    }
}

/// Read `LINGER_SIGNUPS_PER_HOUR`: a whole number of sign-ups, or off.
///
/// A community that sends one invite to a crowd can have hundreds of people
/// arrive from one address: a school, an office, or a phone network that puts
/// many customers behind one (#538). The host knows whether that's coming, so
/// the host can raise it, as far as `off`.
///
/// Unlike `LINGER_FILE_EXPIRY_DAYS`, `0` isn't another way to write `off`.
/// Zero days of keeping a file can only mean "don't sweep"; zero sign-ups an
/// hour reads just as well as "nobody", which is the opposite. The server
/// refuses it and says which word to use, rather than guess.
fn signups_per_hour(configured: Option<String>) -> Result<Option<u32>, ConfigError> {
    let Some(raw) = configured.filter(|value| !value.trim().is_empty()) else {
        return Ok(Some(DEFAULT_SIGNUPS_PER_HOUR));
    };
    let text = raw.trim();
    if text.eq_ignore_ascii_case("off") {
        return Ok(None);
    }
    match text.parse::<u32>() {
        Ok(0) | Err(_) => Err(ConfigError::SignupsPerHour(text.to_string())),
        Ok(count) => Ok(Some(count)),
    }
}

/// Read `LINGER_PASSWORD_CHECKS_AT_ONCE`: how many argon2id hashes and
/// checks may run at once (`auth::PasswordWork`).
///
/// This is the knob for the machine, not for the crowd: each one holds about
/// 19 MB and a core while it runs, so the most passwords can cost is this
/// times 19 MB. More than the machine has cores finishes none of them
/// sooner. There is no `off`: no ceiling is what let anybody fill the memory
/// with sign-in attempts (#495). [`MAX_PASSWORD_CHECKS_AT_ONCE`] bounds a typo.
fn password_checks_at_once(configured: Option<String>) -> Result<usize, ConfigError> {
    let Some(raw) = configured.filter(|value| !value.trim().is_empty()) else {
        return Ok(DEFAULT_PASSWORD_CHECKS_AT_ONCE);
    };
    let text = raw.trim();
    text.parse::<usize>()
        .ok()
        .filter(|count| (1..=MAX_PASSWORD_CHECKS_AT_ONCE).contains(count))
        .ok_or_else(|| ConfigError::PasswordChecksAtOnce(text.to_string()))
}

/// `LINGER_TRUSTED_PROXIES`: the connections whose `X-Forwarded-For` the
/// server believes, for the per-address limits on sign-in and sign-up
/// (`auth::client_ip`, #495).
///
/// The default is loopback and private networks, the word `private`: that is
/// how the shipped Caddy container reaches the server, over Docker's network.
/// A proxy anywhere else, such as Caddy on another machine reaching this one
/// over Tailscale (100.64.0.0/10), has to be listed, or everybody behind it
/// counts as the proxy and shares one allowance. Setting the variable replaces
/// the default, so `private,100.64.0.0/10` keeps it and adds Tailscale.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrustedProxies(Vec<ProxyRange>);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProxyRange {
    /// IPv4 loopback and private ranges, IPv6 loopback and unique local. Not
    /// CGNAT or link-local: those are where people arrive from on Tailscale
    /// and on a LAN with no router, so trusting them is the host's choice.
    Private,
    /// One address, or a range: the first `prefix` bits of `network`.
    Net { network: IpAddr, prefix: u8 },
}

impl Default for TrustedProxies {
    fn default() -> Self {
        Self(vec![ProxyRange::Private])
    }
}

impl TrustedProxies {
    /// Whether a connection from `ip` is a proxy whose `X-Forwarded-For` is
    /// believed. An IPv4 address arriving as IPv6 (`::ffff:a.b.c.d`) counts
    /// as the IPv4 one.
    #[must_use]
    pub fn trusts(&self, ip: IpAddr) -> bool {
        let ip = ip.to_canonical();
        self.0.iter().any(|range| match *range {
            ProxyRange::Private => match ip {
                IpAddr::V4(v4) => v4.is_loopback() || v4.is_private(),
                IpAddr::V6(v6) => v6.is_loopback() || v6.is_unique_local(),
            },
            ProxyRange::Net { network, prefix } => match (network, ip) {
                (IpAddr::V4(net), IpAddr::V4(ip)) => {
                    let mask = u32::MAX.checked_shl(32 - u32::from(prefix)).unwrap_or(0);
                    u32::from(net) & mask == u32::from(ip) & mask
                }
                (IpAddr::V6(net), IpAddr::V6(ip)) => {
                    let mask = u128::MAX.checked_shl(128 - u32::from(prefix)).unwrap_or(0);
                    u128::from(net) & mask == u128::from(ip) & mask
                }
                _ => false,
            },
        })
    }
}

/// Read `LINGER_TRUSTED_PROXIES`. Unset is [`TrustedProxies::default`].
fn trusted_proxies(configured: Option<String>) -> Result<TrustedProxies, ConfigError> {
    configured.map_or_else(|| Ok(TrustedProxies::default()), |raw| raw.parse())
}

/// Comma-separated addresses, ranges like `100.64.0.0/10`, and `private`.
/// Nothing at all (a line left blank in `.env`) is the default.
impl std::str::FromStr for TrustedProxies {
    type Err = ConfigError;

    fn from_str(raw: &str) -> Result<Self, ConfigError> {
        let mut ranges = Vec::new();
        for entry in raw
            .split(',')
            .map(str::trim)
            .filter(|entry| !entry.is_empty())
        {
            let refused = || ConfigError::TrustedProxies(entry.to_string());
            if entry.eq_ignore_ascii_case("private") {
                ranges.push(ProxyRange::Private);
                continue;
            }
            let (address, prefix) = match entry.split_once('/') {
                Some((address, prefix)) => (address, Some(prefix)),
                None => (entry, None),
            };
            let network: IpAddr = address.trim().parse().map_err(|_| refused())?;
            let network = network.to_canonical();
            let widest = if network.is_ipv4() { 32 } else { 128 };
            let prefix = match prefix {
                None => widest,
                Some(prefix) => prefix
                    .trim()
                    .parse::<u8>()
                    .ok()
                    .filter(|prefix| *prefix <= widest)
                    .ok_or_else(refused)?,
            };
            ranges.push(ProxyRange::Net { network, prefix });
        }
        if ranges.is_empty() {
            return Ok(Self::default());
        }
        Ok(Self(ranges))
    }
}

/// Work out the media origin's hostname: what was asked for, or `cdn.` in
/// front of the app's domain.
///
/// Kept a free function so it can be tested without touching the process
/// environment, which every other test in the workspace is also using.
fn media_domain(
    domain: Option<&str>,
    configured: Option<String>,
) -> Result<Option<String>, ConfigError> {
    let app = domain.map(|d| d.trim().trim_end_matches('/').to_ascii_lowercase());

    let Some(raw) = configured.filter(|value| !value.trim().is_empty()) else {
        // The default is a subdomain of the app's, because one extra DNS record
        // pointing at the same machine is the whole setup cost.
        return Ok(app.map(|domain| format!("cdn.{domain}")));
    };

    let media = raw.trim().trim_end_matches('/').to_ascii_lowercase();
    // A hostname, not a URL: it is compared against the `Host` header of every
    // request, and `https://cdn.example` never equals a `Host` header.
    if media.contains("://") || media.contains('/') || media.contains(':') {
        return Err(ConfigError::MediaDomainNotAHost(media));
    }
    if app.as_deref() == Some(media.as_str()) {
        return Err(ConfigError::MediaDomainIsAppDomain(media));
    }
    Ok(Some(media))
}

/// The relay's addresses when the host has not listed them: coturn on the
/// server's own name, on the standard port, over UDP and TCP, plus STUN on
/// the same. TCP is there for the networks that eat UDP; it is slower and
/// ICE will not pick it unless it has to.
/// What `LINGER_VOICE_ADDRESS` says, with `LINGER_VOICE_BIND`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VoiceSetting {
    /// Unset: the address comes from the domain at startup (#440), and voice
    /// is forwarded on this bind.
    FromDomain(SocketAddr),
    /// `off`: no voice, on purpose.
    Off,
    /// An address, with the bind.
    At(VoiceForwarding),
}

impl VoiceSetting {
    /// Into [`Config::voice_forwarding`] and [`Config::voice_from_domain`].
    /// With no domain there is nothing to look up, and no voice.
    fn with_domain(self, domain: Option<&str>) -> (Option<VoiceForwarding>, Option<SocketAddr>) {
        match self {
            Self::At(voice) => (Some(voice), None),
            Self::Off => (None, None),
            Self::FromDomain(bind) => (None, domain.map(|_| bind)),
        }
    }
}

/// `LINGER_VOICE_ADDRESS` and `LINGER_VOICE_BIND` into a [`VoiceSetting`].
/// The address has to be an IP: it goes into every offer as the one place
/// clients send voice, and a name would need resolving on every client in a
/// way SDP doesn't allow. Unset, the server looks its own domain up once at
/// startup instead (#440).
fn voice_setting(
    address: Option<String>,
    bind: Option<String>,
) -> Result<VoiceSetting, ConfigError> {
    let bind = match bind.filter(|value| !value.trim().is_empty()) {
        Some(raw) => raw
            .parse()
            .map_err(|_| ConfigError::VoiceBind(raw.clone()))?,
        None => SocketAddr::from(([0, 0, 0, 0], DEFAULT_VOICE_PORT)),
    };
    let Some(address) = address.filter(|value| !value.trim().is_empty()) else {
        return Ok(VoiceSetting::FromDomain(bind));
    };
    let address = address.trim();
    if address.eq_ignore_ascii_case("off") {
        return Ok(VoiceSetting::Off);
    }
    let public = match address.parse::<SocketAddr>() {
        Ok(public) => public,
        Err(_) => match address.parse::<IpAddr>() {
            Ok(ip) => SocketAddr::new(ip, bind.port()),
            Err(_) => return Err(ConfigError::VoiceAddress(address.to_string())),
        },
    };
    if public.ip().is_unspecified() {
        return Err(ConfigError::VoiceAddress(address.to_string()));
    }
    Ok(VoiceSetting::At(VoiceForwarding { bind, public }))
}

/// Where clients send voice, from the addresses the server's domain looked
/// up to (#440): the first public IPv4, or failing that the first public
/// IPv6. A private, loopback or link-local address is only reachable from
/// one network, so it is never chosen: a server whose name points at one is
/// on a LAN, or its DNS isn't pointed at it yet.
pub fn public_address(found: impl IntoIterator<Item = IpAddr>) -> Option<IpAddr> {
    let public: Vec<IpAddr> = found.into_iter().filter(|ip| is_public(*ip)).collect();
    public
        .iter()
        .find(|ip| ip.is_ipv4())
        .or_else(|| public.first())
        .copied()
}

/// Where clients send voice, from what `domain` looks up to (#440), or
/// `None` and a warning saying why there's no voice. Looked up once, at
/// startup: a host who points the name somewhere new restarts the server, as
/// they would after changing any setting.
pub async fn voice_from_domain(domain: &str, bind: SocketAddr) -> Option<VoiceForwarding> {
    let found: Vec<IpAddr> = match tokio::net::lookup_host((domain, bind.port())).await {
        Ok(found) => found.map(|address| address.ip()).collect(),
        Err(error) => {
            tracing::warn!(
                %domain, %error,
                "Couldn't look LINGER_DOMAIN up to work out where voice goes, so this server \
                 carries no voice until it restarts and can. Point the name at this machine, \
                 or set LINGER_VOICE_ADDRESS to its public IP address — see docs/host-guide.md."
            );
            return None;
        }
    };
    let Some(ip) = public_address(found.iter().copied()) else {
        tracing::warn!(
            %domain, addresses = ?found,
            "LINGER_DOMAIN points only at addresses one local network can reach, so this \
             server carries no voice. Set LINGER_VOICE_ADDRESS to the public IP address people \
             reach it at — see docs/host-guide.md."
        );
        return None;
    };
    tracing::info!(
        %domain, %ip,
        "voice goes to the address LINGER_DOMAIN points at. Set LINGER_VOICE_ADDRESS to send it \
         somewhere else, or to off for no voice."
    );
    Some(VoiceForwarding {
        bind,
        public: SocketAddr::new(ip, bind.port()),
    })
}

fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            // 100.64.0.0/10 is a carrier's own network (carrier-grade NAT).
            let carrier = a == 100 && (b & 0xC0) == 64;
            !(v4.is_unspecified()
                || v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_multicast()
                || carrier)
        }
        IpAddr::V6(v6) => {
            let first = v6.segments()[0];
            // fc00::/7 is a network's own (unique local), fe80::/10 one link's.
            let local = (first & 0xFE00) == 0xFC00 || (first & 0xFFC0) == 0xFE80;
            !(v6.is_unspecified() || v6.is_loopback() || v6.is_multicast() || local)
        }
    }
}

fn default_turn_urls(domain: &str) -> Vec<String> {
    vec![
        format!("stun:{domain}:3478"),
        format!("turn:{domain}:3478?transport=udp"),
        format!("turn:{domain}:3478?transport=tcp"),
    ]
}

/// `LINGER_TURN_SECRET` and `LINGER_TURN_URLS` into a [`TurnConfig`], or
/// `None` when neither is set.
///
/// Half a relay is refused rather than guessed at: URIs without a secret is a
/// relay nobody can use, and a secret without any address to hand out is a
/// lock with no door. A short secret is refused too — see
/// [`MIN_TURN_SECRET_LEN`].
fn turn_config(
    domain: Option<&str>,
    secret: Option<String>,
    urls: Option<String>,
) -> Result<Option<TurnConfig>, ConfigError> {
    let secret = secret.filter(|value| !value.trim().is_empty());
    let urls = urls.filter(|value| !value.trim().is_empty());
    let Some(secret) = secret else {
        return match urls {
            Some(_) => Err(ConfigError::TurnSecretMissing),
            None => Ok(None),
        };
    };
    if secret.chars().count() < MIN_TURN_SECRET_LEN {
        return Err(ConfigError::TurnSecretShort);
    }
    let urls = match urls {
        Some(list) => {
            let parsed: Vec<String> = list
                .split(',')
                .map(str::trim)
                .filter(|entry| !entry.is_empty())
                .map(str::to_string)
                .collect();
            if let Some(bad) = parsed.iter().find(|entry| {
                !(entry.starts_with("turn:")
                    || entry.starts_with("turns:")
                    || entry.starts_with("stun:"))
            }) {
                return Err(ConfigError::TurnUrl(bad.clone()));
            }
            if parsed.is_empty() {
                return Err(ConfigError::TurnUrlsUnknown);
            }
            parsed
        }
        None => match domain {
            Some(domain) => default_turn_urls(domain),
            None => return Err(ConfigError::TurnUrlsUnknown),
        },
    };
    Ok(Some(TurnConfig {
        secret,
        urls,
        ttl_secs: DEFAULT_TURN_TTL_SECS,
    }))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    const SECRET: &str = "correct horse battery staple";

    #[test]
    fn no_relay_is_none_and_half_a_relay_is_refused() {
        assert_eq!(
            turn_config(Some("linger.example"), None, None).unwrap(),
            None
        );
        assert!(matches!(
            turn_config(Some("linger.example"), None, Some("turn:x:3478".into())),
            Err(ConfigError::TurnSecretMissing)
        ));
        assert!(matches!(
            turn_config(None, Some(SECRET.into()), None),
            Err(ConfigError::TurnUrlsUnknown)
        ));
        assert!(matches!(
            turn_config(Some("linger.example"), Some("short".into()), None),
            Err(ConfigError::TurnSecretShort)
        ));
    }

    #[test]
    fn a_domain_alone_gives_the_standard_relay_addresses() {
        let turn = turn_config(Some("linger.example"), Some(SECRET.into()), None)
            .unwrap()
            .unwrap();
        assert_eq!(
            turn.urls,
            vec![
                "stun:linger.example:3478",
                "turn:linger.example:3478?transport=udp",
                "turn:linger.example:3478?transport=tcp",
            ]
        );
        assert_eq!(turn.ttl_secs, DEFAULT_TURN_TTL_SECS);
        assert_eq!(turn.secret, SECRET);
    }

    #[test]
    fn listed_urls_win_and_are_checked() {
        let turn = turn_config(
            Some("linger.example"),
            Some(SECRET.into()),
            Some(" turns:relay.example:5349 , stun:relay.example:3478 ".into()),
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            turn.urls,
            vec!["turns:relay.example:5349", "stun:relay.example:3478"]
        );
        assert!(matches!(
            turn_config(
                None,
                Some(SECRET.into()),
                Some("https://relay.example".into())
            ),
            Err(ConfigError::TurnUrl(_))
        ));
    }

    #[test]
    fn the_secret_never_reaches_a_log_line() {
        let turn = turn_config(Some("linger.example"), Some(SECRET.into()), None)
            .unwrap()
            .unwrap();
        let shown = format!("{turn:?}");
        assert!(!shown.contains(SECRET));
        assert!(shown.contains("<redacted>"));
    }

    /// A server's settings as they are with nothing set, under a domain and
    /// a media domain when given; other modules' tests use it too.
    pub(crate) fn config(domain: Option<&str>, media: Option<&str>) -> Config {
        Config {
            data_dir: PathBuf::from("/tmp/linger"),
            bind: "0.0.0.0:8420".parse().unwrap(),
            domain: domain.map(str::to_string),
            media_domain: media_domain(domain, media.map(str::to_string)).unwrap(),
            storage: Storage::Local,
            s3: None,
            pool_bytes: DEFAULT_POOL_BYTES,
            file_expiry: FileExpiry::WhenFull,
            turn: None,
            voice_forwarding: None,
            voice_from_domain: None,
            voice_line_after: Duration::from_millis(VOICE_JOIN_LINE_AFTER_MS),
            share_line_after: Duration::from_millis(SCREEN_SHARE_LINE_AFTER_MS),
            presence_grace: Duration::from_millis(PRESENCE_GRACE_MS),
            resume_frames: RESUME_BUFFER_MAX_FRAMES,
            screen_alive: Duration::from_millis(SCREEN_ALIVE_MS),
            typing_per_board: linger_core::limits::RATE_TYPING_PER_BOARD,
            trusted_proxies: TrustedProxies::default(),
            signups_per_hour: Some(DEFAULT_SIGNUPS_PER_HOUR),
            password_checks_at_once: DEFAULT_PASSWORD_CHECKS_AT_ONCE,
            backups: true,
            backup_bucket: None,
            screens: true,
            screen_quality: linger_core::screen::ScreenQuality::Original,
            push_relay: None,
            push_within: Duration::from_millis(PUSH_SEND_WITHIN_MS),
        }
    }

    fn ip(raw: &str) -> IpAddr {
        raw.parse().unwrap()
    }

    #[test]
    fn unset_voice_comes_from_the_domain_and_off_is_none_at_all() {
        let bind: SocketAddr = "0.0.0.0:3479".parse().unwrap();
        assert_eq!(
            voice_setting(None, None).unwrap(),
            VoiceSetting::FromDomain(bind)
        );
        assert_eq!(
            voice_setting(Some("  ".into()), Some("0.0.0.0:4000".into())).unwrap(),
            VoiceSetting::FromDomain("0.0.0.0:4000".parse().unwrap())
        );
        assert_eq!(
            voice_setting(None, None)
                .unwrap()
                .with_domain(Some("linger.example")),
            (None, Some(bind))
        );
        // No domain, nothing to look up: no voice, as before (#306).
        assert_eq!(
            voice_setting(None, None).unwrap().with_domain(None),
            (None, None)
        );
        for off in ["off", "OFF", " Off "] {
            assert_eq!(
                voice_setting(Some(off.into()), None)
                    .unwrap()
                    .with_domain(Some("linger.example")),
                (None, None)
            );
        }
    }

    #[test]
    fn a_set_voice_address_wins_over_the_domain() {
        let (voice, from_domain) = voice_setting(Some("203.0.113.7".into()), None)
            .unwrap()
            .with_domain(Some("linger.example"));
        assert_eq!(from_domain, None);
        let voice = voice.unwrap();
        assert_eq!(voice.public, "203.0.113.7:3479".parse().unwrap());
        assert_eq!(voice.bind, "0.0.0.0:3479".parse().unwrap());
        assert_eq!(
            voice_setting(Some("203.0.113.7:4000".into()), None).unwrap(),
            VoiceSetting::At(VoiceForwarding {
                bind: "0.0.0.0:3479".parse().unwrap(),
                public: "203.0.113.7:4000".parse().unwrap(),
            })
        );
        assert!(matches!(
            voice_setting(Some("linger.example".into()), None),
            Err(ConfigError::VoiceAddress(_))
        ));
        assert!(matches!(
            voice_setting(Some("0.0.0.0".into()), None),
            Err(ConfigError::VoiceAddress(_))
        ));
    }

    #[test]
    fn the_domain_gives_its_first_public_address_ipv4_first() {
        assert_eq!(
            public_address([ip("10.0.0.5"), ip("203.0.113.7"), ip("198.51.100.1")]),
            Some(ip("203.0.113.7"))
        );
        assert_eq!(
            public_address([ip("2606:4700::6810:1"), ip("203.0.113.7")]),
            Some(ip("203.0.113.7"))
        );
        assert_eq!(
            public_address([ip("2606:4700::6810:1")]),
            Some(ip("2606:4700::6810:1"))
        );
    }

    #[test]
    fn a_domain_pointing_somewhere_only_one_network_reaches_gives_nothing() {
        for local in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.9",
            "192.168.1.20",
            "169.254.0.1",
            "100.64.12.1",
            "0.0.0.0",
            "::1",
            "fd12:3456::1",
            "fe80::1",
        ] {
            assert_eq!(public_address([ip(local)]), None, "{local}");
        }
        assert_eq!(public_address([]), None);
    }

    #[tokio::test]
    async fn the_domain_is_looked_up_once_and_a_local_answer_gives_no_voice() {
        // An address written as the name looks up to itself, with no DNS.
        let bind: SocketAddr = "0.0.0.0:3479".parse().unwrap();
        let voice = voice_from_domain("203.0.113.7", bind).await.unwrap();
        assert_eq!(voice.public, "203.0.113.7:3479".parse().unwrap());
        assert_eq!(voice.bind, bind);
        assert_eq!(voice_from_domain("192.168.1.20", bind).await, None);
        // `.invalid` never resolves (RFC 2606).
        assert_eq!(voice_from_domain("linger.invalid", bind).await, None);
    }

    #[test]
    fn a_domain_prints_an_address_an_installed_client_can_reach() {
        let origin = config(Some("linger.example"), None).setup_origin();
        assert_eq!(origin.url, "https://linger.example");
        assert!(origin.reachable);
    }

    #[test]
    fn no_domain_prints_localhost_rather_than_the_bind_address() {
        // `0.0.0.0` means "listen on everything" and is not somewhere anybody
        // can visit, so printing it sends a host looking for a problem in the
        // wrong place. A development build on this machine can reach
        // localhost, and it is the only client that can reach plain http.
        let origin = config(None, None).setup_origin();
        assert_eq!(origin.url, "http://localhost:8420");
        assert!(!origin.reachable);
    }

    #[test]
    fn a_bind_address_somebody_chose_is_left_alone() {
        let mut config = config(None, None);
        config.bind = "192.168.1.50:9000".parse().unwrap();
        let origin = config.setup_origin();
        assert_eq!(origin.url, "http://192.168.1.50:9000");
        assert!(!origin.reachable);
    }

    #[test]
    fn files_are_served_from_their_own_host_by_default() {
        let config = config(Some("linger.example"), None);
        assert_eq!(config.public_origin(), "https://linger.example");
        assert_eq!(config.media_origin(), "https://cdn.linger.example");
        assert_eq!(
            config.object_url("ab/cd/abcd"),
            "https://cdn.linger.example/objects/ab/cd/abcd"
        );
    }

    #[test]
    fn a_host_can_name_the_media_origin_itself() {
        let config = config(Some("linger.example"), Some("Files.Example "));
        assert_eq!(config.media_host(), Some("files.example"));
        assert_eq!(config.media_origin(), "https://files.example");
    }

    #[test]
    fn a_server_with_no_domain_has_one_origin_and_relative_urls() {
        let config = config(None, None);
        assert_eq!(config.media_host(), None);
        assert_eq!(config.object_url("ab/cd/abcd"), "/objects/ab/cd/abcd");
    }

    #[test]
    fn serving_files_from_the_app_origin_is_refused() {
        let err =
            media_domain(Some("linger.example"), Some("LINGER.example".to_string())).unwrap_err();
        assert!(matches!(err, ConfigError::MediaDomainIsAppDomain(_)));
    }

    #[test]
    fn a_url_where_a_hostname_belongs_is_refused() {
        for wrong in ["https://cdn.linger.example", "cdn.linger.example/files"] {
            assert!(
                matches!(
                    media_domain(Some("linger.example"), Some(wrong.to_string())),
                    Err(ConfigError::MediaDomainNotAHost(_))
                ),
                "{wrong} should not be accepted"
            );
        }
    }

    #[test]
    fn a_pool_size_can_be_written_the_way_a_person_would_write_it() {
        assert_eq!(pool_bytes(None).unwrap(), DEFAULT_POOL_BYTES);
        assert_eq!(
            pool_bytes(Some("  ".to_string())).unwrap(),
            DEFAULT_POOL_BYTES
        );
        assert_eq!(pool_bytes(Some("2TB".to_string())).unwrap(), 2 * (1 << 40));
        assert_eq!(
            pool_bytes(Some("250gb".to_string())).unwrap(),
            250 * (1 << 30)
        );
        assert_eq!(
            pool_bytes(Some("800 MB".to_string())).unwrap(),
            800 * (1 << 20)
        );
        assert_eq!(
            pool_bytes(Some("53687091200".to_string())).unwrap(),
            DEFAULT_POOL_BYTES
        );
    }

    #[test]
    fn a_pool_size_that_is_not_a_size_is_a_startup_error() {
        // The last one overflows the multiply rather than the parse, which is
        // the case a `checked_mul` is there for.
        for wrong in ["fifty gigs", "50 GiB", "-1", "99999999TB"] {
            assert!(
                matches!(
                    pool_bytes(Some(wrong.to_string())),
                    Err(ConfigError::PoolBytes(_))
                ),
                "{wrong:?} should not be accepted"
            );
        }
    }

    #[test]
    fn a_pool_too_small_for_one_file_is_refused() {
        assert!(matches!(
            pool_bytes(Some("100MB".to_string())),
            Err(ConfigError::PoolTooSmall(_))
        ));
    }

    #[test]
    fn push_goes_through_linger_s_relay_unless_turned_off() {
        let relay = |on: Option<&str>, relay: Option<&str>| {
            push_relay(on.map(str::to_string), relay.map(str::to_string))
        };
        let default = relay(None, None).unwrap().unwrap();
        assert_eq!(default.as_str(), "https://push.linger.im/");
        assert_eq!(relay(Some(" on "), Some("")).unwrap(), Some(default));
        assert_eq!(relay(Some("OFF"), None).unwrap(), None);
        // Off wins over an address: nothing is sent anywhere.
        assert_eq!(
            relay(Some("off"), Some("https://relay.example")).unwrap(),
            None
        );
        assert_eq!(
            relay(None, Some("https://relay.example/push"))
                .unwrap()
                .unwrap()
                .as_str(),
            "https://relay.example/push"
        );
        assert!(matches!(
            relay(Some("yes"), None),
            Err(ConfigError::Push(_))
        ));
        for bad in [
            "http://relay.example",
            "relay.example",
            "https://",
            "ftp://relay.example",
            "https://relay.example?key=x",
            "https://relay.example/push#here",
            "https://me:secret@relay.example",
        ] {
            assert!(
                matches!(relay(None, Some(bad)), Err(ConfigError::PushRelay(_))),
                "{bad}"
            );
        }
    }

    #[test]
    fn screens_are_on_unless_turned_off() {
        assert!(screens(None).unwrap());
        assert!(screens(Some(" ".to_string())).unwrap());
        assert!(screens(Some("On".to_string())).unwrap());
        assert!(!screens(Some("off".to_string())).unwrap());
        assert!(matches!(
            screens(Some("sometimes".to_string())),
            Err(ConfigError::Screens(_))
        ));
    }

    #[test]
    fn screen_quality_is_every_option_unless_kept_smaller() {
        assert_eq!(screen_quality(None).unwrap(), ScreenQuality::Original);
        assert_eq!(
            screen_quality(Some(" ".to_string())).unwrap(),
            ScreenQuality::Original
        );
        assert_eq!(
            screen_quality(Some("low".to_string())).unwrap(),
            ScreenQuality::Low
        );
        assert_eq!(
            screen_quality(Some(" High ".to_string())).unwrap(),
            ScreenQuality::High
        );
        assert_eq!(
            screen_quality(Some("BEST".to_string())).unwrap(),
            ScreenQuality::Best
        );
        assert_eq!(
            screen_quality(Some("original".to_string())).unwrap(),
            ScreenQuality::Original
        );
        for wrong in ["4k", "medium", "off", "1440p"] {
            assert!(matches!(
                screen_quality(Some(wrong.to_string())),
                Err(ConfigError::ScreenQuality(_))
            ));
        }
    }

    #[test]
    fn backups_are_on_unless_turned_off() {
        assert!(backups(None).unwrap());
        assert!(backups(Some(" ".to_string())).unwrap());
        assert!(backups(Some("on".to_string())).unwrap());
        assert!(!backups(Some("OFF".to_string())).unwrap());
        assert!(matches!(
            backups(Some("nightly".to_string())),
            Err(ConfigError::Backups(_))
        ));
    }

    /// `backup_bucket` reading from a list instead of the environment.
    fn bucket_from(
        pairs: &[(&str, &str)],
        backups: bool,
    ) -> Result<Option<BackupBucketConfig>, ConfigError> {
        let pairs: Vec<(String, String)> = pairs
            .iter()
            .map(|(name, value)| ((*name).to_string(), (*value).to_string()))
            .collect();
        backup_bucket(
            |wanted| {
                pairs
                    .iter()
                    .find(|(name, _)| name == wanted)
                    .map(|(_, value)| value.clone())
            },
            backups,
        )
    }

    const WHOLE_BUCKET: [(&str, &str); 3] = [
        ("LINGER_BACKUP_S3_BUCKET", "linger-backups"),
        ("LINGER_BACKUP_S3_ACCESS_KEY_ID", "key"),
        ("LINGER_BACKUP_S3_SECRET_ACCESS_KEY", "secret"),
    ];

    #[test]
    fn the_backup_bucket_is_off_unless_named() {
        assert!(bucket_from(&[], true).unwrap().is_none());
        // Lines left blank in .env are unset (#440).
        let blank: Vec<(&str, &str)> = WHOLE_BUCKET.iter().map(|(name, _)| (*name, " ")).collect();
        assert!(bucket_from(&blank, true).unwrap().is_none());
    }

    #[test]
    fn a_whole_backup_bucket_gets_the_s3_defaults_and_its_own_prefix() {
        let bucket = bucket_from(&WHOLE_BUCKET, true).unwrap().unwrap();
        assert_eq!(bucket.s3.bucket, "linger-backups");
        assert_eq!(bucket.s3.region, "us-east-1");
        assert_eq!(bucket.s3.endpoint, "https://s3.us-east-1.amazonaws.com");
        assert!(!bucket.s3.path_style);
        assert_eq!(bucket.prefix, "backups/");

        let mut with_endpoint = WHOLE_BUCKET.to_vec();
        with_endpoint.push((
            "LINGER_BACKUP_S3_ENDPOINT",
            "https://abc.r2.cloudflarestorage.com",
        ));
        with_endpoint.push(("LINGER_BACKUP_S3_REGION", "auto"));
        let bucket = bucket_from(&with_endpoint, true).unwrap().unwrap();
        assert_eq!(bucket.s3.endpoint, "https://abc.r2.cloudflarestorage.com");
        assert_eq!(bucket.s3.region, "auto");
        assert!(
            bucket.s3.path_style,
            "an endpoint means path style, as for files"
        );
    }

    #[test]
    fn a_half_filled_backup_bucket_is_a_startup_error_naming_what_is_missing() {
        for missing in WHOLE_BUCKET.map(|(name, _)| name) {
            let rest: Vec<(&str, &str)> = WHOLE_BUCKET
                .iter()
                .copied()
                .filter(|(name, _)| *name != missing)
                .collect();
            let err = bucket_from(&rest, true).unwrap_err();
            assert!(
                matches!(err, ConfigError::BackupS3Missing { missing: named } if named == missing),
                "{err}"
            );
            assert!(err.to_string().starts_with(missing), "{err}");
        }
        // Even a lone endpoint or prefix means the host meant to set one up.
        let err = bucket_from(&[("LINGER_BACKUP_S3_PREFIX", "linger/")], true).unwrap_err();
        assert!(matches!(
            err,
            ConfigError::BackupS3Missing {
                missing: "LINGER_BACKUP_S3_BUCKET"
            }
        ));
    }

    #[test]
    fn a_backup_bucket_with_backups_off_is_refused() {
        assert!(matches!(
            bucket_from(&WHOLE_BUCKET, false),
            Err(ConfigError::BackupS3WithBackupsOff)
        ));
        // With nothing set, backups off is just backups off.
        assert!(bucket_from(&[], false).unwrap().is_none());
    }

    #[test]
    fn the_backup_buckets_secret_never_reaches_a_log_line() {
        let mut keys = WHOLE_BUCKET.to_vec();
        keys.retain(|(name, _)| *name != "LINGER_BACKUP_S3_SECRET_ACCESS_KEY");
        keys.push(("LINGER_BACKUP_S3_SECRET_ACCESS_KEY", SECRET));
        let mut config = config(None, None);
        config.backup_bucket = bucket_from(&keys, true).unwrap();
        let shown = format!("{config:?}");
        assert!(shown.contains("linger-backups"));
        assert!(!shown.contains(SECRET));
    }

    #[test]
    fn a_backup_bucket_path_style_is_true_or_false() {
        let mut odd = WHOLE_BUCKET.to_vec();
        odd.push(("LINGER_BACKUP_S3_PATH_STYLE", "yes"));
        assert!(matches!(
            bucket_from(&odd, true),
            Err(ConfigError::BackupS3PathStyle(_))
        ));
    }

    #[test]
    fn the_backup_prefix_is_a_folder_in_the_bucket() {
        assert_eq!(backup_prefix(None), "backups/");
        assert_eq!(backup_prefix(Some("linger")), "linger/");
        assert_eq!(backup_prefix(Some("/linger/db/")), "linger/db/");
        assert_eq!(backup_prefix(Some("/")), "");
    }

    #[test]
    fn expiry_defaults_to_when_full_and_takes_days_or_off() {
        assert_eq!(file_expiry(None).unwrap(), FileExpiry::WhenFull);
        assert_eq!(
            file_expiry(Some(" ".to_string())).unwrap(),
            FileExpiry::WhenFull
        );
        for full in ["when-full", "WHEN-FULL", "when_full", "whenfull"] {
            assert_eq!(
                file_expiry(Some(full.to_string())).unwrap(),
                FileExpiry::WhenFull,
                "{full}"
            );
        }
        assert_eq!(
            file_expiry(Some("365".to_string())).unwrap(),
            FileExpiry::After(365)
        );
        for off in ["off", "OFF", "never", "0"] {
            assert_eq!(
                file_expiry(Some(off.to_string())).unwrap(),
                FileExpiry::Off,
                "{off}"
            );
        }
        assert!(matches!(
            file_expiry(Some("a year".to_string())),
            Err(ConfigError::FileExpiryDays(_))
        ));
    }

    fn trusts(proxies: &TrustedProxies, ip: &str) -> bool {
        proxies.trusts(ip.parse().unwrap())
    }

    #[test]
    fn trusted_proxies_unset_or_blank_are_loopback_and_private_networks() {
        for unset in [None, Some(String::new()), Some(" , ".to_string())] {
            let proxies = trusted_proxies(unset).unwrap();
            assert_eq!(proxies, TrustedProxies::default());
            for proxy in [
                "127.0.0.1",
                "10.1.2.3",
                "172.18.0.3",
                "192.168.1.2",
                "::1",
                "fd00::2",
            ] {
                assert!(trusts(&proxies, proxy), "{proxy}");
            }
            for stranger in [
                "100.64.1.2",
                "169.254.1.2",
                "fe80::2",
                "203.0.113.7",
                "2001:db8::7",
            ] {
                assert!(!trusts(&proxies, stranger), "{stranger}");
            }
        }
    }

    #[test]
    fn trusted_proxies_take_addresses_ranges_and_the_word_private() {
        // Caddy on a VPS reaching this machine over Tailscale, and Docker's
        // network as before.
        let proxies = trusted_proxies(Some("private, 100.64.0.0/10".into())).unwrap();
        assert!(trusts(&proxies, "100.64.1.2"));
        assert!(trusts(&proxies, "100.127.255.254"));
        assert!(trusts(&proxies, "::ffff:100.64.1.2"));
        assert!(trusts(&proxies, "172.18.0.3"));
        assert!(!trusts(&proxies, "100.128.0.1"));
        assert!(!trusts(&proxies, "203.0.113.7"));

        // Setting it replaces the default: no `private`, no private networks.
        let proxies = trusted_proxies(Some("100.64.0.0/10".into())).unwrap();
        assert!(trusts(&proxies, "100.64.1.2"));
        assert!(!trusts(&proxies, "172.18.0.3"));

        // One address is just that address; IPv6 ranges work the same way.
        let proxies = trusted_proxies(Some("203.0.113.7,2001:db8:1::/48".into())).unwrap();
        assert!(trusts(&proxies, "203.0.113.7"));
        assert!(!trusts(&proxies, "203.0.113.8"));
        assert!(trusts(&proxies, "2001:db8:1:2::9"));
        assert!(!trusts(&proxies, "2001:db8:2::9"));
        assert!(!trusts(&proxies, "::ffff:203.0.113.8"));
    }

    #[test]
    fn a_trusted_proxy_that_is_not_an_address_or_a_range_is_refused() {
        for bad in [
            "proxy.example.com",
            "100.64.0.0/33",
            "fd00::/129",
            "10.0.0.0/eight",
            "private,10.0.0.0/",
            "100.64.0.0/10 nope",
        ] {
            let refused = trusted_proxies(Some(bad.into())).unwrap_err();
            assert!(matches!(refused, ConfigError::TrustedProxies(_)), "{bad}");
            assert!(refused.to_string().contains("LINGER_TRUSTED_PROXIES"));
        }
    }

    #[test]
    fn signups_per_hour_default_to_sixty_and_take_a_number_or_off() {
        for unset in [None, Some(String::new()), Some("  ".to_string())] {
            assert_eq!(signups_per_hour(unset).unwrap(), Some(60));
        }
        assert_eq!(signups_per_hour(Some("500".into())).unwrap(), Some(500));
        assert_eq!(signups_per_hour(Some(" 1 ".into())).unwrap(), Some(1));
        for off in ["off", "OFF", " Off "] {
            assert_eq!(signups_per_hour(Some(off.into())).unwrap(), None, "{off}");
        }
    }

    #[test]
    fn signups_per_hour_refuse_zero_and_anything_not_a_count() {
        for bad in ["0", "-5", "60/hour", "lots", "never", "1.5", "99999999999"] {
            let refused = signups_per_hour(Some(bad.into())).unwrap_err();
            assert!(matches!(refused, ConfigError::SignupsPerHour(_)), "{bad}");
            let said = refused.to_string();
            assert!(said.contains("LINGER_SIGNUPS_PER_HOUR"), "{said}");
            assert!(said.contains("`off`"), "{said}");
        }
    }

    #[test]
    fn password_checks_at_once_default_to_four_and_take_one_to_the_most() {
        for unset in [None, Some(String::new())] {
            assert_eq!(password_checks_at_once(unset).unwrap(), 4);
        }
        assert_eq!(password_checks_at_once(Some("1".into())).unwrap(), 1);
        assert_eq!(password_checks_at_once(Some(" 16 ".into())).unwrap(), 16);
        assert_eq!(
            password_checks_at_once(Some(MAX_PASSWORD_CHECKS_AT_ONCE.to_string())).unwrap(),
            MAX_PASSWORD_CHECKS_AT_ONCE
        );
    }

    #[test]
    fn password_checks_at_once_refuse_zero_off_and_too_many() {
        let too_many = (MAX_PASSWORD_CHECKS_AT_ONCE + 1).to_string();
        for bad in ["0", "off", "-1", "four", "2.5", too_many.as_str()] {
            let refused = password_checks_at_once(Some(bad.into())).unwrap_err();
            assert!(
                matches!(refused, ConfigError::PasswordChecksAtOnce(_)),
                "{bad}"
            );
            let said = refused.to_string();
            assert!(said.contains("LINGER_PASSWORD_CHECKS_AT_ONCE"), "{said}");
            assert!(said.contains("19 MB"), "{said}");
        }
    }
}
