//! Assembling `wire::Message`: page fetch, reaction grouping, attachments.

use std::collections::HashMap;

use axum::http::StatusCode;
use linger_core::wire::{Message, PollClosed, ReactionGroup};
use linger_core::{MessageId, RoomId, UserId};
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqliteConnection, SqlitePool};

use crate::config::Config;
use crate::error::ApiError;

fn row_to_message(row: &SqliteRow) -> Result<Message, ApiError> {
    Ok(Message {
        id: MessageId::from_slice(&row.get::<Vec<u8>, _>("id")).map_err(anyhow::Error::from)?,
        room_id: RoomId::from_slice(&row.get::<Vec<u8>, _>("room_id"))
            .map_err(anyhow::Error::from)?,
        author_id: UserId::from_slice(&row.get::<Vec<u8>, _>("author_id"))
            .map_err(anyhow::Error::from)?,
        body: row.get("body"),
        reply_to: row
            .get::<Option<Vec<u8>>, _>("reply_to")
            .map(|b| MessageId::from_slice(&b))
            .transpose()
            .map_err(anyhow::Error::from)?,
        attachments: Vec::new(),
        reactions: Vec::new(),
        pinned_at: row.get("pinned_at"),
        edited_at: row.get("edited_at"),
        deleted_at: row.get("deleted_at"),
        created_at: row.get("created_at"),
        // Only ever sent as `true`: every other message leaves it out.
        motd: row.get::<bool, _>("motd").then_some(true),
        voice_join: row.get::<bool, _>("voice_join").then_some(true),
        left: row.get::<bool, _>("dm_left").then_some(true),
        screen_share: row.get::<bool, _>("screen_share").then_some(true),
        // `repo::polls::hydrate` fills the poll in, and the closed line's
        // question and result; the row only says which poll a line is about.
        poll: None,
        poll_closed: row
            .get::<Option<Vec<u8>>, _>("poll_closed")
            .map(|id| MessageId::from_slice(&id))
            .transpose()
            .map_err(anyhow::Error::from)?
            .map(|poll_id| PollClosed {
                poll_id,
                question: String::new(),
                winners: Vec::new(),
            }),
        // A post's opening carries its title, `""` once deleted; a reply
        // carries its post (#987). Neither anywhere but on a board.
        title: row.get("title"),
        post_id: row
            .get::<Option<Vec<u8>>, _>("post_id")
            .map(|id| MessageId::from_slice(&id))
            .transpose()
            .map_err(anyhow::Error::from)?,
    })
}

/// The post a message on a board is in: its own id when it opens one, the
/// one it replies in otherwise, and `None` off a board (#987).
#[must_use]
pub fn post_of(message: &Message) -> Option<MessageId> {
    message
        .post_id
        .or_else(|| message.title.is_some().then_some(message.id))
}

/// Attach reaction groups to a batch of messages: one per emoji, in the order
/// each was first left, and its people in the order they reacted (for hover).
async fn hydrate_reactions<'e>(
    db: impl sqlx::SqliteExecutor<'e>,
    messages: &mut [Message],
) -> Result<(), ApiError> {
    if messages.is_empty() {
        return Ok(());
    }
    let placeholders = vec!["?"; messages.len()].join(",");
    let sql = format!(
        "SELECT message_id, key, user_id FROM reactions
         WHERE message_id IN ({placeholders}) ORDER BY created_at"
    );
    let mut query = sqlx::query(&sql);
    for m in messages.iter() {
        query = query.bind(m.id.to_vec());
    }
    let rows = query.fetch_all(db).await?;

    // The rows come oldest first, so a message's groups are made in the order
    // its emoji were first left.
    let mut grouped: HashMap<MessageId, Vec<ReactionGroup>> = HashMap::new();
    for row in &rows {
        let mid = MessageId::from_slice(&row.get::<Vec<u8>, _>("message_id"))
            .map_err(anyhow::Error::from)?;
        let uid =
            UserId::from_slice(&row.get::<Vec<u8>, _>("user_id")).map_err(anyhow::Error::from)?;
        let key: String = row.get("key");
        let groups = grouped.entry(mid).or_default();
        match groups.iter_mut().find(|group| group.key == key) {
            Some(group) => {
                group.user_ids.push(uid);
                group.count += 1;
            }
            None => groups.push(ReactionGroup {
                key,
                count: 1,
                user_ids: vec![uid],
            }),
        }
    }

    for m in messages.iter_mut() {
        m.reactions = grouped.remove(&m.id).unwrap_or_default();
    }
    Ok(())
}

/// Everything a batch of messages carries besides its rows: reactions, polls
/// and files, all read through the one connection.
async fn hydrate(
    conn: &mut SqliteConnection,
    config: &Config,
    messages: &mut [Message],
) -> Result<(), ApiError> {
    hydrate_reactions(&mut *conn, messages).await?;
    crate::repo::polls::hydrate(&mut *conn, messages).await?;
    crate::repo::attachments::hydrate(&mut *conn, config, messages).await
}

/// One fully assembled message.
pub async fn by_id(
    db: &SqlitePool,
    config: &Config,
    id: MessageId,
) -> Result<Option<Message>, ApiError> {
    by_id_through(&mut *db.acquire().await?, config, id).await
}

/// [`by_id`], read through a connection the caller holds: an edit, a pin
/// or a delete reads its message back through the writer it keeps until its
/// frames are out, so it never waits on the read pool while every other
/// write waits on it (#1003).
pub async fn by_id_through(
    conn: &mut SqliteConnection,
    config: &Config,
    id: MessageId,
) -> Result<Option<Message>, ApiError> {
    let row = sqlx::query("SELECT * FROM messages WHERE id = ?")
        .bind(id.to_vec())
        .fetch_optional(&mut *conn)
        .await?;
    let Some(row) = row else { return Ok(None) };
    let mut messages = vec![row_to_message(&row)?];
    hydrate(conn, config, &mut messages).await?;
    Ok(messages.pop())
}

/// [`by_id`], answered as an id that names no message when there is none.
pub async fn expect(db: &SqlitePool, config: &Config, id: MessageId) -> Result<Message, ApiError> {
    expect_through(&mut *db.acquire().await?, config, id).await
}

/// [`expect`], read through a connection the caller holds, as
/// [`by_id_through`] is (#1003).
pub async fn expect_through(
    conn: &mut SqliteConnection,
    config: &Config,
    id: MessageId,
) -> Result<Message, ApiError> {
    by_id_through(conn, config, id)
        .await?
        .ok_or_else(|| ApiError::not_found(NO_SUCH_MESSAGE))
}

/// Write an edit: a new body, a new title, or both as one edit (#987). Only
/// while the message is still there, checked in the same statement on the
/// one writer: an edit read a moment before a delete commits would
/// otherwise write its words back into the tombstone, and a deleted post
/// would read with its old title again. False when it changed nothing for
/// that reason.
pub async fn edit<'e>(
    db: impl sqlx::SqliteExecutor<'e>,
    id: MessageId,
    body: Option<&str>,
    title: Option<&str>,
    now: i64,
) -> Result<bool, ApiError> {
    let done = sqlx::query(
        "UPDATE messages SET body = COALESCE(?, body), title = COALESCE(?, title), edited_at = ?
         WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(body)
    .bind(title)
    .bind(now)
    .bind(id.to_vec())
    .execute(db)
    .await?;
    Ok(done.rows_affected() > 0)
}

/// Pin a message, or unpin it with `None`, only while it's still there, as
/// `edit` writes. A pin read a moment before a delete commits would
/// otherwise put `pinned_at` back on the tombstone, and `posts_pinned` would
/// put a deleted post at the top of its board (#987). False when it changed
/// nothing for that reason.
pub async fn set_pinned<'e>(
    db: impl sqlx::SqliteExecutor<'e>,
    id: MessageId,
    pinned_at: Option<i64>,
) -> Result<bool, ApiError> {
    let done = sqlx::query("UPDATE messages SET pinned_at = ? WHERE id = ? AND deleted_at IS NULL")
        .bind(pinned_at)
        .bind(id.to_vec())
        .execute(db)
        .await?;
    Ok(done.rows_affected() > 0)
}

/// Delete one message, only if nobody has yet, and what hung off it: its
/// reactions and the rows that record its links (#1004), which every other
/// delete (a post, a DM, an account) takes too. Two deletes at once would
/// otherwise both stamp the row, and its triggers and frames would go out
/// twice. False when it was already deleted, so the second has nothing more
/// to tell anybody or take away.
///
/// Takes a connection so the caller runs it as one transaction: a delete
/// that stamped the row and then failed must not leave the rest behind.
pub async fn tombstone(
    conn: &mut SqliteConnection,
    id: MessageId,
    now: i64,
) -> Result<bool, ApiError> {
    let done = sqlx::query(&format!(
        "UPDATE messages SET {TOMBSTONE} WHERE id = ? AND deleted_at IS NULL"
    ))
    .bind(now)
    .bind(id.to_vec())
    .execute(&mut *conn)
    .await?;
    if done.rows_affected() == 0 {
        return Ok(false);
    }
    for statement in [
        "DELETE FROM reactions WHERE message_id = ?",
        "DELETE FROM message_links WHERE message_id = ?",
    ] {
        sqlx::query(statement)
            .bind(id.to_vec())
            .execute(&mut *conn)
            .await?;
    }
    Ok(true)
}

/// What deleting a message sets, as SQL for an `UPDATE messages SET`, with
/// one bind for when (PROTOCOL §4): its words go, a post's title with them
/// (#987), and it stops being pinned. A deleted opening keeps its title as
/// `''` rather than none, so the tombstone still says it opened a post: its
/// replies, its link and "Deleted post" all hang on that. Every path that
/// deletes messages writes this, so none of them can leave a title behind.
pub const TOMBSTONE: &str = "body = '', title = CASE WHEN title IS NOT NULL THEN '' END,
                             deleted_at = ?, pinned_at = NULL";

/// The one answer for a message somebody can't have (#993, PROTOCOL §4):
/// never there, or in a DM they aren't in. Every route that takes a message
/// id from the caller says this, word for word, for both.
pub const NO_SUCH_MESSAGE: &str = "No such message on this server.";

/// A message this person can see, deleted or not, by the same check every
/// list of messages makes (SPEC §4.13). A message id is a bare UUID with
/// nothing in it that says which room it's in, so every route that takes one
/// from the caller asks this first. Without it, a route that answered "no
/// such message" for one id and "no such room" for another would tell
/// somebody holding an id from a DM they aren't in that a message is there.
pub async fn seen_by(
    db: &SqlitePool,
    config: &Config,
    id: MessageId,
    user_id: UserId,
) -> Result<Message, ApiError> {
    let message = expect(db, config, id).await?;
    match crate::repo::rooms::visible_to(db, message.room_id, user_id).await {
        Ok(_) => Ok(message),
        Err(refused) if refused.status == StatusCode::NOT_FOUND => {
            Err(ApiError::not_found(NO_SUCH_MESSAGE))
        }
        Err(other) => Err(other),
    }
}

/// One post's messages on a board (#987), in a range, newest or oldest
/// first, at most `?3` of them: its opening found by its id, and its replies
/// walked through `idx_messages_post` from the range's edge, never the
/// board's whole history tested message by message (`repo::plans` checks).
/// `?1` is the post, `?2` the board, then one parameter per bound in
/// `bounds` ("id < ", "id <= " or "id > "), from `?4`, in that order.
///
/// The replies are held to the board through their opening, asked once,
/// rather than each reply's `room_id`: a filter on that column has SQLite
/// sort a post's replies before taking a page of them when no bound is
/// given. A reply is always on its opening's board.
pub(crate) fn in_post_sql(bounds: &[&str], newest_first: bool) -> String {
    let range: String = bounds
        .iter()
        .enumerate()
        .map(|(at, bound)| format!(" AND {bound}?{}", at + 4))
        .collect();
    let order = if newest_first { "DESC" } else { "ASC" };
    format!(
        "SELECT * FROM (
           SELECT * FROM messages WHERE id = ?1 AND room_id = ?2{range}
           UNION ALL
           SELECT * FROM (
             SELECT * FROM messages WHERE post_id = ?1{range}
               AND EXISTS (SELECT 1 FROM messages o WHERE o.id = ?1 AND o.room_id = ?2)
             ORDER BY id {order} LIMIT ?3
           )
         )
         ORDER BY id {order} LIMIT ?3"
    )
}

/// The rows of [`in_post_sql`], bound in its order.
async fn in_post<'e>(
    db: impl sqlx::SqliteExecutor<'e>,
    room_id: RoomId,
    post: MessageId,
    bounds: &[(&str, MessageId)],
    newest_first: bool,
    limit: u32,
) -> Result<Vec<SqliteRow>, ApiError> {
    let ops: Vec<&str> = bounds.iter().map(|(op, _)| *op).collect();
    let sql = in_post_sql(&ops, newest_first);
    let mut query = sqlx::query(&sql)
        .bind(post.to_vec())
        .bind(room_id.to_vec())
        .bind(i64::from(limit));
    for (_, id) in bounds {
        query = query.bind(id.to_vec());
    }
    Ok(query.fetch_all(db).await?)
}

/// A page of messages, newest-first (PROTOCOL §4). `before`/`after` are ids;
/// UUIDv7 blobs compare chronologically so this is a pure range scan.
///
/// `post` narrows it to one post on a board (#987): its opening and its
/// replies, which is how a post is read.
pub async fn page(
    db: &SqlitePool,
    config: &Config,
    room_id: RoomId,
    post: Option<MessageId>,
    before: Option<MessageId>,
    after: Option<MessageId>,
    limit: u32,
) -> Result<Vec<Message>, ApiError> {
    let rows = if let Some(post) = post {
        let bounds: Vec<(&str, MessageId)> = before
            .map(|b| ("id < ", b))
            .into_iter()
            .chain(after.map(|a| ("id > ", a)))
            .collect();
        in_post(db, room_id, post, &bounds, true, limit).await?
    } else {
        let mut sql = String::from("SELECT * FROM messages WHERE room_id = ?");
        if before.is_some() {
            sql.push_str(" AND id < ?");
        }
        if after.is_some() {
            sql.push_str(" AND id > ?");
        }
        sql.push_str(" ORDER BY id DESC LIMIT ?");

        let mut query = sqlx::query(&sql).bind(room_id.to_vec());
        if let Some(b) = before {
            query = query.bind(b.to_vec());
        }
        if let Some(a) = after {
            query = query.bind(a.to_vec());
        }
        query = query.bind(i64::from(limit));
        query.fetch_all(db).await?
    };
    let mut messages = rows
        .iter()
        .map(row_to_message)
        .collect::<Result<Vec<_>, _>>()?;
    if !messages.is_empty() {
        hydrate(&mut *db.acquire().await?, config, &mut messages).await?;
    }
    Ok(messages)
}

/// A window of messages centred on one of them, for landing on a search hit
/// (SPEC §4.12, PROTOCOL §4).
///
/// Paging backwards cannot do this job. A hit six months back in a busy room is
/// thousands of messages behind the newest one, and walking there a page at a
/// time is dozens of round trips for history nobody asked to read. So the
/// window is fetched directly: the message itself, then as much either side of
/// it as `limit` allows.
///
/// Both halves are their own range scan on the same index the stream uses, and
/// the answer comes back newest-first like every other page from this endpoint,
/// so a client folds it in the way it folds any other.
///
/// The older half carries the target (`id <= around`) and gets the odd one when
/// `limit` is odd, because scrollback above a message is what gives it context
/// and the newer half is what a reader scrolls into next anyway.
///
/// On a board the window is the message's own post (`post`, #987), so a
/// link to a reply opens among that post's replies and nothing else.
pub async fn window(
    db: &SqlitePool,
    config: &Config,
    room_id: RoomId,
    post: Option<MessageId>,
    around: MessageId,
    limit: u32,
) -> Result<Vec<Message>, ApiError> {
    let newer = limit / 2;
    let older = limit - newer;

    let rows = if let Some(post) = post {
        // A post's own two halves, each through its index (#987), then
        // newest first as the room's are.
        let mut rows = in_post(db, room_id, post, &[("id > ", around)], false, newer).await?;
        rows.reverse();
        rows.extend(in_post(db, room_id, post, &[("id <= ", around)], true, older).await?);
        rows
    } else {
        let sql = "SELECT * FROM (
                     SELECT * FROM messages WHERE room_id = ?1 AND id <= ?2
                     ORDER BY id DESC LIMIT ?3
                   )
                   UNION ALL
                   SELECT * FROM (
                     SELECT * FROM messages WHERE room_id = ?1 AND id > ?2
                     ORDER BY id ASC LIMIT ?4
                   )
                   ORDER BY id DESC";
        sqlx::query(sql)
            .bind(room_id.to_vec())
            .bind(around.to_vec())
            .bind(i64::from(older))
            .bind(i64::from(newer))
            .fetch_all(db)
            .await?
    };

    let mut messages = rows
        .iter()
        .map(row_to_message)
        .collect::<Result<Vec<_>, _>>()?;
    if !messages.is_empty() {
        hydrate(&mut *db.acquire().await?, config, &mut messages).await?;
    }
    Ok(messages)
}

/// A batch of messages in the order they were said, for anything that walks a
/// room forwards.
///
/// [`page`] is newest-first because the stream reads that way, and its `after`
/// still orders by `id DESC` — which is the newest messages after a point, not
/// the next ones. An archive reads the other way round, so it gets its own
/// query rather than a flag on that one.
///
/// With `post`, only that post's messages on a board, its opening and its
/// replies (#987): the export's page for one post.
///
/// Read through `conn`, which the caller holds, the messages and what
/// hangs off them alike: the export reads a whole board in one read
/// transaction, so its list of posts, its data and each post's pages agree
/// (#1005).
pub async fn batch_ascending(
    conn: &mut SqliteConnection,
    config: &Config,
    room_id: RoomId,
    post: Option<MessageId>,
    after: Option<MessageId>,
    limit: u32,
) -> Result<Vec<Message>, ApiError> {
    let rows = if let Some(post) = post {
        let bounds: Vec<(&str, MessageId)> = after.map(|a| ("id > ", a)).into_iter().collect();
        in_post(&mut *conn, room_id, post, &bounds, false, limit).await?
    } else {
        let mut sql = String::from("SELECT * FROM messages WHERE room_id = ?");
        if after.is_some() {
            sql.push_str(" AND id > ?");
        }
        sql.push_str(" ORDER BY id ASC LIMIT ?");

        let mut query = sqlx::query(&sql).bind(room_id.to_vec());
        if let Some(a) = after {
            query = query.bind(a.to_vec());
        }
        query = query.bind(i64::from(limit));
        query.fetch_all(&mut *conn).await?
    };
    let mut messages = rows
        .iter()
        .map(row_to_message)
        .collect::<Result<Vec<_>, _>>()?;
    if !messages.is_empty() {
        hydrate(conn, config, &mut messages).await?;
    }
    Ok(messages)
}

/// One reaction key's current state on a message, for `reaction.update` fan-out.
/// Any executor, so a reaction reads it back through the writer it holds
/// (#1003).
pub async fn reaction_group<'e>(
    db: impl sqlx::SqliteExecutor<'e>,
    message_id: MessageId,
    key: &str,
) -> Result<ReactionGroup, ApiError> {
    let rows = sqlx::query(
        "SELECT user_id FROM reactions WHERE message_id = ? AND key = ? ORDER BY created_at",
    )
    .bind(message_id.to_vec())
    .bind(key)
    .fetch_all(db)
    .await?;
    let user_ids = rows
        .iter()
        .map(|r| UserId::from_slice(&r.get::<Vec<u8>, _>("user_id")).map_err(anyhow::Error::from))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(ReactionGroup {
        key: key.to_string(),
        count: u32::try_from(user_ids.len()).unwrap_or(u32::MAX),
        user_ids,
    })
}
