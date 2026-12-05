//! Deleting one message (PROTOCOL §4): what goes with it (#1004), and that
//! an edit, a pin or a reaction arriving just ahead of it or just behind it
//! can't bring any of it back or say anything about the message after it
//! (#1003).
//!
//! The races are made, not hoped for. The test holds the server's one
//! writer (`Db::write`, a single connection) while two requests do their
//! reads and queue for it in a known order, then lets go: they write one
//! after the other, as two requests a few milliseconds apart do. Every other
//! round it also holds every read connection until the delete is heard, so
//! anything sent before the delete was read through the writer its route
//! held, never through the read pool while every other write waited
//! (`race_a_delete`).

mod common;

use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use linger_core::wire::Message;
use linger_core::{MessageId, RoomId, UserId};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// How many times each race runs.
const ROUNDS: usize = 20;

/// The next frame, or `None` when none comes within `wait`.
async fn next_frame(ws: &mut Ws, wait: Duration) -> Option<Value> {
    let deadline = Instant::now() + wait;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let msg = tokio::time::timeout(left, ws.next())
            .await
            .ok()?
            .expect("socket still open")
            .expect("clean frame");
        if let WsMessage::Text(text) = msg {
            return Some(serde_json::from_str(text.as_str()).expect("valid frame json"));
        }
    }
}

async fn recv_json(ws: &mut Ws) -> Value {
    next_frame(ws, Duration::from_secs(5))
        .await
        .expect("gateway frame within 5s")
}

async fn connect_ready(server: &common::TestServer, token: &str) -> Ws {
    let (mut ws, _) = connect_async(server.gateway_url())
        .await
        .expect("ws connect");
    assert_eq!(recv_json(&mut ws).await["op"], "hello");
    ws.send(WsMessage::Text(
        json!({ "op": "identify", "d": { "token": token, "client": "test/0" } })
            .to_string()
            .into(),
    ))
    .await
    .expect("ws send");
    while recv_json(&mut ws).await["op"] != "ready" {}
    ws
}

async fn send(server: &common::TestServer, token: &str, room: RoomId, body: &str) -> Message {
    let resp = reqwest::Client::new()
        .post(server.url(&format!("/rooms/{room}/messages")))
        .bearer_auth(token)
        .json(&json!({ "body": body }))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200, "send: {}", resp.text().await.unwrap());
    resp.json().await.unwrap()
}

/// A message written straight to the table, so a test can race dozens
/// without the send limit.
async fn plant(server: &common::TestServer, room: RoomId, author: UserId, body: &str) -> MessageId {
    let id = MessageId::new();
    sqlx::query(
        "INSERT INTO messages (id, room_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(id.to_vec())
    .bind(room.to_vec())
    .bind(author.to_vec())
    .bind(body)
    .bind(linger_server::db::now_ms())
    .execute(&server.state.db.write)
    .await
    .unwrap();
    id
}

/// How many rows of `table` hang off this message.
async fn rows(server: &common::TestServer, table: &str, id: MessageId) -> i64 {
    sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM {table} WHERE message_id = ?"
    ))
    .bind(id.to_vec())
    .fetch_one(&server.state.db.read)
    .await
    .unwrap()
}

fn reaction_url(server: &common::TestServer, id: MessageId, key: &str) -> reqwest::Url {
    let mut url = reqwest::Url::parse(&server.url(&format!("/messages/{id}/reactions"))).unwrap();
    url.path_segments_mut().unwrap().push(key);
    url
}

/// One request, started now on its own task, answered with its status.
fn start(request: reqwest::RequestBuilder) -> JoinHandle<u16> {
    tokio::spawn(async move { request.send().await.unwrap().status().as_u16() })
}

/// Wait until a request just started has done its reads and is queued for
/// the writer the test holds: the read pool has every connection back, and
/// keeps them for a while. A request between two of its reads holds none
/// for a moment, which the while covers.
async fn queued(server: &common::TestServer) {
    tokio::time::sleep(Duration::from_millis(20)).await;
    let read = &server.state.db.read;
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut quiet = 0;
    while quiet < 5 {
        assert!(
            Instant::now() < deadline,
            "a request never queued for the writer"
        );
        if read.num_idle() == read.size() as usize {
            quiet += 1;
        } else {
            quiet = 0;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// Whether a frame is about this message.
fn about(frame: &Value, id: &str) -> bool {
    frame["d"]["id"] == id || frame["d"]["message_id"] == id
}

/// `first`, then `second`, one of them a delete of `id`, queued for the
/// writer in that order while the test holds it, then let go.
///
/// On odd rounds the test also takes every read connection before it lets
/// the writer go, and keeps them until the delete is heard. A route that
/// reads through the read pool while it holds the writer then stops every
/// write, the delete included: the writer stays taken and nothing comes,
/// which fails the round. A request that hadn't reached the writer yet when
/// the reads were taken waits for them without holding it: the writer is
/// free and nothing comes, so the reads go back and the round runs on as an
/// even one would.
///
/// Their statuses, and every frame about `id` up to the marker: a reaction
/// put on or taken off `marker` once both have answered. Everything they
/// announced went out before they answered, so it's all in by then.
#[allow(clippy::too_many_arguments)]
async fn race_a_delete(
    server: &common::TestServer,
    ws: &mut Ws,
    host_token: &str,
    id: MessageId,
    marker: MessageId,
    round: usize,
    first: reqwest::RequestBuilder,
    second: reqwest::RequestBuilder,
) -> (u16, u16, Vec<Value>) {
    let hold_reads = !round.is_multiple_of(2);
    let id = id.to_string();
    let writer = server.state.db.write.acquire().await.unwrap();
    let first = start(first);
    queued(server).await;
    let second = start(second);
    queued(server).await;
    let mut reads = Vec::new();
    if hold_reads {
        let read = &server.state.db.read;
        for _ in 0..read.options().get_max_connections() {
            reads.push(read.acquire().await.unwrap());
        }
    }
    drop(writer);

    let mut frames = Vec::new();
    if hold_reads {
        let (mut taken, mut free) = (0, 0);
        while free < 10 {
            let Some(frame) = next_frame(ws, Duration::from_millis(100)).await else {
                if let Some(writer) = server.state.db.write.try_acquire() {
                    drop(writer);
                    (taken, free) = (0, free + 1);
                } else {
                    (taken, free) = (taken + 1, 0);
                    assert!(
                        taken < 30,
                        "round {round}: the writer stayed taken for 3 s with the read pool \
                         busy: a route read through the read pool while it held the writer"
                    );
                }
                continue;
            };
            if about(&frame, &id) {
                let deleted = frame["op"] == "message.delete";
                frames.push(frame);
                if deleted {
                    break;
                }
            }
        }
        drop(reads);
    }
    let (first, second) = (first.await.unwrap(), second.await.unwrap());

    let url = reaction_url(server, marker, "👍");
    let client = reqwest::Client::new();
    let marked = if round.is_multiple_of(2) {
        client.put(url)
    } else {
        client.delete(url)
    }
    .bearer_auth(host_token)
    .send()
    .await
    .unwrap();
    assert_eq!(marked.status(), 204);
    let marker = marker.to_string();
    loop {
        let frame = recv_json(ws).await;
        if frame["op"] == "reaction.update" && frame["d"]["message_id"] == marker.as_str() {
            break;
        }
        if about(&frame, &id) {
            frames.push(frame);
        }
    }
    (first, second, frames)
}

/// Nothing about a message goes out after its `message.delete`, and the
/// delete itself went out.
fn nothing_after_the_delete(frames: &[Value], what: &str, round: usize) {
    let delete = frames
        .iter()
        .position(|frame| frame["op"] == "message.delete")
        .unwrap_or_else(|| panic!("{what}, round {round}: no message.delete in {frames:?}"));
    let after = &frames[delete + 1..];
    assert!(
        after.is_empty(),
        "{what}, round {round}: frames after the delete: {after:?}"
    );
}

#[tokio::test]
async fn deleting_a_message_takes_its_reactions_and_link_rows() {
    let (server, host, room) = common::server_with_room("garage").await;
    let member = common::join_member(&server, &host.access_token, "sam").await;
    let client = reqwest::Client::new();

    let message = send(
        &server,
        &member.access_token,
        room.id,
        "the tent is at https://example.com/tent and https://example.org/map",
    )
    .await;
    let other = send(
        &server,
        &member.access_token,
        room.id,
        "see https://example.net",
    )
    .await;
    for (token, key) in [(&host.access_token, "👍"), (&member.access_token, "🔥")] {
        for id in [message.id, other.id] {
            let resp = client
                .put(reaction_url(&server, id, key))
                .bearer_auth(token)
                .send()
                .await
                .unwrap();
            assert_eq!(resp.status(), 204);
        }
    }
    assert_eq!(rows(&server, "reactions", message.id).await, 2);
    assert_eq!(rows(&server, "message_links", message.id).await, 2);

    let resp = client
        .delete(server.url(&format!("/messages/{}", message.id)))
        .bearer_auth(&host.access_token)
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 204);

    assert_eq!(rows(&server, "reactions", message.id).await, 0);
    assert_eq!(rows(&server, "message_links", message.id).await, 0);
    // Only that message's: the one beside it keeps both.
    assert_eq!(rows(&server, "reactions", other.id).await, 2);
    assert_eq!(rows(&server, "message_links", other.id).await, 1);
}

#[tokio::test]
async fn a_reaction_just_behind_a_delete_leaves_nothing() {
    let (server, host, room) = common::server_with_room("garage").await;
    let member = common::join_member(&server, &host.access_token, "sam").await;
    let marker = send(&server, &host.access_token, room.id, "marker")
        .await
        .id;
    let mut ws = connect_ready(&server, &host.access_token).await;
    let client = reqwest::Client::new();

    let mut refused = 0;
    for round in 0..ROUNDS {
        let id = plant(&server, room.id, member.user.id, "a message").await;
        let delete = client
            .delete(server.url(&format!("/messages/{id}")))
            .bearer_auth(&host.access_token);
        let react = client
            .put(reaction_url(&server, id, "🔥"))
            .bearer_auth(&member.access_token);
        let (deleted, reacted, frames) = race_a_delete(
            &server,
            &mut ws,
            &host.access_token,
            id,
            marker,
            round,
            delete,
            react,
        )
        .await;
        assert_eq!(deleted, 204, "round {round}");
        nothing_after_the_delete(&frames, "reaction behind", round);
        // Behind the delete, the reaction is refused. Were it ever ahead
        // after all, it was put on and heard before the delete took it.
        match reacted {
            404 => refused += 1,
            204 => assert_eq!(
                frames[0]["op"], "reaction.update",
                "round {round}: a reaction answered 204 was put on, and heard first"
            ),
            other => panic!("round {round}: {other}"),
        }
        assert_eq!(
            rows(&server, "reactions", id).await,
            0,
            "round {round}: no reaction left on the tombstone"
        );
    }
    assert!(
        refused > 0,
        "no reaction came behind its delete: the race never ran"
    );
}

#[tokio::test]
async fn a_reaction_just_ahead_of_a_delete_never_speaks_after_it() {
    let (server, host, room) = common::server_with_room("garage").await;
    let member = common::join_member(&server, &host.access_token, "sam").await;
    let marker = send(&server, &host.access_token, room.id, "marker")
        .await
        .id;
    let mut ws = connect_ready(&server, &host.access_token).await;
    let client = reqwest::Client::new();

    let mut landed = 0;
    for round in 0..ROUNDS {
        let id = plant(&server, room.id, member.user.id, "a message").await;
        let react = client
            .put(reaction_url(&server, id, "🔥"))
            .bearer_auth(&member.access_token);
        let delete = client
            .delete(server.url(&format!("/messages/{id}")))
            .bearer_auth(&host.access_token);
        let (reacted, deleted, frames) = race_a_delete(
            &server,
            &mut ws,
            &host.access_token,
            id,
            marker,
            round,
            react,
            delete,
        )
        .await;
        assert!(reacted == 204 || reacted == 404, "round {round}: {reacted}");
        assert_eq!(deleted, 204, "round {round}");
        nothing_after_the_delete(&frames, "reaction", round);
        if reacted == 204 {
            landed += 1;
        }
        assert_eq!(rows(&server, "reactions", id).await, 0, "round {round}");
    }
    assert!(
        landed > 0,
        "no reaction landed ahead of its delete: the race never ran"
    );
}

#[tokio::test]
async fn a_reaction_taken_off_just_ahead_of_a_delete_never_speaks_after_it() {
    let (server, host, room) = common::server_with_room("garage").await;
    let member = common::join_member(&server, &host.access_token, "sam").await;
    let marker = send(&server, &host.access_token, room.id, "marker")
        .await
        .id;
    let mut ws = connect_ready(&server, &host.access_token).await;
    let client = reqwest::Client::new();

    let mut landed = 0;
    for round in 0..ROUNDS {
        let id = plant(&server, room.id, member.user.id, "a message").await;
        sqlx::query(
            "INSERT INTO reactions (message_id, user_id, key, created_at) VALUES (?, ?, ?, ?)",
        )
        .bind(id.to_vec())
        .bind(member.user.id.to_vec())
        .bind("🔥")
        .bind(linger_server::db::now_ms())
        .execute(&server.state.db.write)
        .await
        .unwrap();
        let unreact = client
            .delete(reaction_url(&server, id, "🔥"))
            .bearer_auth(&member.access_token);
        let delete = client
            .delete(server.url(&format!("/messages/{id}")))
            .bearer_auth(&host.access_token);
        let (unreacted, deleted, frames) = race_a_delete(
            &server,
            &mut ws,
            &host.access_token,
            id,
            marker,
            round,
            unreact,
            delete,
        )
        .await;
        // Taking one back is 204 whether it was still there or not.
        assert_eq!(unreacted, 204, "round {round}");
        assert_eq!(deleted, 204, "round {round}");
        nothing_after_the_delete(&frames, "reaction taken off", round);
        if frames[0]["op"] == "reaction.update" {
            landed += 1;
        }
    }
    assert!(
        landed > 0,
        "no reaction came off ahead of its delete: the race never ran"
    );
}

#[tokio::test]
async fn an_edit_just_ahead_of_a_delete_never_speaks_after_it() {
    let (server, host, room) = common::server_with_room("garage").await;
    let member = common::join_member(&server, &host.access_token, "sam").await;
    let marker = send(&server, &host.access_token, room.id, "marker")
        .await
        .id;
    let mut ws = connect_ready(&server, &host.access_token).await;
    let client = reqwest::Client::new();

    let mut landed = 0;
    for round in 0..ROUNDS {
        let id = plant(&server, room.id, member.user.id, "the first words").await;
        let edit = client
            .patch(server.url(&format!("/messages/{id}")))
            .bearer_auth(&member.access_token)
            .json(&json!({ "body": "the second words, https://example.com/secret" }));
        let delete = client
            .delete(server.url(&format!("/messages/{id}")))
            .bearer_auth(&host.access_token);
        let (edited, deleted, frames) = race_a_delete(
            &server,
            &mut ws,
            &host.access_token,
            id,
            marker,
            round,
            edit,
            delete,
        )
        .await;
        // Ahead of the delete, the edit lands; just behind it, it's refused.
        // Either is right. What's wrong is its words after the delete.
        assert!(edited == 200 || edited == 404, "round {round}: {edited}");
        assert_eq!(deleted, 204, "round {round}");
        nothing_after_the_delete(&frames, "edit", round);
        if edited == 200 {
            landed += 1;
            assert_eq!(
                frames[0]["op"], "message.update",
                "round {round}: an edit that landed was told first"
            );
        }
        assert_eq!(
            rows(&server, "message_links", id).await,
            0,
            "round {round}: the edit put no link back on the tombstone"
        );
        let body: String = sqlx::query_scalar("SELECT body FROM messages WHERE id = ?")
            .bind(id.to_vec())
            .fetch_one(&server.state.db.read)
            .await
            .unwrap();
        assert_eq!(body, "", "round {round}");
    }
    assert!(
        landed > 0,
        "no edit landed ahead of its delete: the race never ran"
    );
}

#[tokio::test]
async fn a_pin_just_ahead_of_a_delete_never_speaks_after_it() {
    let (server, host, room) = common::server_with_room("garage").await;
    let member = common::join_member(&server, &host.access_token, "sam").await;
    let marker = send(&server, &host.access_token, room.id, "marker")
        .await
        .id;
    let mut ws = connect_ready(&server, &host.access_token).await;
    let client = reqwest::Client::new();

    let mut landed = 0;
    for round in 0..ROUNDS {
        let id = plant(&server, room.id, member.user.id, "words worth pinning").await;
        let pin = client
            .post(server.url(&format!("/messages/{id}/pin")))
            .bearer_auth(&member.access_token);
        let delete = client
            .delete(server.url(&format!("/messages/{id}")))
            .bearer_auth(&host.access_token);
        let (pinned, deleted, frames) = race_a_delete(
            &server,
            &mut ws,
            &host.access_token,
            id,
            marker,
            round,
            pin,
            delete,
        )
        .await;
        assert!(pinned == 200 || pinned == 404, "round {round}: {pinned}");
        assert_eq!(deleted, 204, "round {round}");
        nothing_after_the_delete(&frames, "pin", round);
        if pinned == 200 {
            landed += 1;
            assert_eq!(
                frames[0]["op"], "message.update",
                "round {round}: a pin that landed was told first"
            );
        }
        let pinned_at: Option<i64> =
            sqlx::query_scalar("SELECT pinned_at FROM messages WHERE id = ?")
                .bind(id.to_vec())
                .fetch_one(&server.state.db.read)
                .await
                .unwrap();
        assert_eq!(pinned_at, None, "round {round}: the tombstone isn't pinned");
    }
    assert!(
        landed > 0,
        "no pin landed ahead of its delete: the race never ran"
    );
}
