//! A board's posts (SPEC §4.21, PROTOCOL §4, #987): the list, one post, and
//! each person's place in each post.
//!
//! A post is the message that opens it (`messages.title`) and a row in
//! `posts` that says where it stands: `newest_id`, its newest message still
//! there, kept by triggers in `0029_boards.sql` and by nothing here. So every
//! field of a [`Post`] is read off its opening and its newest message, and
//! nothing about a post can drift from the messages it is made of.
//!
//! **The order is one rule**: newest activity first, by `newest_id`, with
//! every pinned post ahead of the rest. Nothing else goes into it, and there
//! is no way to ask for another (SPEC §2, "no algorithmic ordering").
//!
//! **No count, anywhere** (AGENTS rule 3). A place is a message id.

use linger_core::wire::Post;
use linger_core::{MessageId, RoomId, UserId};
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqliteConnection, SqlitePool};

use crate::error::ApiError;

/// What `post_select` reads, for a post as everybody sees it. `?1` is the
/// asker, for their place; it is bound as NULL for `post.update`, which goes
/// to everybody and carries nobody's.
const POST_SELECT: &str = "
    SELECT p.id, p.room_id, p.newest_id, o.title, o.author_id, o.created_at,
           o.pinned_at, o.deleted_at,
           n.author_id AS newest_author_id, n.created_at AS newest_at,
           COALESCE(
             (SELECT pr.last_read_id FROM post_reads pr
               WHERE pr.user_id = ?1 AND pr.post_id = p.id),
             (SELECT MAX(x.id) FROM messages x
               WHERE (x.id = p.id OR x.post_id = p.id)
                 AND x.created_at < (SELECT u.created_at FROM users u WHERE u.id = ?1))
           ) AS read_id
    FROM posts p
    JOIN messages o ON o.id = p.id
    JOIN messages n ON n.id = p.newest_id";

/// A post is listed unless its opening is deleted and no reply is left: then
/// its newest message is its own deleted opening (PROTOCOL §4). A whole post
/// deleted at once is that too.
const LISTED: &str = "NOT (o.deleted_at IS NOT NULL AND p.newest_id = p.id)";

/// The answer for an id that opens no post on the board asked about (#987).
pub const NO_SUCH_POST: &str = "No such post on this board.";

/// Where a page starts, read off the `cursor` the last page handed out: just
/// after that post, in the board's one order.
#[derive(Debug, Clone, Copy)]
pub enum Before {
    /// The last page ended on a pinned post: the pinned posts whose newest
    /// message is older than this one, then every unpinned post.
    Pinned(MessageId),
    /// The last page ended on an unpinned post: the unpinned posts whose
    /// newest message is older than this one.
    Newest(MessageId),
}

impl Before {
    /// Cursors are handed out here and handed back as they were, so one that
    /// doesn't read is a client's mistake, not something to guess at.
    pub fn parse(raw: &str) -> Result<Self, ApiError> {
        let (pinned, hex) = match raw.strip_prefix(PINNED_PREFIX) {
            Some(rest) => (true, rest),
            None => (false, raw),
        };
        let id = hex::decode(hex)
            .ok()
            .and_then(|bytes| MessageId::from_slice(&bytes).ok())
            .ok_or_else(|| ApiError::validation("That's not a post cursor."))?;
        Ok(if pinned {
            Self::Pinned(id)
        } else {
            Self::Newest(id)
        })
    }

    /// The page after `post`, for a reader of the whole list (the export)
    /// that holds the post rather than its cursor.
    #[must_use]
    pub fn after(post: &Post) -> Self {
        if post.pinned_at.is_some() {
            Self::Pinned(post.newest_id)
        } else {
            Self::Newest(post.newest_id)
        }
    }
}

/// What marks a pinned post's cursor, so the next page knows which part of
/// the list it is in. Never a hex digit, so it can't be read as part of one.
const PINNED_PREFIX: &str = "p";

fn cursor_of(newest_id: MessageId, pinned: bool) -> String {
    let hex = hex::encode(newest_id.to_vec());
    if pinned {
        format!("{PINNED_PREFIX}{hex}")
    } else {
        hex
    }
}

fn id(row: &SqliteRow, column: &str) -> Result<MessageId, ApiError> {
    MessageId::from_slice(&row.get::<Vec<u8>, _>(column))
        .map_err(|e| ApiError::from(anyhow::Error::from(e)))
}

fn row_to_post(row: &SqliteRow, with_place: bool) -> Result<Post, ApiError> {
    let newest_id = id(row, "newest_id")?;
    let pinned_at: Option<i64> = row.get("pinned_at");
    Ok(Post {
        id: id(row, "id")?,
        room_id: RoomId::from_slice(&row.get::<Vec<u8>, _>("room_id"))
            .map_err(anyhow::Error::from)?,
        title: row.get::<Option<String>, _>("title").unwrap_or_default(),
        author_id: UserId::from_slice(&row.get::<Vec<u8>, _>("author_id"))
            .map_err(anyhow::Error::from)?,
        created_at: row.get("created_at"),
        pinned_at,
        deleted_at: row.get("deleted_at"),
        newest_id,
        newest_author_id: UserId::from_slice(&row.get::<Vec<u8>, _>("newest_author_id"))
            .map_err(anyhow::Error::from)?,
        newest_at: row.get("newest_at"),
        cursor: cursor_of(newest_id, pinned_at.is_some()),
        read_id: if with_place {
            Some(
                row.get::<Option<Vec<u8>>, _>("read_id")
                    .map(|bytes| MessageId::from_slice(&bytes))
                    .transpose()
                    .map_err(anyhow::Error::from)?,
            )
        } else {
            None
        },
    })
}

/// One page of a board's posts, as `viewer` sees them (PROTOCOL §4): up to
/// `limit` of them, pinned or not, in the one order, every pinned post ahead
/// of the rest and each part newest activity first. A page can end inside
/// the pinned posts, so `before` says which part the last one ended in.
///
/// Two reads, one per part, each walking `idx_posts_order` from where the
/// last page stopped and stopping at `limit`: one read ordered by both parts
/// at once sorts the whole board on every page (`repo::plans` checks). Both
/// in one read transaction, so they see one snapshot: a pin landing between
/// them can't show a post in both parts or in neither.
pub async fn page(
    db: &SqlitePool,
    room_id: RoomId,
    viewer: UserId,
    before: Option<Before>,
    limit: u32,
) -> Result<Vec<Post>, ApiError> {
    let mut tx = db.begin().await?;
    let posts = page_on(&mut tx, room_id, viewer, before, limit).await?;
    tx.commit().await?;
    Ok(posts)
}

/// Every post listed on a board, in its order, read as one snapshot: for
/// the export, which pages through a list that can move while it reads
/// would list a post twice or miss one.
pub async fn every(
    db: &SqlitePool,
    room_id: RoomId,
    viewer: UserId,
) -> Result<Vec<Post>, ApiError> {
    page(db, room_id, viewer, None, u32::MAX).await
}

async fn page_on(
    conn: &mut SqliteConnection,
    room_id: RoomId,
    viewer: UserId,
    before: Option<Before>,
    limit: u32,
) -> Result<Vec<Post>, ApiError> {
    let mut posts = Vec::new();
    // The pinned part, unless the last page already left it.
    let pinned_below = match before {
        None => Some(None),
        Some(Before::Pinned(id)) => Some(Some(id)),
        Some(Before::Newest(_)) => None,
    };
    if let Some(below) = pinned_below {
        posts = part(conn, room_id, viewer, true, below, limit).await?;
    }
    // The rest, from its top once the pinned posts run out on this page.
    let left = limit.saturating_sub(u32::try_from(posts.len()).unwrap_or(u32::MAX));
    if left > 0 {
        let below = match before {
            Some(Before::Newest(id)) => Some(id),
            Some(Before::Pinned(_)) | None => None,
        };
        posts.extend(part(conn, room_id, viewer, false, below, left).await?);
    }
    Ok(posts)
}

/// One part of the list: the pinned posts or the rest, newest activity
/// first, from just below `below` when it's given. `?1` the viewer, `?2` the
/// board, `?3` the part, `?4` the post the last page ended on, `?5` how
/// many. Only the statement with `below` names `?4`, so the first page has
/// no condition that could keep it from walking the index from its top.
pub(crate) fn part_sql(below: bool) -> String {
    let below = if below { "AND p.newest_id < ?4" } else { "" };
    format!(
        "{POST_SELECT}
         WHERE p.room_id = ?2 AND p.pinned = ?3 {below} AND {LISTED}
         ORDER BY p.newest_id DESC
         LIMIT ?5"
    )
}

async fn part(
    conn: &mut SqliteConnection,
    room_id: RoomId,
    viewer: UserId,
    pinned: bool,
    below: Option<MessageId>,
    limit: u32,
) -> Result<Vec<Post>, ApiError> {
    let rows = sqlx::query(&part_sql(below.is_some()))
        .bind(viewer.to_vec())
        .bind(room_id.to_vec())
        .bind(i64::from(pinned))
        .bind(below.map(|id| id.to_vec()))
        .bind(i64::from(limit))
        .fetch_all(conn)
        .await?;
    rows.iter().map(|row| row_to_post(row, true)).collect()
}

/// One post as `viewer` sees it, with their place in it, or `None` when
/// `post_id` opens no post listed on this board: never one, one on another
/// board, or one deleted with no reply left (PROTOCOL §4).
pub async fn listed(
    db: &SqlitePool,
    room_id: RoomId,
    post_id: MessageId,
    viewer: UserId,
) -> Result<Option<Post>, ApiError> {
    let row = sqlx::query(&format!(
        "{POST_SELECT} WHERE p.id = ?2 AND p.room_id = ?3 AND {LISTED}"
    ))
    .bind(viewer.to_vec())
    .bind(post_id.to_vec())
    .bind(room_id.to_vec())
    .fetch_optional(db)
    .await?;
    row.as_ref().map(|row| row_to_post(row, true)).transpose()
}

/// A post as it now is, for `post.update` (PROTOCOL §8): nobody's place in
/// it, and sent even once it is in no list, so an app takes its row out.
/// `None` for an id that opens no post.
pub async fn as_it_is(db: &SqlitePool, post_id: MessageId) -> Result<Option<Post>, ApiError> {
    let row = sqlx::query(&format!("{POST_SELECT} WHERE p.id = ?2"))
        .bind(None::<Vec<u8>>)
        .bind(post_id.to_vec())
        .fetch_optional(db)
        .await?;
    row.as_ref().map(|row| row_to_post(row, false)).transpose()
}

/// Move `user_id`'s place in a post to `message_id`, or leave it where it is
/// if it is already there or later (PROTOCOL §4). True when it moved.
///
/// Forward only, as a room's marker is, and forward from where it stands for
/// them, which for a post they've never opened is the newest message in it
/// from before they joined: a `PUT` naming an older one changes nothing.
///
/// Only for a post still listed on its board, checked in the same statement,
/// on the one writer: a whole post deleted a moment before can't be left
/// with a place nobody will ever take away.
pub async fn advance<'e>(
    db: impl sqlx::SqliteExecutor<'e>,
    user_id: UserId,
    post_id: MessageId,
    message_id: MessageId,
    now: i64,
) -> Result<bool, ApiError> {
    let done = sqlx::query(
        "INSERT INTO post_reads (user_id, post_id, last_read_id, updated_at)
         SELECT ?1, ?2, ?3, ?4
          WHERE EXISTS (SELECT 1 FROM posts p JOIN messages o ON o.id = p.id
                         WHERE p.id = ?2
                           AND NOT (o.deleted_at IS NOT NULL AND p.newest_id = p.id))
            AND ?3 > COALESCE(
                  (SELECT MAX(x.id) FROM messages x
                    WHERE (x.id = ?2 OR x.post_id = ?2)
                      AND x.created_at < (SELECT u.created_at FROM users u WHERE u.id = ?1)),
                  x'')
         ON CONFLICT (user_id, post_id) DO UPDATE SET
           last_read_id = excluded.last_read_id, updated_at = excluded.updated_at
         WHERE excluded.last_read_id > post_reads.last_read_id",
    )
    .bind(user_id.to_vec())
    .bind(post_id.to_vec())
    .bind(message_id.to_vec())
    .bind(now)
    .execute(db)
    .await?;
    // An upsert whose `WHERE` turns the update down changes no row.
    Ok(done.rows_affected() > 0)
}

/// Whether `post_id` opens a post on this board, deleted or not: what
/// reading a post's messages asks, so a link into a deleted post still reads
/// as deleted rather than as nothing there.
pub async fn on_board(
    db: &SqlitePool,
    room_id: RoomId,
    post_id: MessageId,
) -> Result<bool, ApiError> {
    let found: Option<i64> = sqlx::query_scalar("SELECT 1 FROM posts WHERE id = ? AND room_id = ?")
        .bind(post_id.to_vec())
        .bind(room_id.to_vec())
        .fetch_optional(db)
        .await?;
    Ok(found.is_some())
}

/// Whether a post on this board takes a reply (PROTOCOL §4): `NOT_FOUND`
/// for an id that opens no post here, and `VALIDATION_FAILED` "That post was
/// deleted." once its opening is, whole or alone.
///
/// Asked once before a reply's files are looked at, and again inside the
/// reply's own transaction on the one writer, so a delete that lands in
/// between can't leave a reply hanging off nothing.
pub async fn takes_replies<'e>(
    db: impl sqlx::SqliteExecutor<'e>,
    room_id: RoomId,
    post_id: MessageId,
) -> Result<(), ApiError> {
    let deleted: Option<bool> = sqlx::query_scalar(
        "SELECT o.deleted_at IS NOT NULL FROM posts p JOIN messages o ON o.id = p.id
          WHERE p.id = ? AND p.room_id = ?",
    )
    .bind(post_id.to_vec())
    .bind(room_id.to_vec())
    .fetch_optional(db)
    .await?;
    match deleted {
        None => Err(ApiError::not_found(NO_SUCH_POST)),
        Some(true) => Err(ApiError::validation("That post was deleted.")),
        Some(false) => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cursor_round_trips_and_says_which_part_it_is_in() {
        let id = MessageId::new();
        assert!(matches!(
            Before::parse(&cursor_of(id, false)).unwrap(),
            Before::Newest(back) if back == id
        ));
        assert!(matches!(
            Before::parse(&cursor_of(id, true)).unwrap(),
            Before::Pinned(back) if back == id
        ));
        for bad in ["nonsense", "ab", "p", "pinned", "pp0193"] {
            assert!(Before::parse(bad).is_err(), "{bad}");
        }
    }
}
