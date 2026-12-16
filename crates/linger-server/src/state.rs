//! Shared application state. Cloned per-request by axum; everything inside is
//! a handle (pools, Arcs), so clones are cheap.

use std::sync::Arc;

use tokio::sync::{Mutex, Semaphore};

use crate::auth::{JwtKeys, PasswordWork, PASSWORD_WORK_WAIT};
use crate::backup::Backups;
use crate::config::{Config, Storage};
use crate::db::Db;
use crate::device_links::DeviceLinks;
use crate::gateway::Gateway;
use crate::ratelimit::RateLimiter;
use crate::setup::SetupState;
use crate::storage::{LocalStore, ObjectStore, S3Store};

#[derive(Clone)]
pub struct AppState {
    pub db: Db,
    pub config: Arc<Config>,
    pub jwt: Arc<JwtKeys>,
    pub limiter: Arc<RateLimiter>,
    pub gateway: Arc<Gateway>,
    pub setup: Arc<SetupState>,
    /// Where uploaded bytes live (ARCHITECTURE §8).
    pub storage: Arc<dyn ObjectStore>,
    /// The same store again, when it is the local one. Only the local backend
    /// runs an upload listener on this server — with S3 the client PUTs at S3 —
    /// so the listener route needs the concrete type, and its absence is how
    /// that route knows it has nothing to do.
    pub local: Option<Arc<LocalStore>>,
    /// How many export archives may build at once, across the whole server.
    /// The per-member limits bound what one person can ask for; this bounds
    /// what everybody asking at once costs the host's disk (`export.rs`).
    pub exports: Arc<Semaphore>,
    /// Turns for argon2id hashing and checking, server-wide (`auth.rs`, #495).
    /// The per-address limits bound one stranger; this bounds everybody at
    /// once, so the memory passwords take has a ceiling.
    pub passwords: Arc<PasswordWork>,
    /// How the nightly copies of the database stand (`crate::backup`, #582):
    /// read from `data/backups/` at startup, kept up to date by the task
    /// that makes them.
    pub backups: Arc<Backups>,
    /// One pass at a time taking the oldest files to make room
    /// (`expiry::keep_room`, #583), so two never pick the same ones.
    pub making_room: Arc<Mutex<()>>,
    /// What sends phone notifications through the relay (`crate::push`,
    /// #830), or `None` when the host set `LINGER_PUSH=off`: then nothing
    /// is ever sent, and no phone's details are kept.
    pub push: Option<Arc<crate::push::Pusher>>,
    /// The codes that add another of somebody's own devices
    /// (`crate::device_links`, #1086). Here and nowhere else: a restart
    /// forgets them, and the person makes another.
    pub device_links: Arc<DeviceLinks>,
}

impl AppState {
    /// Wire everything up: JWT keys from the data dir, setup armed iff the
    /// server has no users yet.
    pub async fn build(db: Db, config: Config) -> anyhow::Result<Self> {
        let jwt = JwtKeys::load_or_generate(&config.data_dir)?;
        let (user_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM users")
            .fetch_one(&db.read)
            .await?;
        let config = Arc::new(config);
        // Only the local backend has a listener on this server, so only the
        // local backend is kept as a concrete handle as well as a trait object.
        let (storage, local): (Arc<dyn ObjectStore>, Option<Arc<LocalStore>>) = match config.storage
        {
            Storage::Local => {
                let local = Arc::new(LocalStore::open(config.clone())?);
                (local.clone(), Some(local))
            }
            Storage::S3 => (Arc::new(S3Store::open(&config)?), None),
        };
        // Who is in each DM, before anything can connect (SPEC §4.13). The `?`
        // is load-bearing: an empty audience index does not fail safe, it makes
        // every DM on the server look like a public room, so a server that
        // cannot read this must not come up at all.
        let gateway = Arc::new(Gateway::new());
        gateway
            .reload_dms(&db.read)
            .await
            .map_err(|_| anyhow::anyhow!("could not load DM membership from the database"))?;
        // Every board, for the same reason (#987): without the list, a board's
        // frames would reach apps from before boards, which can't read them.
        gateway
            .load_boards(&db.read)
            .await
            .map_err(|_| anyhow::anyhow!("could not load the boards from the database"))?;
        gateway.allow_screens(config.screens);
        gateway.screens.keep_to(config.screen_quality);
        gateway.keep_for_resume(config.resume_frames);
        // Voice through this server (#197), the only way it travels (#306). A
        // server told to forward that can't is refused, not quietly left with
        // no voice.
        if let Some(voice) = config.voice_forwarding {
            let address = gateway
                .start_forwarding(voice.bind, voice.public)
                .map_err(|error| {
                    anyhow::anyhow!(
                        "could not start voice forwarding on {}: {error}",
                        voice.bind
                    )
                })?;
            tracing::info!(%address, "voice forwarding is on: clients send voice to this address");
        }

        // The bucket the nightly copies also go to (#614). Opening it makes
        // no network call; a malformed endpoint stops the server here, as a
        // malformed LINGER_S3_ENDPOINT does.
        let bucket = config
            .backup_bucket
            .as_ref()
            .map(crate::storage::BackupBucket::open)
            .transpose()?;
        let backups = Arc::new(
            Backups::new(
                crate::backup::newest(&config.data_dir).await,
                crate::db::now_ms(),
            )
            .with_bucket(bucket),
        );
        // Phone notifications (#830). Off, the server keeps no phone's
        // sealed address or keys: any it had from before go now.
        let push = match &config.push_relay {
            Some(relay) => Some(Arc::new(crate::push::Pusher::new(relay)?)),
            None => {
                let forgotten = crate::repo::push::forget_all(&db.write)
                    .await
                    .map_err(|_| {
                        anyhow::anyhow!("could not clear the phones registered for notifications")
                    })?;
                if forgotten > 0 {
                    tracing::info!(
                        forgotten,
                        "phone notifications are off: forgot the phones registered for them"
                    );
                }
                None
            }
        };
        let passwords = Arc::new(PasswordWork::new(
            config.password_checks_at_once,
            PASSWORD_WORK_WAIT,
        ));
        Ok(Self {
            db,
            config,
            jwt: Arc::new(jwt),
            limiter: Arc::new(RateLimiter::new()),
            gateway,
            setup: Arc::new(SetupState::new(user_count == 0)),
            storage,
            local,
            exports: Arc::new(Semaphore::new(crate::export::BUILDING_AT_ONCE)),
            passwords,
            backups,
            making_room: Arc::new(Mutex::new(())),
            push,
            device_links: Arc::new(DeviceLinks::default()),
        })
    }
}
