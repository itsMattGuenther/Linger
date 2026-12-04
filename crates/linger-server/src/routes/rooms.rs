//! Rooms (PROTOCOL §3). Creation, reshaping and the message of the day are
//! for the host or a co-host; being in them is everyone's business (and the
//! gateway's).

use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use linger_core::gateway::ServerEvent;
use linger_core::wire::{CreateRoomRequest, Room, RoomKind, UpdateRoomRequest};
use linger_core::{MessageId, RoomId};

use crate::auth::{AuthedUser, HostOrCohost};
use crate::db::now_ms;
use crate::error::ApiError;
use crate::state::AppState;
use crate::{repo, validate};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/rooms", get(list).post(create))
        .route("/rooms/{id}", axum::routing::patch(update))
        .route("/rooms/{id}/archive", post(archive))
}

async fn list(
    State(state): State<AppState>,
    _auth: AuthedUser,
) -> Result<Json<Vec<Room>>, ApiError> {
    repo::rooms::all(&state.db.read).await.map(Json)
}

async fn create(
    State(state): State<AppState>,
    _host: HostOrCohost,
    Json(req): Json<CreateRoomRequest>,
) -> Result<Json<Room>, ApiError> {
    make(&state, &req, RoomKind::Room).await.map(Json)
}

/// Make a room or a board (`POST /boards`, #987): the same rules for both,
/// and one slug is one room or one board, which the table's unique slug
/// keeps true. A board goes into the gateway's list of boards before its
/// `room.create` is published, since that frame names it and must not reach
/// an app that can't read one.
pub(crate) async fn make(
    state: &AppState,
    req: &CreateRoomRequest,
    kind: RoomKind,
) -> Result<Room, ApiError> {
    validate::room_slug(&req.slug)?;
    let name = validate::room_name(&req.name)?;
    let topic = req
        .topic
        .as_deref()
        .map(validate::without_direction_overrides);
    let kind_text = match kind {
        RoomKind::Room => "room",
        RoomKind::Board => "board",
        // A DM is made by `POST /dms`, from its people, never here.
        RoomKind::Dm => return Err(ApiError::validation("A DM is made from its people.")),
    };

    let id = RoomId::new();
    let position: i64 = sqlx::query_scalar("SELECT COALESCE(MAX(position), -1) + 1 FROM rooms")
        .fetch_one(&state.db.read)
        .await?;

    let inserted = sqlx::query(
        "INSERT INTO rooms (id, slug, name, topic, position, created_at, kind)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id.to_vec())
    .bind(&req.slug)
    .bind(&name)
    .bind(&topic)
    .bind(position)
    .bind(now_ms())
    .bind(kind_text)
    .execute(&state.db.write)
    .await;

    match inserted {
        Ok(_) => {}
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            return Err(ApiError::conflict(match kind {
                RoomKind::Board => "A room or a board with that slug already exists.",
                _ => "A room with that slug already exists.",
            }));
        }
        Err(e) => return Err(e.into()),
    }

    if kind == RoomKind::Board {
        state.gateway.note_board(id);
    }
    let room = repo::rooms::expect(&state.db.read, id).await?;
    state.gateway.publish(ServerEvent::RoomCreate(room.clone()));
    Ok(room)
}

/// A DM is not a room the host administers (SPEC §4.13).
///
/// `POST /rooms`, `PATCH /rooms/:id` and the archive are host-only, and being
/// the host is not membership in anybody's conversation. Renaming a DM,
/// re-ordering it or archiving it are all things a host could otherwise do to a
/// conversation they are not in — small acts, but each one is the host reaching
/// inside a private space, which is the thing this feature exists to make
/// impossible. `NOT_FOUND` rather than `FORBIDDEN`, for the usual reason: the
/// refusal must not confirm the DM is there.
///
/// A board is the server's, as a room is (#987), so what a host does to a
/// room it does to a board: rename, move, archive, reactions.
fn only_a_room(room: &Room) -> Result<(), ApiError> {
    if matches!(room.kind, RoomKind::Room | RoomKind::Board) {
        Ok(())
    } else {
        Err(ApiError::not_found("No such room on this server."))
    }
}

async fn update(
    State(state): State<AppState>,
    host: HostOrCohost,
    Path(id): Path<RoomId>,
    Json(req): Json<UpdateRoomRequest>,
) -> Result<Json<Room>, ApiError> {
    let before = repo::rooms::expect(&state.db.read, id).await?;
    only_a_room(&before)?;
    // A board's note for everybody is a pinned post (SPEC §4.21), and its
    // messages are posts and replies, never a line saying one was set. An
    // empty one asks for nothing a board lacks, so a form that sends
    // `motd: ""` along with a new name still renames.
    let asked = req.motd.as_deref().map(validate::motd);
    let asks_for_one = match &asked {
        None => false,
        Some(Ok(text)) => !text.is_empty(),
        Some(Err(_)) => true,
    };
    if before.kind == RoomKind::Board && asks_for_one {
        return Err(ApiError::validation(
            "A board has no message of the day. Pin a post instead.",
        ));
    }
    let name = req.name.as_deref().map(validate::room_name).transpose()?;
    let topic = req
        .topic
        .as_deref()
        .map(validate::without_direction_overrides);
    let motd = match asked.transpose()? {
        // The same words again, or clearing nothing, changes nothing: no second
        // line in the room, and nobody's folded strip opens again (#464).
        Some(text) if before.motd.as_ref().map_or("", |motd| motd.text.as_str()) == text => None,
        other => other,
    };
    if motd.as_deref().is_some_and(|text| !text.is_empty()) && before.archived_at.is_some() {
        return Err(ApiError::validation("That room is archived."));
    }

    let mut tx = state.db.write.begin().await.map_err(ApiError::from)?;
    // Setting a message of the day writes a line in the room saying so, in the
    // same transaction, so nobody sees one without the other. Clearing it
    // writes nothing: an empty strip is news to nobody.
    let mut line: Option<MessageId> = None;
    match motd.as_deref() {
        None => {}
        Some("") => {
            sqlx::query(
                "UPDATE rooms SET motd = NULL, motd_set_by = NULL, motd_set_at = NULL WHERE id = ?",
            )
            .bind(id.to_vec())
            .execute(&mut *tx)
            .await?;
        }
        Some(text) => {
            let at = now_ms();
            sqlx::query("UPDATE rooms SET motd = ?, motd_set_by = ?, motd_set_at = ? WHERE id = ?")
                .bind(text)
                .bind(host.id.to_vec())
                .bind(at)
                .bind(id.to_vec())
                .execute(&mut *tx)
                .await?;
            let message_id = MessageId::new();
            sqlx::query(
                "INSERT INTO messages (id, room_id, author_id, body, created_at, motd)
                 VALUES (?, ?, ?, ?, ?, 1)",
            )
            .bind(message_id.to_vec())
            .bind(id.to_vec())
            .bind(host.id.to_vec())
            .bind(text)
            .bind(at)
            .execute(&mut *tx)
            .await?;
            line = Some(message_id);
        }
    }
    if let Some(name) = &name {
        sqlx::query("UPDATE rooms SET name = ? WHERE id = ?")
            .bind(name)
            .bind(id.to_vec())
            .execute(&mut *tx)
            .await?;
    }
    if let Some(topic) = &topic {
        sqlx::query("UPDATE rooms SET topic = ? WHERE id = ?")
            .bind(topic)
            .bind(id.to_vec())
            .execute(&mut *tx)
            .await?;
    }
    if let Some(off) = req.reactions_off {
        // Hidden, not deleted (#485): turning them back on shows them again.
        sqlx::query("UPDATE rooms SET reactions_off = ? WHERE id = ?")
            .bind(i64::from(off))
            .bind(id.to_vec())
            .execute(&mut *tx)
            .await?;
    }
    if let Some(position) = req.position {
        sqlx::query("UPDATE rooms SET position = ? WHERE id = ?")
            .bind(i64::from(position))
            .bind(id.to_vec())
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await.map_err(ApiError::from)?;

    let room = repo::rooms::expect(&state.db.read, id).await?;
    state.gateway.publish(ServerEvent::RoomUpdate(room.clone()));
    if let Some(message_id) = line {
        // Its links go in the collection like any message's (SPEC §4.4).
        repo::links::replace_for_message(
            &mut *state.db.write.acquire().await?,
            message_id,
            &crate::links::extract(motd.as_deref().unwrap_or_default()),
        )
        .await?;
        let message = repo::messages::expect(&state.db.read, &state.config, message_id).await?;
        state.gateway.publish(ServerEvent::MessageCreate(message));
    }
    Ok(Json(room))
}

async fn archive(
    State(state): State<AppState>,
    _host: HostOrCohost,
    Path(id): Path<RoomId>,
) -> Result<Json<Room>, ApiError> {
    only_a_room(&repo::rooms::expect(&state.db.read, id).await?)?;
    sqlx::query("UPDATE rooms SET archived_at = ? WHERE id = ? AND archived_at IS NULL")
        .bind(now_ms())
        .bind(id.to_vec())
        .execute(&state.db.write)
        .await?;
    let room = repo::rooms::expect(&state.db.read, id).await?;
    state.gateway.publish(ServerEvent::RoomUpdate(room.clone()));
    Ok(Json(room))
}
