//! The query plans the server depends on (#518).
//!
//! A query that returns the right rows slowly passes every other test, and
//! only shows itself on a server that has been running for a year. So these
//! ask SQLite how it would run the statements the server actually sends —
//! built by the same functions — against a database shaped like a grown
//! server, opened the way the server opens it. A change that quietly turns a
//! lookup back into a read of a whole table fails here.

use linger_core::wire::MediaKind;
use linger_core::UserId;
use sqlx::{Row, SqlitePool};
use tempfile::TempDir;

use crate::db::{self, Db};
use crate::repo::{media, search, sign_ins};

/// A year of a small server at a fifth of the size the audit measured (#518):
/// twelve rooms and a DM, twenty people, 20,000 messages, a file on every
/// twentieth (a few of them starred), a link on every hundredth and a pin on
/// every thousandth. Ten people have a device in daily use, so 2,900 refresh
/// tokens each, one of them live (#1085). The ids are UUIDv7-shaped (the millisecond first), so
/// they sort by time the way real ones do.
const FILL: &str = "
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20)
INSERT INTO users (id, username, display_name, password_hash, created_at)
SELECT unhex(printf('%032X', i)), 'person' || i, 'Person ' || i, 'x', 0 FROM n;

WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 13)
INSERT INTO rooms (id, slug, name, position, created_at, kind, member_key)
SELECT unhex(printf('%032X', i)), 'room-' || i, 'Room ' || i, i, 0,
       CASE WHEN i = 13 THEN 'dm' ELSE 'room' END,
       CASE WHEN i = 13 THEN 'dm-1-2' END
FROM n;

INSERT INTO room_members (room_id, user_id, created_at)
VALUES (unhex(printf('%032X', 13)), unhex(printf('%032X', 1)), 0),
       (unhex(printf('%032X', 13)), unhex(printf('%032X', 2)), 0);

WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20000)
INSERT INTO messages (id, room_id, author_id, body, pinned_at, created_at)
SELECT unhex(printf('%012X7000%016X', 1700000000000 + i * 1000, i)),
       unhex(printf('%032X', i % 13 + 1)),
       unhex(printf('%032X', i % 20 + 1)),
       'message number ' || i || CASE WHEN i % 100 = 0 THEN ' https://example.com/' || i ELSE '' END,
       CASE WHEN i % 1000 = 0 THEN 1700000000000 + i * 1000 END,
       1700000000000 + i * 1000
FROM n;

INSERT INTO attachments (id, message_id, uploader_id, object_key, filename, mime,
                         size_bytes, starred_at, state, created_at)
SELECT unhex(printf('%012X7000%016X', created_at, 1000000 + rowid)),
       id, author_id, 'objects/' || rowid, 'IMG_' || rowid || '.jpg', 'image/jpeg',
       1000, CASE WHEN rowid % 400 = 0 THEN created_at END, 'complete', created_at
FROM messages WHERE rowid % 20 = 0;

INSERT INTO message_links (message_id, position, url)
SELECT id, 0, 'https://example.com/' || rowid FROM messages WHERE rowid % 100 = 0;

WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 29000)
INSERT INTO refresh_tokens (id, user_id, family_id, token_hash, expires_at, revoked_at, created_at)
SELECT unhex(printf('%032X', i)), unhex(printf('%032X', i % 10 + 1)),
       unhex(printf('%032X', 1000 + i % 10)), 'hash-' || i, 4000000000000,
       CASE WHEN i <= 28990 THEN 1700000000000 + i END, 1700000000000 + i
FROM n;
";

/// The grown server, filled and then restarted, so its read connections open
/// the way they do on a real server: after `db::init` has done everything it
/// does at startup.
async fn grown_server() -> (TempDir, Db) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("linger.db");
    let first = db::init(&path).await.unwrap();
    sqlx::raw_sql(FILL).execute(&first.write).await.unwrap();
    first.read.close().await;
    first.write.close().await;
    let db = db::init(&path).await.unwrap();
    (dir, db)
}

/// A board on the grown server (#987): 3,000 posts, every fiftieth pinned,
/// and 3,000 replies spread over them, so the posts' newest messages are
/// out of the order they were started in, every third reply deleted.
const BOARD: &str = "
INSERT INTO rooms (id, slug, name, position, created_at, kind)
VALUES (unhex(printf('%032X', 14)), 'board', 'Board', 14, 0, 'board');

WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000)
INSERT INTO messages (id, room_id, author_id, body, title, pinned_at, created_at)
SELECT unhex(printf('%012X7000%016X', 1800000000000 + i * 1000, i)),
       unhex(printf('%032X', 14)),
       unhex(printf('%032X', i % 20 + 1)),
       'opening ' || i, 'Post ' || i,
       CASE WHEN i % 50 = 0 THEN 1800000000000 + i * 1000 END,
       1800000000000 + i * 1000
FROM n;

WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000)
INSERT INTO messages (id, room_id, author_id, body, post_id, created_at)
SELECT unhex(printf('%012X7000%016X', 1900000000000 + i * 1000, 100000 + i)),
       unhex(printf('%032X', 14)),
       unhex(printf('%032X', i % 20 + 1)),
       'reply ' || i,
       unhex(printf('%012X7000%016X', 1800000000000 + ((i * 7) % 3000 + 1) * 1000,
                    (i * 7) % 3000 + 1)),
       1900000000000 + i * 1000
FROM n;

UPDATE messages SET body = '', deleted_at = created_at
WHERE post_id IS NOT NULL AND rowid % 3 = 0;
";

/// The grown server with its board, restarted as [`grown_server`] is.
async fn grown_server_with_a_board() -> (TempDir, Db) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("linger.db");
    let first = db::init(&path).await.unwrap();
    sqlx::raw_sql(FILL).execute(&first.write).await.unwrap();
    sqlx::raw_sql(BOARD).execute(&first.write).await.unwrap();
    first.read.close().await;
    first.write.close().await;
    let db = db::init(&path).await.unwrap();
    (dir, db)
}

/// How SQLite would run `sql`, one step per `|`. Unbound parameters plan as
/// NULL, which is fine: nothing here depends on a value.
async fn plan(pool: &SqlitePool, sql: &str) -> String {
    sqlx::query(&format!("EXPLAIN QUERY PLAN {sql}"))
        .fetch_all(pool)
        .await
        .unwrap()
        .iter()
        .map(|row| row.get::<String, _>("detail"))
        .collect::<Vec<_>>()
        .join(" | ")
}

#[tokio::test]
async fn a_page_of_messages_finds_its_files_by_index() {
    let (_dir, db) = grown_server().await;
    let plan = plan(&db.read, &crate::repo::attachments::hydrate_sql(50)).await;
    assert!(
        plan.contains("USING INDEX idx_attachments_message (message_id=?)"),
        "hydrate reads every file ever uploaded: {plan}"
    );
}

/// Every request asks this one (#1085), so it's one entry of each index, and
/// never a walk through the thousands of tokens the sign-in has spent.
#[tokio::test]
async fn a_request_finds_its_sign_in_among_the_live_ones_alone() {
    let (_dir, db) = grown_server().await;
    let plan = plan(&db.read, crate::auth::STILL_SIGNED_IN_SQL).await;
    assert!(
        plan.contains(
            "SEARCH refresh_tokens USING INDEX idx_refresh_live (user_id=? AND family_id=?)"
        ),
        "every request reads a sign-in's spent tokens: {plan}"
    );
    assert!(
        plan.starts_with("SEARCH users USING INDEX") && !plan.contains("SCAN"),
        "every request reads a whole table: {plan}"
    );
}

#[tokio::test]
async fn where_somebody_is_signed_in_is_read_from_the_live_ones_alone() {
    let (_dir, db) = grown_server().await;
    let plan = plan(&db.read, sign_ins::LIVE_SQL).await;
    assert!(
        plan.contains("USING INDEX idx_refresh_live (user_id=?)"),
        "the list reads every token the person ever had: {plan}"
    );
}

#[tokio::test]
async fn a_media_cursor_finds_its_file_by_its_id() {
    let (_dir, db) = grown_server().await;
    let plan = plan(&db.read, crate::repo::media::IS_STARRED_SQL).await;
    assert!(
        plan.starts_with("SEARCH attachments USING INDEX") && plan.contains("(id=?)"),
        "the starred check reads every file to find one: {plan}"
    );
}

/// Every shape of Media's uploads query: the first page, a page partway
/// through the starred files and one past them, and each filter.
fn media_queries() -> Vec<(&'static str, media::Query, bool)> {
    let base = media::Query {
        viewer: UserId::from_slice(&[0; 16]).unwrap(),
        kind: None,
        author: None,
        before: None,
        since: None,
        until: None,
        leaving_before: None,
        limit: 60,
        boards: true,
    };
    let cursor = Some(media::Cursor::parse(&format!("1700000500000:{}", "0".repeat(32))).unwrap());
    vec![
        ("the first page", base.clone(), false),
        (
            "a page among the starred",
            media::Query {
                before: cursor.clone(),
                ..base.clone()
            },
            false,
        ),
        (
            "a page past the starred",
            media::Query {
                before: cursor,
                ..base.clone()
            },
            true,
        ),
        (
            "photos only",
            media::Query {
                kind: Some(MediaKind::Image),
                ..base.clone()
            },
            false,
        ),
        (
            "one person's",
            media::Query {
                author: Some(UserId::new()),
                ..base.clone()
            },
            false,
        ),
        (
            "a date range",
            media::Query {
                since: Some(1),
                until: Some(2),
                ..base.clone()
            },
            false,
        ),
        (
            "leaving soon",
            media::Query {
                leaving_before: Some(1_700_000_000_000),
                ..base
            },
            false,
        ),
    ]
}

#[tokio::test]
async fn media_reads_files_in_its_own_order_and_sorts_nothing() {
    let (_dir, db) = grown_server().await;
    for (shape, query, past_starred) in media_queries() {
        let plan = plan(&db.read, &media::attachment_sql(&query, past_starred)).await;
        assert!(
            plan.starts_with("SCAN a USING INDEX idx_attachments_media_order")
                || plan.starts_with("SEARCH a USING INDEX idx_attachments_media_order"),
            "{shape}: Media does not start from its files, in order: {plan}"
        );
        assert!(
            !plan.contains("TEMP B-TREE"),
            "{shape}: Media sorts every file to hand back one page: {plan}"
        );
    }
}

#[tokio::test]
async fn media_links_start_from_the_links() {
    let (_dir, db) = grown_server().await;
    let (_, query, _) = media_queries().remove(0);
    let plan = plan(&db.read, &media::link_sql(&query)).await;
    assert!(
        plan.contains("SCAN l2 USING COVERING INDEX idx_message_links_message"),
        "the links page does not start from the links: {plan}"
    );
    assert!(
        !plan.contains("SCAN m"),
        "the links page reads every message: {plan}"
    );
}

/// Every shape of a search: alone, from a cursor, and narrowed to a room and
/// a person.
fn search_queries() -> Vec<(&'static str, search::Query)> {
    let base = search::Query {
        terms: search::Terms::parse("message number").unwrap(),
        viewer: UserId::from_slice(&[0; 16]).unwrap(),
        room_id: None,
        author_id: None,
        before: None,
        limit: 20,
        boards: true,
    };
    vec![
        ("the first page", base.clone()),
        (
            "an app from before boards",
            search::Query {
                boards: false,
                ..base.clone()
            },
        ),
        (
            "a later page",
            search::Query {
                before: Some(linger_core::MessageId::new()),
                ..base.clone()
            },
        ),
        (
            "a room and a person",
            search::Query {
                room_id: Some(linger_core::RoomId::new()),
                author_id: Some(UserId::new()),
                ..base
            },
        ),
    ]
}

#[tokio::test]
async fn search_stops_at_the_end_of_the_page() {
    let (_dir, db) = grown_server().await;
    for (shape, query) in search_queries() {
        let plan = plan(&db.read, &search::page_sql(&query)).await;
        assert!(
            plan.starts_with("SCAN message_fts VIRTUAL TABLE"),
            "{shape}: search does not start from the index: {plan}"
        );
        assert!(
            !plan.contains("TEMP B-TREE"),
            "{shape}: search finds and sorts every match to hand back one page: {plan}"
        );
    }
}

#[tokio::test]
async fn making_room_reads_the_oldest_files_in_order_and_sorts_nothing() {
    let (_dir, db) = grown_server().await;
    let plan = plan(&db.read, crate::expiry::OLDEST_FIRST_SQL).await;
    assert!(
        !plan.contains("TEMP B-TREE"),
        "making room sorts every file to find the oldest few: {plan}"
    );
    assert!(
        plan.starts_with("SEARCH a USING INDEX idx_attachments_media_order"),
        "making room doesn't start from the files, in order: {plan}"
    );
}

#[tokio::test]
async fn leaving_soon_adds_up_the_oldest_files_without_sorting_them() {
    let (_dir, db) = grown_server().await;
    let plan = plan(&db.read, crate::expiry::LEAVING_WHEN_FULL_SQL).await;
    assert!(
        plan.contains("USING INDEX idx_attachments_media_order"),
        "leaving soon doesn't read the files in order: {plan}"
    );
    assert!(
        !plan.contains("TEMP B-TREE"),
        "leaving soon sorts every file: {plan}"
    );
}

/// A board's list (#987), its first page and a later one, each part: it
/// walks `idx_posts_order` from where the last page stopped and stops at the
/// page's end. Ordered any other way, every page sorts the whole board and
/// works out everybody's place in every post on it before keeping fifty.
#[tokio::test]
async fn a_boards_list_walks_its_index_and_sorts_nothing() {
    let (_dir, db) = grown_server_with_a_board().await;
    for below in [false, true] {
        let plan = plan(&db.read, &crate::repo::posts::part_sql(below)).await;
        assert!(
            plan.contains("INDEX idx_posts_order (room_id=? AND pinned=?"),
            "below {below}: the list doesn't walk its index: {plan}"
        );
        assert!(
            !plan.contains("TEMP B-TREE"),
            "below {below}: the list sorts the board: {plan}"
        );
        assert!(
            !plan.contains("SCAN "),
            "below {below}: something reads a whole table: {plan}"
        );
    }
}

/// Reading one post (#987), every shape of it: a page, a page before or
/// after a message or between two, and each half of a window. Its replies
/// come through `idx_messages_post`, never by testing the board's whole
/// history for the post, which a link into a small post on a big board did.
#[tokio::test]
async fn a_post_is_read_through_its_own_index() {
    let (_dir, db) = grown_server_with_a_board().await;
    let shapes: [(&[&str], bool); 6] = [
        (&[], true),
        (&["id < "], true),
        (&["id > "], true),
        (&["id < ", "id > "], true),
        (&["id <= "], true),
        (&["id > "], false),
    ];
    for (bounds, newest_first) in shapes {
        let sql = crate::repo::messages::in_post_sql(bounds, newest_first);
        let plan = plan(&db.read, &sql).await;
        assert!(
            plan.contains("INDEX idx_messages_post (post_id=?"),
            "{bounds:?}: a post's replies aren't read by their index: {plan}"
        );
        assert!(
            !plan.contains("SCAN messages"),
            "{bounds:?}: reading a post reads the board: {plan}"
        );
        // One sort, of the page's own few rows at the end, never of the
        // post's replies before the page is taken from them.
        let sorts = plan.matches("TEMP B-TREE").count();
        let merged = plan.rfind("SCAN (subquery").unwrap_or(usize::MAX);
        assert!(
            sorts <= 1 && plan.find("TEMP B-TREE").is_none_or(|at| at > merged),
            "{bounds:?}: a post's replies are sorted before the page is taken: {plan}"
        );
    }
}

/// Where a post stands (#987): the triggers that keep `posts.newest_id` ask
/// for its newest reply still there, and find it in `idx_messages_post_live`
/// without walking past the deleted replies at the end of the post.
#[tokio::test]
async fn a_posts_newest_reply_is_found_past_its_deleted_ones() {
    const NEWEST: &str =
        "SELECT MAX(r.id) FROM messages r WHERE r.post_id = posts.id AND r.deleted_at IS NULL";
    let (_dir, db) = grown_server_with_a_board().await;
    let triggers: Vec<String> = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master
         WHERE type = 'trigger' AND name IN ('posts_replied', 'posts_reply_deleted')",
    )
    .fetch_all(&db.read)
    .await
    .unwrap();
    assert_eq!(triggers.len(), 2);
    for trigger in &triggers {
        assert!(
            trigger.contains(NEWEST),
            "the trigger asks something else now: {trigger}"
        );
    }
    let plan = plan(&db.read, &NEWEST.replace("posts.id", "?")).await;
    assert!(
        plan.contains("idx_messages_post_live"),
        "the newest reply walks past deleted ones: {plan}"
    );
}
