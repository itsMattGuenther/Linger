//! Assembling `wire::Room`, for both kinds of room (SPEC §4.13).
//!
//! `last_message_id` is the newest non-tombstone message — deleting something
//! must not make a room look newly active — and never a message-of-the-day
//! line (#464), a line saying somebody joined voice (#473), the line a
//! closing poll leaves (#474), or one saying somebody left a group DM (#565),
//! which tell nobody to come and look.
//!
//! **Every query here that a member could reach is membership-aware**, and the
//! ones that are not say so in their name. `all` is the server's public rooms;
//! `boards` is the server's boards (SPEC §4.21); `dms_for` is one person's DMs;
//! `visible_to` answers "may this person see this room at all", which is the
//! check every other surface asks before it answers.

use linger_core::wire::{Motd, Room, RoomKind};
use linger_core::{MessageId, RoomId, UserId};
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqlitePool};

use crate::error::ApiError;

const ROOM_SELECT: &str = "
    SELECT r.id, r.slug, r.name, r.topic, r.kind, r.position, r.archived_at,
           r.motd, r.motd_set_by, r.motd_set_at, r.reactions_off, r.member_key,
           (SELECT MAX(m.id) FROM messages m
             WHERE m.room_id = r.id AND m.deleted_at IS NULL
               AND m.motd = 0 AND m.voice_join = 0 AND m.dm_left = 0
               AND m.screen_share = 0
               AND m.poll_closed IS NULL) AS last_message_id
    FROM rooms r";

fn row_to_room(row: &SqliteRow) -> Result<Room, ApiError> {
    // Every kind by name, and nothing read as a room by default: a board
    // read as a room would reach an app from before boards, which can't
    // read one and loses its whole `ready` over it (PROTOCOL §9).
    let kind = match row.get::<String, _>("kind").as_str() {
        "room" => RoomKind::Room,
        "dm" => RoomKind::Dm,
        "board" => RoomKind::Board,
        other => return Err(anyhow::anyhow!("a room of an unknown kind: {other}").into()),
    };
    // A DM's key is cleared when somebody leaves it (#565), and only then: a
    // room never has one.
    let member_key: Option<String> = row.get("member_key");
    let someone_left = (kind == RoomKind::Dm && member_key.is_none()).then_some(true);
    let yourself = (kind == RoomKind::Dm
        && member_key
            .as_deref()
            .is_some_and(crate::repo::dms::is_yourself))
    .then_some(true);
    Ok(Room {
        id: RoomId::from_slice(&row.get::<Vec<u8>, _>("id")).map_err(anyhow::Error::from)?,
        slug: row.get("slug"),
        name: row.get("name"),
        topic: row.get("topic"),
        kind,
        // Filled in by the callers that return DMs. A room's is `None` and
        // stays `None` — its members are everybody (see `wire::Room`).
        member_ids: None,
        position: row.get::<i64, _>("position") as i32,
        archived_at: row.get("archived_at"),
        last_message_id: row
            .get::<Option<Vec<u8>>, _>("last_message_id")
            .map(|b| MessageId::from_slice(&b))
            .transpose()
            .map_err(anyhow::Error::from)?,
        motd: motd_of(row)?,
        // Only ever `Some(true)`: "on" is the field left out (#485).
        reactions_off: (row.get::<i64, _>("reactions_off") != 0).then_some(true),
        someone_left,
        // Filled in with `member_ids`, for a DM that has any.
        deleted_member_ids: None,
        yourself,
    })
}

/// The room's message of the day: all three columns, or none (0012_motd.sql).
fn motd_of(row: &SqliteRow) -> Result<Option<Motd>, ApiError> {
    let text: Option<String> = row.get("motd");
    let set_by: Option<Vec<u8>> = row.get("motd_set_by");
    let set_at: Option<i64> = row.get("motd_set_at");
    let (Some(text), Some(set_by), Some(set_at)) = (text, set_by, set_at) else {
        return Ok(None);
    };
    Ok(Some(Motd {
        text,
        set_by: UserId::from_slice(&set_by).map_err(anyhow::Error::from)?,
        set_at,
    }))
}

/// The server's public rooms. Never a DM — `GET /rooms` and the `ready` frame's
/// `rooms` both come through here, and neither has ever been able to carry a
/// private conversation because this query cannot produce one.
pub async fn all(db: &SqlitePool) -> Result<Vec<Room>, ApiError> {
    let rows = sqlx::query(&format!(
        "{ROOM_SELECT} WHERE r.kind = 'room' ORDER BY r.position, r.slug"
    ))
    .fetch_all(db)
    .await?;
    rows.iter().map(row_to_room).collect()
}

/// The server's boards (SPEC §4.21, PROTOCOL §3.2), in the order the host
/// gives them, which they share with the rooms. A list of their own, never
/// mixed into [`all`]: an app from before boards can't read one, and one in
/// `ready.rooms` would cost it the whole `ready` (PROTOCOL §9). Only an app
/// that said it knows boards is handed this.
pub async fn boards(db: &SqlitePool) -> Result<Vec<Room>, ApiError> {
    let rows = sqlx::query(&format!(
        "{ROOM_SELECT} WHERE r.kind = 'board' ORDER BY r.position, r.slug"
    ))
    .fetch_all(db)
    .await?;
    rows.iter().map(row_to_room).collect()
}

/// Every board's id, for the gateway's list of rooms only an app that knows
/// boards may hear about (`Gateway::load_boards`). Only called at startup.
pub async fn all_board_ids(db: &SqlitePool) -> Result<Vec<RoomId>, ApiError> {
    let rows: Vec<Vec<u8>> = sqlx::query_scalar("SELECT id FROM rooms WHERE kind = 'board'")
        .fetch_all(db)
        .await?;
    rows.iter()
        .map(|id| RoomId::from_slice(id).map_err(|e| ApiError::from(anyhow::Error::from(e))))
        .collect()
}

/// One room by id, whatever kind it is and whoever is asking.
///
/// **This one does not check membership**, so it is not the function a route
/// should reach for. Ask [`visible_to`] first.
pub async fn by_id(db: &SqlitePool, id: RoomId) -> Result<Option<Room>, ApiError> {
    let row = sqlx::query(&format!("{ROOM_SELECT} WHERE r.id = ?"))
        .bind(id.to_vec())
        .fetch_optional(db)
        .await?;
    let Some(row) = row else { return Ok(None) };
    let mut room = row_to_room(&row)?;
    if room.kind == RoomKind::Dm {
        room.member_ids = Some(members(db, id).await?);
        room.deleted_member_ids = deleted_members(db, id).await?;
    }
    Ok(Some(room))
}

pub async fn expect(db: &SqlitePool, id: RoomId) -> Result<Room, ApiError> {
    by_id(db, id)
        .await?
        .ok_or_else(|| ApiError::not_found("No such room on this server."))
}

/// What a room-scoped action needs to know once [`visible_to`] has let it in.
#[derive(Debug, Clone, Copy)]
pub struct Visible {
    /// Archived rooms are read-only: no new messages, nobody typing (#497).
    pub archived: bool,
    /// A board's messages are posts and replies, and it has no voice, polls
    /// or message of the day (SPEC §4.21): the routes that differ ask this.
    pub kind: RoomKind,
}

impl Visible {
    /// Whether it is a board (#987), whose messages are posts and replies,
    /// so a route that takes a room can hold it to a board's rules.
    #[must_use]
    pub fn is_board(&self) -> bool {
        self.kind == RoomKind::Board
    }
}

/// Whether this person is allowed to see the room at all.
///
/// **This is the check routes should make**, and the refusal is deliberately
/// `NOT_FOUND` rather than `FORBIDDEN`: telling somebody "you may not see this
/// DM" tells them the DM exists, who it is between if they guessed the id, and
/// that there is something to be curious about. There is nothing a non-member
/// can ask that distinguishes a DM they are not in from a room that was never
/// there (PROTOCOL §3.1).
///
/// One indexed lookup, not the room itself (#524). It runs on every post,
/// typing signal and room focus, and assembling the whole room, newest
/// message and all, cost about 130 µs each time for an answer nobody read.
/// Membership means what [`members`] says it does: a deactivated account
/// is in no DM.
///
/// A board is everybody's, as a room is (SPEC §4.21). Whether the app asking
/// knows boards is a separate question, asked by the surfaces that list
/// things from many rooms at once (search, Media, a message's link), since a
/// route that names a board by id is one only an app that knows boards finds.
pub async fn visible_to(db: &SqlitePool, id: RoomId, user_id: UserId) -> Result<Visible, ApiError> {
    let row: Option<(bool, String)> = sqlx::query_as(
        "SELECT r.archived_at IS NOT NULL, r.kind FROM rooms r
         WHERE r.id = ?
           AND (r.kind IN ('room', 'board') OR EXISTS (
                SELECT 1 FROM room_members rm
                JOIN users u ON u.id = rm.user_id AND u.deactivated_at IS NULL
                WHERE rm.room_id = r.id AND rm.user_id = ?))",
    )
    .bind(id.to_vec())
    .bind(user_id.to_vec())
    .fetch_optional(db)
    .await?;
    let Some((archived, kind)) = row else {
        return Err(ApiError::not_found("No such room on this server."));
    };
    let kind = match kind.as_str() {
        "room" => RoomKind::Room,
        "dm" => RoomKind::Dm,
        "board" => RoomKind::Board,
        other => return Err(anyhow::anyhow!("a room of an unknown kind: {other}").into()),
    };
    Ok(Visible { archived, kind })
}

/// The DMs one person is in, newest conversation first.
///
/// Ordered by the newest message rather than by when the DM was made: a DM is
/// found by who you were just talking to, and a list ordered by creation puts
/// the conversation you have not touched in months at the top forever.
pub async fn dms_for(db: &SqlitePool, user_id: UserId) -> Result<Vec<Room>, ApiError> {
    let rows = sqlx::query(&format!(
        "{ROOM_SELECT}
         JOIN room_members me ON me.room_id = r.id AND me.user_id = ?
         WHERE r.kind = 'dm'
         ORDER BY last_message_id DESC, r.id DESC"
    ))
    .bind(user_id.to_vec())
    .fetch_all(db)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        let mut room = row_to_room(row)?;
        room.member_ids = Some(members(db, room.id).await?);
        room.deleted_member_ids = deleted_members(db, room.id).await?;
        out.push(room);
    }
    Ok(out)
}

/// The people in a DM whose accounts were deleted (#650), or `None`. Only a
/// one-to-one DM keeps a deleted account's row (`repo::dms::leave_all`), so
/// this is at most one person; it lets the app call the DM "Deleted account".
async fn deleted_members(
    db: &SqlitePool,
    room_id: RoomId,
) -> Result<Option<Vec<UserId>>, ApiError> {
    let rows: Vec<Vec<u8>> = sqlx::query_scalar(
        "SELECT rm.user_id FROM room_members rm
         JOIN users u ON u.id = rm.user_id AND u.deleted_at IS NOT NULL
         WHERE rm.room_id = ?
         ORDER BY rm.user_id",
    )
    .bind(room_id.to_vec())
    .fetch_all(db)
    .await?;
    if rows.is_empty() {
        return Ok(None);
    }
    rows.iter()
        .map(|bytes| UserId::from_slice(bytes).map_err(|e| ApiError::from(anyhow::Error::from(e))))
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

/// Who is in a DM. Empty for a public room, which has no rows here — its
/// members are everybody (migration `0005_dms.sql`).
///
/// **Deactivated accounts are dropped.** Removal from the server is a soft
/// delete, so the membership row survives it on purpose: `restore` puts
/// somebody back into the DMs they were in without anything having had to
/// remember what they were (T-413). Until then they are not a member here, and
/// this is the single place that decides it.
pub async fn members(db: &SqlitePool, room_id: RoomId) -> Result<Vec<UserId>, ApiError> {
    let rows = sqlx::query(
        "SELECT rm.user_id FROM room_members rm
         JOIN users u ON u.id = rm.user_id AND u.deactivated_at IS NULL
         WHERE rm.room_id = ?
         ORDER BY rm.user_id",
    )
    .bind(room_id.to_vec())
    .fetch_all(db)
    .await?;
    rows.iter()
        .map(|row| {
            UserId::from_slice(&row.get::<Vec<u8>, _>("user_id"))
                .map_err(|e| ApiError::from(anyhow::Error::from(e)))
        })
        .collect()
}

/// A SQL condition restricting rows to the rooms one person may see
/// (SPEC §4.13). `alias` is the table alias of the `messages` row.
///
/// **This is the shape every listing query has to use**, rather than checking a
/// room after the rows come back. The difference matters: a check is a line
/// somebody can write the next query without, and it will be a query about
/// something else entirely — the media grid growing a filter, the export
/// growing a format. Folded into the `WHERE`, it cannot be left out without
/// changing what the query obviously does.
///
/// Contributes one `?`, bound to the viewer's id. Public rooms are in it for
/// everybody; a DM is in it for its members; a board for everybody, but only
/// when `boards` says the app asking knows them (PROTOCOL §3.2, #987). An app
/// from before boards would show a hit or a file from one as "in an archived
/// room" (§9), so for it they are left out here, in the query, as a DM is.
/// `boards` changes the text, never the binds, so every caller binds the same.
///
/// The viewer's own account is not checked for `deactivated_at` here, because a
/// deactivated account cannot authenticate and so cannot be the viewer — the
/// place that check *does* belong is [`members`], which answers who is in a DM
/// rather than what one person can see.
///
/// **Every alias inside is chosen so the text contains no `m.` of its own.**
/// `repo::media::link_groups` builds its inner query by replacing `m.` with
/// `m2.` across the whole filter string, and an alias like `rm` would be
/// rewritten to `rm2` and break the query. `visible_rooms_survives_realiasing`
/// is the test that keeps that true.
#[must_use]
pub fn visible_rooms(alias: &str, boards: bool) -> String {
    let public = if boards {
        "r2.kind IN ('room', 'board')"
    } else {
        "r2.kind = 'room'"
    };
    format!(
        "{alias}.room_id IN (
             SELECT r2.id FROM rooms r2
             WHERE {public}
                OR r2.id IN (SELECT x.room_id FROM room_members x WHERE x.user_id = ?)
         )"
    )
}

/// Every DM on the server with its members, for the gateway's audience index
/// (`Gateway::load_rooms`). Only called at startup and after a membership
/// change, never per frame.
pub async fn all_dm_members(db: &SqlitePool) -> Result<Vec<(RoomId, Vec<UserId>)>, ApiError> {
    let rows = sqlx::query("SELECT id FROM rooms WHERE kind = 'dm'")
        .fetch_all(db)
        .await?;
    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        let id = RoomId::from_slice(&row.get::<Vec<u8>, _>("id")).map_err(anyhow::Error::from)?;
        out.push((id, members(db, id).await?));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `repo::media::link_groups` re-aliases its filter string by replacing
    /// `m.` with `m2.`, so anything this function emits has to survive that
    /// with only the message alias rewritten. An alias ending in `m` would be
    /// mangled into a name that is never declared, and the query would fail at
    /// runtime rather than here.
    #[test]
    fn visible_rooms_survives_realiasing() {
        for boards in [false, true] {
            survives_realiasing(&visible_rooms("m", boards));
        }
    }

    fn survives_realiasing(clause: &str) {
        let inner = clause.replace("m.", "m2.");
        assert!(inner.starts_with("m2.room_id"));
        assert_eq!(
            inner.matches("m2.").count(),
            1,
            "the re-alias touched something other than the message alias: {inner}"
        );
        // And the subquery is untouched, so it still refers to aliases it declares.
        assert!(inner.contains("SELECT x.room_id FROM room_members x WHERE x.user_id = ?"));
        assert!(inner.contains("FROM rooms r2"));
    }

    #[test]
    fn visible_rooms_takes_exactly_one_bind() {
        assert_eq!(visible_rooms("m", false).matches('?').count(), 1);
        assert_eq!(visible_rooms("m", true).matches('?').count(), 1);
    }

    /// An app from before boards gets no board from any list (#987): the
    /// clause for it names rooms and DMs, and nothing else.
    #[test]
    fn boards_are_in_the_clause_only_when_asked_for() {
        assert!(!visible_rooms("m", false).contains("board"));
        assert!(visible_rooms("m", true).contains("'board'"));
    }
}
