//! Messages, reactions, and read markers (PROTOCOL §4).
//!
//! Deletes are tombstones: the row stays so reply chains survive, but the
//! files on it go with the delete (#502), and so do its reactions and link
//! rows (#1004). And per the AGENTS.md hard rule:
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
use sqlx::Connection;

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
    /// On a board, the post to read: its opening and its replies (#987).
    post: Option<MessageId>,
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
    let room = repo::rooms::visible_to(&state.db.read, room_id, auth.id).await?;
    let limit = query.limit.unwrap_or(50).clamp(1, 100);

    // A board is read a post at a time (#987): its posts are separate
    // conversations, and one stream of all of them would be the titles gone
    // and every subject mixed. Only `around` may leave the post out, for a
    // link that doesn't know which post it's in.
    if let Some(post) = query.post {
        if !room.is_board() {
            return Err(ApiError::validation(ONLY_A_BOARD));
        }
        if !repo::posts::on_board(&state.db.read, room_id, post).await? {
            return Err(ApiError::not_found(repo::posts::NO_SUCH_POST));
        }
    } else if room.is_board() && query.around.is_none() {
        return Err(ApiError::validation("Name a post."));
    }

    let Some(around) = query.around else {
        return repo::messages::page(
            &state.db.read,
            &state.config,
            room_id,
            query.post,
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
    // room" send a reader looking in different places. Only for a message the
    // caller can see, though: one in a DM they aren't in is "no such message",
    // like an id that names nothing (#993).
    let target = repo::messages::seen_by(&state.db.read, &state.config, around, auth.id).await?;
    if target.room_id != room_id {
        return Err(ApiError::not_found("That message isn't in this room."));
    }
    // On a board the window is the message's own post, which is how a link
    // to a reply opens before the app knows which post it's in (#987).
    let post = repo::messages::post_of(&target);
    if query.post.is_some_and(|asked| Some(asked) != post) {
        return Err(ApiError::not_found("That message isn't in this post."));
    }

    repo::messages::window(&state.db.read, &state.config, room_id, post, around, limit)
        .await
        .map(Json)
}

/// Asked of a room or a DM's messages what only a board's have (#987).
pub(crate) const ONLY_A_BOARD: &str = "Only a board has posts.";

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
    // What this is on a board (#987): a post started, or a reply in one.
    // Exactly one of the two there, and neither anywhere else.
    let on_board = board_place(&state, room, room_id, &req).await?;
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
        // A reply to a message in a DM you aren't in is to no message at all
        // (#993): "replies stay in their room" would say it's there.
        let parent =
            repo::messages::seen_by(&state.db.read, &state.config, reply_to, auth.id).await?;
        if parent.room_id != room_id {
            return Err(ApiError::validation("Replies stay in their room."));
        }
        // On a board a quote is of something in the reply's own post, its
        // opening or a reply (#987): a quote only draws the quote.
        if let Some(BoardPlace::Reply(post)) = &on_board {
            if repo::messages::post_of(&parent) != Some(*post) {
                return Err(ApiError::validation(
                    "A reply quotes something in its own post.",
                ));
            }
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
    // Asked again in here too, with the writer to this post alone: a post
    // deleted, whole or its opening, between the check above and now takes
    // no reply, and a reply written anyway would hang off nothing anybody
    // can see.
    if let Some(BoardPlace::Reply(post)) = &on_board {
        repo::posts::takes_replies(&mut *tx, room_id, *post).await?;
    }
    let (title, post_id) = match &on_board {
        Some(BoardPlace::Post(title)) => (Some(title.as_str()), None),
        Some(BoardPlace::Reply(post)) => (None, Some(*post)),
        None => (None, None),
    };
    sqlx::query(
        "INSERT INTO messages (id, room_id, author_id, body, reply_to, created_at, title, post_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id.to_vec())
    .bind(room_id.to_vec())
    .bind(auth.id.to_vec())
    .bind(&body)
    .bind(req.reply_to.map(|r| r.to_vec()))
    .bind(now)
    .bind(title)
    .bind(post_id.map(|post| post.to_vec()))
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
    //
    // On a board it is your place in that post that moves, never the board's
    // (#987): the board's row stays bold for news on another post.
    match post_id.or(title.map(|_| id)) {
        Some(post) => {
            repo::posts::advance(&mut *tx, auth.id, post, id, now).await?;
        }
        None => {
            advance_read_marker(&mut *tx, auth.id, room_id, id).await?;
        }
    }
    tx.commit().await?;

    let message = repo::messages::expect(&state.db.read, &state.config, id).await?;
    state
        .gateway
        .publish(ServerEvent::MessageCreate(message.clone()));
    // A post started or replied in moves in its board's list (#987).
    publish_post(&state, repo::messages::post_of(&message)).await;
    // The phones it should wake (#830), in the background: posting never
    // waits on the relay.
    crate::push::message_posted(&state, &message);
    Ok(Json(message))
}

/// Where a new message goes on a board (#987).
enum BoardPlace {
    /// It starts a post with this title, already checked.
    Post(String),
    /// It replies in the post this message opens.
    Reply(MessageId),
}

/// What a new message is on a board, by PROTOCOL §4's rules: a `title`
/// starts a post and a `post_id` replies in one, exactly one of the two on a
/// board and neither anywhere else. `None` off a board.
async fn board_place(
    state: &AppState,
    room: repo::rooms::Visible,
    room_id: RoomId,
    req: &CreateMessageRequest,
) -> Result<Option<BoardPlace>, ApiError> {
    if !room.is_board() {
        if req.title.is_some() || req.post_id.is_some() {
            return Err(ApiError::validation(ONLY_A_BOARD));
        }
        return Ok(None);
    }
    match (&req.title, req.post_id) {
        (Some(title), None) => {
            if req.reply_to.is_some() {
                return Err(ApiError::validation("A post doesn't start with a quote."));
            }
            Ok(Some(BoardPlace::Post(validate::post_title(title)?)))
        }
        (None, Some(post)) => {
            // Checked again inside the post's transaction (`takes_replies`);
            // here it answers before any file is looked at.
            let mut conn = state.db.read.acquire().await?;
            repo::posts::takes_replies(&mut *conn, room_id, post).await?;
            Ok(Some(BoardPlace::Reply(post)))
        }
        _ => Err(ApiError::validation(
            "On a board, start a post with a title or reply in one.",
        )),
    }
}

/// Tell everybody who knows boards where a post now stands (`post.update`,
/// #987), after the message frame that moved it. Nothing off a board.
///
/// Called once the change is saved and its message frame is out, so a read
/// that fails here is logged rather than answered: the sender's message went
/// through, and an error would have their app send it again.
pub(crate) async fn publish_post(state: &AppState, post: Option<MessageId>) {
    publish_post_through(&state.db.read, state, post).await;
}

/// [`publish_post`], read through `db`: the writer an edit, a pin or a
/// delete holds until its frames are out (#1003).
async fn publish_post_through<'e>(
    db: impl sqlx::SqliteExecutor<'e>,
    state: &AppState,
    post: Option<MessageId>,
) {
    let Some(post) = post else { return };
    match repo::posts::as_it_is(db, post).await {
        Ok(Some(post)) => state.gateway.publish(ServerEvent::PostUpdate(post)),
        Ok(None) => {}
        Err(err) => {
            tracing::warn!(error = ?err, "couldn't tell a board where a post now stands");
        }
    }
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
/// message in a DM you are not in is `NOT_FOUND` "No such message on this
/// server.", word for word what a message that was never there gets (#993).
async fn reachable(state: &AppState, id: MessageId, user_id: UserId) -> Result<Message, ApiError> {
    repo::messages::seen_by(&state.db.read, &state.config, id, user_id).await
}

/// One message, for its link (PROTOCOL §4, #993): the app draws a link to a
/// message as a card and opens it from this. Somebody who couldn't read the
/// message in its room gets exactly what an id that names nothing gets, word
/// for word, so a link into a DM tells a stranger holding it nothing, not
/// even that a message is there. A deleted message is its tombstone, so a
/// link can say it was deleted.
///
/// A message on a board is for an app that knows boards, which says so with
/// `boards=true` (#987, PROTOCOL §4). Without it, a post or a reply is
/// answered as one the asker can't see, which is what an app from after #993
/// but before boards draws as a link it can't open.
async fn one(
    State(state): State<AppState>,
    auth: AuthedUser,
    Path(id): Path<MessageId>,
    Query(query): Query<BoardsQuery>,
) -> Result<Json<Message>, ApiError> {
    let message = reachable(&state, id, auth.id).await?;
    if !query.knows_boards() && state.gateway.is_board(message.room_id) {
        return Err(ApiError::not_found(repo::messages::NO_SUCH_MESSAGE));
    }
    Ok(Json(message))
}

/// `boards=true`: the app asking knows boards (#987, PROTOCOL §3.2). Left
/// out is an app from before them.
#[derive(Debug, Default, Deserialize)]
pub(crate) struct BoardsQuery {
    boards: Option<bool>,
}

impl BoardsQuery {
    /// Only `true` is yes: an app from before boards leaves it out, and is
    /// answered as if there were none (#987).
    pub(crate) fn knows_boards(&self) -> bool {
        self.boards == Some(true)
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
    // Either may be left out, not both (#987): an app from before boards
    // always sends `body`, and only the message that opens a post has a
    // title to change.
    if req.body.is_none() && req.title.is_none() {
        return Err(ApiError::validation("Say what to change."));
    }
    let title = match &req.title {
        Some(_) if message.title.is_none() => {
            return Err(ApiError::validation(
                "Only the message that opens a post has a title.",
            ));
        }
        Some(title) => Some(validate::post_title(title)?),
        None => None,
    };
    let body = match &req.body {
        Some(body) if message.attachments.is_empty() => Some(validate::message_body(body)?),
        Some(body) => Some(validate::caption(body)?),
        None => None,
    };

    // The one writer, held from the write until the frames are out (#1003).
    // Let go in between, a delete could write and announce in the gap, and
    // this edit's frame would carry the deleted words after the delete's.
    // Held, a delete waits until this edit has told everybody, and an edit
    // that comes after a delete finds the message gone. Nothing below may ask
    // the write pool for a connection: this is its only one. Nor the read
    // pool: what is read back is read through this one, so a busy read pool
    // never keeps every other write waiting.
    let mut writer = state.db.write.acquire().await?;
    let mut tx = writer.begin().await?;
    // Deleted since it was read above: answered as a deleted message is, and
    // nothing written into its tombstone.
    if !repo::messages::edit(&mut *tx, id, body.as_deref(), title.as_deref(), now_ms()).await? {
        return Err(ApiError::not_found("That message is gone."));
    }
    // An edit that takes a link out takes its card out of the collection too.
    // The archive follows what the message says now, not what it once said.
    // Same transaction, so a delete never finds links still to come.
    if let Some(body) = &body {
        repo::links::replace_for_message(&mut tx, id, &crate::links::extract(body)).await?;
    }
    tx.commit().await?;

    let message = repo::messages::expect_through(&mut writer, &state.config, id).await?;
    state
        .gateway
        .publish(ServerEvent::MessageUpdate(message.clone()));
    // A new title is the post's (#987). Its body isn't, so editing that
    // moves nothing and tells nobody anything more.
    if title.is_some() {
        publish_post_through(&mut *writer, &state, repo::messages::post_of(&message)).await;
    }
    drop(writer);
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
    // A post's opening loses its title with its words (#987), and its replies
    // stay; the post takes no new one. Its reactions and link rows go in the
    // same transaction (#1004).
    // Another delete may have landed since the read above. That one told
    // everybody and takes the files, so this one is answered as a delete of
    // a deleted message is.
    // The writer is held until the frames are out, as an edit holds it
    // (#1003), and let go before the files are taken: that waits on the
    // store, and writes on its own.
    let mut writer = state.db.write.acquire().await?;
    let mut tx = writer.begin().await?;
    if !repo::messages::tombstone(&mut tx, id, now_ms()).await? {
        return Ok(StatusCode::NO_CONTENT);
    }
    tx.commit().await?;

    state.gateway.publish(ServerEvent::MessageDelete {
        id,
        room_id: message.room_id,
    });
    // A deleted reply stops counting, and a deleted opening empties the
    // title: either way the post is told as it now is (#987).
    publish_post_through(&mut *writer, &state, repo::messages::post_of(&message)).await;
    drop(writer);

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
    // On a board a pin is a post's (#987): the opening's, which puts the
    // post on top. A reply isn't pinned on its own.
    if message.post_id.is_some() {
        return Err(ApiError::validation("Pin the post instead."));
    }
    // Held until the frames are out, as an edit holds it (#1003): a pin
    // just ahead of a delete has told everybody before the delete writes.
    let mut writer = state.db.write.acquire().await?;
    // Deleted since it was read above: as for an edit, nothing written into
    // its tombstone.
    if !repo::messages::set_pinned(&mut *writer, id, pinned.then(now_ms)).await? {
        return Err(ApiError::not_found("That message is gone."));
    }
    let message = repo::messages::expect_through(&mut writer, &state.config, id).await?;
    state
        .gateway
        .publish(ServerEvent::MessageUpdate(message.clone()));
    publish_post_through(&mut *writer, state, repo::messages::post_of(&message)).await;
    drop(writer);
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
    // get in: SQLite runs one write at a time. The same statement checks the
    // message is still there: a delete that lands after the read above has
    // taken its reactions (#1004), and this one must not come back after it.
    // The writer is held until the frame is out, as an edit holds it (#1003),
    // so a reaction just ahead of a delete is heard before the delete.
    let mut writer = state.db.write.acquire().await?;
    let wrote = sqlx::query(
        "INSERT OR IGNORE INTO reactions (message_id, user_id, key, created_at)
         SELECT ?1, ?2, ?3, ?4
         WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?1 AND deleted_at IS NULL)
           AND (EXISTS (SELECT 1 FROM reactions WHERE message_id = ?1 AND key = ?3)
                OR (SELECT COUNT(DISTINCT key) FROM reactions WHERE message_id = ?1) < ?5)",
    )
    .bind(id.to_vec())
    .bind(auth.id.to_vec())
    .bind(&key)
    .bind(now_ms())
    .bind(MAX_REACTIONS_PER_MESSAGE as i64)
    .execute(&mut *writer)
    .await?
    .rows_affected();
    if wrote == 0 {
        drop(writer);
        // Nothing written: the message was deleted since it was read, theirs
        // was already there, which is fine, or the message is full. A delete
        // is never undone, so the read pool has it by now.
        let deleted: Option<i64> =
            sqlx::query_scalar("SELECT 1 FROM messages WHERE id = ? AND deleted_at IS NOT NULL")
                .bind(id.to_vec())
                .fetch_optional(&state.db.read)
                .await?;
        if deleted.is_some() {
            return Err(ApiError::not_found("That message is gone."));
        }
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

    publish_reaction(&mut *writer, &state, id, message.room_id, &key).await?;
    drop(writer);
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
    // Held until the frame is out, as putting one on holds it (#1003).
    let mut writer = state.db.write.acquire().await?;
    let removed =
        sqlx::query("DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND key = ?")
            .bind(id.to_vec())
            .bind(auth.id.to_vec())
            .bind(&key)
            .execute(&mut *writer)
            .await?
            .rows_affected();

    if removed > 0 {
        publish_reaction(&mut *writer, &state, id, message.room_id, &key).await?;
    }
    drop(writer);
    Ok(StatusCode::NO_CONTENT)
}

/// `reaction.update` is the one frame that belongs to a room without naming
/// one — it names a message. So the room is resolved here and travels with the
/// frame rather than in it (`Gateway::publish_in`): a client that gets the
/// frame is holding the message already, and a `room_id` on the wire would be a
/// field that exists only to be got wrong.
///
/// The group is read through `db`, the writer the route holds until this
/// frame is out (#1003).
async fn publish_reaction<'e>(
    db: impl sqlx::SqliteExecutor<'e>,
    state: &AppState,
    id: MessageId,
    room_id: RoomId,
    key: &str,
) -> Result<(), ApiError> {
    let group = repo::messages::reaction_group(db, id, key).await?;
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
                post_id: None,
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
