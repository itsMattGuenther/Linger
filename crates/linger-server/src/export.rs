//! Full export (SPEC §4.11, PROTOCOL §7, T-801).
//!
//! **This is the anti-lock-in guarantee, so it is deliberately not clever.**
//! Any member can ask for the whole server at any time — no host approval, no
//! gatekeeping — and what comes back is a zip a person can open on any machine
//! with no software from this project: `Open me.html` and a page per room for
//! any browser (#585, `page.rs`), the same rooms as markdown and as JSON
//! (`json.rs`), the files themselves in `media/`, and an index. Nothing in it
//! needs Linger to read.
//!
//! Three shapes decide how it is built:
//!
//! - **A background job, not a request.** A server with a year of photos cannot
//!   answer inside one HTTP request, so `POST /export` writes a row, spawns a
//!   task and hands back an id. The row *is* the job: progress lives in the
//!   database, not in memory, so a job interrupted by a restart is a row the
//!   next start marks failed (`recover`) rather than a client polling a job
//!   that no longer exists.
//! - **One archive per member, for a week.** Asking again deletes the previous
//!   archive's bytes first, removing the member deletes it, and the sweeper
//!   takes it a week after it finished (#504). Otherwise a server accumulates
//!   a complete copy of itself per member, and the feature that is supposed to
//!   protect a host fills their disk instead. For the same reason an export the
//!   disk can't hold is refused before it starts.
//! - **One archive builds at a time, server-wide.** The per-member limits do
//!   not stop twenty members asking in the same minute, and every archive being
//!   built holds a copy of what it carries in scratch — twice over on S3, where
//!   the files are downloaded before they are zipped. So jobs wait their turn in
//!   `queued`, which the client already shows as work in progress.
//! - **The zip is written on a blocking thread.** `zip` is synchronous and an
//!   archive is hundreds of megabytes; writing it on the reactor would stall
//!   every other connection (AGENTS.md: never block the reactor).
//!
//! Times in the archive are UTC and say so. The server does not know what
//! timezone a reader is in, and quietly writing its own would be worse than
//! naming the one it used.

use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};

use linger_core::limits::CUSTOM_REACTION_PREFIX;
use linger_core::wire::{ExportJob, ExportState, Message, Room, RoomKind, User};
use linger_core::{ExportId, MessageId, RoomId, UserId};
use sqlx::{Row, SqliteConnection, SqlitePool};

use crate::config::{Config, Storage};
use crate::db::now_ms;
use crate::error::ApiError;
use crate::state::AppState;
use crate::storage::ServeAs;

mod body;
mod json;
mod page;

/// `ApiError` is a response rather than a failure, so it is not a
/// `std::error::Error` and does not flow into `anyhow` on its own. The worker
/// answers nobody, so its errors end in the log and in the job row.
fn anyhowed(err: ApiError) -> anyhow::Error {
    anyhow::anyhow!(err.message)
}

/// How many messages one database round trip pulls. Big enough that a busy room
/// is a handful of queries, small enough that none of them holds much memory.
const BATCH: u32 = 500;

/// How many archives build at the same time across the whole server. One:
/// the peak scratch an export can take is then one member's archive, whatever
/// everybody else does, and nobody is waiting on anything but time.
pub const BUILDING_AT_ONCE: usize = 1;

/// How long a finished archive is kept before the sweeper deletes it: a week
/// (#504).
///
/// An archive is something to download, not something the server keeps. Most
/// people download theirs within minutes of asking. A week still covers
/// somebody who asks on a Friday and gets to it on Monday, or whose download
/// broke off and needs resuming, without every member's copy of the whole
/// server sitting on the host's disk for good. Anybody who misses it asks
/// again; the limit on that is an hour.
pub const KEPT_FOR_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// Free space an export leaves the disk on top of the archive itself.
///
/// The estimate counts the files and not the transcripts, which compress to
/// little; this covers them, and leaves SQLite room to keep writing while the
/// archive builds. A full disk stops the database, and the server with it.
const HEADROOM_BYTES: u64 = 256 * 1024 * 1024;

/// Where an archive's bytes live. Not an `attachments` key: an export is not
/// part of the media collection, does not count against `LINGER_POOL_BYTES`,
/// and must never be drawn in the grid.
#[must_use]
pub fn object_key(id: ExportId) -> String {
    format!("exports/{id}.zip")
}

/// How an archive is served: a download, always, whatever the browser thinks.
#[must_use]
fn serve_as(filename: &str) -> ServeAs {
    ServeAs {
        content_type: "application/zip".to_string(),
        disposition: format!("attachment; filename=\"{filename}\""),
    }
}

// ---------------------------------------------------------------------------
// The job
// ---------------------------------------------------------------------------

/// Start an export for this member and return its id.
///
/// The previous one goes first, bytes and row both. A member has one archive,
/// which is the whole server; keeping every archive they ever asked for would
/// be a way to fill a host's disk by pressing a button repeatedly.
///
/// Refused, before anything is written or deleted, when the disk can't hold
/// the archive (#504). A refusal must not cost the member the archive they
/// already have.
pub async fn start(state: &AppState, user_id: UserId) -> Result<ExportId, ApiError> {
    let media = media_rows(state, user_id).await?;
    check_room(state, &media, replaced_bytes(state, user_id).await?).await?;
    forget(state, user_id).await?;

    let id = ExportId::new();
    sqlx::query(
        "INSERT INTO exports (id, user_id, state, progress, created_at)
         VALUES (?, ?, 'queued', 0, ?)",
    )
    .bind(id.to_vec())
    .bind(user_id.to_vec())
    .bind(now_ms())
    .execute(&state.db.write)
    .await?;

    let worker = state.clone();
    tokio::spawn(async move {
        // Wait for a turn before touching the disk. The permit is held until
        // this task ends, whichever way it ends. The semaphore is never
        // closed, so an error here cannot happen; the row stays `queued`.
        let Ok(_turn) = worker.exports.acquire().await else {
            return;
        };
        if let Err(err) = run(&worker, id, user_id).await {
            tracing::error!(export = %id, error = %err, "export failed");
            let _ = sqlx::query(
                "UPDATE exports SET state = 'failed', error = ?, finished_at = ? WHERE id = ?",
            )
            .bind(err.to_string())
            .bind(now_ms())
            .bind(id.to_vec())
            .execute(&worker.db.write)
            .await;
        }
    });

    Ok(id)
}

/// Delete this member's archive and job, bytes before row — the same order the
/// expiry sweeper uses, and for the same reason: the other way round can leave
/// an object with nothing pointing at it.
///
/// Asking again does this, and so does removing the member (#504): somebody
/// who can no longer sign in must not keep a working link to the whole server.
/// A job still building when its row goes notices at the end and deletes what
/// it stored (`run`).
pub async fn forget(state: &AppState, user_id: UserId) -> Result<(), ApiError> {
    let keys: Vec<String> = sqlx::query_scalar(
        "SELECT object_key FROM exports WHERE user_id = ? AND object_key IS NOT NULL",
    )
    .bind(user_id.to_vec())
    .fetch_all(&state.db.read)
    .await?;

    for key in keys {
        if let Err(err) = state.storage.delete_object(&key).await {
            // Worth knowing about and not worth refusing over: the row goes
            // either way, and a stray object is a tidiness problem rather than
            // a correctness one.
            tracing::warn!(%key, error = %err, "could not delete an old export");
        }
    }
    sqlx::query("DELETE FROM exports WHERE user_id = ?")
        .bind(user_id.to_vec())
        .execute(&state.db.write)
        .await?;
    Ok(())
}

/// One pass of the archive half of the sweeper (`expiry.rs`): every archive
/// past its week goes, bytes before row, and so does every failed job as old,
/// which has nobody left asking about it. Returns how many archives went.
///
/// Not the host's to turn off, unlike file expiry: an archive is a copy of
/// files the server already keeps, so taking it loses nothing.
pub async fn sweep(state: &AppState) -> Result<u64, ApiError> {
    let rows: Vec<(Vec<u8>, Option<String>, String)> = sqlx::query_as(
        "SELECT id, object_key, state FROM exports
          WHERE state IN ('complete', 'failed') AND finished_at < ?",
    )
    .bind(now_ms() - KEPT_FOR_MS)
    .fetch_all(&state.db.read)
    .await?;

    let mut archives = 0;
    for (id, key, job_state) in rows {
        if let Some(key) = &key {
            // A store that can't delete right now keeps the row, so the next
            // pass knows what to try again.
            if let Err(err) = state.storage.delete_object(key).await {
                tracing::warn!(%key, error = %err, "could not delete an expired export");
                continue;
            }
        }
        sqlx::query("DELETE FROM exports WHERE id = ?")
            .bind(id)
            .execute(&state.db.write)
            .await?;
        if job_state == "complete" {
            archives += 1;
        }
    }
    Ok(archives)
}

/// What a restart left behind and [`recover`] put right, for the log.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Recovered {
    /// Jobs that were waiting or building, now failed.
    pub jobs: u64,
    /// Entries cleared out of `staging/`.
    pub scratch: u64,
}

/// Put right what the last run of the server left behind. `main` calls this
/// once, before the server answers anybody (#504).
///
/// A job's worker is a task in the server process, so a job that was waiting
/// or building when the process stopped has nobody working on it. Left alone
/// it says `running` forever, and the person asking waits forever. It is marked
/// failed, which the app shows as a failure the person can try again; an
/// archive it stored before it could say so is under the `object_key` it
/// claimed, which the sweeper and the member's next export both delete.
///
/// Everything in `staging/` is scratch for a job or for an S3 upload being
/// gathered, and at startup there are neither, so all of it goes. Left there,
/// an export killed mid-zip keeps up to a whole archive's worth of disk for
/// good.
pub async fn recover(state: &AppState) -> anyhow::Result<Recovered> {
    let failed = sqlx::query(
        "UPDATE exports SET state = 'failed', error = ?, finished_at = ?
          WHERE state IN ('queued', 'running')",
    )
    .bind("the server restarted before it finished")
    .bind(now_ms())
    .execute(&state.db.write)
    .await?;

    let mut scratch = 0;
    let staging = state.config.staging_dir();
    match tokio::fs::read_dir(&staging).await {
        Ok(mut entries) => {
            while let Some(entry) = entries.next_entry().await? {
                let path = entry.path();
                // The folder itself stays: on a host that mounted it from
                // another disk, it is a mount point.
                if entry.file_type().await?.is_dir() {
                    tokio::fs::remove_dir_all(&path).await?;
                } else {
                    tokio::fs::remove_file(&path).await?;
                }
                scratch += 1;
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(err.into()),
    }

    Ok(Recovered {
        jobs: failed.rows_affected(),
        scratch,
    })
}

/// The bytes this member's current archive holds on this machine's disk,
/// which starting a new export frees before it builds. Nothing on S3, where
/// the archive is in the bucket.
async fn replaced_bytes(state: &AppState, user_id: UserId) -> Result<u64, ApiError> {
    if state.config.storage == Storage::S3 {
        return Ok(0);
    }
    let bytes: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(size_bytes), 0) FROM exports
          WHERE user_id = ? AND state = 'complete'",
    )
    .bind(user_id.to_vec())
    .fetch_one(&state.db.read)
    .await?;
    Ok(u64::try_from(bytes).unwrap_or(0))
}

/// How much free disk building an archive of these files takes, headroom
/// included. On `local` the files are read where they are, so it is about the
/// finished zip; on `s3` every file is downloaded into scratch first and then
/// zipped beside itself, so twice that (ARCHITECTURE §8).
fn room_needed(media: &[MediaRow], on_s3: bool) -> u64 {
    let files = media.iter().fold(0_u64, |sum, item| {
        sum.saturating_add(u64::try_from(item.size_bytes).unwrap_or(0))
    });
    let copies = if on_s3 { 2 } else { 1 };
    files.saturating_mul(copies).saturating_add(HEADROOM_BYTES)
}

/// Refuse, in words, an archive the disk can't hold (#504).
///
/// `freed` is what starting it deletes first. A server that can't tell how
/// much space it has refuses nobody: the check is there to keep a full disk
/// from stopping the server, not to stand between a member and their archive.
async fn check_room(state: &AppState, media: &[MediaRow], freed: u64) -> Result<(), ApiError> {
    let needed = room_needed(media, state.config.storage == Storage::S3);
    let staging = state.config.staging_dir();
    let at = if tokio::fs::try_exists(&staging).await.unwrap_or(false) {
        staging
    } else {
        state.config.data_dir.clone()
    };
    let Some(free) = crate::disk::free_bytes(at).await else {
        return Ok(());
    };
    if free.saturating_add(freed) >= needed {
        return Ok(());
    }
    Err(ApiError::quota_exceeded(format!(
        "The server doesn't have room to build your archive right now. It needs \
         about {} of free disk space. Try again later, or ask the host to free \
         some up.",
        human_size(i64::try_from(needed).unwrap_or(i64::MAX))
    )))
}

/// One member's view of one job. `None` covers both "no such job" and
/// "somebody else's job" on purpose — an archive of the whole server is a
/// private thing to be building, and which of the two it was is not the
/// asker's business.
pub async fn job(
    state: &AppState,
    id: ExportId,
    user_id: UserId,
) -> Result<Option<ExportJob>, ApiError> {
    let row = sqlx::query(
        "SELECT state, progress, object_key, finished_at FROM exports
          WHERE id = ? AND user_id = ?",
    )
    .bind(id.to_vec())
    .bind(user_id.to_vec())
    .fetch_optional(&state.db.read)
    .await?;

    let Some(row) = row else { return Ok(None) };
    let state_text: String = row.get("state");
    let job_state = match state_text.as_str() {
        "queued" => ExportState::Queued,
        "running" => ExportState::Running,
        "complete" => ExportState::Complete,
        _ => ExportState::Failed,
    };
    // A job knows its key from the moment it starts building, so the key
    // alone doesn't mean there is anything to download.
    let done = job_state == ExportState::Complete;
    let key: Option<String> = row.get::<Option<String>, _>("object_key").filter(|_| done);
    let finished_at: Option<i64> = row.get("finished_at");
    Ok(Some(ExportJob {
        job_id: id,
        state: job_state,
        #[allow(clippy::cast_possible_truncation)]
        progress: row.get::<f64, _>("progress") as f32,
        url: key.map(|key| format!("{}/objects/{key}", state.config.media_origin())),
        expires_at: finished_at
            .filter(|_| done)
            .map(|finished| finished + KEPT_FOR_MS),
    }))
}

async fn set_progress(state: &AppState, id: ExportId, progress: f64) {
    let _ = sqlx::query("UPDATE exports SET progress = ? WHERE id = ?")
        .bind(progress.clamp(0.0, 1.0))
        .bind(id.to_vec())
        .execute(&state.db.write)
        .await;
}

/// Build the archive, store it, mark the row complete.
async fn run(state: &AppState, id: ExportId, asker: UserId) -> anyhow::Result<()> {
    // While this job waited its turn, the member may have asked again, and
    // asking again deletes this row. Building it anyway would store an archive
    // nothing points at — the leak `forget` exists to prevent.
    //
    // The key is written now rather than at the end, so a process stopped
    // between storing the archive and saying so leaves a row that knows where
    // the bytes are (`recover`).
    let key = object_key(id);
    let claimed = sqlx::query(
        "UPDATE exports SET state = 'running', object_key = ?
          WHERE id = ? AND state = 'queued'",
    )
    .bind(&key)
    .bind(id.to_vec())
    .execute(&state.db.write)
    .await?;
    if claimed.rows_affected() == 0 {
        tracing::info!(export = %id, "export was replaced while it waited; not building it");
        return Ok(());
    }

    // Checked again now, not only at the door: members asking at once all
    // pass there, since nothing is built yet, and each archive that finishes
    // takes the room the next one was counting on.
    let media = media_rows(state, asker).await?;
    if let Err(refused) = check_room(state, &media, 0).await {
        anyhow::bail!(refused.message);
    }

    // Scratch, not the data directory: everything here is thrown away, and
    // `TempDir` takes it with us whichever way this function leaves.
    tokio::fs::create_dir_all(state.config.staging_dir()).await?;
    let scratch = tempfile::tempdir_in(state.config.staging_dir())?;

    let plan = assemble(state, id, asker, media, scratch.path()).await?;
    let filename = archive_name(state).await;

    // The zip itself is synchronous work on a lot of bytes, so it happens on a
    // blocking thread rather than on the reactor.
    let zip_path = scratch.path().join("archive.zip");
    let target = zip_path.clone();
    let root = filename.trim_end_matches(".zip").to_string();
    tokio::task::spawn_blocking(move || write_zip(&target, &root, &plan)).await??;
    set_progress(state, id, 0.95).await;

    let size = tokio::fs::metadata(&zip_path).await?.len();
    state
        .storage
        .put_object(&key, &zip_path, &serve_as(&filename))
        .await?;

    #[allow(clippy::cast_possible_wrap)]
    let finished = sqlx::query(
        "UPDATE exports
         SET state = 'complete', progress = 1.0, size_bytes = ?, filename = ?,
             finished_at = ?
         WHERE id = ?",
    )
    .bind(size as i64)
    .bind(&filename)
    .bind(now_ms())
    .bind(id.to_vec())
    .execute(&state.db.write)
    .await?;
    if finished.rows_affected() == 0 {
        // The row went while this built: the member asked again, or was
        // removed (`forget`). Nothing points at what was just stored.
        state.storage.delete_object(&key).await?;
        tracing::info!(export = %id, "export was forgotten while it built; deleted it");
        return Ok(());
    }

    tracing::info!(export = %id, size_bytes = size, "export ready");
    Ok(())
}

/// What the host called this server. `server_config` is a key/value table, not
/// a row of columns — the same shape `routes::server` reads.
async fn server_name(state: &AppState) -> Option<String> {
    sqlx::query_scalar::<_, String>("SELECT value FROM server_config WHERE key = 'name'")
        .fetch_optional(&state.db.read)
        .await
        .ok()
        .flatten()
        .filter(|name| !name.trim().is_empty())
}

/// What the download is called: the server's name and today's date, both
/// flattened to something every filesystem accepts.
async fn archive_name(state: &AppState) -> String {
    let server = server_name(state).await;
    let slug: String = server
        .unwrap_or_else(|| "linger".to_string())
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let slug = slug.trim_matches('-').replace("--", "-");
    let (y, m, d) = civil_date(now_ms());
    format!(
        "linger-{}-{y:04}-{m:02}-{d:02}.zip",
        if slug.is_empty() {
            "export".into()
        } else {
            slug
        }
    )
}

// ---------------------------------------------------------------------------
// What goes in
// ---------------------------------------------------------------------------

/// One thing that will become an entry in the archive.
struct Entry {
    /// Path inside the zip, under the top-level folder.
    name: String,
    /// Where the bytes are right now.
    source: PathBuf,
    /// Whether it is worth compressing. Markdown is; a JPEG is already
    /// compressed and running deflate over it burns CPU to save nothing.
    compress: bool,
}

/// Write every room, the media index and the read-me into `scratch`, and work
/// out where each media file's bytes are.
/// `asker` is who the archive is for, and every row that goes into it is
/// chosen with them in mind (SPEC §4.13). `media` is [`media_rows`] for them,
/// already read to check there is room for it.
///
/// An export is the promise that leaving is possible, and it has to carry a
/// person's whole conversation — including the DMs they were in, because those
/// are theirs as much as any room is. What it must not carry is the DMs they
/// were *not* in, and an export is the worst place to get that wrong: it is a
/// file that leaves the server, so a mistake here is not a screen somebody saw
/// once, it is a copy they keep.
async fn assemble(
    state: &AppState,
    id: ExportId,
    asker: UserId,
    media: Vec<MediaRow>,
    scratch: &Path,
) -> anyhow::Result<Vec<Entry>> {
    let users = crate::repo::users::all(&state.db.read)
        .await
        .map_err(anyhowed)?;
    let by_id: HashMap<UserId, User> = users.iter().map(|u| (u.id, u.clone())).collect();
    // `repo::rooms::all` does not filter archived rooms out, which is what an
    // archive wants: an archived room is still where a year of somebody's
    // conversation is. It does filter DMs out, so they are added back here —
    // this person's, and only this person's.
    let mut rooms = crate::repo::rooms::all(&state.db.read)
        .await
        .map_err(anyhowed)?;
    // Every board is in every archive, as every room is (#987, PROTOCOL §7),
    // among the rooms in the host's order, as the app lists them.
    rooms.extend(
        crate::repo::rooms::boards(&state.db.read)
            .await
            .map_err(anyhowed)?,
    );
    rooms.sort_by(|a, b| {
        a.position
            .cmp(&b.position)
            .then_with(|| a.slug.cmp(&b.slug))
    });
    rooms.extend(
        crate::repo::rooms::dms_for(&state.db.read, asker)
            .await
            .map_err(anyhowed)?,
    );

    // Every attachment gets its name inside the archive up front, so a message
    // can link to a file the loop has not reached yet.
    let mut taken: HashSet<String> = HashSet::new();
    let mut names: HashMap<String, String> = HashMap::new();
    for item in &media {
        names.insert(
            item.object_key.clone(),
            archive_filename(&item.filename, &mut taken),
        );
    }

    let mut entries = Vec::new();
    tokio::fs::create_dir_all(scratch.join("rooms")).await?;
    tokio::fs::create_dir_all(scratch.join("direct")).await?;

    // A reaction with one of the server's own emoji is kept by its id; the
    // archive says its name, as a message would (#485).
    let emoji: HashMap<String, String> = crate::repo::emoji::all(&state.db.read, &state.config)
        .await
        .map_err(anyhowed)?
        .into_iter()
        .map(|one| {
            (
                format!("{CUSTOM_REACTION_PREFIX}{}", one.id),
                format!(":{}:", one.name),
            )
        })
        .collect();

    // Where each conversation goes, worked out before any is written, so
    // every page's side list can point at all of them. DMs live in their own
    // folder, named by who they are with. Mixing them into `rooms/` would put
    // a private conversation next to the server's rooms in a file somebody
    // opens a year from now with no other context.
    let mut taken: HashSet<String> = HashSet::new();
    let places: Vec<String> = rooms
        .iter()
        .map(|room| {
            let wanted = if room.kind == RoomKind::Dm {
                format!("direct/{}", dm_slug(room, &by_id, asker))
            } else {
                format!("rooms/{}", room.slug)
            };
            // Two DMs can share a name: two whose other people have all left
            // are both `just-you`. Each keeps its own file.
            let mut place = wanted.clone();
            let mut n = 2;
            while !taken.insert(place.clone()) {
                place = format!("{wanted}-{n}");
                n += 1;
            }
            place
        })
        .collect();

    let server = server_name(state)
        .await
        .unwrap_or_else(|| "A Linger server".to_string());
    let mut nav = page::Nav {
        server: server.clone(),
        rooms: Vec::new(),
        dms: Vec::new(),
    };
    let mut topics: HashMap<String, String> = HashMap::new();
    for (room, place) in rooms.iter().zip(&places) {
        let href = format!("{place}.html");
        if let Some(topic) = room.topic.as_deref().map(str::trim) {
            if !topic.is_empty() {
                topics.insert(href.clone(), topic.to_string());
            }
        }
        let item = page::NavItem {
            href,
            title: nav_title(room, &by_id, asker),
            archived: room.archived_at.is_some(),
        };
        if room.kind == RoomKind::Dm {
            nav.dms.push(item);
        } else {
            nav.rooms.push(item);
        }
    }

    let ctx = page::Context {
        users: &by_id,
        names: &names,
        emoji: &emoji,
    };

    // Rooms are two thirds of the work and media is the other third, roughly.
    let total = rooms.len().max(1) as f64;
    for (done, (room, place)) in rooms.iter().zip(&places).enumerate() {
        let posts = if room.kind == RoomKind::Board {
            // The whole board in one read transaction (#1005), so its list,
            // its data and its posts' pages are one moment of it: a post
            // started or deleted while this runs is in all of them or none.
            // It holds one of the read pool's connections, and keeps SQLite
            // from folding the log back past that moment, for as long as
            // the board takes; one export builds at a time.
            let mut board = state.db.read.begin().await?;
            let files = write_board(
                &mut board,
                &state.config,
                room,
                place,
                asker,
                &ctx,
                &nav,
                scratch,
            )
            .await?;
            board.commit().await?;
            files
        } else {
            write_conversation(state, room, place, asker, &ctx, &nav, scratch).await?;
            Vec::new()
        };
        for name in ["md", "html", "json"]
            .into_iter()
            .map(|kind| format!("{place}.{kind}"))
            .chain(posts)
        {
            entries.push(Entry {
                source: scratch.join(&name),
                name,
                compress: true,
            });
        }
        set_progress(state, id, 0.6 * (done + 1) as f64 / total).await;
    }

    let opener = scratch.join(page::INDEX);
    tokio::fs::write(&opener, page::index(&nav, now_ms(), &topics)).await?;
    entries.push(Entry {
        name: page::INDEX.to_string(),
        source: opener,
        compress: true,
    });

    let gallery = scratch.join(page::MEDIA);
    tokio::fs::write(
        &gallery,
        media_page(&nav, &media, &by_id, &names, &rooms, asker),
    )
    .await?;
    entries.push(Entry {
        name: page::MEDIA.to_string(),
        source: gallery,
        compress: true,
    });

    let index = scratch.join("media.md");
    tokio::fs::write(
        &index,
        media_markdown(&media, &by_id, &names, &rooms, asker),
    )
    .await?;
    entries.push(Entry {
        name: "media.md".to_string(),
        source: index,
        compress: true,
    });

    let readme = scratch.join("README.md");
    tokio::fs::write(&readme, readme_markdown(&server, &rooms, &media)).await?;
    entries.push(Entry {
        name: "README.md".to_string(),
        source: readme,
        compress: true,
    });

    // The files themselves. On the local backend this hands back the object's
    // own path and copies nothing; on S3 it downloads into scratch, because
    // there is no other way to get bytes out of a bucket.
    let files = scratch.join("media");
    tokio::fs::create_dir_all(&files).await?;
    let count = media.len().max(1) as f64;
    for (done, item) in media.iter().enumerate() {
        let Some(name) = names.get(&item.object_key) else {
            continue;
        };
        match localize(state, &item.object_key, &item.filename, &item.mime, &files).await {
            Ok(Some(source)) => entries.push(Entry {
                name: format!("media/{name}"),
                source,
                compress: false,
            }),
            // A row whose bytes are gone is a real state — the sweeper deletes
            // bytes before rows — and it must not cost somebody their whole
            // archive. `media.md` still lists it.
            Ok(None) => tracing::warn!(key = %item.object_key, "export: object is missing"),
            Err(err) => {
                tracing::warn!(key = %item.object_key, error = %err, "export: could not read object")
            }
        }
        set_progress(state, id, 0.6 + 0.3 * (done + 1) as f64 / count).await;
    }

    Ok(entries)
}

/// Get one stored object onto this machine's disk.
///
/// The local backend already has it there and the path is handed straight back.
/// S3 answers with a presigned URL, so those bytes are fetched into `scratch`.
async fn localize(
    state: &AppState,
    key: &str,
    filename: &str,
    mime: &str,
    scratch: &Path,
) -> anyhow::Result<Option<PathBuf>> {
    let serve = ServeAs::for_object(mime, filename);
    let Some(body) = state.storage.read_object(key, &serve).await? else {
        return Ok(None);
    };
    match body {
        crate::storage::ObjectBody::File(path, _) => Ok(Some(path)),
        crate::storage::ObjectBody::Redirect(url) => {
            let target = scratch.join(key.replace('/', "_"));
            let mut file = tokio::fs::File::create(&target).await?;
            let mut response = state.storage.download(&url).await?;
            while let Some(chunk) = response.chunk().await? {
                tokio::io::AsyncWriteExt::write_all(&mut file, &chunk).await?;
            }
            tokio::io::AsyncWriteExt::flush(&mut file).await?;
            Ok(Some(target))
        }
    }
}

/// One media item, with the storage key the wire type deliberately does not
/// carry.
///
/// `media.md` names the room and the moment rather than linking to a message:
/// markdown has no portable anchor to link *to*, and a link that does not work
/// is worse than the two facts that find it by hand.
struct MediaRow {
    object_key: String,
    filename: String,
    mime: String,
    size_bytes: i64,
    uploader_id: UserId,
    room_id: Option<RoomId>,
    starred: bool,
    created_at: i64,
}

/// Every file in the archive.
///
/// The `LEFT JOIN` is what makes the visibility condition subtle: an attachment
/// with no message is an upload nobody posted, and it is in no room at all —
/// so a plain room check would silently drop every unposted file from every
/// archive. It belongs to whoever uploaded it, and to nobody else: before this
/// it went into *everybody's* archive, which meant a file somebody had picked
/// out to send in a DM and not yet sent was already in the next export anybody
/// asked for.
///
/// A server emoji's picture (#359) is an unposted upload too, of whoever added
/// it. It isn't one of their files, and it stays out of every archive: the
/// messages there keep `:name:` as they were written.
///
/// A file on a deleted message stays out too, as the message does (#502). The
/// delete takes it, so this is for one the store couldn't delete right then,
/// which waits for the sweeper.
async fn media_rows(state: &AppState, asker: UserId) -> anyhow::Result<Vec<MediaRow>> {
    let rows = sqlx::query(&format!(
        "SELECT a.object_key, a.filename, a.mime, a.size_bytes, a.uploader_id,
                a.starred_at, a.created_at, a.message_id, m.room_id
         FROM attachments a
         LEFT JOIN messages m ON m.id = a.message_id
         WHERE a.state = 'complete'
           AND (
             (a.message_id IS NULL AND a.uploader_id = ?
              AND a.id NOT IN (SELECT attachment_id FROM custom_emoji))
             OR (m.deleted_at IS NULL AND {visible})
           )
         ORDER BY a.created_at, a.id",
        // Every board is in every member's archive (#987, PROTOCOL §7).
        visible = crate::repo::rooms::visible_rooms("m", true),
    ))
    .bind(asker.to_vec())
    .bind(asker.to_vec())
    .fetch_all(&state.db.read)
    .await?;

    rows.iter()
        .map(|row| {
            Ok(MediaRow {
                object_key: row.get("object_key"),
                filename: row.get("filename"),
                mime: row.get("mime"),
                size_bytes: row.get("size_bytes"),
                uploader_id: UserId::from_slice(&row.get::<Vec<u8>, _>("uploader_id"))?,
                room_id: row
                    .get::<Option<Vec<u8>>, _>("room_id")
                    .map(|b| RoomId::from_slice(&b))
                    .transpose()?,
                starred: row.get::<Option<i64>, _>("starred_at").is_some(),
                created_at: row.get("created_at"),
            })
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------

/// What a DM is called inside an archive (SPEC §4.13).
///
/// A DM's `slug` is generated and means nothing, so an archive that used it
/// would hold `direct/dm-01a058c3….md` — which satisfies "the export contains
/// your DMs" and fails the point of one. The whole promise is that the archive
/// opens in a text editor and needs nothing from Linger, and a filename nobody
/// can read is a file nobody opens.
///
/// Usernames rather than display names: a username is `[a-z0-9_]` by
/// definition (PROTOCOL §2), so it is already a safe filename, and it is the
/// one name a person cannot change out from under an old archive.
fn dm_slug(room: &Room, users: &HashMap<UserId, User>, asker: UserId) -> String {
    let mut names: Vec<String> = room
        .member_ids
        .clone()
        .unwrap_or_default()
        .into_iter()
        .filter(|id| *id != asker)
        .map(|id| {
            users
                .get(&id)
                .map_or_else(|| "gone".to_string(), |u| u.username.clone())
        })
        .collect();
    names.sort();
    if room.yourself == Some(true) {
        return "yourself".to_string();
    }
    if names.is_empty() {
        // Everybody else has left the server. The conversation is still yours.
        return "just-you".to_string();
    }
    names.join("-")
}

/// How a conversation is titled in the archive and its index: `#garage` for a
/// room, and who it is with for a DM.
fn conversation_title(room: &Room, users: &HashMap<UserId, User>, asker: UserId) -> String {
    if room.kind == RoomKind::Dm {
        let names: Vec<&str> = room
            .member_ids
            .clone()
            .unwrap_or_default()
            .iter()
            .filter(|id| **id != asker)
            .filter_map(|id| users.get(id).map(|u| u.display_name.as_str()))
            .collect();
        if room.yourself == Some(true) {
            "direct message with yourself".to_string()
        } else if names.is_empty() {
            "a direct message".to_string()
        } else {
            format!("direct message with {}", names.join(", "))
        }
    } else if room.kind == RoomKind::Board {
        // A board is its name, with no `#` (SPEC §4.21).
        room.name.clone()
    } else {
        format!("#{}", room.slug)
    }
}

/// How a conversation is listed down the side of a page: `#garage` for a
/// room, and the names of who it is with for a DM.
fn nav_title(room: &Room, users: &HashMap<UserId, User>, asker: UserId) -> String {
    if room.kind == RoomKind::Board {
        return room.name.clone();
    }
    if room.kind != RoomKind::Dm {
        return format!("#{}", room.slug);
    }
    let names: Vec<&str> = room
        .member_ids
        .as_deref()
        .unwrap_or_default()
        .iter()
        .filter(|id| **id != asker)
        .filter_map(|id| users.get(id).map(|u| u.display_name.as_str()))
        .collect();
    if room.yourself == Some(true) {
        "yourself".to_string()
    } else if names.is_empty() {
        "just you".to_string()
    } else {
        names.join(", ")
    }
}

/// A file in scratch written a piece at a time, so a room with years in it
/// is never held in memory once, let alone three times over.
struct Sink(tokio::io::BufWriter<tokio::fs::File>);

impl Sink {
    async fn create(path: PathBuf) -> std::io::Result<Self> {
        Ok(Self(tokio::io::BufWriter::new(
            tokio::fs::File::create(path).await?,
        )))
    }

    async fn put(&mut self, text: &str) -> std::io::Result<()> {
        tokio::io::AsyncWriteExt::write_all(&mut self.0, text.as_bytes()).await
    }

    async fn finish(mut self) -> std::io::Result<()> {
        tokio::io::AsyncWriteExt::flush(&mut self.0).await
    }
}

/// One conversation, in the order it happened, three ways at once: markdown
/// to read (`<place>.md`), a page to look at (`<place>.html`), and data for
/// programs (`<place>.json`).
///
/// Walks forward in batches rather than loading the room, because "every
/// message" includes the room with four years in it, and writes each batch
/// out before reading the next.
async fn write_conversation(
    state: &AppState,
    room: &Room,
    place: &str,
    asker: UserId,
    ctx: &page::Context<'_>,
    nav: &page::Nav,
    scratch: &Path,
) -> anyhow::Result<()> {
    let users = ctx.users;
    let title = conversation_title(room, users, asker);
    let mut md = Sink::create(scratch.join(format!("{place}.md"))).await?;
    let mut html = Sink::create(scratch.join(format!("{place}.html"))).await?;
    let mut data = Sink::create(scratch.join(format!("{place}.json"))).await?;

    let mut head = format!("# {title}\n\n");
    if room.kind != RoomKind::Dm && room.name != room.slug {
        head.push_str(&format!("**{}**\n\n", room.name));
    }
    if let Some(topic) = &room.topic {
        if !topic.trim().is_empty() {
            head.push_str(&format!("*{}*\n\n", topic.trim()));
        }
    }
    if room.archived_at.is_some() {
        head.push_str("*This room was archived.*\n\n");
    }
    head.push_str("*Times are UTC.*\n");
    md.put(&head).await?;
    html.put(&page::open(
        &format!("{} · {}", nav_title(room, users, asker), nav.server),
        false,
    ))
    .await?;
    // "direct message with Sam" reads as a sentence in the markdown; as a
    // page's heading it starts with a capital.
    let heading: String = title
        .chars()
        .take(1)
        .flat_map(char::to_uppercase)
        .chain(title.chars().skip(1))
        .collect();
    html.put(&page::conversation_header(room, &heading)).await?;
    data.put(&json::open(room, &title)).await?;

    // A room reads each batch as it is when it gets there, as it always has,
    // borrowing a read connection for each one and none between.
    let wrote_any = write_messages(
        Reader::Pool(&state.db.read),
        &state.config,
        room.id,
        None,
        ctx,
        Files {
            md: Some(&mut md),
            html: Some(&mut html),
            data: &mut data,
        },
        1,
    )
    .await?;

    if !wrote_any {
        md.put("\nNothing was ever said in this room.\n").await?;
        html.put(page::empty_conversation()).await?;
    }
    html.put(&page::close(nav, 1, &format!("{place}.html")))
        .await?;
    data.put(json::close()).await?;

    md.finish().await?;
    html.finish().await?;
    data.finish().await?;
    Ok(())
}

/// Where [`write_messages`] writes: the markdown and the page when given,
/// and always the data.
struct Files<'a> {
    md: Option<&'a mut Sink>,
    html: Option<&'a mut Sink>,
    data: &'a mut Sink,
}

/// Where a transcript's batches are read from. A room borrows a connection
/// per batch, so a long export leaves the read pool free between them; a
/// board's are all read through the one connection holding its moment
/// (#1005), or a post could disagree with the list it's on.
enum Reader<'c> {
    Pool(&'c SqlitePool),
    Held(&'c mut SqliteConnection),
}

/// The messages of one conversation, or of one post on a board (`post`,
/// #987), in the order they were said, into its files at once: the markdown
/// and the page, when given, and the data. `depth` is how many folders down
/// the files sit. Answers whether anything was written. Read through
/// `reader`: a room's from the pool, a board's through its one read
/// transaction (#1005).
///
/// Walks forward in batches rather than loading the room, because "every
/// message" includes the room with four years in it, and writes each batch
/// out before reading the next.
async fn write_messages(
    mut reader: Reader<'_>,
    config: &Config,
    room_id: RoomId,
    post: Option<MessageId>,
    ctx: &page::Context<'_>,
    out: Files<'_>,
    depth: usize,
) -> anyhow::Result<bool> {
    let Files {
        mut md,
        mut html,
        data,
    } = out;
    let users = ctx.users;
    let mut after: Option<MessageId> = None;
    let mut day: Option<(i64, u32, u32)> = None;
    let mut run = page::Run::at(depth);
    let mut wrote_any = false;
    // What each message said, in a few words, so a reply can quote the thing it
    // is answering. A reply pointing at nothing is the least readable part of a
    // transcript, and this is the whole cost of fixing it: a short string per
    // message, in a room this loop is already walking.
    let mut said: HashMap<MessageId, Said> = HashMap::new();

    loop {
        let batch = match &mut reader {
            Reader::Pool(pool) => {
                let mut conn = pool.acquire().await?;
                crate::repo::messages::batch_ascending(
                    &mut conn, config, room_id, post, after, BATCH,
                )
                .await
            }
            Reader::Held(conn) => {
                crate::repo::messages::batch_ascending(conn, config, room_id, post, after, BATCH)
                    .await
            }
        }
        .map_err(anyhowed)?;
        if batch.is_empty() {
            break;
        }
        after = batch.last().map(|m| m.id);

        let (mut md_out, mut html_out, mut data_out) =
            (String::new(), String::new(), String::new());
        for message in &batch {
            // A deleted message is a tombstone with an empty body. Somebody
            // deleted it; an archive that resurrects it would be a worse
            // product than one that leaves it out.
            if message.deleted_at.is_some() {
                continue;
            }
            let today = civil_date(message.created_at);
            if day != Some(today) {
                let (y, m, d) = today;
                md_out.push_str(&format!("\n---\n\n## {y:04}-{m:02}-{d:02}\n\n"));
                day = Some(today);
            }
            md_out.push_str(&message_markdown(
                message, users, ctx.names, ctx.emoji, &said, depth,
            ));
            html_out.push_str(&run.message(message, ctx, &said));
            if wrote_any {
                data_out.push_str(",\n");
            }
            data_out.push_str(&json::message(message, users, ctx.names, ctx.emoji));
            said.insert(message.id, excerpt(message));
            wrote_any = true;
        }
        if let Some(md) = md.as_deref_mut() {
            md.put(&md_out).await?;
        }
        if let Some(html) = html.as_deref_mut() {
            html.put(&html_out).await?;
        }
        data.put(&data_out).await?;
    }
    Ok(wrote_any)
}

/// A board (SPEC §4.21, PROTOCOL §7, #987): its page lists its posts in the
/// board's order, pinned first and then by newest activity, each with its
/// title, who started it and who replied last; each post has a page of its
/// own, in `<place>/`, with its opening and its replies, in the same three
/// forms as a room. The board's data holds every message on it, each with
/// the `title` or `post_id` it has on the wire. Answers the post files
/// written, from the archive's top, for the zip.
///
/// Everything it reads, it reads through `board`, one read transaction the
/// caller holds for the whole board, and never the pool (#1005): the list,
/// the data and each post's pages are one snapshot, so a post started,
/// replied to or deleted while the archive builds can't be in one of them
/// and missing from another.
#[allow(clippy::too_many_arguments)]
async fn write_board(
    board: &mut SqliteConnection,
    config: &Config,
    room: &Room,
    place: &str,
    asker: UserId,
    ctx: &page::Context<'_>,
    nav: &page::Nav,
    scratch: &Path,
) -> anyhow::Result<Vec<String>> {
    let users = ctx.users;
    let title = conversation_title(room, users, asker);
    let name_of = |id: &UserId| {
        users.get(id).map_or_else(
            || "somebody who is gone".to_string(),
            |u| u.display_name.clone(),
        )
    };
    // The folder the posts go in, as a page beside the board's links to it.
    let folder = place.rsplit('/').next().unwrap_or(place).to_string();
    tokio::fs::create_dir_all(scratch.join(place)).await?;

    // Every post still listed, in the order the board shows them, read as
    // the asker would, in one read, so a post that moves while it's read is
    // listed once, where it was.
    let posts = crate::repo::posts::every(&mut *board, room.id, asker)
        .await
        .map_err(anyhowed)?;

    let mut md = Sink::create(scratch.join(format!("{place}.md"))).await?;
    let mut html = Sink::create(scratch.join(format!("{place}.html"))).await?;
    let mut data = Sink::create(scratch.join(format!("{place}.json"))).await?;

    let mut head = format!("# {title}\n\n");
    if let Some(topic) = &room.topic {
        if !topic.trim().is_empty() {
            head.push_str(&format!("*{}*\n\n", topic.trim()));
        }
    }
    if room.archived_at.is_some() {
        head.push_str("*This board was archived.*\n\n");
    }
    head.push_str("*Times are UTC.*\n\n");
    let mut rows = Vec::new();
    for post in &posts {
        let last_reply =
            (post.newest_id != post.id).then(|| (name_of(&post.newest_author_id), post.newest_at));
        let line_title = page::post_title(&post.title);
        head.push_str(&format!(
            "- [{}]({}/{}.md){}: started by {}",
            line_title.replace(['[', ']'], ""),
            folder,
            post.id,
            if post.pinned_at.is_some() {
                " (pinned)"
            } else {
                ""
            },
            name_of(&post.author_id),
        ));
        if let Some((who, at)) = &last_reply {
            let (y, m, d) = civil_date(*at);
            head.push_str(&format!(", last reply {who} on {y:04}-{m:02}-{d:02}"));
        }
        head.push('\n');
        rows.push(page::PostRow {
            href: format!("{folder}/{}.html", post.id),
            title: post.title.clone(),
            pinned: post.pinned_at.is_some(),
            started_by: name_of(&post.author_id),
            last_reply,
        });
    }
    if posts.is_empty() {
        head.push_str("Nobody started a post here.\n");
    }
    md.put(&head).await?;
    html.put(&page::open(&format!("{title} · {}", nav.server), false))
        .await?;
    html.put(&page::conversation_header(room, &title)).await?;
    html.put(&page::post_list(&rows)).await?;
    html.put(&page::close(nav, 1, &format!("{place}.html")))
        .await?;
    // The board's data is every message on it, in the order it was said.
    data.put(&json::open(room, &title)).await?;
    let only_data = Files {
        md: None,
        html: None,
        data: &mut data,
    };
    write_messages(
        Reader::Held(&mut *board),
        config,
        room.id,
        None,
        ctx,
        only_data,
        1,
    )
    .await?;
    data.put(json::close()).await?;
    md.finish().await?;
    html.finish().await?;
    data.finish().await?;

    let mut files = Vec::new();
    for post in &posts {
        let stem = format!("{place}/{}", post.id);
        let shown = page::post_title(&post.title);
        let mut md = Sink::create(scratch.join(format!("{stem}.md"))).await?;
        let mut html = Sink::create(scratch.join(format!("{stem}.html"))).await?;
        let mut data = Sink::create(scratch.join(format!("{stem}.json"))).await?;
        md.put(&format!(
            "# {shown}\n\nOn [{title}](../{folder}.md). Started by {}.\n\n*Times are UTC.*\n",
            name_of(&post.author_id)
        ))
        .await?;
        html.put(&page::open(
            &format!("{shown} · {title} · {}", nav.server),
            false,
        ))
        .await?;
        html.put(&page::post_header(
            &post.title,
            &title,
            &format!("../{folder}.html"),
        ))
        .await?;
        data.put(&json::open(room, shown)).await?;
        write_messages(
            Reader::Held(&mut *board),
            config,
            room.id,
            Some(post.id),
            ctx,
            Files {
                md: Some(&mut md),
                html: Some(&mut html),
                data: &mut data,
            },
            2,
        )
        .await?;
        html.put(&page::close(nav, 2, &format!("{place}.html")))
            .await?;
        data.put(json::close()).await?;
        md.finish().await?;
        html.finish().await?;
        data.finish().await?;
        for kind in ["md", "html", "json"] {
            files.push(format!("{stem}.{kind}"));
        }
    }
    Ok(files)
}

/// One message: who, when, what, and what came with it, for a file `depth`
/// folders down: a post on a board is a folder further down than a room
/// (#987), so its files are a folder further up.
fn message_markdown(
    message: &Message,
    users: &HashMap<UserId, User>,
    names: &HashMap<String, String>,
    emoji: &HashMap<String, String>,
    said: &HashMap<MessageId, Said>,
    depth: usize,
) -> String {
    let mut out = String::new();
    let who = users.get(&message.author_id).map_or_else(
        || "somebody who is gone".to_string(),
        |u| format!("{} (@{})", u.display_name, u.username),
    );
    // The line written when somebody joined the room's voice (#473): the
    // whole of it is who and when, with no words under it.
    if message.voice_join == Some(true) {
        return format!(
            "**{}** — {} joined voice\n\n",
            clock(message.created_at),
            who
        );
    }
    // The line written when somebody left a group DM (#565): who and when.
    if message.left == Some(true) {
        return format!("**{}** — {} left\n\n", clock(message.created_at), who);
    }
    // The line written when somebody shared their screen (#746): who and
    // when, never what.
    if message.screen_share == Some(true) {
        return format!(
            "**{}** — {} shared their screen\n\n",
            clock(message.created_at),
            who
        );
    }
    // The line written when a poll closed (#474): its body already says it.
    if message.poll_closed.is_some() {
        return format!("**{}** — {}\n\n", clock(message.created_at), message.body);
    }
    // A poll (#474): the question, then each choice and who picked it.
    if let Some(poll) = &message.poll {
        return poll_markdown(message, poll, &who, users);
    }
    let edited = if message.edited_at.is_some() {
        " *(edited)*"
    } else {
        ""
    };
    // The line written when somebody set the room's message of the day (#464).
    let did = if message.motd == Some(true) {
        " set the message of the day"
    } else {
        ""
    };
    out.push_str(&format!(
        "**{}** — {}{}{}\n",
        clock(message.created_at),
        who,
        did,
        edited
    ));

    if let Some(replied_to) = message.reply_to {
        match said.get(&replied_to) {
            // A blockquote, which is what a reply looks like everywhere else.
            Some(quoted) => out.push_str(&format!("> ↩ {}\n", quoted.markdown(users))),
            // The message it answered was deleted, or came before this room's
            // first batch. Say that rather than quoting nothing.
            None => out.push_str("> ↩ *a message that is no longer here*\n"),
        }
    }

    let body = message.body.trim();
    if body.is_empty() {
        out.push_str("\n*(no words)*\n");
    } else {
        out.push('\n');
        // Indent nothing and escape nothing: the body is already markdown, it
        // is what the person typed, and an archive should read the way the room
        // read.
        out.push_str(body);
        out.push('\n');
    }

    for attachment in &message.attachments {
        let file = names
            .get(&object_key_of(attachment))
            .cloned()
            .unwrap_or_else(|| attachment.filename.clone());
        out.push_str(&format!(
            "\n[{}]({}media/{})\n",
            attachment.filename,
            "../".repeat(depth),
            link_target(&file)
        ));
    }

    if !message.reactions.is_empty() {
        let summary: Vec<String> = message
            .reactions
            .iter()
            .map(|group| {
                let shown = emoji.get(&group.key).unwrap_or(&group.key);
                format!("{shown} {}", group.count)
            })
            .collect();
        out.push_str(&format!("\n`{}`\n", summary.join("  ")));
    }

    out.push('\n');
    out
}

/// A poll in the archive (#474): who asked and when, the question, each
/// choice with who picked it, and how it ended if it has.
fn poll_markdown(
    message: &Message,
    poll: &linger_core::wire::Poll,
    who: &str,
    users: &HashMap<UserId, User>,
) -> String {
    let name = |id: &UserId| {
        users.get(id).map_or_else(
            || "somebody who is gone".to_string(),
            |u| u.display_name.clone(),
        )
    };
    let mut out = format!(
        "**{}** — {who} asked a poll\n\n**{}**\n\n",
        clock(message.created_at),
        poll.question
    );
    for choice in &poll.choices {
        let picked: Vec<String> = choice.voter_ids.iter().map(name).collect();
        if picked.is_empty() {
            out.push_str(&format!("- {}\n", choice.text));
        } else {
            out.push_str(&format!("- {} — {}\n", choice.text, picked.join(", ")));
        }
    }
    if let Some(at) = poll.closed_at {
        let (y, m, d) = civil_date(at);
        match poll.closed_by {
            Some(by) => out.push_str(&format!(
                "\n*Closed by {} on {y:04}-{m:02}-{d:02}.*\n",
                name(&by)
            )),
            None => out.push_str(&format!("\n*Closed on its own on {y:04}-{m:02}-{d:02}.*\n")),
        }
    }
    out.push('\n');
    out
}

/// What a message said, in a few words, for a reply under it to quote.
struct Said {
    author: UserId,
    /// The words on one line, cut to 60 characters.
    short: String,
}

impl Said {
    /// The quote as the markdown writes it: `**Matt**: first thing said`.
    fn markdown(&self, users: &HashMap<UserId, User>) -> String {
        let who = users
            .get(&self.author)
            .map_or("somebody who is gone", |u| u.display_name.as_str());
        if self.short.is_empty() {
            format!("**{who}**")
        } else {
            format!("**{who}**: {}", self.short)
        }
    }
}

/// A message in a few words, for the reply above it to quote: its words with
/// the markdown taken off, as the app quotes them.
fn excerpt(message: &Message) -> Said {
    let body = body::plain_text(&message.body);
    let short: String = body.chars().take(60).collect();
    let short = if short.chars().count() < body.chars().count() {
        format!("{short}…")
    } else {
        short
    };
    Said {
        author: message.author_id,
        short,
    }
}

/// The storage key behind a wire attachment.
///
/// `wire::Attachment` carries a URL and not a key, on purpose — object keys are
/// the server's business (PROTOCOL §6). The URL ends in the key, which is the
/// one place the two meet.
fn object_key_of(attachment: &linger_core::wire::Attachment) -> String {
    attachment
        .url
        .split("/objects/")
        .nth(1)
        .unwrap_or_default()
        .to_string()
}

/// The media index: every file, who shared it, when, and where it came from.
fn media_markdown(
    media: &[MediaRow],
    users: &HashMap<UserId, User>,
    names: &HashMap<String, String>,
    rooms: &[Room],
    asker: UserId,
) -> String {
    let rooms: HashMap<RoomId, &Room> = rooms.iter().map(|room| (room.id, room)).collect();
    let mut out = String::from("# Media\n\nEverything ever shared here. Times are UTC.\n\n");
    if media.is_empty() {
        out.push_str("Nothing has been shared yet.\n");
        return out;
    }
    out.push_str("| File | Shared by | When | Room | Size | |\n");
    out.push_str("|---|---|---|---|---|---|\n");
    for item in media {
        let name = names
            .get(&item.object_key)
            .cloned()
            .unwrap_or_else(|| item.filename.clone());
        let who = users
            .get(&item.uploader_id)
            .map_or("somebody who is gone", |u| u.display_name.as_str());
        let room = item.room_id.and_then(|id| rooms.get(&id)).map_or_else(
            || "—".to_string(),
            |room| conversation_title(room, users, asker),
        );
        let (y, m, d) = civil_date(item.created_at);
        out.push_str(&format!(
            "| [{}](media/{}) | {} | {y:04}-{m:02}-{d:02} {} | {} | {} | {} |\n",
            escape_cell(&item.filename),
            link_target(&name),
            escape_cell(who),
            clock(item.created_at),
            room,
            human_size(item.size_bytes),
            if item.starred { "★" } else { "" }
        ));
    }
    out
}

/// The page of every file (`media.html`), in the same order as the index.
fn media_page(
    nav: &page::Nav,
    media: &[MediaRow],
    users: &HashMap<UserId, User>,
    names: &HashMap<String, String>,
    rooms: &[Room],
    asker: UserId,
) -> String {
    let rooms: HashMap<RoomId, &Room> = rooms.iter().map(|room| (room.id, room)).collect();
    let tiles: Vec<page::Tile<'_>> = media
        .iter()
        .map(|item| page::Tile {
            file: names.get(&item.object_key).map(String::as_str),
            filename: &item.filename,
            mime: &item.mime,
            who: users
                .get(&item.uploader_id)
                .map_or("somebody who is gone", |u| u.display_name.as_str()),
            when: item.created_at,
            place: item.room_id.and_then(|id| rooms.get(&id)).map_or_else(
                || "not posted".to_string(),
                |room| nav_title(room, users, asker),
            ),
            size_bytes: item.size_bytes,
            starred: item.starred,
        })
        .collect();
    page::media(nav, &tiles)
}

/// The read-me for anybody who opens the folder in a text editor rather than
/// a browser.
fn readme_markdown(name: &str, rooms: &[Room], media: &[MediaRow]) -> String {
    let (y, m, d) = civil_date(now_ms());
    let bytes: i64 = media.iter().map(|item| item.size_bytes).sum();

    format!(
        "# {name}\n\n\
         Everything on this server, exported on {y:04}-{m:02}-{d:02}. Times \
         throughout are UTC.\n\n\
         ## What is in here\n\n\
         - `{}` — open this in any web browser. Every conversation, laid out \
         the way Linger lays it out, with the pictures in place.\n\
         - `rooms/` and `direct/` — one conversation per name, in the order \
         things were said, three ways: a page (`.html`), plain text \
         (`.md`), and data for programs (`.json`). {} conversation{}. A \
         board lists its posts, and each post is in a folder named after \
         the board.\n\
         - `media/` — every file anybody shared. {} file{}, {}.\n\
         - `{}` and `media.md` — every file: who shared each one, when, and in \
         which room.\n\n\
         ## Reading it\n\n\
         These are plain web pages, plain markdown and plain files. Any \
         browser opens the pages and any text editor opens the rest. You do \
         not need Linger, or an account, or this server to still exist.\n\n\
         Deleted messages are not here. Somebody deleted them.\n",
        page::INDEX,
        rooms.len(),
        if rooms.len() == 1 { "" } else { "s" },
        media.len(),
        if media.len() == 1 { "" } else { "s" },
        human_size(bytes),
        page::MEDIA,
    )
}

// ---------------------------------------------------------------------------
// The zip
// ---------------------------------------------------------------------------

/// Write the archive. Synchronous, and called from `spawn_blocking`.
fn write_zip(target: &Path, root: &str, entries: &[Entry]) -> anyhow::Result<()> {
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    let file = std::fs::File::create(target)?;
    let mut zip = ZipWriter::new(std::io::BufWriter::new(file));

    for entry in entries {
        let options = SimpleFileOptions::default()
            .compression_method(if entry.compress {
                CompressionMethod::Deflated
            } else {
                // Media is already compressed. Deflating a JPEG spends the CPU
                // of the whole export to save a fraction of a percent.
                CompressionMethod::Stored
            })
            // An archive of a server with a lot of video is over 4 GB, which is
            // where zip needs its 64-bit fields.
            .large_file(true);
        // A file deleted while the archive was being built (#502) is left
        // out, like one already gone when its bytes were looked for, rather
        // than costing somebody the whole archive. Opened before its entry
        // is started, so it leaves no empty one behind.
        let mut source = match std::fs::File::open(&entry.source) {
            Ok(source) => source,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err.into()),
        };
        zip.start_file(format!("{root}/{}", entry.name), options)?;
        std::io::copy(&mut source, &mut zip)?;
    }

    zip.finish()?.flush()?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Small things
// ---------------------------------------------------------------------------

/// A filename that is safe inside an archive and still recognisable outside it.
///
/// Uploaded filenames are somebody else's text, so this is also the zip-slip
/// guard: no directories, no `..`, nothing that can climb out of `media/` when
/// an unzipper puts it back on a disk.
fn archive_filename(raw: &str, taken: &mut HashSet<String>) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or(raw);
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let cleaned = cleaned.trim().trim_start_matches('.').trim().to_string();
    let cleaned = if cleaned.is_empty() {
        "file".to_string()
    } else {
        cleaned
    };

    if taken.insert(cleaned.clone()) {
        return cleaned;
    }
    // Two people shared `IMG_0001.jpg`. Both keep their name.
    let (stem, ext) = match cleaned.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem.to_string(), format!(".{ext}")),
        _ => (cleaned.clone(), String::new()),
    };
    for n in 2..10_000 {
        let candidate = format!("{stem} ({n}){ext}");
        if taken.insert(candidate.clone()) {
            return candidate;
        }
    }
    cleaned
}

/// A filename inside a markdown link. Spaces and brackets end a link early.
fn link_target(name: &str) -> String {
    name.replace(' ', "%20")
        .replace('(', "%28")
        .replace(')', "%29")
}

/// A table cell that cannot break the table.
fn escape_cell(text: &str) -> String {
    text.replace('|', "\\|").replace('\n', " ")
}

fn human_size(bytes: i64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    #[allow(clippy::cast_precision_loss)]
    let mut size = bytes.max(0) as f64;
    let mut unit = 0;
    while size >= 1024.0 && unit < UNITS.len() - 1 {
        size /= 1024.0;
        unit += 1;
    }
    if unit == 0 {
        format!("{} B", bytes.max(0))
    } else {
        format!("{size:.1} {}", UNITS[unit])
    }
}

/// `HH:MM`, UTC.
fn clock(unix_ms: i64) -> String {
    let secs = unix_ms.div_euclid(1000);
    let day_secs = secs.rem_euclid(86_400);
    format!("{:02}:{:02}", day_secs / 3600, (day_secs % 3600) / 60)
}

/// Unix milliseconds to a UTC calendar date.
///
/// Written out rather than pulled in: one date format in one file does not
/// justify a date library, and the algorithm (Howard Hinnant's `civil_from_days`)
/// is short enough to read and test. UTC only — the server does not know what
/// timezone a reader is in, and the archive says which one it used.
fn civil_date(unix_ms: i64) -> (i64, u32, u32) {
    let days = unix_ms.div_euclid(86_400_000);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A line saying somebody joined voice reads as one line in the archive,
    /// not as them having typed "joined voice" (#473).
    #[test]
    fn a_join_line_is_who_and_when_and_nothing_under_it() {
        let line = Message {
            id: MessageId::new(),
            room_id: RoomId::new(),
            author_id: UserId::new(),
            body: crate::join_line::BODY.to_string(),
            reply_to: None,
            attachments: Vec::new(),
            reactions: Vec::new(),
            pinned_at: None,
            edited_at: None,
            deleted_at: None,
            created_at: 20 * 3_600_000 + 50 * 60_000,
            motd: None,
            voice_join: Some(true),
            poll: None,
            poll_closed: None,
            left: None,
            screen_share: None,
            title: None,
            post_id: None,
        };
        let written = message_markdown(
            &line,
            &HashMap::new(),
            &HashMap::new(),
            &HashMap::new(),
            &HashMap::new(),
            1,
        );
        assert_eq!(written, "**20:50** — somebody who is gone joined voice\n\n");
    }

    /// A line saying somebody left a group DM reads as one line in the
    /// archive, not as them having typed "left" (#565).
    #[test]
    fn a_left_line_is_who_and_when_and_nothing_under_it() {
        let line = Message {
            id: MessageId::new(),
            room_id: RoomId::new(),
            author_id: UserId::new(),
            body: crate::repo::dms::LEFT_BODY.to_string(),
            reply_to: None,
            attachments: Vec::new(),
            reactions: Vec::new(),
            pinned_at: None,
            edited_at: None,
            deleted_at: None,
            created_at: 20 * 3_600_000 + 50 * 60_000,
            motd: None,
            voice_join: None,
            poll: None,
            poll_closed: None,
            left: Some(true),
            screen_share: None,
            title: None,
            post_id: None,
        };
        let written = message_markdown(
            &line,
            &HashMap::new(),
            &HashMap::new(),
            &HashMap::new(),
            &HashMap::new(),
            1,
        );
        assert_eq!(written, "**20:50** — somebody who is gone left\n\n");
    }

    /// A line saying somebody shared their screen reads as one line in the
    /// archive, who and when and never what (#746).
    #[test]
    fn a_share_line_is_who_and_when_and_nothing_under_it() {
        let line = Message {
            id: MessageId::new(),
            room_id: RoomId::new(),
            author_id: UserId::new(),
            body: crate::share_line::BODY.to_string(),
            reply_to: None,
            attachments: Vec::new(),
            reactions: Vec::new(),
            pinned_at: None,
            edited_at: None,
            deleted_at: None,
            created_at: 20 * 3_600_000 + 50 * 60_000,
            motd: None,
            voice_join: None,
            poll: None,
            poll_closed: None,
            left: None,
            screen_share: Some(true),
            title: None,
            post_id: None,
        };
        let written = message_markdown(
            &line,
            &HashMap::new(),
            &HashMap::new(),
            &HashMap::new(),
            &HashMap::new(),
            1,
        );
        assert_eq!(
            written,
            "**20:50** — somebody who is gone shared their screen\n\n"
        );
    }

    /// A poll reads as its question and who picked what, not the words an
    /// old app would show (#474).
    #[test]
    fn a_poll_is_its_question_and_who_picked_what() {
        let voter = UserId::new();
        let asked = Message {
            id: MessageId::new(),
            room_id: RoomId::new(),
            author_id: UserId::new(),
            body: "**Poll:** Horde or Alliance?\n\n- Horde\n- Alliance".to_string(),
            reply_to: None,
            attachments: Vec::new(),
            reactions: Vec::new(),
            pinned_at: None,
            edited_at: None,
            deleted_at: None,
            created_at: 20 * 3_600_000,
            motd: None,
            voice_join: None,
            poll: Some(linger_core::wire::Poll {
                question: "Horde or Alliance?".to_string(),
                choices: vec![
                    linger_core::wire::PollChoice {
                        text: "Horde".to_string(),
                        voter_ids: vec![voter],
                    },
                    linger_core::wire::PollChoice {
                        text: "Alliance".to_string(),
                        voter_ids: Vec::new(),
                    },
                ],
                multi: false,
                closes_at: 0,
                closed_at: Some(0),
                closed_by: None,
            }),
            poll_closed: None,
            left: None,
            screen_share: None,
            title: None,
            post_id: None,
        };
        let written = message_markdown(
            &asked,
            &HashMap::new(),
            &HashMap::new(),
            &HashMap::new(),
            &HashMap::new(),
            1,
        );
        assert_eq!(
            written,
            "**20:00** — somebody who is gone asked a poll\n\n**Horde or Alliance?**\n\n\
             - Horde — somebody who is gone\n- Alliance\n\n\
             *Closed on its own on 1970-01-01.*\n\n"
        );
    }

    /// Uploaded filenames are somebody else's text, and this is the guard that
    /// stops one climbing out of `media/` when an archive is unzipped.
    #[test]
    fn a_filename_cannot_climb_out_of_the_archive() {
        let mut taken = HashSet::new();
        for hostile in [
            "../../etc/passwd",
            "..\\..\\windows\\system32\\config",
            "/etc/shadow",
            "..",
            "...",
            "",
            "   ",
        ] {
            let safe = archive_filename(hostile, &mut taken);
            assert!(!safe.contains('/'), "{hostile:?} became {safe:?}");
            assert!(!safe.contains('\\'), "{hostile:?} became {safe:?}");
            assert!(!safe.starts_with('.'), "{hostile:?} became {safe:?}");
            assert!(!safe.is_empty(), "{hostile:?} became empty");
        }
    }

    /// A message deleted while an archive builds takes its file at once
    /// (#502), so the file can vanish between being found and being zipped.
    /// The archive goes on without it.
    #[test]
    fn a_file_deleted_while_the_archive_builds_is_left_out() {
        use std::io::Read;

        let dir = tempfile::tempdir().unwrap();
        let kept = dir.path().join("kept.txt");
        std::fs::write(&kept, b"still here").unwrap();
        let entries = [
            Entry {
                name: "media/gone.jpg".to_string(),
                source: dir.path().join("gone.jpg"),
                compress: false,
            },
            Entry {
                name: "media/kept.txt".to_string(),
                source: kept,
                compress: true,
            },
        ];
        let target = dir.path().join("out.zip");
        write_zip(&target, "linger-test", &entries).unwrap();

        let mut zip = zip::ZipArchive::new(std::fs::File::open(&target).unwrap()).unwrap();
        assert_eq!(
            zip.file_names().collect::<Vec<_>>(),
            ["linger-test/media/kept.txt"]
        );
        let mut text = String::new();
        zip.by_index(0).unwrap().read_to_string(&mut text).unwrap();
        assert_eq!(text, "still here");
    }

    #[test]
    fn two_people_who_shared_img_0001_both_keep_their_file() {
        let mut taken = HashSet::new();
        assert_eq!(archive_filename("IMG_0001.jpg", &mut taken), "IMG_0001.jpg");
        assert_eq!(
            archive_filename("IMG_0001.jpg", &mut taken),
            "IMG_0001 (2).jpg"
        );
        assert_eq!(
            archive_filename("IMG_0001.jpg", &mut taken),
            "IMG_0001 (3).jpg"
        );
        // An ordinary name is left exactly as it was.
        assert_eq!(
            archive_filename("holiday photo.png", &mut taken),
            "holiday photo.png"
        );
    }

    #[test]
    fn dates_are_utc_and_survive_the_awkward_ones() {
        assert_eq!(civil_date(0), (1970, 1, 1));
        // A leap day, and the day after it.
        assert_eq!(civil_date(1_709_164_800_000), (2024, 2, 29));
        assert_eq!(civil_date(1_709_251_200_000), (2024, 3, 1));
        // 2000 is a leap year and 1900 was not; the century rule is where a
        // hand-written date function usually goes wrong.
        assert_eq!(civil_date(951_782_400_000), (2000, 2, 29));
        assert_eq!(civil_date(-2_208_988_800_000), (1900, 1, 1));
    }

    #[test]
    fn clocks_read_in_utc_and_do_not_wrap_backwards() {
        assert_eq!(clock(0), "00:00");
        assert_eq!(clock(3_600_000 + 120_000), "01:02");
        assert_eq!(clock(86_399_000), "23:59");
        // Before the epoch still reads as a time of day rather than as a
        // negative number of hours.
        assert_eq!(clock(-1_000), "23:59");
    }

    #[test]
    fn sizes_read_the_way_a_person_says_them() {
        assert_eq!(human_size(0), "0 B");
        assert_eq!(human_size(999), "999 B");
        assert_eq!(human_size(1024), "1.0 KB");
        assert_eq!(human_size(5 * 1024 * 1024), "5.0 MB");
    }

    #[test]
    fn a_table_cell_cannot_break_the_table() {
        assert_eq!(escape_cell("a|b"), "a\\|b");
        assert_eq!(escape_cell("two\nlines"), "two lines");
    }

    #[test]
    fn an_export_key_is_never_mistaken_for_an_attachment() {
        let key = object_key(ExportId::new());
        assert!(key.starts_with("exports/"));
        assert!(key.ends_with(".zip"));
    }

    /// One file of `size` bytes, as `media_rows` hands it over.
    fn file(size_bytes: i64) -> MediaRow {
        MediaRow {
            object_key: "objects/x".to_string(),
            filename: "x.png".to_string(),
            mime: "image/png".to_string(),
            size_bytes,
            uploader_id: UserId::new(),
            room_id: None,
            starred: false,
            created_at: 0,
        }
    }

    #[test]
    fn an_archive_needs_its_files_once_here_and_twice_on_s3() {
        // Local reads the files where they are; S3 downloads them into
        // scratch and zips them beside themselves (#504, ARCHITECTURE §8).
        let media = [file(1000), file(500)];
        assert_eq!(room_needed(&media, false), 1500 + HEADROOM_BYTES);
        assert_eq!(room_needed(&media, true), 3000 + HEADROOM_BYTES);
        assert_eq!(room_needed(&[], false), HEADROOM_BYTES);
        // A size that makes no sense can't wrap round into "plenty of room".
        assert_eq!(
            room_needed(&[file(i64::MAX), file(i64::MAX)], true),
            u64::MAX
        );
        assert_eq!(room_needed(&[file(-5)], false), HEADROOM_BYTES);
    }

    /// Written straight to the tables, as the routes would leave them: the
    /// `posts` triggers keep the board's list from the messages.
    async fn said(
        db: &sqlx::SqlitePool,
        id: u8,
        board: RoomId,
        author: UserId,
        body: &str,
        title: Option<&str>,
        post: Option<u8>,
    ) -> MessageId {
        let id = MessageId::from_slice(&[0, 0, 0, 0, 0, 0, 0x70, 0, 0x80, 0, 0, 0, 0, 0, 0, id])
            .unwrap();
        let post = post.map(|p| {
            MessageId::from_slice(&[0, 0, 0, 0, 0, 0, 0x70, 0, 0x80, 0, 0, 0, 0, 0, 0, p]).unwrap()
        });
        sqlx::query(
            "INSERT INTO messages (id, room_id, author_id, body, created_at, title, post_id)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(id.to_vec())
        .bind(board.to_vec())
        .bind(author.to_vec())
        .bind(body)
        .bind(1_765_000_000_000_i64)
        .bind(title)
        .bind(post.map(|p| p.to_vec()))
        .execute(db)
        .await
        .unwrap();
        id
    }

    /// Every file `write_board` wrote, by its name under `scratch`, as text.
    fn board_files(scratch: &Path, place: &str, posts: &[String]) -> HashMap<String, String> {
        ["md", "html", "json"]
            .into_iter()
            .map(|kind| format!("{place}.{kind}"))
            .chain(posts.iter().cloned())
            .map(|name| {
                let text = std::fs::read_to_string(scratch.join(&name)).unwrap();
                (name, text)
            })
            .collect()
    }

    /// A board is exported as one moment of it (#1005). Whatever changes on
    /// it after that moment (a post started, a reply, a post deleted) is in
    /// none of its files, though each is there for a read made after it: the
    /// list, the board's data and every post's pages are read through one
    /// read transaction, never the pool. A read that went round it would see
    /// the new post in the data but not the list, or the other way round.
    #[tokio::test]
    async fn a_board_is_exported_as_one_moment_of_it() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::init(&dir.path().join("linger.db"))
            .await
            .unwrap();
        let config = crate::config::tests::config(None, None);
        let (pat, board) = (UserId::new(), RoomId::new());
        sqlx::query(
            "INSERT INTO users (id, username, display_name, password_hash, created_at)
             VALUES (?, 'pat', 'Pat', 'x', 0)",
        )
        .bind(pat.to_vec())
        .execute(&db.write)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO rooms (id, slug, name, position, created_at, kind)
             VALUES (?, 'guides', 'WoW guides', 0, 0, 'board')",
        )
        .bind(board.to_vec())
        .execute(&db.write)
        .await
        .unwrap();
        let guide = said(
            &db.write,
            1,
            board,
            pat,
            "Start here",
            Some("Dungeon guide"),
            None,
        )
        .await;
        said(&db.write, 2, board, pat, "thanks for this", None, Some(1)).await;
        let spam = said(
            &db.write,
            3,
            board,
            pat,
            "buy gold",
            Some("Cheap gold"),
            None,
        )
        .await;

        let room = crate::repo::rooms::boards(&db.read)
            .await
            .unwrap()
            .remove(0);
        let users: HashMap<UserId, User> = crate::repo::users::all(&db.read)
            .await
            .unwrap()
            .into_iter()
            .map(|u| (u.id, u))
            .collect();
        let (names, emoji) = (HashMap::new(), HashMap::new());
        let ctx = page::Context {
            users: &users,
            names: &names,
            emoji: &emoji,
        };
        let nav = page::Nav {
            server: "Porch".to_string(),
            rooms: Vec::new(),
            dms: Vec::new(),
        };
        let place = "rooms/guides";

        // The moment: a read transaction that has read, so its snapshot is
        // taken (SQLite's BEGIN waits for the first read to take one).
        let mut moment = db.read.begin().await.unwrap();
        sqlx::query("SELECT COUNT(*) FROM messages")
            .fetch_one(&mut *moment)
            .await
            .unwrap();

        // After it: a new post, a reply in the first, the second deleted the
        // way deleting a post does it.
        said(
            &db.write,
            4,
            board,
            pat,
            "who is in",
            Some("Raid comps"),
            None,
        )
        .await;
        said(&db.write, 5, board, pat, "late reply", None, Some(1)).await;
        sqlx::query(&format!(
            "UPDATE messages SET {} WHERE (id = ? OR post_id = ?) AND deleted_at IS NULL",
            crate::repo::messages::TOMBSTONE
        ))
        .bind(now_ms())
        .bind(spam.to_vec())
        .bind(spam.to_vec())
        .execute(&db.write)
        .await
        .unwrap();

        let then = tempfile::tempdir().unwrap();
        let posts = write_board(
            &mut moment,
            &config,
            &room,
            place,
            pat,
            &ctx,
            &nav,
            then.path(),
        )
        .await
        .unwrap();
        moment.commit().await.unwrap();
        let files = board_files(then.path(), place, &posts);
        assert_eq!(
            files.len(),
            3 + 2 * 3,
            "the board and its two posts then: {posts:?}"
        );
        let all: String = files.values().map(String::as_str).collect();
        for gone in ["Raid comps", "who is in", "late reply"] {
            assert!(!all.contains(gone), "{gone:?} came after the moment");
        }
        for list in [
            &files[&format!("{place}.md")],
            &files[&format!("{place}.html")],
        ] {
            assert!(list.contains("Dungeon guide") && list.contains("Cheap gold"));
        }
        let data = &files[&format!("{place}.json")];
        for words in ["Start here", "thanks for this", "buy gold"] {
            assert!(data.contains(words), "the board's data then has {words:?}");
        }
        assert!(files[&format!("{place}/{guide}.md")].contains("thanks for this"));
        assert!(files[&format!("{place}/{spam}.md")].contains("buy gold"));

        // The same board read now has every change, so the first read
        // missed them because of its moment, not because they weren't made.
        let mut now = db.read.begin().await.unwrap();
        let later = tempfile::tempdir().unwrap();
        let posts = write_board(
            &mut now,
            &config,
            &room,
            place,
            pat,
            &ctx,
            &nav,
            later.path(),
        )
        .await
        .unwrap();
        now.commit().await.unwrap();
        let files = board_files(later.path(), place, &posts);
        let list = &files[&format!("{place}.md")];
        assert!(list.contains("Raid comps") && !list.contains("Cheap gold"));
        let data = &files[&format!("{place}.json")];
        assert!(
            data.contains("who is in") && data.contains("late reply") && !data.contains("buy gold")
        );
        assert!(files[&format!("{place}/{guide}.md")].contains("late reply"));
    }
}
