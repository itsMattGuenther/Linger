//! Boards (SPEC §4.21, PROTOCOL §3.2 and §4, #987): a room for keeping
//! things. Making one is the host's or a co-host's, as making a room is; its
//! posts are everybody's to start and reply in, which happens through
//! `POST /rooms/:id/messages` like any message (`routes::messages`).
//!
//! Here is what only a board has: its list of posts, one post, deleting a
//! whole post at once, and each person's place in a post. Nothing here
//! counts anything (AGENTS rule 3): a post's place in the list is its newest
//! message, and a person's place in a post is a message id.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, put};
use axum::{Json, Router};
use linger_core::gateway::ServerEvent;
use linger_core::wire::{CreateRoomRequest, Post, Room, RoomKind, UpdateReadMarkerRequest};
use linger_core::{MessageId, RoomId, UserId};
use serde::Deserialize;

use crate::auth::{AuthedUser, HostOrCohost, Standing};
use crate::db::now_ms;
use crate::error::ApiError;
use crate::repo;
use crate::routes::messages::ONLY_A_BOARD;
use crate::state::AppState;

/// What only a board answers. Its messages go through `routes::messages`,
/// so every rule a message keeps is kept by a post and a reply too.
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/boards", get(list).post(create))
        .route("/rooms/{id}/posts", get(posts))
        .route("/rooms/{id}/posts/{post_id}", get(one).delete(delete_post))
        .route("/rooms/{id}/posts/{post_id}/read", put(put_read))
}

/// The server's boards, in the host's order (PROTOCOL §3.2). Only an app
/// that knows boards asks; one from before them never does.
async fn list(
    State(state): State<AppState>,
    _auth: AuthedUser,
) -> Result<Json<Vec<Room>>, ApiError> {
    repo::rooms::boards(&state.db.read).await.map(Json)
}

/// Make a board: the host's or a co-host's, by a room's rules (SPEC §4.16).
async fn create(
    State(state): State<AppState>,
    _host: HostOrCohost,
    Json(req): Json<CreateRoomRequest>,
) -> Result<Json<Room>, ApiError> {
    crate::routes::rooms::make(&state, &req, RoomKind::Board)
        .await
        .map(Json)
}

/// Let a request about posts through only on a board (PROTOCOL §4). A room
/// is asked a question only a board answers, so it's told so; a DM is
/// answered as anything else asked of a DM that it doesn't have, and one the
/// asker isn't in as one that isn't there.
async fn on_a_board(state: &AppState, room_id: RoomId, user_id: UserId) -> Result<(), ApiError> {
    let room = repo::rooms::visible_to(&state.db.read, room_id, user_id).await?;
    match room.kind {
        RoomKind::Board => Ok(()),
        RoomKind::Room => Err(ApiError::validation(ONLY_A_BOARD)),
        RoomKind::Dm => Err(ApiError::not_found("No such room on this server.")),
    }
}

#[derive(Deserialize)]
struct PostsQuery {
    /// A post's `cursor`, as the last page handed it out.
    before: Option<String>,
    limit: Option<u32>,
}

/// A board's posts, newest activity first with every pinned post ahead of
/// the rest, and the asker's place in each (PROTOCOL §4).
async fn posts(
    State(state): State<AppState>,
    auth: AuthedUser,
    Path(room_id): Path<RoomId>,
    Query(query): Query<PostsQuery>,
) -> Result<Json<Vec<Post>>, ApiError> {
    on_a_board(&state, room_id, auth.id).await?;
    let before = query
        .before
        .as_deref()
        .map(repo::posts::Before::parse)
        .transpose()?;
    let limit = query.limit.unwrap_or(50).clamp(1, 100);
    repo::posts::page(&state.db.read, room_id, auth.id, before, limit)
        .await
        .map(Json)
}

/// One post as it is now, for an app opening it from a link, a search hit
/// or a notification without its row.
async fn one(
    State(state): State<AppState>,
    auth: AuthedUser,
    Path((room_id, post_id)): Path<(RoomId, MessageId)>,
) -> Result<Json<Post>, ApiError> {
    on_a_board(&state, room_id, auth.id).await?;
    repo::posts::listed(&state.db.read, room_id, post_id, auth.id)
        .await?
        .map(Json)
        .ok_or_else(|| ApiError::not_found(repo::posts::NO_SUCH_POST))
}

/// Delete a post and every reply in it at once (SPEC §4.21, PROTOCOL §4):
/// the host's or a co-host's, for spam or something that shouldn't be
/// there. Whoever started it deletes only their opening, by deleting the
/// message.
///
/// One transaction does all of it: every message in it becomes a tombstone,
/// as `DELETE /messages/:id` makes one, what hung off them goes, and
/// everybody's place in it goes. Open apps hear it as one `post.delete`,
/// not a `message.delete` for each message. The files go at once rather
/// than at the sweeper's next pass.
async fn delete_post(
    State(state): State<AppState>,
    host: HostOrCohost,
    Path((room_id, post_id)): Path<(RoomId, MessageId)>,
) -> Result<StatusCode, ApiError> {
    on_a_board(&state, room_id, host.id).await?;

    let mut tx = state.db.write.begin().await?;
    // Asked on the one writer, so the post can't change between the asking
    // and the deleting: a reply from the host posted a moment before is
    // seen, and two hosts deleting at once delete once.
    let listed: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM posts p JOIN messages o ON o.id = p.id
          WHERE p.id = ? AND p.room_id = ?
            AND NOT (o.deleted_at IS NOT NULL AND p.newest_id = p.id)",
    )
    .bind(post_id.to_vec())
    .bind(room_id.to_vec())
    .fetch_optional(&mut *tx)
    .await?;
    if listed.is_none() {
        return Err(ApiError::not_found(repo::posts::NO_SUCH_POST));
    }
    // A co-host can't delete the host's messages (SPEC §4.16), so not a
    // post with any still in it either.
    if host.standing == Standing::Cohost {
        let hosts: Option<i64> = sqlx::query_scalar(
            "SELECT 1 FROM messages m JOIN users u ON u.id = m.author_id AND u.is_host = 1
              WHERE (m.id = ?1 OR m.post_id = ?1) AND m.deleted_at IS NULL
              LIMIT 1",
        )
        .bind(post_id.to_vec())
        .fetch_optional(&mut *tx)
        .await?;
        if hosts.is_some() {
            return Err(ApiError::forbidden(
                "Only the host can delete a post with the host's messages in it.",
            ));
        }
    }
    let messages: Vec<Vec<u8>> = sqlx::query_scalar(
        "SELECT id FROM messages WHERE (id = ?1 OR post_id = ?1) AND deleted_at IS NULL",
    )
    .bind(post_id.to_vec())
    .fetch_all(&mut *tx)
    .await?;
    for statement in [
        "DELETE FROM reactions WHERE message_id IN
           (SELECT id FROM messages WHERE id = ?1 OR post_id = ?1)",
        "DELETE FROM message_links WHERE message_id IN
           (SELECT id FROM messages WHERE id = ?1 OR post_id = ?1)",
        "DELETE FROM post_reads WHERE post_id = ?1",
    ] {
        sqlx::query(statement)
            .bind(post_id.to_vec())
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query(&format!(
        "UPDATE messages SET {} WHERE (id = ? OR post_id = ?) AND deleted_at IS NULL",
        repo::messages::TOMBSTONE
    ))
    .bind(now_ms())
    .bind(post_id.to_vec())
    .bind(post_id.to_vec())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    state.gateway.publish(ServerEvent::PostDelete {
        id: post_id,
        room_id,
    });

    // The files, now rather than at the sweeper's next pass, and bounded as
    // one message's delete is: the post is deleted already, so a store slow
    // to answer is the sweeper's to finish, not a failure to report.
    let take = async {
        for id in &messages {
            let Ok(id) = MessageId::from_slice(id) else {
                continue;
            };
            crate::expiry::take_from_message(&state, id).await?;
        }
        Ok::<(), ApiError>(())
    };
    match tokio::time::timeout(FILE_REMOVAL_WAIT, take).await {
        Ok(Ok(())) => {}
        Ok(Err(err)) => {
            tracing::warn!(error = ?err, "could not take a deleted post's files; the sweeper will");
        }
        Err(_) => {
            tracing::warn!(
                "the store was slow to take a deleted post's files; the sweeper will finish"
            );
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

/// How long a whole post's delete waits for the store to take its files, as
/// a message's does (`routes::messages`).
const FILE_REMOVAL_WAIT: std::time::Duration = std::time::Duration::from_secs(5);

/// Move the caller's place in a post forward (PROTOCOL §4), and tell their
/// own sessions, and nobody else's, when it moved.
async fn put_read(
    State(state): State<AppState>,
    auth: AuthedUser,
    Path((room_id, post_id)): Path<(RoomId, MessageId)>,
    Json(req): Json<UpdateReadMarkerRequest>,
) -> Result<StatusCode, ApiError> {
    on_a_board(&state, room_id, auth.id).await?;
    if repo::posts::listed(&state.db.read, room_id, post_id, auth.id)
        .await?
        .is_none()
    {
        return Err(ApiError::not_found(repo::posts::NO_SUCH_POST));
    }
    let message =
        repo::messages::seen_by(&state.db.read, &state.config, req.last_read_id, auth.id).await?;
    if message.room_id != room_id || repo::messages::post_of(&message) != Some(post_id) {
        return Err(ApiError::validation("That message isn't in that post."));
    }
    // Forward only, and only while the post is still listed, both decided in
    // the one statement on the writer.
    let moved = repo::posts::advance(
        &state.db.write,
        auth.id,
        post_id,
        req.last_read_id,
        now_ms(),
    )
    .await?;
    if moved {
        state.gateway.publish_to(
            auth.id,
            ServerEvent::ReadUpdate {
                room_id,
                last_read_id: req.last_read_id,
                post_id: Some(post_id),
            },
        );
    }
    Ok(StatusCode::NO_CONTENT)
}
