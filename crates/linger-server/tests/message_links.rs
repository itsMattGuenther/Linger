//! A message's link (SPEC §4.7, PROTOCOL §2.2 and §4, #993).
//!
//! Copy link puts `https://<server>/message/<id>` on somebody's clipboard, and
//! from there it can go anywhere. So most of this file is written from the
//! side of whoever holds a link and shouldn't learn anything from it: somebody
//! outside the DM it points into, and a browser with nobody signed in.

mod common;

use base64::Engine;
use linger_core::wire::{AuthResponse, Message, Room, ServerInfo};
use linger_core::MessageId;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

fn client() -> reqwest::Client {
    reqwest::Client::new()
}

async fn say(server: &common::TestServer, token: &str, room: &Room, body: &str) -> Message {
    let resp = client()
        .post(server.url(&format!("/rooms/{}/messages", room.id)))
        .bearer_auth(token)
        .json(&json!({ "body": body }))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200, "{}", resp.text().await.unwrap());
    resp.json().await.unwrap()
}

async fn dm_with(server: &common::TestServer, token: &str, with: &AuthResponse) -> Room {
    let resp = client()
        .post(server.url("/dms"))
        .bearer_auth(token)
        .json(&json!({ "user_ids": [with.user.id.to_string()] }))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    resp.json().await.unwrap()
}

/// `GET /messages/:id` as somebody: the status and the body as text.
async fn look_up(server: &common::TestServer, token: &str, id: &str) -> (u16, String) {
    let resp = client()
        .get(server.url(&format!("/messages/{id}")))
        .bearer_auth(token)
        .send()
        .await
        .unwrap();
    (resp.status().as_u16(), resp.text().await.unwrap())
}

/// The page a browser gets for a message's link.
async fn page(server: &common::TestServer, path: &str) -> reqwest::Response {
    client()
        .get(format!("{}{path}", server.base))
        .send()
        .await
        .unwrap()
}

/// The text between `<tag>` and `</tag>`, the first time it appears.
fn inside<'a>(html: &'a str, tag: &str) -> &'a str {
    let open = format!("<{tag}>");
    let start = html.find(&open).expect("opening tag") + open.len();
    let end = start
        + html[start..]
            .find(&format!("</{tag}>"))
            .expect("closing tag");
    &html[start..end]
}

fn hash(text: &str) -> String {
    format!(
        "'sha256-{}'",
        base64::engine::general_purpose::STANDARD.encode(Sha256::digest(text.as_bytes()))
    )
}

/// A server with a room, a DM between the host and Callie, and Dave outside
/// it. Returns (server, host, callie, dave, dm, room).
async fn a_dm_and_an_outsider() -> (
    common::TestServer,
    AuthResponse,
    AuthResponse,
    AuthResponse,
    Room,
    Room,
) {
    let (server, host, room) = common::server_with_room("garage").await;
    let callie = common::join_member(&server, &host.access_token, "callie").await;
    let dave = common::join_member(&server, &host.access_token, "dave").await;
    let dm = dm_with(&server, &host.access_token, &callie).await;
    (server, host, callie, dave, dm, room)
}

// ---------------------------------------------------------------------------
// GET /messages/:id, what the app draws a card from and opens
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_member_gets_the_message_a_link_points_at_and_where_it_is() {
    let (server, host, _callie, dave, _dm, room) = a_dm_and_an_outsider().await;
    let said = say(
        &server,
        &host.access_token,
        &room,
        "the plan is on the board",
    )
    .await;

    let (status, body) = look_up(&server, &dave.access_token, &said.id.to_string()).await;
    assert_eq!(status, 200, "{body}");
    let got: Message = serde_json::from_str(&body).unwrap();
    assert_eq!(got.id, said.id);
    assert_eq!(got.room_id, room.id, "the app opens the room it's in");
    assert_eq!(got.author_id, host.user.id);
    assert_eq!(got.body, "the plan is on the board");

    // Edited, the link shows it as it is now.
    let resp = client()
        .patch(server.url(&format!("/messages/{}", said.id)))
        .bearer_auth(&host.access_token)
        .json(&json!({ "body": "the plan moved" }))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    let (_, body) = look_up(&server, &dave.access_token, &said.id.to_string()).await;
    let got: Message = serde_json::from_str(&body).unwrap();
    assert_eq!(got.body, "the plan moved");
    assert!(got.edited_at.is_some());
}

/// The one that matters. A link into a DM, in the hands of somebody outside
/// it, must tell them nothing: not the words, not who, not even that a
/// message is there. Its answer is the answer for an id that names nothing,
/// byte for byte.
#[tokio::test]
async fn a_dm_message_answers_somebody_outside_it_as_if_it_never_was() {
    let (server, host, callie, dave, dm, _room) = a_dm_and_an_outsider().await;
    let secret = say(
        &server,
        &host.access_token,
        &dm,
        "the surprise is on friday",
    )
    .await;

    let (status, outsider) = look_up(&server, &dave.access_token, &secret.id.to_string()).await;
    assert_eq!(status, 404, "{outsider}");
    let (status, nothing) =
        look_up(&server, &dave.access_token, &MessageId::new().to_string()).await;
    assert_eq!(status, 404, "{nothing}");
    assert_eq!(
        outsider, nothing,
        "a DM's message and a made-up id read the same"
    );
    let error: Value = serde_json::from_str(&outsider).unwrap();
    assert_eq!(error["error"]["code"], "NOT_FOUND");
    assert_eq!(error["error"]["message"], "No such message on this server.");
    assert!(!outsider.contains("surprise"));
    assert!(!outsider.contains(&dm.id.to_string()), "not even where");

    // The filter is a filter: the two in the DM get it.
    for member in [&host, &callie] {
        let (status, body) = look_up(&server, &member.access_token, &secret.id.to_string()).await;
        assert_eq!(status, 200, "{body}");
        let got: Message = serde_json::from_str(&body).unwrap();
        assert_eq!(got.body, "the surprise is on friday");
        assert_eq!(got.room_id, dm.id);
    }
}

/// The same, for every route that takes a message id from the caller (#993
/// review): editing, deleting, pinning, reacting, voting and closing a poll,
/// a read marker, a window of history around it, a reply to it and a report
/// of it. Any of them answering a DM's message differently from an id that
/// names nothing would tell somebody outside the DM that it's there, so each
/// answer is compared byte for byte. What's compared is the answer, not how
/// long it takes (PROTOCOL §4 promises nothing about that).
#[tokio::test]
async fn every_route_that_takes_a_message_id_answers_an_outsider_as_if_it_never_was() {
    let (server, host, _callie, dave, dm, room) = a_dm_and_an_outsider().await;
    let secret = say(&server, &host.access_token, &dm, "between the two of us").await;
    let made_up = MessageId::new();

    let ask = |id: MessageId| {
        let c = client();
        let room = room.id;
        vec![
            ("look up", c.get(server.url(&format!("/messages/{id}")))),
            (
                "edit",
                c.patch(server.url(&format!("/messages/{id}")))
                    .json(&json!({ "body": "not yours" })),
            ),
            ("delete", c.delete(server.url(&format!("/messages/{id}")))),
            ("pin", c.post(server.url(&format!("/messages/{id}/pin")))),
            (
                "unpin",
                c.delete(server.url(&format!("/messages/{id}/pin"))),
            ),
            (
                "react",
                c.put(server.url(&format!("/messages/{id}/reactions/❤️"))),
            ),
            (
                "unreact",
                c.delete(server.url(&format!("/messages/{id}/reactions/❤️"))),
            ),
            (
                "vote",
                c.put(server.url(&format!("/messages/{id}/vote")))
                    .json(&json!({ "choices": [0] })),
            ),
            (
                "close",
                c.post(server.url(&format!("/messages/{id}/close"))),
            ),
            (
                "read marker",
                c.put(server.url(&format!("/rooms/{room}/read")))
                    .json(&json!({ "last_read_id": id })),
            ),
            (
                "window around it",
                c.get(server.url(&format!("/rooms/{room}/messages?around={id}"))),
            ),
            (
                "reply",
                c.post(server.url(&format!("/rooms/{room}/messages")))
                    .json(&json!({ "body": "re", "reply_to": id })),
            ),
            (
                "report",
                c.post(server.url("/reports"))
                    .json(&json!({ "message_id": id })),
            ),
        ]
    };
    for ((what, outsider), (_, nothing)) in ask(secret.id).into_iter().zip(ask(made_up)) {
        let outsider = outsider
            .bearer_auth(&dave.access_token)
            .send()
            .await
            .unwrap();
        let outsider = (outsider.status().as_u16(), outsider.text().await.unwrap());
        let nothing = nothing
            .bearer_auth(&dave.access_token)
            .send()
            .await
            .unwrap();
        let nothing = (nothing.status().as_u16(), nothing.text().await.unwrap());
        assert_eq!(outsider.0, 404, "{what}: {}", outsider.1);
        assert_eq!(
            outsider, nothing,
            "{what} tells a DM's message from a made-up id"
        );
        let error: Value = serde_json::from_str(&outsider.1).unwrap();
        assert_eq!(error["error"]["code"], "NOT_FOUND", "{what}");
        assert_eq!(
            error["error"]["message"], "No such message on this server.",
            "{what}"
        );
    }

    // Still there, and untouched, for the two in it.
    let (status, body) = look_up(&server, &host.access_token, &secret.id.to_string()).await;
    assert_eq!(status, 200, "{body}");
    let got: Message = serde_json::from_str(&body).unwrap();
    assert_eq!(got.body, "between the two of us");
    assert!(got.pinned_at.is_none() && got.reactions.is_empty());

    // A message the caller can see, in another room, still says which it is.
    let elsewhere = say(&server, &host.access_token, &room, "in the garage").await;
    let other = common::join_member(&server, &host.access_token, "erin").await;
    let other_dm = dm_with(&server, &host.access_token, &other).await;
    let resp = client()
        .get(server.url(&format!(
            "/rooms/{}/messages?around={}",
            other_dm.id, elsewhere.id
        )))
        .bearer_auth(&host.access_token)
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 404);
    let error: Value = resp.json().await.unwrap();
    assert_eq!(
        error["error"]["message"],
        "That message isn't in this room."
    );
}

#[tokio::test]
async fn somebody_who_left_a_dm_gets_nothing_from_its_links() {
    let (server, host, callie, _dave, dm, _room) = a_dm_and_an_outsider().await;
    let third = common::join_member(&server, &host.access_token, "erin").await;
    let group: Room = client()
        .post(server.url("/dms"))
        .bearer_auth(&host.access_token)
        .json(&json!({ "user_ids": [callie.user.id.to_string(), third.user.id.to_string()] }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let said = say(&server, &host.access_token, &group, "between us").await;
    let resp = client()
        .post(server.url(&format!("/dms/{}/leave", group.id)))
        .bearer_auth(&third.access_token)
        .send()
        .await
        .unwrap();
    assert!(resp.status().is_success(), "{}", resp.text().await.unwrap());

    let (status, body) = look_up(&server, &third.access_token, &said.id.to_string()).await;
    assert_eq!(status, 404, "{body}");
    assert!(!body.contains("between us"));
    let _ = dm;
}

#[tokio::test]
async fn a_deleted_message_says_it_was_deleted_and_nothing_it_said() {
    let (server, host, _callie, dave, _dm, room) = a_dm_and_an_outsider().await;
    let said = say(&server, &host.access_token, &room, "oops, wrong room").await;
    let resp = client()
        .delete(server.url(&format!("/messages/{}", said.id)))
        .bearer_auth(&host.access_token)
        .send()
        .await
        .unwrap();
    assert!(resp.status().is_success());

    let (status, body) = look_up(&server, &dave.access_token, &said.id.to_string()).await;
    assert_eq!(
        status, 200,
        "a deleted message is still where it was: {body}"
    );
    let got: Message = serde_json::from_str(&body).unwrap();
    assert!(got.deleted_at.is_some(), "the tombstone");
    assert_eq!(got.body, "");
    assert!(!body.contains("wrong room"));
    assert_eq!(got.room_id, room.id);
}

#[tokio::test]
async fn a_link_needs_somebody_signed_in_and_an_id_shaped_like_one() {
    let (server, host, _callie, _dave, _dm, room) = a_dm_and_an_outsider().await;
    let said = say(&server, &host.access_token, &room, "hello").await;

    let resp = client()
        .get(server.url(&format!("/messages/{}", said.id)))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 401);
    assert!(!resp.text().await.unwrap().contains("hello"));

    let (status, body) = look_up(&server, &host.access_token, "not-a-message").await;
    assert!((400..500).contains(&status), "refused: {status} {body}");
}

#[tokio::test]
async fn the_server_says_it_answers_message_links() {
    let server = common::spawn_server().await;
    let host = common::bootstrap_host(&server).await;
    let info: ServerInfo = client()
        .get(server.url("/server"))
        .bearer_auth(&host.access_token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(info.message_links, Some(true));
}

// ---------------------------------------------------------------------------
// The page a browser gets (PROTOCOL §2.2)
// ---------------------------------------------------------------------------

/// The page looks nothing up. A real message, a DM's message, a deleted one
/// and an id that names nothing all get the same page, so the page can't be
/// used to ask whether a message is there, and it never names the server, the
/// room, the person or a word of what was said.
#[tokio::test]
async fn the_page_is_the_same_for_every_message_and_says_nothing_about_any() {
    let server = common::spawn_named_server("linger.example", "cdn.linger.example").await;
    let host = common::bootstrap_host(&server).await;
    let resp = client()
        .patch(server.url("/server"))
        .bearer_auth(&host.access_token)
        .json(&json!({ "name": "The Good Company" }))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    let room: Room = client()
        .post(server.url("/rooms"))
        .bearer_auth(&host.access_token)
        .json(&json!({ "slug": "garage", "name": "garage" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let callie = common::join_member(&server, &host.access_token, "callie").await;
    let dm = dm_with(&server, &host.access_token, &callie).await;
    let open = say(&server, &host.access_token, &room, "open words").await;
    let secret = say(&server, &host.access_token, &dm, "secret words").await;
    let gone = say(&server, &host.access_token, &room, "gone words").await;
    client()
        .delete(server.url(&format!("/messages/{}", gone.id)))
        .bearer_auth(&host.access_token)
        .send()
        .await
        .unwrap();

    let mut pages = Vec::new();
    for id in [open.id, secret.id, gone.id, MessageId::new()] {
        let id = id.to_string();
        let resp = page(&server, &format!("/message/{id}")).await;
        assert_eq!(resp.status(), 200);
        assert_eq!(resp.headers()["content-type"], "text/html; charset=utf-8");
        assert_eq!(resp.headers()["cache-control"], "no-store");
        assert_eq!(resp.headers()["referrer-policy"], "no-referrer");
        assert_eq!(resp.headers()["x-frame-options"], "DENY");
        let html = resp.text().await.unwrap();
        for never in [
            "The Good Company",
            "garage",
            "callie",
            "Callie",
            host.user.username.as_str(),
            "open words",
            "secret words",
            "gone words",
            "deleted",
        ] {
            assert!(!html.contains(never), "{never} on the page: {html}");
        }
        assert!(
            html.contains(&format!(">https://linger.example/message/{id}</code>")),
            "the link, to copy: {html}"
        );
        assert!(
            html.contains(&format!(
                "href=\"linger://message?server=linger.example&amp;id={id}\""
            )),
            "Open in Linger: {html}"
        );
        assert!(html.contains("releases/latest"), "where to get the app");
        assert!(html.contains("need updating"), "{html}");
        assert!(
            !html.contains("public sign-up"),
            "the invite's footer is about joining, and this isn't: {html}"
        );
        pages.push(html.replace(&id, "ID"));
    }
    assert!(
        pages.windows(2).all(|pair| pair[0] == pair[1]),
        "one page for every id"
    );

    // Like every page: only the app's host, never the media host.
    let resp = client()
        .get(format!("{}/message/{}", server.base, open.id))
        .header("host", "cdn.linger.example")
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 404);
}

#[tokio::test]
async fn the_page_runs_nothing_but_its_own_style_and_script() {
    let server = common::spawn_server().await;
    let resp = page(&server, &format!("/message/{}", MessageId::new())).await;
    let policy = resp.headers()["content-security-policy"]
        .to_str()
        .unwrap()
        .to_string();
    let html = resp.text().await.unwrap();
    assert!(policy.starts_with("default-src 'none';"), "{policy}");
    assert!(!policy.contains("unsafe-inline"), "{policy}");
    assert!(policy.contains(&hash(inside(&html, "style"))), "{policy}");
    assert!(policy.contains(&hash(inside(&html, "script"))), "{policy}");
    assert_eq!(html.matches("<script").count(), 1, "one script: Copy");
    assert!(!html.contains("<img"), "nothing loaded");
}

/// Only the shape the app writes is a message's link. Anything else is a
/// dead end that writes none of what it was given back into the page.
#[tokio::test]
async fn a_link_of_any_other_shape_is_a_dead_end_that_echoes_nothing() {
    let server = common::spawn_server().await;
    let id = MessageId::new().to_string();
    for path in [
        format!("/message/{}", id.to_uppercase()),
        format!("/message/{}", &id[..31]),
        format!("/message/{id}0"),
        format!(
            "/message/{}-{}-{}-{}-{}",
            &id[..8],
            &id[8..12],
            &id[12..16],
            &id[16..20],
            &id[20..]
        ),
        "/message/%3Cscript%3Ealert(1)%3C%2Fscript%3E".to_string(),
    ] {
        let resp = page(&server, &path).await;
        assert_eq!(resp.status(), 404, "{path}");
        let html = resp.text().await.unwrap();
        assert!(html.contains("This link doesn\u{2019}t work"), "{html}");
        assert!(!html.contains("linger://"), "nothing to open: {html}");
        assert!(!html.contains("id=\"link\""), "nothing to copy: {html}");
        assert!(!html.contains("<script>alert"), "{html}");
        assert!(
            !html.contains(&id[..31]),
            "the id isn't written back: {html}"
        );
    }
}

// ---------------------------------------------------------------------------
// Link cards (PROTOCOL §6): the server never asks itself
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_card_for_a_message_link_to_this_server_is_its_domain_and_is_never_fetched() {
    let server = common::spawn_named_server("linger.example", "cdn.linger.example").await;
    let host = common::bootstrap_host(&server).await;
    let link = format!("https://linger.example/message/{}", MessageId::new());

    let resp = client()
        .post(server.url("/links/preview"))
        .bearer_auth(&host.access_token)
        .json(&json!({ "urls": [link] }))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    let cards: Vec<Value> = resp.json().await.unwrap();
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0]["url"], link.as_str());
    assert_eq!(cards[0]["domain"], "linger.example");
    assert!(cards[0]["title"].is_null(), "{cards:?}");
    assert!(cards[0]["icon"].is_null(), "{cards:?}");

    // Nothing kept: it was never looked at. (A fetch, even one that fails,
    // leaves a row.)
    let (rows,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM link_previews WHERE url = ?")
        .bind(&link)
        .fetch_one(&server.state.db.read)
        .await
        .unwrap();
    assert_eq!(rows, 0);

    // A row kept from before can't speak for it either.
    sqlx::query(
        "INSERT INTO link_previews (url, state, title, fetched_at) VALUES (?, 'ok', 'leaked', 1)",
    )
    .bind(&link)
    .execute(&server.state.db.write)
    .await
    .unwrap();
    let cards: Vec<Value> = client()
        .post(server.url("/links/preview"))
        .bearer_auth(&host.access_token)
        .json(&json!({ "urls": [link] }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(cards[0]["title"].is_null(), "{cards:?}");
}
