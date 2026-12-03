//! Messages, reactions, and read markers (PROTOCOL §4).
//!
//! Deletes are tombstones — the row stays so reply chains survive, but the
//! files on it go with the delete (#502). And per the AGENTS.md hard rule:
//! nothing here computes or returns an unread count, and nothing ever will.
//!
//! Files are uploaded first and attached second (PROTOCOL §6): by the time an
//! `attachment_id` reaches this module the bytes are already stored, checked
//! and re-encoded, and all that is left is to say which message they belong to.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use linger_core::gateway::ServerEvent;
use linger_core::limits::{
    CUSTOM_REACTION_PREFIX, MAX_ATTACHMENTS_PER_MESSAGE, MAX_REACTIONS_PER_MESSAGE,
    RATE_MESSAGE_SEND,
};
use linger_core::wire::{
    CreateMessageRequest, EditMessageRequest, Message, UpdateReadMarkerRequest,
};
use linger_core::{EmojiId, MessageId, RoomId, UserId};
use serde::Deserialize;

use crate::auth::{self, AuthedUser, Standing};
use crate::db::now_ms;
use crate::error::ApiError;
use crate::state::AppState;
use crate::{repo, validate};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/rooms/{id}/messages", get(page).post(create))
        .route("/rooms/{id}/read", put(put_read_marker))
        .route("/read", get(read_map))
        .route("/messages/{id}", get(one).patch(edit).delete(delete))
        .route("/messages/{id}/pin", post(pin).delete(unpin))
        .route(
            "/messages/{id}/reactions/{key}",
            put(add_reaction).delete(remove_reaction),
        )
}

#[derive(Deserialize)]
struct PageQuery {
    before: Option<MessageId>,
    after: Option<MessageId>,
    /// Centre the page on this message instead of paging from an edge
    /// (PROTOCOL §4). This is how a search hit is opened.
    around: Option<MessageId>,
    limit: Option<u32>,
}

async fn page(
    State(state): State<AppState>,
    auth: AuthedUser,
    Path(room_id): Path<RoomId>,
    Query(query): Query<PageQuery>,
) -> Result<Json<Vec<Message>>, ApiError> {
    // A DM this person is not in answers exactly like a room that does not
    // exist (PROTOCOL §3.1) — 404, not 403, because "you may not read this"
    // confirms there is something to read.
    repo::rooms::visible_to(&state.db.read, room_id, auth.id).await?;
    let limit = query.limit.unwrap_or(50).clamp(1, 100);

    let Some(around) = query.around else {
        return repo::messages::page(
            &state.db.read,
            &state.config,
            room_id,
            query.before,
            query.after,
            limit,
        )
        .await
        .map(Json);
    };

    // Asking for a window *and* an edge is two different pages, and guessing
    // which one was meant is how a client ends up with history it did not ask
    // for and cannot tell is wrong.
    if query.before.is_some() || query.after.is_some() {
        return Err(ApiError::validation(
            "Ask for a window around a message or a page before one, not both.",
        ));
    }
    // A message that is not in this room means the caller is holding a stale
    // id — after a delete, or from another room. "Nothing here" and "not that
    // room" send a reader looking in different places.
    let target = repo::messages::expect(&state.db.read, &state.config, around).await?;
    if target.room_id != room_id {
        return Err(ApiError::not_found("That message isn't in this room."));
    }

    repo::messages::window(&state.db.read, &state.config, room_id, around, limit)
        .await
        .map(Json)
}

async fn create(
    State(state): State<AppState>,
    auth: AuthedUser,
    Path(room_id): Path<RoomId>,
    Json(req): Json<CreateMessageRequest>,
) -> Result<Json<Message>, ApiError> {
    if let Err(retry) = state
        .limiter
        .check(&format!("msg:{}", auth.id), RATE_MESSAGE_SEND)
    {
        return Err(ApiError::rate_limited(retry));
    }

    let nonce = req.nonce.as_deref().map(validate::nonce).transpose()?;

    let room = repo::rooms::visible_to(&state.db.read, room_id, auth.id).await?;
    // A retry of a post that was saved, whose answer was lost on the way back
    // (#524): the message saved then, and nothing new. Asked before the files
    // are checked, because a retry's files are on that message already, and
    // before the room's archived check, because it was posted while it wasn't.
    if let Some(nonce) = nonce {
        if let Some(saved) = repo::nonces::posted(&state.db.read, auth.id, nonce, now_ms()).await? {
            return already_posted(&state, room_id, saved).await.map(Json);
        }
    }
    if room.archived {
        return Err(ApiError::validation("That room is archived."));
    }
    let attachment_ids = req.attachment_ids.clone().unwrap_or_default();
    check_attachments(&state, auth.id, &attachment_ids).await?;
    let body = if attachment_ids.is_empty() {
        validate::message_body(&req.body)?
    } else {
        validate::caption(&req.body)?
    };
    if let Some(reply_to) = req.reply_to {
        let parent = repo::messages::expect(&state.db.read, &state.config, reply_to).await?;
        if parent.room_id != room_id {
            return Err(ApiError::validation("Replies stay in their room."));
        }
    }

    let id = MessageId::new();
    let links = crate::links::extract(&body);
    let now = now_ms();
    // Everything posting writes is one transaction (#524): a failure partway
    // leaves nothing behind, rather than a saved message the sender was told
    // didn't send, and posts again when they press Retry. It is also one
    // commit instead of one per write. Nothing slow happens inside it.
    let mut tx = state.db.write.begin().await?;
    if let Some(nonce) = nonce {
        // Asked again in here, where this post has the one writer to itself
        // (`db.rs`): a retry sent while the first try was still being saved
        // waited for it, and finds it now.
        if let Some(saved) = repo::nonces::check_in(&mut tx, auth.id, nonce, now).await? {
            tx.rollback().await?;
            return already_posted(&state, room_id, saved).await.map(Json);
        }
    }
    sqlx::query(
        "INSERT INTO messages (id, room_id, author_id, body, reply_to, created_at)
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(id.to_vec())
    .bind(room_id.to_vec())
    .bind(auth.id.to_vec())
    .bind(&body)
    .bind(req.reply_to.map(|r| r.to_vec()))
    .bind(now)
    .execute(&mut *tx)
    .await?;
    if let Some(nonce) = nonce {
        repo::nonces::remember(&mut *tx, auth.id, nonce, id, now).await?;
    }

    // What the message links to, recorded as it is posted so the media grid's
    // links are a table read rather than a scan of every body ever written
    // (SPEC §4.4). The cards themselves are filled in later, on demand, by
    // `POST /links/preview` — nothing here touches the network.
    repo::links::replace_for_message(&mut tx, id, &links).await?;

    // Attaching is the last step of the upload pipeline (ARCHITECTURE §8): the
    // file has been stored and checked for a while by now, and this is the
    // moment it becomes part of the conversation.
    for attachment_id in &attachment_ids {
        sqlx::query("UPDATE attachments SET message_id = ? WHERE id = ? AND message_id IS NULL")
            .bind(id.to_vec())
            .bind(attachment_id.to_vec())
            .execute(&mut *tx)
            .await?;
    }

    // Saying something is catching up: your own message never makes a room
    // look new on any of your devices (#454). Moved here rather than left to
    // the sending device, whose debounced write is lost when a phone is put
    // away straight after sending.
    advance_read_marker(&mut *tx, auth.id, room_id, id).await?;
    tx.commit().await?;

    let message = repo::messages::expect(&state.db.read, &state.config, id).await?;
    state
        .gateway
        .publish(ServerEvent::MessageCreate(message.clone()));
    // The phones it should wake (#830), in the background: posting never
    // waits on the relay.
    crate::push::message_posted(&state, &message);
    Ok(Json(message))
}

/// The answer to a retry of a post that was saved (#524): that message as it
/// is now, and nothing else happens. No second `message.create`, no read
/// marker moved, no files taken: the first try did all of that.
///
/// Edited since, it's the edited message. Deleted since, it's the tombstone,
/// and the retry posts nothing: the key stays spent, so a retry can't bring
/// back what its author or a host took down.
///
/// Asking a poll answers its retries with this too (`routes::polls`).
pub(crate) async fn already_posted(
    state: &AppState,
    room_id: RoomId,
    id: MessageId,
) -> Result<Message, ApiError> {
    let message = repo::messages::expect(&state.db.read, &state.config, id).await?;
    // The same send can't land in two rooms. An app that reuses a key for a
    // post somewhere else is broken, and the message from the other room is
    // not the answer to this one.
    if message.room_id != room_id {
        return Err(ApiError::conflict(
            "That send was already posted in another conversation.",
        ));
    }
    Ok(message)
}

/// A message may only carry uploads that finished, that this person uploaded,
/// and that are not already hanging off another message.
///
/// The uploader check is the one that matters: without it, an attachment id is
/// a bearer token for somebody else's file, and posting it would republish
/// their upload under your name.
async fn check_attachments(
    state: &AppState,
    author: UserId,
    ids: &[linger_core::AttachmentId],
) -> Result<(), ApiError> {
    if ids.is_empty() {
        return Ok(());
    }
    if ids.len() > MAX_ATTACHMENTS_PER_MESSAGE {
        return Err(ApiError::validation(format!(
            "One message carries at most {MAX_ATTACHMENTS_PER_MESSAGE} files."
        )));
    }
    let mut seen = std::collections::HashSet::new();
    for id in ids {
        if !seen.insert(*id) {
            return Err(ApiError::validation("That file is on the message twice."));
        }
        let record = repo::attachments::record(&state.db.read, *id)
            .await?
            .ok_or_else(|| ApiError::not_found("No such upload."))?;
        if record.uploader_id != author {
            return Err(ApiError::forbidden("That upload isn't yours."));
        }
        if record.state != "complete" {
            return Err(ApiError::validation("That upload hasn't finished."));
        }
        if record.message_id.is_some() {
            return Err(ApiError::conflict("That file is already on a message."));
        }
        // On a message, it would go when the message is deleted (#359).
        if repo::emoji::is_picture(&state.db.read, *id).await? {
            return Err(ApiError::conflict(
                "That picture is one of the server's emoji.",
            ));
        }
    }
    Ok(())
}

/// A message this person is allowed to touch at all.
///
/// Every route below takes a message id straight from the caller, and a message
/// id is a bare UUID with nothing in it that says which room it belongs to — so
/// without this, a DM's message could be edited, deleted, pinned, reacted to or
/// used as a read marker by anybody who came by the id (SPEC §4.13). The room
/// check is the same one the room routes make, and it answers the same way: a
/// message in a DM you are not in is `NOT_FOUND`, exactly like a message that
/// was never there.
async fn reachable(state: &AppState, id: MessageId, user_id: UserId) -> Result<Message, ApiError> {
    let message = repo::messages::expect(&state.db.read, &state.config, id).await?;
    repo::rooms::visible_to(&state.db.read, message.room_id, user_id).await?;
    Ok(message)
}

/// The one answer for a message somebody can't have: never there, or in a
/// DM they aren't in. `reachable`'s two sentences would tell them apart.
const NO_SUCH_MESSAGE: &str = "No such message on this server.";

/// One message, for its link (PROTOCOL §4, #993): the app draws a link to a
/// message as a card and opens it from this. Somebody who couldn't read the
/// message in its room gets exactly what an id that names nothing gets, word
/// for word, so a link into a DM tells a stranger holding it nothing, not
/// even that a message is there. A deleted message is its tombstone, so a
/// link can say it was deleted.
async fn one(
    State(state): State<AppState>,
    auth: AuthedUser,
    Path(id): Path<MessageId>,
) -> Result<Json<Message>, ApiError> {
    let Some(message) = repo::messages::by_id(&state.db.read, &state.config, id).await? else {
        return Err(ApiError::not_found(NO_SUCH_MESSAGE));
    };
    match repo::rooms::visible_to(&state.db.read, message.room_id, auth.id).await {
        Ok(_) => Ok(Json(message)),
        Err(refused) if refused.status == StatusCode::NOT_FOUND => {
            Err(ApiError::not_found(NO_SUCH_MESSAGE))
        }
        Err(other) => Err(other),
    }
}

async fn edit(
    State(state): State<AppState>,
    auth: AuthedUser,
    Path(id): Path<MessageId>,
    Json(req): Json<EditMessageRequest>,
) -> Result<Json<Message>, ApiError> {
    let message = reachable(&state, id, auth.id).await?;
    if message.deleted_at.is_some() {
        return Err(ApiError::not_found("That message is gone."));
    }
    if message.author_id != auth.id {
        return Err(ApiError::forbidden("Only the author can edit a message."));
    }
    // The line says what the message of the day was set to, then. Changing it
    // would make the room's history say something that never happened (#464).
    if message.motd == Some(true) {
        return Err(ApiError::validation(
            "That line can't be edited. Set a new message of the day instead.",
        ));
    }
    // Nor the line saying somebody joined voice (#473), that a poll closed
    // (#474), that somebody left a group DM (#565) or shared their screen
    // (#746): nobody typed them.
    if message.voice_join == Some(true)
        || message.poll_closed.is_some()
        || message.left == Some(true)
        || message.screen_share == Some(true)
    {
        return Err(ApiError::validation("That line can't be edited."));
    }
    // Nor a poll: its votes would end up pointing at different words (#474).
    if message.poll.is_some() {
        return Err(ApiError::validation("A poll can't be edited."));
    }
    let body = if message.attachments.is_empty() {
        validate::message_body(&req.body)?
    } else {
        validate::caption(&req.body)?
    };

    sqlx::query("UPDATE messages SET body = ?, edited_at = ? WHERE id = ?")
        .bind(&body)
        .bind(now_ms())
        .bind(id.to_vec())
        .execute(&state.db.write)
        .await?;

    // An edit that takes a link out takes its card out of the collection too.
    // The archive follows what the message says now, not what it once said.
    repo::links::replace_for_message(
        &mut *state.db.write.acquire().await?,
        id,
        &crate::links::extract(&body),
    )
    .await?;

    let message = repo::messages::expect(&state.db.read, &state.config, id).await?;
    state
        .gateway
        .publish(ServerEvent::MessageUpdate(message.clone()));
    Ok(Json(message))
}

/// The author deletes their own message; the host or a co-host deletes
/// anybody's, except that a co-host can't delete the host's (#424).
async fn delete(
    State(state): State<AppState>,
    auth: AuthedUser,
    Path(id): Path<MessageId>,
) -> Result<StatusCode, ApiError> {
    let message = reachable(&state, id, auth.id).await?;
    if message.deleted_at.is_some() {
        return Ok(StatusCode::NO_CONTENT); // idempotent
    }
    if message.author_id != auth.id {
        let standing = auth::standing(&state.db.read, auth.id)
            .await?
            .unwrap_or(Standing::Member);
        if !standing.hosts() {
            return Err(ApiError::forbidden(
                "Only the author, the host or a co-host can delete a message.",
            ));
        }
        auth::refuse_on_the_host(
            &state.db.read,
            standing,
            message.author_id,
            "A co-host can't delete the host's messages.",
        )
        .await?;
    }

    // Tombstone, not removal: body empties, the row (and reply chains) survive.
    sqlx::query("UPDATE messages SET body = '', deleted_at = ?, pinned_at = NULL WHERE id = ?")
        .bind(now_ms())
        .bind(id.to_vec())
        .execute(&state.db.write)
        .await?;

    state.gateway.publish(ServerEvent::MessageDelete {
        id,
        room_id: message.room_id,
    });

    // What it carried goes too, now rather than at the sweeper's next pass
    // (#502): bytes, poster and display copy, then the rows. The delete has
    // already happened, so a store that can't delete right now is the
    // sweeper's to retry, not a failure to report; nothing serves or lists a
    // file whose message is deleted in the meantime. For the same reason the
    // wait is bounded: a bucket that stops answering must not hold the answer
    // past the app's own limit, so a delete that worked looks like one that
    // failed.
    match tokio::time::timeout(
        FILE_REMOVAL_WAIT,
        crate::expiry::take_from_message(&state, id),
    )
    .await
    {
        Ok(Ok(_)) => {}
        Ok(Err(err)) => {
            tracing::warn!(error = ?err, "could not take a deleted message's files; the sweeper will");
        }
        Err(_) => {
            tracing::warn!(
                "the store was slow to take a deleted message's files; the sweeper will finish"
            );
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

/// How long a delete waits for the store to take the message's files (#502).
/// Thirty deletes (ten files, each with a poster and a display copy) take a
/// second or two on a working bucket; the app gives up on an answer at 30.
const FILE_REMOVAL_WAIT: std::time::Duration = std::time::Duration::from_secs(5);

async fn set_pin(
    state: &AppState,
    id: MessageId,
    user_id: UserId,
    pinned: bool,
) -> Result<Json<Message>, ApiError> {
    let message = reachable(state, id, user_id).await?;
    if message.deleted_at.is_some() {
        return Err(ApiError::not_found("That message is gone."));
    }
    sqlx::query("UPDATE messages SET pinned_at = ? WHERE id = ?")
        .bind(pinned.then(now_ms))
        .bind(id.to_vec())
        .execute(&state.db.write)
        .await?;
    let message = repo::messages::expect(&state.db.read, &state.config, id).await?;
    state
        .gateway
        .publish(ServerEvent::MessageUpdate(message.clone()));
    Ok(Json(message))
}

async fn pin(
    State(state): State<AppState>,
    auth: AuthedUser,
    Path(id): Path<MessageId>,
) -> Result<Json<Message>, ApiError> {
    set_pin(&state, id, auth.id, true).await
}

async fn unpin(
    State(state): State<AppState>,
    auth: AuthedUser,
    Path(id): Path<MessageId>,
) -> Result<Json<Message>, ApiError> {
    set_pin(&state, id, auth.id, false).await
}

/// A reaction's key is one emoji, or `emoji:<id>` for one of the server's own
/// that still exists (SPEC §4.8, #485). The id is written the one way the
/// server writes ids, so a key is the same string everywhere it's compared.
async fn check_reaction_key(state: &AppState, key: &str) -> Result<(), ApiError> {
    let Some(id) = key.strip_prefix(CUSTOM_REACTION_PREFIX) else {
        return validate::reaction_emoji(key);
    };
    let known = match id.parse::<EmojiId>() {
        Ok(emoji) if emoji.to_string() == id => repo::emoji::picture_of(&state.db.read, emoji)
            .await?
            .is_some(),
        _ => false,
    };
    if known {
        Ok(())
    } else {
        Err(ApiError::not_found("That emoji isn't on this server."))
    }
}

async fn add_reaction(
    State(state): State<AppState>,
    auth: AuthedUser,
    Path((id, key)): Path<(MessageId, String)>,
) -> Result<StatusCode, ApiError> {
    check_reaction_key(&state, &key).await?;
    let message = reachable(&state, id, auth.id).await?;
    if message.deleted_at.is_some() {
        return Err(ApiError::not_found("That message is gone."));
    }
    // A line the server wrote about somebody joining voice, a poll closing,
    // somebody leaving a group DM or sharing their screen isn't something
    // anybody said (#473, #474, #565, #746).
    if message.voice_join == Some(true)
        || message.poll_closed.is_some()
        || message.left == Some(true)
        || message.screen_share == Some(true)
    {
        return Err(ApiError::validation("Nobody can react to that line."));
    }
    let off: Option<i64> = sqlx::query_scalar("SELECT reactions_off FROM rooms WHERE id = ?")
        .bind(message.room_id.to_vec())
        .fetch_optional(&state.db.read)
        .await?;
    if off.unwrap_or(0) != 0 {
        return Err(ApiError::forbidden("Reactions are off in this room."));
    }

    // At most six different emoji on a message (#485). The check and the write
    // are one statement, so two people adding a seventh at once can't both
    // get in: SQLite runs one write at a time.
    let wrote = sqlx::query(
        "INSERT OR IGNORE INTO reactions (message_id, user_id, key, created_at)
         SELECT ?1, ?2, ?3, ?4
         WHERE EXISTS (SELECT 1 FROM reactions WHERE message_id = ?1 AND key = ?3)
            OR (SELECT COUNT(DISTINCT key) FROM reactions WHERE message_id = ?1) < ?5",
    )
    .bind(id.to_vec())
    .bind(auth.id.to_vec())
    .bind(&key)
    .bind(now_ms())
    .bind(MAX_REACTIONS_PER_MESSAGE as i64)
    .execute(&state.db.write)
    .await?
    .rows_affected();
    if wrote == 0 {
        // Nothing written: either theirs was already there, which is fine, or
        // the message is full.
        let had: Option<i64> = sqlx::query_scalar(
            "SELECT 1 FROM reactions WHERE message_id = ? AND user_id = ? AND key = ?",
        )
        .bind(id.to_vec())
        .bind(auth.id.to_vec())
        .bind(&key)
        .fetch_optional(&state.db.read)
        .await?;
        if had.is_none() {
            return Err(ApiError::conflict(
                "This message has six different reactions, the most it can hold. Add yours to one of them.",
            ));
        }
        return Ok(StatusCode::NO_CONTENT);
    }

    publish_reaction(&state, id, message.room_id, &key).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Taking one back is always allowed, even in a room whose reactions are off
/// now, and needs no check that the emoji still exists: there's only ever
/// one's own to remove.
async fn remove_reaction(
    State(state): State<AppState>,
    auth: AuthedUser,
    Path((id, key)): Path<(MessageId, String)>,
) -> Result<StatusCode, ApiError> {
    // Taking a reaction back needs the same check putting one on does: without
    // it, a non-member with an id could still make the server fan out a
    // `reaction.update` for a DM's message.
    let message = reachable(&state, id, auth.id).await?;
    let removed =
        sqlx::query("DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND key = ?")
            .bind(id.to_vec())
            .bind(auth.id.to_vec())
            .bind(&key)
            .execute(&state.db.write)
            .await?
            .rows_affected();

    if removed > 0 {
        publish_reaction(&state, id, message.room_id, &key).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// `reaction.update` is the one frame that belongs to a room without naming
/// one — it names a message. So the room is resolved here and travels with the
/// frame rather than in it (`Gateway::publish_in`): a client that gets the
/// frame is holding the message already, and a `room_id` on the wire would be a
/// field that exists only to be got wrong.
async fn publish_reaction(
    state: &AppState,
    id: MessageId,
    room_id: RoomId,
    key: &str,
) -> Result<(), ApiError> {
    let group = repo::messages::reaction_group(&state.db.read, id, key).await?;
    state.gateway.publish_in(
        room_id,
        ServerEvent::ReactionUpdate {
            message_id: id,
            key: group.key,
            count: group.count,
            user_ids: group.user_ids,
        },
    );
    Ok(())
}

async fn put_read_marker(
    State(state): State<AppState>,
    auth: AuthedUser,
    Path(room_id): Path<RoomId>,
    Json(req): Json<UpdateReadMarkerRequest>,
) -> Result<StatusCode, ApiError> {
    let message = reachable(&state, req.last_read_id, auth.id).await?;
    if message.room_id != room_id {
        return Err(ApiError::validation("That message isn't in that room."));
    }
    let moved = advance_read_marker(&state.db.write, auth.id, room_id, req.last_read_id).await?;
    // Every one of your sessions, so what you read on your phone stops
    // looking new on a computer that stayed open (#647). Nobody else's: where
    // you've read to is yours alone. Only when it moved, so however often an
    // app asks, the frames are bounded by the messages there are to read.
    if moved {
        state.gateway.publish_to(
            auth.id,
            ServerEvent::ReadUpdate {
                room_id,
                last_read_id: req.last_read_id,
            },
        );
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Move a read marker to `message_id`, or leave it where it is if it is
/// already there or later (PROTOCOL §4). True when it moved.
///
/// Forward only, because one person has several devices: a phone that comes
/// back with an older position must not pull back what the desktop has
/// already read (#454). Message ids are UUIDv7, and SQLite compares blobs
/// byte by byte, so `>` on the column is "posted later".
///
/// Takes the write pool, or the transaction a post is written in, so a
/// message and its sender's marker are saved together (#524). A post doesn't
/// send `read.update`: its `message.create` reaches the author's sessions
/// already, and an app moves its own place to a message of its own.
pub(crate) async fn advance_read_marker<'e>(
    db: impl sqlx::SqliteExecutor<'e>,
    user_id: UserId,
    room_id: RoomId,
    message_id: MessageId,
) -> Result<bool, ApiError> {
    let done = sqlx::query(
        "INSERT INTO read_markers (user_id, room_id, last_read_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, room_id) DO UPDATE SET
           last_read_id = excluded.last_read_id, updated_at = excluded.updated_at
         WHERE excluded.last_read_id > read_markers.last_read_id",
    )
    .bind(user_id.to_vec())
    .bind(room_id.to_vec())
    .bind(message_id.to_vec())
    .bind(now_ms())
    .execute(db)
    .await?;
    // An upsert whose `WHERE` turns the update down changes no row.
    Ok(done.rows_affected() > 0)
}

async fn read_map(
    State(state): State<AppState>,
    auth: AuthedUser,
) -> Result<Json<linger_core::wire::ReadMap>, ApiError> {
    let rows: Vec<(Vec<u8>, Vec<u8>)> =
        sqlx::query_as("SELECT room_id, last_read_id FROM read_markers WHERE user_id = ?")
            .bind(auth.id.to_vec())
            .fetch_all(&state.db.read)
            .await?;
    let map = rows
        .into_iter()
        .map(|(room, msg)| {
            Ok((
                RoomId::from_slice(&room).map_err(anyhow::Error::from)?,
                MessageId::from_slice(&msg).map_err(anyhow::Error::from)?,
            ))
        })
        .collect::<Result<linger_core::wire::ReadMap, ApiError>>()?;
    Ok(Json(map))
}
