//! Boards (SPEC §4.21, PROTOCOL §3.2, §4 and §8, #987, #989) over real HTTP
//! and real WebSockets, against a temp SQLite file.
//!
//! Two things matter more than the rest. **An app from before boards sees
//! none of them**: not in `ready`, not in a frame, not in search or Media,
//! because one it can't read costs it the whole `ready` (PROTOCOL §9). And
//! **no count, anywhere**: a post's place in the list is its newest message,
//! and a person's place in a post is a message id.

mod common;

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use linger_core::wire::{
    Attachment, AuthResponse, MediaItem, Message, Post, Report, Room, RoomKind, SearchHit,
    UploadSlot,
};
use linger_core::MessageId;
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

fn http() -> reqwest::Client {
    reqwest::Client::new()
}

/// A request with a body, its status and what came back.
async fn call(
    server: &common::TestServer,
    method: reqwest::Method,
    token: &str,
    path: &str,
    body: Option<Value>,
) -> (u16, Value) {
    let mut request = http().request(method, server.url(path)).bearer_auth(token);
    if let Some(body) = body {
        request = request.json(&body);
    }
    let resp = request.send().await.unwrap();
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap();
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

async fn get(server: &common::TestServer, token: &str, path: &str) -> (u16, Value) {
    call(server, reqwest::Method::GET, token, path, None).await
}

async fn post_json(
    server: &common::TestServer,
    token: &str,
    path: &str,
    body: Value,
) -> (u16, Value) {
    call(server, reqwest::Method::POST, token, path, Some(body)).await
}

/// That a refusal was this one: its status, code and words.
fn refused(answer: &(u16, Value), status: u16, code: &str, message: Option<&str>) {
    assert_eq!(answer.0, status, "{}", answer.1);
    assert_eq!(answer.1["error"]["code"], code, "{}", answer.1);
    if let Some(message) = message {
        assert_eq!(answer.1["error"]["message"], message, "{}", answer.1);
    }
}

async fn make_board(server: &common::TestServer, token: &str, slug: &str) -> Room {
    let (status, body) = post_json(
        server,
        token,
        "/boards",
        json!({ "slug": slug, "name": format!("{slug} board"), "topic": "for keeping" }),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_value(body).unwrap()
}

/// Start a post: a title and its opening message.
async fn start(
    server: &common::TestServer,
    token: &str,
    board: &Room,
    title: &str,
    body: &str,
) -> Message {
    let (status, body) = post_json(
        server,
        token,
        &format!("/rooms/{}/messages", board.id),
        json!({ "title": title, "body": body }),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_value(body).unwrap()
}

/// Reply in a post.
async fn reply(
    server: &common::TestServer,
    token: &str,
    board: &Room,
    post: MessageId,
    body: &str,
) -> Message {
    let (status, body) = post_json(
        server,
        token,
        &format!("/rooms/{}/messages", board.id),
        json!({ "post_id": post, "body": body }),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_value(body).unwrap()
}

async fn say(server: &common::TestServer, token: &str, room: &Room, body: &str) -> Message {
    let (status, body) = post_json(
        server,
        token,
        &format!("/rooms/{}/messages", room.id),
        json!({ "body": body }),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_value(body).unwrap()
}

async fn posts(server: &common::TestServer, token: &str, board: &Room, query: &str) -> Vec<Post> {
    let (status, body) = get(server, token, &format!("/rooms/{}/posts{query}", board.id)).await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_value(body).unwrap()
}

fn titles(posts: &[Post]) -> Vec<&str> {
    posts.iter().map(|post| post.title.as_str()).collect()
}

async fn delete_message(server: &common::TestServer, token: &str, id: MessageId) {
    let (status, body) = call(
        server,
        reqwest::Method::DELETE,
        token,
        &format!("/messages/{id}"),
        None,
    )
    .await;
    assert_eq!(status, 204, "{body}");
}

async fn pin(server: &common::TestServer, token: &str, id: MessageId) -> (u16, Value) {
    call(
        server,
        reqwest::Method::POST,
        token,
        &format!("/messages/{id}/pin"),
        None,
    )
    .await
}

async fn delete_post(
    server: &common::TestServer,
    token: &str,
    board: &Room,
    post: MessageId,
) -> (u16, Value) {
    call(
        server,
        reqwest::Method::DELETE,
        token,
        &format!("/rooms/{}/posts/{post}", board.id),
        None,
    )
    .await
}

async fn read_place(
    server: &common::TestServer,
    token: &str,
    board: &Room,
    post: MessageId,
    message: MessageId,
) -> (u16, Value) {
    call(
        server,
        reqwest::Method::PUT,
        token,
        &format!("/rooms/{}/posts/{post}/read", board.id),
        Some(json!({ "last_read_id": message })),
    )
    .await
}

/// Slot, PUT, complete: a small text file, ready to attach.
async fn upload(server: &common::TestServer, token: &str, name: &str) -> Attachment {
    let bytes = b"raid comps for tuesday".to_vec();
    let slot: UploadSlot = http()
        .post(server.url("/uploads"))
        .bearer_auth(token)
        .json(&json!({ "filename": name, "size_bytes": bytes.len(), "mime": "text/plain" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let put = http()
        .put(format!("{}{}", server.base, slot.url))
        .body(bytes)
        .send()
        .await
        .unwrap();
    assert_eq!(put.status(), 200);
    let done = http()
        .post(server.url(&format!("/uploads/{}/complete", slot.upload_id)))
        .bearer_auth(token)
        .json(&json!({ "parts": null }))
        .send()
        .await
        .unwrap();
    assert_eq!(done.status(), 200, "{}", done.text().await.unwrap());
    done.json().await.unwrap()
}

async fn status_of(server: &common::TestServer, url: &str) -> u16 {
    http()
        .get(format!("{}{url}", server.base))
        .send()
        .await
        .unwrap()
        .status()
        .as_u16()
}

// ---------------------------------------------------------------------------
// Boards
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_board_is_made_by_a_host_and_listed_apart_from_the_rooms() {
    let (server, host, room) = common::server_with_room("garage").await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;

    refused(
        &post_json(
            &server,
            &sam.access_token,
            "/boards",
            json!({ "slug": "mine", "name": "mine" }),
        )
        .await,
        403,
        "FORBIDDEN",
        None,
    );
    let board = make_board(&server, &host.access_token, "guides").await;
    assert_eq!(board.kind, RoomKind::Board);
    assert_eq!(board.member_ids, None, "everybody's, as a room is");

    // One slug is one room or one board.
    refused(
        &post_json(
            &server,
            &host.access_token,
            "/boards",
            json!({ "slug": "garage", "name": "garage" }),
        )
        .await,
        409,
        "CONFLICT",
        None,
    );
    refused(
        &post_json(
            &server,
            &host.access_token,
            "/rooms",
            json!({ "slug": "guides", "name": "guides" }),
        )
        .await,
        409,
        "CONFLICT",
        None,
    );

    let (_, boards) = get(&server, &sam.access_token, "/boards").await;
    let boards: Vec<Room> = serde_json::from_value(boards).unwrap();
    assert_eq!(boards.iter().map(|b| b.id).collect::<Vec<_>>(), [board.id]);
    let (_, rooms) = get(&server, &sam.access_token, "/rooms").await;
    let rooms: Vec<Room> = serde_json::from_value(rooms).unwrap();
    assert_eq!(
        rooms.iter().map(|r| r.id).collect::<Vec<_>>(),
        [room.id],
        "a board is never in the rooms"
    );

    // A host renames it as a room; a board has no message of the day, polls
    // or voice.
    let (status, renamed) = call(
        &server,
        reqwest::Method::PATCH,
        &host.access_token,
        &format!("/rooms/{}", board.id),
        Some(json!({ "name": "WoW guides" })),
    )
    .await;
    assert_eq!(status, 200, "{renamed}");
    assert_eq!(renamed["name"], "WoW guides");
    refused(
        &call(
            &server,
            reqwest::Method::PATCH,
            &host.access_token,
            &format!("/rooms/{}", board.id),
            Some(json!({ "motd": "read the pins" })),
        )
        .await,
        422,
        "VALIDATION_FAILED",
        Some("A board has no message of the day. Pin a post instead."),
    );
    // An empty one asks for nothing, so a form that sends it along with a
    // new name still renames.
    let (status, renamed) = call(
        &server,
        reqwest::Method::PATCH,
        &host.access_token,
        &format!("/rooms/{}", board.id),
        Some(json!({ "name": "Guides", "motd": "" })),
    )
    .await;
    assert_eq!(status, 200, "{renamed}");
    assert_eq!(renamed["name"], "Guides");
    assert!(renamed["motd"].is_null(), "{renamed}");
    refused(
        &post_json(
            &server,
            &host.access_token,
            &format!("/rooms/{}/polls", board.id),
            json!({ "question": "Tuesday?", "choices": ["yes", "no"], "multi": false, "closes_in_days": 1 }),
        )
        .await,
        422,
        "VALIDATION_FAILED",
        Some("Polls are for rooms."),
    );
    refused(
        &call(
            &server,
            reqwest::Method::DELETE,
            &host.access_token,
            &format!("/rooms/{}/voice/{}", board.id, sam.user.id),
            None,
        )
        .await,
        404,
        "NOT_FOUND",
        None,
    );

    // An archived board is read and takes nothing new.
    let post = start(&server, &sam.access_token, &board, "Dungeons", "start here").await;
    let (status, _) = call(
        &server,
        reqwest::Method::POST,
        &host.access_token,
        &format!("/rooms/{}/archive", board.id),
        None,
    )
    .await;
    assert_eq!(status, 200);
    refused(
        &post_json(
            &server,
            &sam.access_token,
            &format!("/rooms/{}/messages", board.id),
            json!({ "post_id": post.id, "body": "late" }),
        )
        .await,
        422,
        "VALIDATION_FAILED",
        None,
    );
    assert_eq!(
        titles(&posts(&server, &sam.access_token, &board, "").await),
        ["Dungeons"]
    );
}

#[tokio::test]
async fn posts_and_replies_keep_to_their_rules() {
    let (server, host, room) = common::server_with_room("garage").await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;
    // A second writer, so the refusals below stay under one person's limit
    // on sending, which counts a refused send too.
    let jo = common::join_member(&server, &host.access_token, "jo").await;
    let board = make_board(&server, &host.access_token, "guides").await;
    let other = make_board(&server, &host.access_token, "recipes").await;
    let messages = format!("/rooms/{}/messages", board.id);

    let post = start(
        &server,
        &sam.access_token,
        &board,
        "  Dungeons \u{202E} ",
        "start here",
    )
    .await;
    assert_eq!(
        post.title.as_deref(),
        Some("Dungeons"),
        "trimmed and turned straight"
    );
    assert_eq!(post.post_id, None);
    let first = reply(&server, &host.access_token, &board, post.id, "thanks").await;
    assert_eq!(first.post_id, Some(post.id));
    assert_eq!(first.title, None);

    // Exactly one of the two on a board, and neither anywhere else.
    let validation = |answer: (u16, Value), words: Option<&str>| {
        refused(&answer, 422, "VALIDATION_FAILED", words);
    };
    validation(
        post_json(
            &server,
            &sam.access_token,
            &messages,
            json!({ "body": "hello" }),
        )
        .await,
        None,
    );
    validation(
        post_json(
            &server,
            &sam.access_token,
            &messages,
            json!({ "body": "both", "title": "t", "post_id": post.id }),
        )
        .await,
        None,
    );
    validation(
        post_json(
            &server,
            &sam.access_token,
            &format!("/rooms/{}/messages", room.id),
            json!({ "body": "in a room", "title": "t" }),
        )
        .await,
        Some("Only a board has posts."),
    );
    validation(
        post_json(
            &server,
            &sam.access_token,
            &format!("/rooms/{}/messages", room.id),
            json!({ "body": "in a room", "post_id": post.id }),
        )
        .await,
        Some("Only a board has posts."),
    );
    // A title is something to see, at most 120 characters.
    validation(
        post_json(
            &server,
            &sam.access_token,
            &messages,
            json!({ "body": "b", "title": " \u{200B} " }),
        )
        .await,
        Some("Give the post a title."),
    );
    validation(
        post_json(
            &server,
            &sam.access_token,
            &messages,
            json!({ "body": "b", "title": "x".repeat(121) }),
        )
        .await,
        Some("A post's title is at most 120 characters."),
    );
    // A post doesn't start with a quote; a reply quotes only its own post.
    validation(
        post_json(
            &server,
            &jo.access_token,
            &messages,
            json!({ "body": "b", "title": "t", "reply_to": first.id }),
        )
        .await,
        None,
    );
    let elsewhere = start(&server, &host.access_token, &board, "Raids", "comps").await;
    validation(
        post_json(
            &server,
            &jo.access_token,
            &messages,
            json!({ "body": "b", "post_id": post.id, "reply_to": elsewhere.id }),
        )
        .await,
        Some("A reply quotes something in its own post."),
    );
    let quoting = post_json(
        &server,
        &jo.access_token,
        &messages,
        json!({ "body": "as you said", "post_id": post.id, "reply_to": first.id }),
    )
    .await;
    assert_eq!(quoting.0, 200, "{}", quoting.1);
    // A post on another board, or a reply's id, opens no post here.
    refused(
        &post_json(
            &server,
            &jo.access_token,
            &format!("/rooms/{}/messages", other.id),
            json!({ "body": "b", "post_id": post.id }),
        )
        .await,
        404,
        "NOT_FOUND",
        None,
    );
    refused(
        &post_json(
            &server,
            &jo.access_token,
            &messages,
            json!({ "body": "b", "post_id": first.id }),
        )
        .await,
        404,
        "NOT_FOUND",
        None,
    );

    // Editing: a title only on an opening, by its author, and one of the two.
    let edit = |id: MessageId, token: String, body: Value| {
        let server = &server;
        async move {
            call(
                server,
                reqwest::Method::PATCH,
                &token,
                &format!("/messages/{id}"),
                Some(body),
            )
            .await
        }
    };
    let (status, edited) = edit(
        post.id,
        sam.access_token.clone(),
        json!({ "title": "Dungeon guides" }),
    )
    .await;
    assert_eq!(status, 200, "{edited}");
    assert_eq!(edited["title"], "Dungeon guides");
    assert_eq!(
        edited["body"], "start here",
        "a title alone leaves the words"
    );
    assert!(edited["edited_at"].is_number());
    validation(
        edit(
            first.id,
            host.access_token.clone(),
            json!({ "title": "mine now" }),
        )
        .await,
        Some("Only the message that opens a post has a title."),
    );
    validation(
        edit(post.id, sam.access_token.clone(), json!({})).await,
        None,
    );
    refused(
        &edit(
            post.id,
            host.access_token.clone(),
            json!({ "title": "taken" }),
        )
        .await,
        403,
        "FORBIDDEN",
        None,
    );
    // An app from before boards still edits a body the way it always did.
    let (status, edited) = edit(
        first.id,
        host.access_token.clone(),
        json!({ "body": "thanks!" }),
    )
    .await;
    assert_eq!(status, 200, "{edited}");

    // Pinning is a post's.
    validation(
        pin(&server, &sam.access_token, first.id).await,
        Some("Pin the post instead."),
    );
    assert_eq!(pin(&server, &sam.access_token, post.id).await.0, 200);

    // Deleting the opening keeps the replies; the post takes no new one.
    delete_message(&server, &sam.access_token, post.id).await;
    validation(
        post_json(
            &server,
            &host.access_token,
            &messages,
            json!({ "body": "b", "post_id": post.id }),
        )
        .await,
        Some("That post was deleted."),
    );
    let (_, one) = get(
        &server,
        &host.access_token,
        &format!("/rooms/{}/posts/{}", board.id, post.id),
    )
    .await;
    assert_eq!(one["title"], "", "the title goes with the words");
    assert!(one["deleted_at"].is_number());
    assert!(
        one["pinned_at"].is_null(),
        "a deleted message is pinned no more"
    );
}

/// Pinned posts are paged like the rest (PROTOCOL §4): a board with more of
/// them than `limit` hands them out a page at a time, and a page can end
/// among them and go on into the unpinned ones, with no post missed or told
/// twice. There is no cap on how many posts are pinned.
#[tokio::test]
async fn pinned_posts_are_paged_like_the_rest() {
    let (server, host, _room) = common::server_with_room("garage").await;
    let board = make_board(&server, &host.access_token, "guides").await;
    let mut opened = Vec::new();
    for title in ["1", "2", "3", "4", "5"] {
        opened.push(start(&server, &host.access_token, &board, title, "b").await);
    }
    for pinned in [&opened[0], &opened[2], &opened[4]] {
        assert_eq!(pin(&server, &host.access_token, pinned.id).await.0, 200);
    }
    let whole = ["5", "3", "1", "4", "2"];
    assert_eq!(
        titles(&posts(&server, &host.access_token, &board, "").await),
        whole,
        "pinned first, then the rest, each newest first"
    );

    for limit in [1, 2, 3, 4] {
        let mut seen = Vec::new();
        let mut query = format!("?limit={limit}");
        loop {
            let page = posts(&server, &host.access_token, &board, &query).await;
            assert!(page.len() <= limit, "limit {limit}: {:?}", titles(&page));
            let Some(last) = page.last() else { break };
            query = format!("?limit={limit}&before={}", last.cursor);
            seen.extend(page.iter().map(|post| post.title.clone()));
        }
        assert_eq!(seen, whole, "limit {limit}");
    }

    // Unpinned, a post goes back among the rest by its newest activity; a
    // deleted pinned post leaves the pinned part with the list.
    let (status, _) = call(
        &server,
        reqwest::Method::DELETE,
        &host.access_token,
        &format!("/messages/{}/pin", opened[2].id),
        None,
    )
    .await;
    assert!((200..300).contains(&status), "{status}");
    delete_message(&server, &host.access_token, opened[4].id).await;
    assert_eq!(
        titles(&posts(&server, &host.access_token, &board, "?limit=1").await),
        ["1"]
    );
    assert_eq!(
        titles(&posts(&server, &host.access_token, &board, "").await),
        ["1", "4", "3", "2"]
    );
}

/// A post is read through its own messages (#987): paged back a few at a
/// time, and in a window around one of them, it is its opening and its
/// replies, a deleted reply as a tombstone, and nothing from another post
/// written between them.
#[tokio::test]
async fn a_post_pages_through_its_own_messages_only() {
    let (server, host, _room) = common::server_with_room("garage").await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;
    let board = make_board(&server, &host.access_token, "guides").await;
    let post = start(&server, &host.access_token, &board, "Raids", "nights").await;
    let other = start(&server, &sam.access_token, &board, "Other", "o").await;
    let mut mine = vec![post.id];
    for i in 0..4 {
        let who = if i % 2 == 0 { &sam } else { &host };
        mine.push(
            reply(
                &server,
                &who.access_token,
                &board,
                post.id,
                &format!("r{i}"),
            )
            .await
            .id,
        );
        reply(
            &server,
            &sam.access_token,
            &board,
            other.id,
            &format!("o{i}"),
        )
        .await;
    }
    delete_message(&server, &host.access_token, mine[2]).await;
    let newest_first: Vec<MessageId> = mine.iter().rev().copied().collect();

    let ids = |body: Value| -> Vec<MessageId> {
        let messages: Vec<Message> = serde_json::from_value(body).unwrap();
        messages.iter().map(|m| m.id).collect()
    };
    let mut seen = Vec::new();
    let mut query = format!("/rooms/{}/messages?post={}&limit=2", board.id, post.id);
    loop {
        let (status, body) = get(&server, &sam.access_token, &query).await;
        assert_eq!(status, 200, "{body}");
        let page = ids(body);
        let Some(last) = page.last() else { break };
        query = format!(
            "/rooms/{}/messages?post={}&limit=2&before={last}",
            board.id, post.id
        );
        seen.extend(page);
    }
    assert_eq!(
        seen, newest_first,
        "the post, newest first, a page at a time"
    );

    let (status, body) = get(
        &server,
        &sam.access_token,
        &format!(
            "/rooms/{}/messages?post={}&around={}&limit=3",
            board.id, post.id, mine[2]
        ),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(ids(body), [mine[3], mine[2], mine[1]]);
}

/// An edit read just before a delete commits writes nothing into the
/// tombstone (#987): run in that order here, the edit's statement finds the
/// message deleted and changes nothing, so a deleted post keeps its empty
/// title and a deleted message its empty body. Over HTTP the edit can't be
/// held between its read and its write, so the statement is driven itself.
#[tokio::test]
async fn an_edit_that_lands_after_a_delete_writes_nothing() {
    let (server, host, room) = common::server_with_room("garage").await;
    let board = make_board(&server, &host.access_token, "guides").await;
    let post = start(&server, &host.access_token, &board, "Raids", "nights").await;
    let said = say(&server, &host.access_token, &room, "words").await;
    delete_message(&server, &host.access_token, post.id).await;
    delete_message(&server, &host.access_token, said.id).await;

    let db = &server.state.db.write;
    let late = |id, body, title| linger_server::repo::messages::edit(db, id, body, title, 1);
    assert!(!late(post.id, Some("back"), Some("Back again"))
        .await
        .unwrap());
    assert!(!late(said.id, Some("back"), None).await.unwrap());

    for (id, title) in [(post.id, Some("")), (said.id, None)] {
        let (status, read) = get(
            &server,
            &host.access_token,
            &format!("/messages/{id}?boards=true"),
        )
        .await;
        assert_eq!(status, 200, "{read}");
        assert_eq!(read["body"], "", "{read}");
        assert_eq!(read["title"].as_str(), title, "{read}");
        assert!(read["edited_at"].is_null(), "{read}");
    }
}

/// A pin, or a second delete, that lands after a delete writes nothing
/// either (#987). A late pin would put a deleted post on top of its board,
/// and a second delete would stamp the row again and fire its triggers
/// twice. Run at the statements, for the same reason as the edit above.
#[tokio::test]
async fn a_pin_or_a_delete_that_lands_after_a_delete_writes_nothing() {
    let (server, host, _room) = common::server_with_room("garage").await;
    let board = make_board(&server, &host.access_token, "guides").await;
    let raids = start(&server, &host.access_token, &board, "Raids", "nights").await;
    // A reply keeps the post listed once its opening is deleted.
    reply(&server, &host.access_token, &board, raids.id, "Fridays").await;
    start(&server, &host.access_token, &board, "Gear", "kit").await;
    delete_message(&server, &host.access_token, raids.id).await;
    let read_back = || async {
        let (status, read) = get(
            &server,
            &host.access_token,
            &format!("/messages/{}?boards=true", raids.id),
        )
        .await;
        assert_eq!(status, 200, "{read}");
        read
    };
    let deleted_at = read_back().await["deleted_at"].as_i64().unwrap();

    let db = &server.state.db.write;
    use linger_server::repo::messages::{set_pinned, tombstone};
    assert!(
        !set_pinned(db, raids.id, Some(1)).await.unwrap(),
        "a late pin"
    );
    assert!(
        !set_pinned(db, raids.id, None).await.unwrap(),
        "a late unpin"
    );
    assert!(
        !tombstone(&mut db.acquire().await.unwrap(), raids.id, 1)
            .await
            .unwrap(),
        "a second delete"
    );

    let read = read_back().await;
    assert!(read["pinned_at"].is_null(), "{read}");
    assert_eq!(read["deleted_at"].as_i64(), Some(deleted_at), "{read}");
    let listed = posts(&server, &host.access_token, &board, "").await;
    assert_eq!(
        titles(&listed),
        ["Gear", ""],
        "the deleted post stays below"
    );
    assert!(listed.iter().all(|post| post.pinned_at.is_none()));
}

/// A title is one line (PROTOCOL §4): a line break in one is refused when a
/// post starts and when its title is edited, so no title can put a row of
/// its own into the board's list or a line of its own into the export's
/// markdown, where a title is a heading and a list item.
#[tokio::test]
async fn a_title_is_one_line() {
    let (server, host, _room) = common::server_with_room("garage").await;
    let board = make_board(&server, &host.access_token, "guides").await;
    let post = start(&server, &host.access_token, &board, "Raids", "nights").await;
    for broken in [
        "Raids\n# Not a title",
        "Raids\r\n- [a link](https://example.com)",
        "Raids\u{2028}nights",
    ] {
        refused(
            &post_json(
                &server,
                &host.access_token,
                &format!("/rooms/{}/messages", board.id),
                json!({ "title": broken, "body": "b" }),
            )
            .await,
            422,
            "VALIDATION_FAILED",
            Some("A post's title is one line."),
        );
        refused(
            &call(
                &server,
                reqwest::Method::PATCH,
                &host.access_token,
                &format!("/messages/{}", post.id),
                Some(json!({ "title": broken })),
            )
            .await,
            422,
            "VALIDATION_FAILED",
            Some("A post's title is one line."),
        );
    }
    assert_eq!(
        titles(&posts(&server, &host.access_token, &board, "").await),
        ["Raids"]
    );
}

#[tokio::test]
async fn the_list_is_newest_activity_first_with_pinned_posts_on_top() {
    let (server, host, _room) = common::server_with_room("garage").await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;
    let jo = common::join_member(&server, &host.access_token, "jo").await;
    let board = make_board(&server, &host.access_token, "guides").await;

    let a = start(&server, &sam.access_token, &board, "A", "a").await;
    let b = start(&server, &jo.access_token, &board, "B", "b").await;
    let c = start(&server, &host.access_token, &board, "C", "c").await;
    assert_eq!(
        titles(&posts(&server, &sam.access_token, &board, "").await),
        ["C", "B", "A"]
    );

    // A reply moves its post to the top; an edit or a reaction doesn't.
    let to_a = reply(&server, &jo.access_token, &board, a.id, "on a").await;
    let listed = posts(&server, &sam.access_token, &board, "").await;
    assert_eq!(titles(&listed), ["A", "C", "B"]);
    assert_eq!(listed[0].newest_id, to_a.id);
    assert_eq!(listed[0].newest_author_id, jo.user.id);
    assert_eq!(listed[0].author_id, sam.user.id);
    call(
        &server,
        reqwest::Method::PATCH,
        &jo.access_token,
        &format!("/messages/{}", b.id),
        Some(json!({ "body": "b, edited" })),
    )
    .await;
    assert_eq!(
        titles(&posts(&server, &sam.access_token, &board, "").await),
        ["A", "C", "B"]
    );

    // A pinned post sits above the rest.
    assert_eq!(pin(&server, &sam.access_token, b.id).await.0, 200);
    assert_eq!(
        titles(&posts(&server, &sam.access_token, &board, "").await),
        ["B", "A", "C"]
    );

    // Deleting the newest reply puts its post back where the one before put it.
    delete_message(&server, &jo.access_token, to_a.id).await;
    assert_eq!(
        titles(&posts(&server, &sam.access_token, &board, "").await),
        ["B", "C", "A"]
    );

    // Paging: `limit` posts a page, pinned or not, in the one order.
    let first = posts(&server, &sam.access_token, &board, "?limit=1").await;
    assert_eq!(titles(&first), ["B"]);
    let after = format!("?limit=1&before={}", first[0].cursor);
    let second = posts(&server, &sam.access_token, &board, &after).await;
    assert_eq!(titles(&second), ["C"]);
    let after = format!("?limit=1&before={}", second[0].cursor);
    let third = posts(&server, &sam.access_token, &board, &after).await;
    assert_eq!(titles(&third), ["A"]);
    let after = format!("?limit=1&before={}", third[0].cursor);
    assert!(posts(&server, &sam.access_token, &board, &after)
        .await
        .is_empty());
    // A page after a pinned post's cursor goes on into the rest.
    let after = format!("?limit=5&before={}", first[0].cursor);
    assert_eq!(
        titles(&posts(&server, &sam.access_token, &board, &after).await),
        ["C", "A"]
    );
    refused(
        &get(
            &server,
            &sam.access_token,
            &format!("/rooms/{}/posts?before=nonsense", board.id),
        )
        .await,
        422,
        "VALIDATION_FAILED",
        None,
    );

    // A post whose opening is deleted with no reply left is in no list.
    delete_message(&server, &host.access_token, c.id).await;
    assert_eq!(
        titles(&posts(&server, &sam.access_token, &board, "").await),
        ["B", "A"]
    );
    refused(
        &get(
            &server,
            &sam.access_token,
            &format!("/rooms/{}/posts/{}", board.id, c.id),
        )
        .await,
        404,
        "NOT_FOUND",
        None,
    );

    // A room has no posts, and a DM answers as anything else on a DM.
    let (_, rooms) = get(&server, &sam.access_token, "/rooms").await;
    let room_id = rooms[0]["id"].as_str().unwrap().to_string();
    refused(
        &get(
            &server,
            &sam.access_token,
            &format!("/rooms/{room_id}/posts"),
        )
        .await,
        422,
        "VALIDATION_FAILED",
        Some("Only a board has posts."),
    );
    let (status, dm) = post_json(
        &server,
        &sam.access_token,
        "/dms",
        json!({ "user_ids": [jo.user.id] }),
    )
    .await;
    assert_eq!(status, 200);
    refused(
        &get(
            &server,
            &host.access_token,
            &format!("/rooms/{}/posts", dm["id"].as_str().unwrap()),
        )
        .await,
        404,
        "NOT_FOUND",
        None,
    );

    // No count anywhere in a post.
    let raw = get(
        &server,
        &sam.access_token,
        &format!("/rooms/{}/posts", board.id),
    )
    .await
    .1;
    for post in raw.as_array().unwrap() {
        for key in post.as_object().unwrap().keys() {
            assert!(
                !key.contains("count"),
                "a post never counts anything: {key}"
            );
        }
    }
}

#[tokio::test]
async fn a_post_is_read_a_post_at_a_time_and_its_links_open_only_for_an_app_that_knows_boards() {
    let (server, host, room) = common::server_with_room("garage").await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;
    let board = make_board(&server, &host.access_token, "guides").await;

    let a = start(&server, &sam.access_token, &board, "A", "a").await;
    let b = start(&server, &host.access_token, &board, "B", "b").await;
    let on_a = reply(&server, &host.access_token, &board, a.id, "on a").await;
    let on_b = reply(&server, &sam.access_token, &board, b.id, "on b").await;

    let ids = |body: Value| -> Vec<MessageId> {
        let messages: Vec<Message> = serde_json::from_value(body).unwrap();
        messages.iter().map(|m| m.id).collect()
    };
    let (status, body) = get(
        &server,
        &sam.access_token,
        &format!("/rooms/{}/messages?post={}", board.id, a.id),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    let mut got = ids(body);
    got.sort();
    assert_eq!(
        got,
        [a.id, on_a.id],
        "its opening and its replies, nothing else"
    );

    refused(
        &get(
            &server,
            &sam.access_token,
            &format!("/rooms/{}/messages", board.id),
        )
        .await,
        422,
        "VALIDATION_FAILED",
        Some("Name a post."),
    );
    refused(
        &get(
            &server,
            &sam.access_token,
            &format!("/rooms/{}/messages?post={}", room.id, a.id),
        )
        .await,
        422,
        "VALIDATION_FAILED",
        None,
    );
    // A `post` that opens no post on this board: an id that names nothing,
    // and a reply, which is in a post but opens none.
    for nothing in [MessageId::new(), on_a.id] {
        refused(
            &get(
                &server,
                &sam.access_token,
                &format!("/rooms/{}/messages?post={}", board.id, nothing),
            )
            .await,
            404,
            "NOT_FOUND",
            Some("No such post on this board."),
        );
    }
    // `around` finds the message's own post, which is how a link opens.
    let (status, body) = get(
        &server,
        &sam.access_token,
        &format!("/rooms/{}/messages?around={}", board.id, on_b.id),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    let mut got = ids(body);
    got.sort();
    assert_eq!(got, [b.id, on_b.id]);
    refused(
        &get(
            &server,
            &sam.access_token,
            &format!(
                "/rooms/{}/messages?around={}&post={}",
                board.id, on_b.id, a.id
            ),
        )
        .await,
        404,
        "NOT_FOUND",
        None,
    );

    // A link to a reply: the message, for an app that says it knows boards,
    // and "no such message" for one that doesn't (#993).
    let (status, linked) = get(
        &server,
        &sam.access_token,
        &format!("/messages/{}?boards=true", on_a.id),
    )
    .await;
    assert_eq!(status, 200, "{linked}");
    assert_eq!(linked["post_id"], a.id.to_string());
    let (_, unknown) = get(
        &server,
        &sam.access_token,
        &format!("/messages/{}", MessageId::new()),
    )
    .await;
    let older = get(
        &server,
        &sam.access_token,
        &format!("/messages/{}", on_a.id),
    )
    .await;
    refused(&older, 404, "NOT_FOUND", None);
    assert_eq!(
        older.1, unknown,
        "a message on a board answers an older app exactly as no message at all"
    );
    let in_room = say(&server, &sam.access_token, &room, "a room's message").await;
    assert_eq!(
        get(
            &server,
            &sam.access_token,
            &format!("/messages/{}", in_room.id)
        )
        .await
        .0,
        200
    );
}

#[tokio::test]
async fn a_whole_post_goes_at_once_and_only_by_a_host() {
    let (server, host, _room) = common::server_with_room("garage").await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;
    let eli = common::join_member(&server, &host.access_token, "eli").await;
    let resp = http()
        .put(server.url(&format!("/users/{}/cohost", eli.user.id)))
        .bearer_auth(&host.access_token)
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    let board = make_board(&server, &host.access_token, "guides").await;

    let spam = start(&server, &sam.access_token, &board, "Spam", "buy now").await;
    let file = upload(&server, &sam.access_token, "spam.txt").await;
    let (status, with_file) = post_json(
        &server,
        &sam.access_token,
        &format!("/rooms/{}/messages", board.id),
        json!({ "post_id": spam.id, "body": "and more", "attachment_ids": [file.id] }),
    )
    .await;
    assert_eq!(status, 200, "{with_file}");
    let hosts_reply = reply(&server, &host.access_token, &board, spam.id, "no thanks").await;
    assert_eq!(
        read_place(&server, &host.access_token, &board, spam.id, hosts_reply.id)
            .await
            .0,
        204
    );
    assert_eq!(status_of(&server, &file.url).await, 200);

    // The person who started it deletes their opening, not the post.
    refused(
        &delete_post(&server, &sam.access_token, &board, spam.id).await,
        403,
        "FORBIDDEN",
        None,
    );
    // A co-host can't while the host's words are in it.
    refused(
        &delete_post(&server, &eli.access_token, &board, spam.id).await,
        403,
        "FORBIDDEN",
        Some("Only the host can delete a post with the host's messages in it."),
    );
    delete_message(&server, &host.access_token, hosts_reply.id).await;
    assert_eq!(
        delete_post(&server, &eli.access_token, &board, spam.id)
            .await
            .0,
        204
    );

    // Gone from the list, every message a tombstone, the files and the
    // places with them.
    assert!(posts(&server, &sam.access_token, &board, "")
        .await
        .is_empty());
    refused(
        &get(
            &server,
            &sam.access_token,
            &format!("/rooms/{}/posts/{}", board.id, spam.id),
        )
        .await,
        404,
        "NOT_FOUND",
        None,
    );
    refused(
        &delete_post(&server, &host.access_token, &board, spam.id).await,
        404,
        "NOT_FOUND",
        None,
    );
    for id in [spam.id, with_file["id"].as_str().unwrap().parse().unwrap()] {
        let (status, linked) = get(
            &server,
            &sam.access_token,
            &format!("/messages/{id}?boards=true"),
        )
        .await;
        assert_eq!(status, 200, "a link to it still says it was deleted");
        assert!(linked["deleted_at"].is_number());
        assert_eq!(linked["body"], "");
    }
    let (_, opening) = get(
        &server,
        &sam.access_token,
        &format!("/messages/{}?boards=true", spam.id),
    )
    .await;
    assert_eq!(opening["title"], "");
    assert_eq!(
        status_of(&server, &file.url).await,
        404,
        "its files went at once"
    );
    let places: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM post_reads WHERE post_id = ?")
        .bind(spam.id.to_vec())
        .fetch_one(&server.state.db.read)
        .await
        .unwrap();
    assert_eq!(places, 0, "everybody's place in it goes too");
    refused(
        &read_place(&server, &host.access_token, &board, spam.id, spam.id).await,
        404,
        "NOT_FOUND",
        None,
    );
}

#[tokio::test]
async fn a_place_in_a_post_is_a_message_and_only_moves_forward() {
    let (server, host, _room) = common::server_with_room("garage").await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;
    let board = make_board(&server, &host.access_token, "guides").await;

    let a = start(&server, &host.access_token, &board, "A", "a").await;
    let one = reply(&server, &host.access_token, &board, a.id, "one").await;
    let other = start(&server, &host.access_token, &board, "B", "b").await;

    // Sam joined before either: nothing read in them yet.
    let place_of = |listed: &[Post], id: MessageId| -> Option<MessageId> {
        listed
            .iter()
            .find(|post| post.id == id)
            .and_then(|post| post.read_id.flatten())
    };
    let listed = posts(&server, &sam.access_token, &board, "").await;
    assert_eq!(place_of(&listed, a.id), None);
    assert!(
        listed.iter().all(|post| post.read_id.is_some()),
        "every answer carries the place"
    );
    // Whoever writes has read what they wrote.
    assert_eq!(
        place_of(&posts(&server, &host.access_token, &board, "").await, a.id),
        Some(one.id)
    );

    // Somebody new starts from where each post stood when they joined.
    let jo = common::join_member(&server, &host.access_token, "jo").await;
    let two = reply(&server, &sam.access_token, &board, a.id, "two").await;
    let (_, as_jo) = get(
        &server,
        &jo.access_token,
        &format!("/rooms/{}/posts/{}", board.id, a.id),
    )
    .await;
    assert_eq!(as_jo["read_id"], one.id.to_string());
    assert_eq!(
        place_of(&posts(&server, &sam.access_token, &board, "").await, a.id),
        Some(two.id)
    );

    // Forward only, and only to a message in that post.
    assert_eq!(
        read_place(&server, &jo.access_token, &board, a.id, two.id)
            .await
            .0,
        204
    );
    assert_eq!(
        read_place(&server, &jo.access_token, &board, a.id, a.id)
            .await
            .0,
        204
    );
    let (_, as_jo) = get(
        &server,
        &jo.access_token,
        &format!("/rooms/{}/posts/{}", board.id, a.id),
    )
    .await;
    assert_eq!(
        as_jo["read_id"],
        two.id.to_string(),
        "an older message changes nothing"
    );
    refused(
        &read_place(&server, &jo.access_token, &board, a.id, other.id).await,
        422,
        "VALIDATION_FAILED",
        None,
    );
    refused(
        &read_place(&server, &jo.access_token, &board, MessageId::new(), two.id).await,
        404,
        "NOT_FOUND",
        None,
    );
    // Theirs alone: Sam's place hasn't moved for Jo's reading.
    assert_eq!(
        place_of(
            &posts(&server, &sam.access_token, &board, "").await,
            other.id
        ),
        None
    );
}

#[tokio::test]
async fn search_and_media_take_a_board_in_only_when_the_app_asks() {
    let (server, host, _room) = common::server_with_room("garage").await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;
    let board = make_board(&server, &host.access_token, "guides").await;

    let post = start(
        &server,
        &sam.access_token,
        &board,
        "Mythic dungeons",
        "routes inside",
    )
    .await;
    let linked = reply(
        &server,
        &host.access_token,
        &board,
        post.id,
        "see https://example.com/route for the zephyr skip",
    )
    .await;
    assert_eq!(pin(&server, &sam.access_token, post.id).await.0, 200);

    let hits = |body: Value| -> Vec<SearchHit> { serde_json::from_value(body).unwrap() };
    // The title is searched with the opening's words.
    let (status, found) = get(&server, &sam.access_token, "/search?q=mythic&boards=true").await;
    assert_eq!(status, 200, "{found}");
    let found = hits(found);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].message_id, post.id);
    assert_eq!(found[0].post_id, Some(post.id));
    assert_eq!(found[0].post_title.as_deref(), Some("Mythic dungeons"));
    assert_eq!(found[0].post_author_id, Some(sam.user.id));
    let (_, found) = get(&server, &sam.access_token, "/search?q=zephyr&boards=true").await;
    let found = hits(found);
    assert_eq!(found[0].message_id, linked.id);
    assert_eq!(found[0].post_id, Some(post.id));
    assert_eq!(found[0].post_title.as_deref(), Some("Mythic dungeons"));
    // A reply's hit says who started its post, not who replied (#1002):
    // the app names the board for a post somebody you blocked started.
    assert_eq!(found[0].author_id, host.user.id);
    assert_eq!(found[0].post_author_id, Some(sam.user.id));
    let (_, found) = get(
        &server,
        &sam.access_token,
        &format!("/search?q=zephyr&boards=true&room_id={}", board.id),
    )
    .await;
    assert_eq!(hits(found).len(), 1);
    // An app from before boards finds nothing there, and no such room.
    for query in ["mythic", "zephyr"] {
        let (status, found) = get(&server, &sam.access_token, &format!("/search?q={query}")).await;
        assert_eq!(status, 200);
        assert!(
            hits(found).is_empty(),
            "{query}: nothing on a board is a hit"
        );
    }
    refused(
        &get(
            &server,
            &sam.access_token,
            &format!("/search?q=zephyr&room_id={}", board.id),
        )
        .await,
        404,
        "NOT_FOUND",
        None,
    );
    // An edited title is found by its new words and not its old ones.
    call(
        &server,
        reqwest::Method::PATCH,
        &sam.access_token,
        &format!("/messages/{}", post.id),
        Some(json!({ "title": "Raid nights" })),
    )
    .await;
    assert!(hits(
        get(&server, &sam.access_token, "/search?q=mythic&boards=true")
            .await
            .1
    )
    .is_empty());
    assert_eq!(
        hits(
            get(&server, &sam.access_token, "/search?q=raid&boards=true")
                .await
                .1
        )
        .len(),
        1
    );

    let items = |body: Value| -> Vec<MediaItem> { serde_json::from_value(body).unwrap() };
    let (status, all) = get(&server, &sam.access_token, "/media?boards=true").await;
    assert_eq!(status, 200, "{all}");
    let all = items(all);
    assert!(
        all.iter()
            .any(|item| item.link.is_some() && item.post_id == Some(post.id)),
        "a link in a reply, leading back to its post: {all:?}"
    );
    assert!(
        all.iter()
            .any(|item| item.message_id == Some(post.id) && item.post_id == Some(post.id)),
        "a pinned post is in the pins"
    );
    let (_, older) = get(&server, &sam.access_token, "/media").await;
    assert!(
        items(older).is_empty(),
        "an app from before boards is shown none of it"
    );
}

/// A report about a message on a board reaches the host on an app that knows
/// boards, and is left out for one from before them, which would name the
/// board as a place it doesn't have (PROTOCOL §5).
#[tokio::test]
async fn a_report_about_a_board_is_only_for_an_app_that_knows_boards() {
    let (server, host, room) = common::server_with_room("garage").await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;
    let jo = common::join_member(&server, &host.access_token, "jo").await;
    let board = make_board(&server, &host.access_token, "guides").await;
    let post = start(&server, &sam.access_token, &board, "A", "rude words").await;
    let said = say(&server, &sam.access_token, &room, "more rude words").await;
    for message in [post.id, said.id] {
        let (status, body) = post_json(
            &server,
            &jo.access_token,
            "/reports",
            json!({ "message_id": message }),
        )
        .await;
        assert_eq!(status, 201, "{body}");
    }

    let reported = |body: Value| -> Vec<MessageId> {
        let reports: Vec<Report> = serde_json::from_value(body).unwrap();
        reports
            .iter()
            .filter_map(|report| report.message.as_ref().map(|message| message.id))
            .collect()
    };
    let (status, knows) = get(&server, &host.access_token, "/reports?boards=true").await;
    assert_eq!(status, 200, "{knows}");
    assert_eq!(reported(knows), [said.id, post.id]);
    let (status, older) = get(&server, &host.access_token, "/reports").await;
    assert_eq!(status, 200, "{older}");
    assert_eq!(
        reported(older),
        [said.id],
        "an app from before boards is shown the room's report and not the board's"
    );
}

// ---------------------------------------------------------------------------
// The gateway
// ---------------------------------------------------------------------------

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

async fn recv_json(ws: &mut Ws) -> Value {
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(5), ws.next())
            .await
            .expect("gateway frame within 5s")
            .expect("socket still open")
            .expect("clean frame");
        if let WsMessage::Text(text) = msg {
            return serde_json::from_str(text.as_str()).expect("valid frame json");
        }
    }
}

async fn send_json(ws: &mut Ws, value: Value) {
    ws.send(WsMessage::Text(value.to_string().into()))
        .await
        .expect("ws send");
}

/// Read frames until one matches `stop`; everything up to and including it.
async fn until(ws: &mut Ws, stop: impl Fn(&Value) -> bool) -> Vec<Value> {
    let mut frames = Vec::new();
    loop {
        let frame = recv_json(ws).await;
        let done = stop(&frame);
        frames.push(frame);
        if done {
            return frames;
        }
    }
}

/// Hello, then `identify`, saying it knows boards or saying nothing as an
/// app from before them does. The socket and its `ready`.
async fn connect(server: &common::TestServer, token: &str, boards: bool) -> (Ws, Value) {
    let (mut ws, _) = connect_async(server.gateway_url())
        .await
        .expect("ws connect");
    assert_eq!(recv_json(&mut ws).await["op"], "hello");
    let identify = if boards {
        json!({ "op": "identify", "d": { "token": token, "client": "test/0", "boards": true } })
    } else {
        json!({ "op": "identify", "d": { "token": token, "client": "test/0" } })
    };
    send_json(&mut ws, identify).await;
    let ready = until(&mut ws, |frame| frame["op"] == "ready").await;
    (ws, ready.last().cloned().unwrap_or_default())
}

async fn resume(server: &common::TestServer, token: &str, session_id: &str, s: u64) -> Ws {
    let (mut ws, _) = connect_async(server.gateway_url())
        .await
        .expect("reconnect");
    assert_eq!(recv_json(&mut ws).await["op"], "hello");
    send_json(
        &mut ws,
        json!({ "op": "resume", "d": { "session_id": session_id, "token": token, "s": s } }),
    )
    .await;
    ws
}

/// Whether a frame says anything about this board, anywhere in it.
fn names(frame: &Value, board: &Room) -> bool {
    frame.to_string().contains(&board.id.to_string())
}

/// Whether a frame names any of these ids: a board and every message on it.
/// A `reaction.update` names only its message, so the board's id alone
/// would miss one.
fn names_any(frame: &Value, ids: &[String]) -> bool {
    let text = frame.to_string();
    ids.iter().any(|id| text.contains(id.as_str()))
}

/// That the `s` of every sequenced frame follows the one before, from
/// `after`: no gap and nothing twice.
fn contiguous(frames: &[Value], after: u64) {
    let numbers: Vec<u64> = frames
        .iter()
        .filter_map(|frame| frame["s"].as_u64())
        .collect();
    let expected: Vec<u64> = (after + 1..=after + numbers.len() as u64).collect();
    assert_eq!(numbers, expected, "a gap or a frame twice");
}

/// Everything on a board, done by others while Sam watches: a board made, a
/// post, a reply, a reaction, a title edited, a pin, typing and being in the
/// board, a reply deleted, an opening deleted, a whole post deleted, and
/// Sam's own places moved, in a post and on the board.
async fn everything_on_a_board(
    server: &common::TestServer,
    host: &AuthResponse,
    jo: &AuthResponse,
    sam: &AuthResponse,
) -> (Room, Vec<String>) {
    let board = make_board(server, &host.access_token, "guides").await;
    let post = start(server, &jo.access_token, &board, "Dungeons", "start here").await;
    let first = reply(server, &host.access_token, &board, post.id, "one").await;
    let second = reply(server, &jo.access_token, &board, post.id, "two").await;
    let (status, _) = call(
        server,
        reqwest::Method::PUT,
        &host.access_token,
        &format!("/messages/{}/reactions/%F0%9F%91%8D", first.id),
        None,
    )
    .await;
    assert!((200..300).contains(&status), "{status}");
    call(
        server,
        reqwest::Method::PATCH,
        &jo.access_token,
        &format!("/messages/{}", post.id),
        Some(json!({ "title": "Dungeon guides" })),
    )
    .await;
    assert_eq!(pin(server, &host.access_token, post.id).await.0, 200);

    // Jo, on an app that knows boards, opens the board and types in the post.
    let (mut jo_ws, _) = connect(server, &jo.access_token, true).await;
    send_json(
        &mut jo_ws,
        json!({ "op": "room.focus", "d": { "room_id": board.id } }),
    )
    .await;
    send_json(
        &mut jo_ws,
        json!({ "op": "typing.start", "d": { "room_id": board.id, "post_id": post.id } }),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    drop(jo_ws);

    delete_message(server, &jo.access_token, second.id).await;
    assert_eq!(
        read_place(server, &sam.access_token, &board, post.id, first.id)
            .await
            .0,
        204
    );
    let (status, _) = call(
        server,
        reqwest::Method::PUT,
        &sam.access_token,
        &format!("/rooms/{}/read", board.id),
        Some(json!({ "last_read_id": first.id })),
    )
    .await;
    assert_eq!(status, 204);
    let gone = start(server, &host.access_token, &board, "Spam", "buy now").await;
    assert_eq!(
        delete_post(server, &host.access_token, &board, gone.id)
            .await
            .0,
        204
    );
    delete_message(server, &jo.access_token, post.id).await;
    let ids = [board.id.to_string()]
        .into_iter()
        .chain([post.id, first.id, second.id, gone.id].map(|id| id.to_string()))
        .collect();
    (board, ids)
}

/// An app from before boards hears nothing about one (PROTOCOL §8, §9): not
/// in `ready`, not live, not on a resume, not even the places its own person
/// moves. The same person's newer app hears all of it, and the older app
/// still hears everything else.
#[tokio::test]
async fn an_app_from_before_boards_hears_nothing_about_them() {
    let (server, host, room) = common::server_with_room("garage").await;
    let jo = common::join_member(&server, &host.access_token, "jo").await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;

    let (mut old, old_ready) = connect(&server, &sam.access_token, false).await;
    let (mut new, new_ready) = connect(&server, &sam.access_token, true).await;
    assert!(
        old_ready["d"].get("boards").is_none(),
        "no boards in an older app's ready"
    );
    assert_eq!(
        new_ready["d"]["boards"],
        json!([]),
        "none yet, said as none"
    );

    let (board, ids) = everything_on_a_board(&server, &host, &jo, &sam).await;
    // Then a room's message, which both hear: the older app is still told
    // everything that isn't a board.
    let sentinel = say(&server, &host.access_token, &room, "after all that").await;
    let is_sentinel = |frame: &Value| {
        frame["op"] == "message.create" && frame["d"]["id"] == sentinel.id.to_string()
    };

    let heard = until(&mut new, is_sentinel).await;
    let ops: Vec<&str> = heard
        .iter()
        .filter(|frame| names_any(frame, &ids))
        .filter_map(|frame| frame["op"].as_str())
        .collect();
    for op in [
        "room.create",
        "message.create",
        "post.update",
        "reaction.update",
        "message.update",
        "room.occupancy",
        "typing",
        "message.delete",
        "read.update",
        "post.delete",
    ] {
        assert!(ops.contains(&op), "the newer app hears {op}: {ops:?}");
    }
    let typing = heard.iter().find(|frame| frame["op"] == "typing").unwrap();
    assert!(
        typing["d"]["post_id"].is_string(),
        "typing on a board names the post"
    );
    assert!(
        heard
            .iter()
            .any(|frame| frame["op"] == "read.update" && frame["d"]["post_id"].is_string()),
        "a place in a post moved"
    );

    let heard = until(&mut old, is_sentinel).await;
    let leaked: Vec<&Value> = heard
        .iter()
        .filter(|frame| frame["op"] != "presence.update" && names_any(frame, &ids))
        .collect();
    assert!(
        leaked.is_empty(),
        "an older app was told about a board: {leaked:?}"
    );
    assert!(heard
        .iter()
        .all(|frame| frame["op"] != "post.update" && frame["op"] != "post.delete"));
    let numbered: Vec<u64> = heard
        .iter()
        .filter_map(|frame| frame["s"].as_u64())
        .collect();
    contiguous(&heard, numbered.first().map_or(0, |s| s - 1));

    // A fresh `ready` for an older app: no board among the rooms.
    let (_, again) = connect(&server, &sam.access_token, false).await;
    assert!(!names(&again["d"]["rooms"], &board));
    assert!(again["d"].get("boards").is_none());
    let (_, fresh) = connect(&server, &sam.access_token, true).await;
    assert_eq!(fresh["d"]["boards"][0]["id"], board.id.to_string());
    assert_eq!(fresh["d"]["boards"][0]["kind"], "board");
    assert!(
        !names(&fresh["d"]["rooms"], &board),
        "a board is never in the rooms"
    );
    // The board's own place is kept in `GET /read`, as PROTOCOL §9 says an
    // older app never looks it up.
    let (_, read) = get(&server, &sam.access_token, "/read").await;
    assert!(read.get(board.id.to_string()).is_some());
}

/// The same, across a dropped connection: an older app that resumes is
/// replayed what it missed, with no gap in its numbers, and nothing about a
/// board among it.
#[tokio::test]
async fn an_older_app_that_resumes_is_replayed_nothing_about_a_board() {
    let (server, host, room) = common::server_with_room("garage").await;
    let jo = common::join_member(&server, &host.access_token, "jo").await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;

    let (mut old, ready) = connect(&server, &sam.access_token, false).await;
    let session_id = ready["d"]["session_id"].as_str().unwrap().to_string();
    let before = say(&server, &host.access_token, &room, "before").await;
    let seen = until(&mut old, |frame| {
        frame["op"] == "message.create" && frame["d"]["id"] == before.id.to_string()
    })
    .await;
    let last = seen
        .iter()
        .filter_map(|frame| frame["s"].as_u64())
        .max()
        .unwrap();
    drop(old);

    let (_, ids) = everything_on_a_board(&server, &host, &jo, &sam).await;
    let after = say(&server, &host.access_token, &room, "after").await;
    tokio::time::sleep(Duration::from_millis(200)).await;

    let mut old = resume(&server, &sam.access_token, &session_id, last).await;
    let heard = until(&mut old, |frame| {
        frame["op"] == "message.create" && frame["d"]["id"] == after.id.to_string()
    })
    .await;
    assert!(heard.iter().any(|frame| frame["op"] == "resumed"));
    let leaked: Vec<&Value> = heard
        .iter()
        .filter(|frame| frame["op"] != "presence.update" && names_any(frame, &ids))
        .collect();
    assert!(leaked.is_empty(), "a resume replayed a board: {leaked:?}");
    contiguous(&heard, last);
}

/// A board's frames survive a dropped connection (PROTOCOL §8): an app that
/// knows boards and resumes is replayed every `post.update` and
/// `post.delete` it missed, in order, once each, with no gap in its numbers.
#[tokio::test]
async fn resume_replays_a_boards_frames_with_no_gaps_and_no_duplicates() {
    let (server, host, _room) = common::server_with_room("garage").await;
    let jo = common::join_member(&server, &host.access_token, "jo").await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;
    let board = make_board(&server, &host.access_token, "guides").await;
    let kept = start(&server, &jo.access_token, &board, "Kept", "kept").await;

    let (mut ws, ready) = connect(&server, &sam.access_token, true).await;
    let session_id = ready["d"]["session_id"].as_str().unwrap().to_string();
    let live = reply(&server, &host.access_token, &board, kept.id, "live").await;
    let seen = until(&mut ws, |frame| frame["op"] == "post.update").await;
    assert!(seen
        .iter()
        .any(|frame| frame["d"]["id"] == live.id.to_string()));
    let last = seen
        .iter()
        .filter_map(|frame| frame["s"].as_u64())
        .max()
        .unwrap();

    // The socket dies, no close frame, and the board goes on without it.
    drop(ws);
    let post = start(&server, &jo.access_token, &board, "Dungeons", "start").await;
    let answer = reply(&server, &host.access_token, &board, post.id, "an answer").await;
    call(
        &server,
        reqwest::Method::PATCH,
        &jo.access_token,
        &format!("/messages/{}", post.id),
        Some(json!({ "title": "Dungeon guides" })),
    )
    .await;
    assert_eq!(pin(&server, &host.access_token, post.id).await.0, 200);
    delete_message(&server, &host.access_token, answer.id).await;
    delete_message(&server, &jo.access_token, post.id).await;
    assert_eq!(
        delete_post(&server, &host.access_token, &board, kept.id)
            .await
            .0,
        204
    );
    tokio::time::sleep(Duration::from_millis(200)).await;

    let mut ws = resume(&server, &sam.access_token, &session_id, last).await;
    let heard = until(&mut ws, |frame| frame["op"] == "post.delete").await;
    let (resumed, replayed): (Vec<&Value>, Vec<&Value>) =
        heard.iter().partition(|frame| frame["op"] == "resumed");
    assert_eq!(resumed.len(), 1);
    let replayed: Vec<Value> = replayed.into_iter().cloned().collect();
    contiguous(&replayed, last);

    let board_frames: Vec<(String, String)> = replayed
        .iter()
        .filter(|frame| names(frame, &board))
        .map(|frame| {
            (
                frame["op"].as_str().unwrap().to_string(),
                frame["d"]["id"].as_str().unwrap_or_default().to_string(),
            )
        })
        .collect();
    let post_id = post.id.to_string();
    let expected: Vec<(String, String)> = [
        ("message.create", post_id.clone()),
        ("post.update", post_id.clone()),
        ("message.create", answer.id.to_string()),
        ("post.update", post_id.clone()),
        ("message.update", post_id.clone()),
        ("post.update", post_id.clone()),
        ("message.update", post_id.clone()),
        ("post.update", post_id.clone()),
        ("message.delete", answer.id.to_string()),
        ("post.update", post_id.clone()),
        ("message.delete", post_id.clone()),
        ("post.update", post_id),
        ("post.delete", kept.id.to_string()),
    ]
    .into_iter()
    .map(|(op, id)| (op.to_string(), id))
    .collect();
    assert_eq!(board_frames, expected, "missing, doubled or out of order");

    // What the frames say: the last `post.update` takes the post's row out,
    // and none carries anybody's place.
    let last_update = replayed
        .iter()
        .rev()
        .find(|frame| frame["op"] == "post.update")
        .unwrap();
    assert_eq!(last_update["d"]["newest_id"], post.id.to_string());
    assert!(last_update["d"]["deleted_at"].is_number());
    assert_eq!(last_update["d"]["title"], "");
    assert!(replayed
        .iter()
        .filter(|frame| frame["op"] == "post.update")
        .all(|frame| frame["d"].get("read_id").is_none()));
}

/// Typing on a board names the post being written in; without one, or from
/// an app that never said it knows boards, it's ignored whole.
#[tokio::test]
async fn typing_on_a_board_names_its_post() {
    let (server, host, room) = common::server_with_room("garage").await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;
    let board = make_board(&server, &host.access_token, "guides").await;
    let post = start(&server, &host.access_token, &board, "A", "a").await;
    let other = start(&server, &host.access_token, &board, "B", "b").await;

    let (mut watcher, _) = connect(&server, &host.access_token, true).await;
    let (mut old, _) = connect(&server, &sam.access_token, false).await;
    let (mut new, _) = connect(&server, &sam.access_token, true).await;
    send_json(
        &mut old,
        json!({ "op": "typing.start", "d": { "room_id": board.id, "post_id": post.id } }),
    )
    .await;
    send_json(
        &mut new,
        json!({ "op": "typing.start", "d": { "room_id": board.id } }),
    )
    .await;
    send_json(
        &mut new,
        json!({ "op": "typing.start", "d": { "room_id": room.id, "post_id": post.id } }),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    send_json(
        &mut new,
        json!({ "op": "typing.start", "d": { "room_id": board.id, "post_id": post.id } }),
    )
    .await;
    // Straight on to reply in another post: the limit is per post, so it's
    // told at once, not held back for the first post's few seconds.
    send_json(
        &mut new,
        json!({ "op": "typing.start", "d": { "room_id": board.id, "post_id": other.id } }),
    )
    .await;

    let heard = until(&mut watcher, |frame| {
        frame["op"] == "typing" && frame["d"]["post_id"] == other.id.to_string()
    })
    .await;
    let typing: Vec<&Value> = heard
        .iter()
        .filter(|frame| frame["op"] == "typing")
        .collect();
    assert_eq!(
        typing
            .iter()
            .map(|frame| frame["d"]["post_id"].clone())
            .collect::<Vec<_>>(),
        [json!(post.id.to_string()), json!(other.id.to_string())],
        "the ones that broke the rules were ignored, and each post was told"
    );
    assert!(typing
        .iter()
        .all(|frame| frame["d"]["room_id"] == board.id.to_string()));
}

/// Two things a board refuses quietly (PROTOCOL §3.2): an app from before
/// boards being in one, as one focusing a room it can't see is ignored, and
/// anybody joining voice there, since a board has none. Each is followed by
/// the same thing in a room, so the watcher knows it has heard all it will.
#[tokio::test]
async fn an_older_app_is_never_in_a_board_and_a_board_has_no_voice() {
    let (server, host, room) = common::voice_server_with_room("garage").await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;
    let board = make_board(&server, &host.access_token, "guides").await;
    let room_id = room.id.to_string();

    let (mut watcher, _) = connect(&server, &host.access_token, true).await;
    let (mut old, _) = connect(&server, &sam.access_token, false).await;
    let (mut new, _) = connect(&server, &sam.access_token, true).await;

    send_json(
        &mut old,
        json!({ "op": "room.focus", "d": { "room_id": board.id } }),
    )
    .await;
    send_json(
        &mut old,
        json!({ "op": "room.focus", "d": { "room_id": room.id } }),
    )
    .await;
    let heard = until(&mut watcher, |frame| {
        frame["op"] == "room.occupancy" && frame["d"]["room_id"] == room_id
    })
    .await;
    assert!(
        !heard.iter().any(|frame| names(frame, &board)),
        "an older app focusing a board is in nothing: {heard:?}"
    );

    send_json(
        &mut new,
        json!({ "op": "voice.join", "d": { "room_id": board.id, "forwarding": true } }),
    )
    .await;
    send_json(
        &mut new,
        json!({ "op": "voice.join", "d": { "room_id": room.id, "forwarding": true } }),
    )
    .await;
    let heard = until(&mut watcher, |frame| {
        frame["op"] == "voice.state" && frame["d"]["room_id"] == room_id
    })
    .await;
    assert!(
        !heard.iter().any(|frame| names(frame, &board)),
        "nobody joins voice on a board: {heard:?}"
    );
}

/// An account deleted with everything it wrote takes its posts' openings and
/// its replies, and each post moves as if they had been deleted one by one:
/// an app that knows boards hears where every post it touched now stands,
/// and a post left with nothing in it leaves the list.
#[tokio::test]
async fn a_deleted_account_takes_its_posts_and_replies_and_the_list_moves() {
    let (server, host, _room) = common::server_with_room("garage").await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;
    let board = make_board(&server, &host.access_token, "guides").await;
    let mine = start(&server, &host.access_token, &board, "Host's", "h").await;
    let theirs = start(&server, &sam.access_token, &board, "Sam's", "s").await;
    reply(&server, &sam.access_token, &board, mine.id, "on the host's").await;
    assert_eq!(
        titles(&posts(&server, &host.access_token, &board, "").await),
        ["Host's", "Sam's"],
        "Sam's reply put the host's post on top"
    );

    let (mut watcher, _) = connect(&server, &host.access_token, true).await;
    let (status, body) = post_json(
        &server,
        &sam.access_token,
        "/me/delete",
        json!({ "password": "a perfectly fine password", "everything": true }),
    )
    .await;
    assert!((200..300).contains(&status), "{status} {body}");

    let mut updates = std::collections::HashMap::new();
    while updates.len() < 2 {
        let frame = recv_json(&mut watcher).await;
        if frame["op"] == "post.update" {
            let post: Post = serde_json::from_value(frame["d"].clone()).unwrap();
            updates.insert(post.id, post);
        }
    }
    let back = &updates[&mine.id];
    assert_eq!(back.newest_id, mine.id, "back to its own opening");
    assert_eq!(back.deleted_at, None);
    let gone = &updates[&theirs.id];
    assert!(gone.deleted_at.is_some());
    assert_eq!(gone.title, "");

    let listed = posts(&server, &host.access_token, &board, "").await;
    assert_eq!(titles(&listed), ["Host's"]);
    assert_eq!(listed[0].newest_id, mine.id);
}

/// Typing on a board is limited per post and per board (PROTOCOL §8): a
/// quick switch to another post shows (`typing_on_a_board_names_its_post`),
/// and going through ten posts at once shows only the board's few, so one
/// person can't put a typing line on every post of a big board.
///
/// The board's three refill over an hour here rather than four seconds, so
/// the count can't depend on how fast the machine handles the ten.
#[tokio::test]
async fn typing_through_every_post_on_a_board_is_capped() {
    let (server, host, room) = common::server_with_room_tuned("garage", |config| {
        config.typing_per_board = (3, 3_600);
    })
    .await;
    let sam = common::join_member(&server, &host.access_token, "sam").await;
    let board = make_board(&server, &host.access_token, "guides").await;
    let mut opened = Vec::new();
    for i in 0..10 {
        let who = if i % 2 == 0 { &host } else { &sam };
        opened.push(
            start(
                &server,
                &who.access_token,
                &board,
                &format!("Post {i}"),
                "b",
            )
            .await,
        );
    }

    let (mut watcher, _) = connect(&server, &host.access_token, true).await;
    let (mut typist, _) = connect(&server, &sam.access_token, true).await;
    for post in &opened {
        send_json(
            &mut typist,
            json!({ "op": "typing.start", "d": { "room_id": board.id, "post_id": post.id } }),
        )
        .await;
    }
    // Then typing in a room, limited apart from the board, so the watcher
    // knows it has heard everything before it.
    send_json(
        &mut typist,
        json!({ "op": "typing.start", "d": { "room_id": room.id } }),
    )
    .await;
    let heard = until(&mut watcher, |frame| {
        frame["op"] == "typing" && frame["d"]["room_id"] == room.id.to_string()
    })
    .await;
    let on_board = heard
        .iter()
        .filter(|frame| frame["op"] == "typing" && frame["d"]["room_id"] == board.id.to_string())
        .count();
    assert_eq!(on_board, 3, "three posts' typing lines, not ten: {heard:?}");
}
