//! Where you're signed in, and signing one out (#1085, PROTOCOL §2 and §5):
//! what the list says, who may see it, and that ending a sign-in ends all of
//! it at once, over REST and on an open connection, and nothing else. Its
//! phone's notifications stopping is in `push.rs`, with the relay.

mod common;

use std::time::Duration;

use common::{bootstrap_host, join_member, sign_in, spawn_server, TestServer};
use futures_util::{FutureExt, SinkExt, StreamExt};
use linger_core::wire::{
    AuthResponse, DeviceKind, ErrorCode, ErrorEnvelope, RefreshResponse, ShareSignInResponse,
    SignIn, SignInLink, SignIns,
};
use linger_core::SignInId;
use linger_server::auth;
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

const PASSWORD: &str = "a perfectly fine password";

fn http() -> reqwest::Client {
    reqwest::Client::new()
}

/// `POST` some JSON with no sign-in, and expect an answer of this type.
async fn post<T: serde::de::DeserializeOwned>(server: &TestServer, path: &str, body: Value) -> T {
    let resp = http()
        .post(server.url(path))
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(
        resp.status(),
        200,
        "{path}: {}",
        resp.text().await.unwrap_or_default()
    );
    resp.json().await.unwrap()
}

/// Sign in as `username` on this kind of device, as its app says it.
async fn sign_in_on(server: &TestServer, username: &str, device: &str) -> AuthResponse {
    let body = json!({ "username": username, "password": PASSWORD, "device": device });
    post(server, "/auth/login", body).await
}

async fn refresh(server: &TestServer, token: &str, device: Option<&str>) -> RefreshResponse {
    let mut body = json!({ "refresh_token": token });
    if let Some(device) = device {
        body["device"] = json!(device);
    }
    post(server, "/auth/refresh", body).await
}

/// The status `POST /auth/refresh` answers with.
async fn refresh_status(server: &TestServer, token: &str) -> u16 {
    let body = json!({ "refresh_token": token });
    let resp = http().post(server.url("/auth/refresh")).json(&body).send();
    resp.await.unwrap().status().as_u16()
}

async fn share_window(server: &TestServer, token: &str) -> String {
    let body = json!({ "refresh_token": token });
    let share: ShareSignInResponse = post(server, "/auth/share-sign-in", body).await;
    share.refresh_token
}

/// The status `GET /me` answers with: whether an access token still works.
async fn works(server: &TestServer, token: &str) -> bool {
    let resp = http().get(server.url("/me")).bearer_auth(token).send();
    match resp.await.unwrap().status().as_u16() {
        200 => true,
        401 => false,
        other => panic!("GET /me answered {other}"),
    }
}

async fn list(server: &TestServer, token: &str) -> Vec<SignIn> {
    let resp = http()
        .get(server.url("/me/sign-ins"))
        .bearer_auth(token)
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200, "{}", resp.text().await.unwrap());
    resp.json::<SignIns>().await.unwrap().sign_ins
}

/// This token's own sign-in, as the list marks it.
async fn own_id(server: &TestServer, token: &str) -> SignInId {
    let listed = list(server, token).await;
    assert!(listed[0].this_one, "this one first: {listed:?}");
    listed[0].id
}

async fn end(server: &TestServer, token: &str, id: SignInId) -> reqwest::Response {
    http()
        .delete(server.url(&format!("/me/sign-ins/{id}")))
        .bearer_auth(token)
        .send()
        .await
        .unwrap()
}

async fn code_of(resp: reqwest::Response) -> ErrorCode {
    resp.json::<ErrorEnvelope>().await.unwrap().error.code
}

async fn logout(server: &TestServer, token: &str) {
    let body = json!({ "refresh_token": token });
    let resp = http().post(server.url("/auth/logout")).json(&body).send();
    assert_eq!(resp.await.unwrap().status(), 204);
}

// --- the gateway --------------------------------------------------------------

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

async fn wait_for(ws: &mut Ws, op: &str) -> Value {
    loop {
        let frame = recv_json(ws).await;
        if frame["op"] == op {
            return frame;
        }
    }
}

/// Open a socket and send its first frame.
async fn opened(server: &TestServer, first: Value) -> Ws {
    let (mut ws, _) = connect_async(server.gateway_url()).await.unwrap();
    assert_eq!(recv_json(&mut ws).await["op"], "hello");
    ws.send(WsMessage::Text(first.to_string().into()))
        .await
        .unwrap();
    ws
}

/// A new connection, and the id of its session.
async fn connect(server: &TestServer, token: &str) -> (Ws, String) {
    let first = json!({ "op": "identify", "d": { "token": token, "client": "test/0" } });
    let mut ws = opened(server, first).await;
    let ready = wait_for(&mut ws, "ready").await;
    let session = ready["d"]["session_id"].as_str().unwrap().to_owned();
    (ws, session)
}

fn resume(token: &str, session: &str) -> Value {
    json!({ "op": "resume", "d": { "session_id": session, "token": token, "s": 0 } })
}

/// Told its token is no good, and hung up on.
async fn assert_signed_out(ws: &mut Ws) {
    let told = wait_for(ws, "invalid_session").await;
    assert_eq!(told["d"]["reason"], "unauthenticated");
    let closed = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match ws.next().await {
                None | Some(Err(_) | Ok(WsMessage::Close(_))) => return,
                Some(Ok(_)) => {}
            }
        }
    });
    closed.await.expect("hung up on");
}

/// Still connected, and never told otherwise: the next frame it gets is the
/// answer to a heartbeat sent now.
async fn assert_connected(ws: &mut Ws) {
    let beat = json!({ "op": "heartbeat", "d": { "s": 0 } });
    ws.send(WsMessage::Text(beat.to_string().into()))
        .await
        .unwrap();
    loop {
        let frame = recv_json(ws).await;
        assert_ne!(frame["op"], "invalid_session", "signed out: {frame}");
        if frame["op"] == "heartbeat_ack" {
            return;
        }
    }
}

// --- the list -----------------------------------------------------------------

#[tokio::test]
async fn the_list_is_your_own_sign_ins_this_one_first_then_by_last_use() {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    // An app from before this says nothing about its device.
    let old_app = join_member(&server, &host.access_token, "sam").await;
    let computer = sign_in_on(&server, "sam", "windows").await;
    let phone = sign_in_on(&server, "sam", "iphone").await;

    // The old app was used a minute ago, the computer an hour ago.
    let now = linger_server::db::now_ms();
    let ids = [
        (own_id(&server, &old_app.access_token).await, now - 60_000),
        (
            own_id(&server, &computer.access_token).await,
            now - 3_600_000,
        ),
    ];
    for (id, at) in ids {
        sqlx::query("UPDATE refresh_tokens SET created_at = ? WHERE family_id = ?")
            .bind(at)
            .bind(id.to_vec())
            .execute(&server.state.db.write)
            .await
            .unwrap();
    }

    let listed = list(&server, &phone.access_token).await;
    let said: Vec<_> = listed
        .iter()
        .map(|one| (one.device, one.this_one))
        .collect();
    assert_eq!(
        said,
        [
            (Some(DeviceKind::Iphone), true),
            (None, false),
            (Some(DeviceKind::Windows), false),
        ]
    );
    assert_eq!(listed[1].id, ids[0].0);
    assert_eq!(listed[1].last_used_at, ids[0].1);
    // When each signed in is its own, whenever it was last used.
    for one in &listed {
        assert!((now - one.signed_in_at).abs() < 60_000, "{one:?}");
    }

    // The same list from the computer, with that one first.
    let from_computer = list(&server, &computer.access_token).await;
    assert_eq!(from_computer.len(), 3);
    assert_eq!(from_computer[0].id, ids[1].0);
    assert!(from_computer[0].this_one);

    // And the host sees the host's, not sam's.
    let hosts = list(&server, &host.access_token).await;
    assert_eq!(hosts.len(), 1);
    assert!(listed.iter().all(|one| one.id != hosts[0].id));

    let nobody = http().get(server.url("/me/sign-ins")).send().await.unwrap();
    assert_eq!(nobody.status(), 401);
}

/// A renewal moves "last used", keeps when it began, and is how a sign-in from
/// before this gets a name. A word the server doesn't know never stops anybody
/// signing in.
#[tokio::test]
async fn renewing_keeps_what_a_sign_in_is_and_can_name_it() {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    let sam = join_member(&server, &host.access_token, "sam").await;
    let before = list(&server, &sam.access_token).await.remove(0);
    assert_eq!(before.device, None);

    tokio::time::sleep(Duration::from_millis(5)).await;
    let named = refresh(&server, &sam.refresh_token, Some("linux")).await;
    let after = list(&server, &named.access_token).await;
    assert_eq!(after.len(), 1, "a renewal isn't another sign-in");
    assert_eq!(after[0].id, before.id);
    assert_eq!(after[0].signed_in_at, before.signed_in_at);
    assert!(after[0].last_used_at > before.last_used_at);
    assert_eq!(after[0].device, Some(DeviceKind::Linux));

    // Said once, it's kept by a renewal that doesn't say.
    let quiet = refresh(&server, &named.refresh_token, None).await;
    let kept = list(&server, &quiet.access_token).await;
    assert_eq!(kept[0].device, Some(DeviceKind::Linux));

    let newer = refresh(&server, &quiet.refresh_token, Some("hologram")).await;
    let other = list(&server, &newer.access_token).await;
    assert_eq!(other[0].device, Some(DeviceKind::Other));
}

/// Every way in says what it's on: setting the server up, joining, signing in,
/// and a sign-in link. Each takes a word it doesn't know, too.
#[tokio::test]
async fn every_way_in_says_what_its_on() {
    let server = spawn_server().await;
    let token = server.state.setup.peek().unwrap();
    let body = json!({
        "token": token, "server_name": "test server", "username": "matt",
        "display_name": "Matt", "password": PASSWORD, "device": "mac",
    });
    let host: AuthResponse = post(&server, "/setup", body).await;
    let made = http()
        .post(server.url("/invites"))
        .bearer_auth(&host.access_token)
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    let invite: Value = made.json().await.unwrap();
    let body = json!({
        "invite_code": invite["code"], "username": "sam", "display_name": "Sam",
        "password": PASSWORD, "device": "android",
    });
    let joined: AuthResponse = post(&server, "/auth/register", body).await;
    let signed_in = sign_in_on(&server, "sam", "hologram").await;

    for (token, device) in [
        (&host.access_token, DeviceKind::Mac),
        (&joined.access_token, DeviceKind::Android),
        (&signed_in.access_token, DeviceKind::Other),
    ] {
        assert_eq!(list(&server, token).await[0].device, Some(device));
    }

    let made = http()
        .post(server.url(&format!("/users/{}/sign-in-link", joined.user.id)))
        .bearer_auth(&host.access_token)
        .send()
        .await
        .unwrap();
    let link: SignInLink = made.json().await.unwrap();
    let body =
        json!({ "code": link.code, "new_password": "another fine password", "device": "windows" });
    let back: AuthResponse = post(&server, "/auth/sign-in-link", body).await;
    let listed = list(&server, &back.access_token).await;
    assert_eq!(listed.len(), 1, "a link ends every other sign-in");
    assert_eq!(listed[0].device, Some(DeviceKind::Windows));
}

/// The sign-in a password change hands back is on the same device. The change
/// ended the one before it, so it's a new one.
#[tokio::test]
async fn a_password_change_keeps_what_the_device_is() {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    join_member(&server, &host.access_token, "sam").await;
    let phone = sign_in_on(&server, "sam", "android").await;
    let before = own_id(&server, &phone.access_token).await;

    let changed = http()
        .patch(server.url("/me/password"))
        .bearer_auth(&phone.access_token)
        .json(&json!({ "current_password": PASSWORD, "new_password": "another fine password" }))
        .send()
        .await
        .unwrap();
    assert_eq!(changed.status(), 200);
    let fresh: AuthResponse = changed.json().await.unwrap();
    let listed = list(&server, &fresh.access_token).await;
    assert_eq!(listed.len(), 1, "{listed:?}");
    assert_eq!(listed[0].device, Some(DeviceKind::Android));
    assert_ne!(listed[0].id, before);
}

// --- signing one out ------------------------------------------------------------

#[tokio::test]
async fn signing_one_out_ends_it_at_once_and_nothing_else() {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    let computer = join_member(&server, &host.access_token, "sam").await;
    let lost = sign_in_on(&server, "sam", "iphone").await;
    let lost_id = own_id(&server, &lost.access_token).await;
    let (mut on_computer, _) = connect(&server, &computer.access_token).await;
    let (mut on_lost, session) = connect(&server, &lost.access_token).await;
    let (mut on_hosts, _) = connect(&server, &host.access_token).await;

    let resp = end(&server, &computer.access_token, lost_id).await;
    assert_eq!(resp.status(), 204);

    // Refused straight away, with most of its 15 minutes left.
    assert!(!works(&server, &lost.access_token).await);
    assert_signed_out(&mut on_lost).await;
    assert_eq!(refresh_status(&server, &lost.refresh_token).await, 401);
    // And no way back on with what it has.
    let identify =
        json!({ "op": "identify", "d": { "token": lost.access_token, "client": "test/0" } });
    for first in [identify, resume(&lost.access_token, &session)] {
        assert_signed_out(&mut opened(&server, first).await).await;
    }

    // The computer, and everybody else, never noticed.
    assert!(works(&server, &computer.access_token).await);
    assert!(works(&server, &host.access_token).await);
    assert_connected(&mut on_computer).await;
    assert_connected(&mut on_hosts).await;
    assert_eq!(refresh_status(&server, &host.refresh_token).await, 200);
    let listed = list(&server, &computer.access_token).await;
    assert_eq!(listed.len(), 1, "{listed:?}");
    assert!(listed[0].this_one);
}

/// Somebody else's, one that has ended and one that never was all answer the
/// same, and nothing happens to anybody's.
#[tokio::test]
async fn only_your_own_that_are_still_going_can_be_ended() {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    let sam = join_member(&server, &host.access_token, "sam").await;
    let phone = sign_in_on(&server, "sam", "android").await;
    let hosts = own_id(&server, &host.access_token).await;
    let phones = own_id(&server, &phone.access_token).await;
    let (mut on_hosts, _) = connect(&server, &host.access_token).await;

    let theirs = end(&server, &sam.access_token, hosts).await;
    assert_eq!(theirs.status(), 404);
    assert_eq!(code_of(theirs).await, ErrorCode::NotFound);
    assert!(works(&server, &host.access_token).await);
    assert_connected(&mut on_hosts).await;

    let made_up = end(&server, &sam.access_token, SignInId::new()).await;
    assert_eq!(code_of(made_up).await, ErrorCode::NotFound);

    assert_eq!(end(&server, &sam.access_token, phones).await.status(), 204);
    let again = end(&server, &sam.access_token, phones).await;
    assert_eq!(code_of(again).await, ErrorCode::NotFound);

    let nobody = http()
        .delete(server.url(&format!("/me/sign-ins/{hosts}")))
        .send()
        .await
        .unwrap();
    assert_eq!(nobody.status(), 401);
}

/// Signing out on the device itself, and replaying a spent token, end a
/// sign-in the same way: its access token and its connection go with it.
#[tokio::test]
async fn signing_out_and_a_replay_end_all_of_it_too() {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    let sam = join_member(&server, &host.access_token, "sam").await;
    let (mut on_sams, _) = connect(&server, &sam.access_token).await;

    let leaving = sign_in_on(&server, "sam", "mac").await;
    let (mut on_leaving, _) = connect(&server, &leaving.access_token).await;
    logout(&server, &leaving.refresh_token).await;
    assert_signed_out(&mut on_leaving).await;
    assert!(!works(&server, &leaving.access_token).await);

    // Spent twice, by a refresh or by asking for a share window: whoever has
    // the newer token may be the thief.
    for path in ["/auth/refresh", "/auth/share-sign-in"] {
        let stolen = sign_in_on(&server, "sam", "mac").await;
        let newer = refresh(&server, &stolen.refresh_token, None).await;
        let (mut on_stolen, _) = connect(&server, &newer.access_token).await;
        let body = json!({ "refresh_token": stolen.refresh_token });
        let replay = http().post(server.url(path)).json(&body).send();
        assert_eq!(replay.await.unwrap().status(), 401);
        assert_signed_out(&mut on_stolen).await;
        assert!(!works(&server, &newer.access_token).await, "{path}");
    }

    assert_connected(&mut on_sams).await;
    assert!(works(&server, &sam.access_token).await);
}

/// A request is dropped where it stands when whoever asked hangs up. Dropped
/// the moment the ending is written, it still closes the connection: the next
/// try would hear that the sign-in has already ended.
#[tokio::test]
async fn an_ending_whose_asker_hangs_up_still_closes_the_connection() {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    let sam = join_member(&server, &host.access_token, "sam").await;
    let lost = sign_in_on(&server, "sam", "iphone").await;
    let lost_id = own_id(&server, &lost.access_token).await;
    let (mut on_lost, _) = connect(&server, &lost.access_token).await;

    let mut ending = Box::pin(auth::sign_out(&server.state, sam.user.id, lost_id));
    while works(&server, &lost.access_token).await {
        // One step at a time, and time for that step to be written.
        let _ = (&mut ending).now_or_never();
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    drop(ending);
    assert_signed_out(&mut on_lost).await;
}

/// Whatever left a connection open once its sign-in had ended, asking again to
/// end it closes it. The answer is still that it had ended.
#[tokio::test]
async fn ending_one_that_has_ended_closes_what_it_left_open() {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    let computer = join_member(&server, &host.access_token, "sam").await;
    let lost = sign_in_on(&server, "sam", "iphone").await;
    let lost_id = own_id(&server, &lost.access_token).await;
    let (mut on_computer, _) = connect(&server, &computer.access_token).await;
    let (mut on_lost, _) = connect(&server, &lost.access_token).await;
    sqlx::query("UPDATE refresh_tokens SET revoked_at = 1 WHERE family_id = ?")
        .bind(lost_id.to_vec())
        .execute(&server.state.db.write)
        .await
        .unwrap();

    let resp = end(&server, &computer.access_token, lost_id).await;
    assert_eq!(code_of(resp).await, ErrorCode::NotFound);
    assert_signed_out(&mut on_lost).await;
    assert_connected(&mut on_computer).await;
}

// --- the iPhone's share window (#820) ------------------------------------------

#[tokio::test]
async fn a_share_window_is_part_of_its_phone() {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    let computer = join_member(&server, &host.access_token, "sam").await;
    let phone = sign_in_on(&server, "sam", "iphone").await;
    let other_phone = sign_in_on(&server, "sam", "iphone").await;
    let phones = own_id(&server, &phone.access_token).await;

    let window = share_window(&server, &phone.refresh_token).await;
    let other_window = share_window(&server, &other_phone.refresh_token).await;
    tokio::time::sleep(Duration::from_millis(5)).await;
    // Renewing it twice over keeps it the phone's, and counts as the phone
    // being used.
    let window = refresh(&server, &window, None).await;
    tokio::time::sleep(Duration::from_millis(5)).await;
    let window = refresh(&server, &window.refresh_token, None).await;

    let listed = list(&server, &computer.access_token).await;
    assert_eq!(
        listed.len(),
        3,
        "a window has no line of its own: {listed:?}"
    );
    let entry = listed.iter().find(|one| one.id == phones).unwrap();
    assert!(entry.last_used_at > entry.signed_in_at);
    let newest = listed.iter().map(|one| one.last_used_at).max();
    assert_eq!(Some(entry.last_used_at), newest);

    // It ends with its phone, and the other phone's doesn't.
    assert!(works(&server, &window.access_token).await);
    assert_eq!(
        end(&server, &computer.access_token, phones).await.status(),
        204
    );
    assert!(!works(&server, &window.access_token).await);
    assert_eq!(refresh_status(&server, &window.refresh_token).await, 401);
    assert_eq!(refresh_status(&server, &other_window).await, 200);
}

/// Ended alone, a window leaves its phone signed in: the app asks for a new
/// one, and signs the old one out. A window asked for with a window's token is
/// the phone's too, and doesn't get away.
#[tokio::test]
async fn a_share_window_ended_alone_leaves_its_phone() {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    let first = share_window(&server, &host.refresh_token).await;
    let second = share_window(&server, &first).await;
    logout(&server, &first).await;
    assert!(works(&server, &host.access_token).await);
    assert_eq!(list(&server, &host.access_token).await.len(), 1);
    let second = refresh(&server, &second, None).await;

    logout(&server, &host.refresh_token).await;
    assert!(!works(&server, &second.access_token).await);
}

/// Thirty days with the app unopened end the phone's sign-in. A share window
/// used meanwhile is a way in that's still there, so it's listed, as what the
/// phone was.
#[tokio::test]
async fn a_share_window_that_outlives_its_phone_is_listed() {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    let computer = join_member(&server, &host.access_token, "sam").await;
    let phone = sign_in_on(&server, "sam", "iphone").await;
    let phones = own_id(&server, &phone.access_token).await;
    let window = share_window(&server, &phone.refresh_token).await;
    sqlx::query("UPDATE refresh_tokens SET expires_at = 1 WHERE family_id = ?")
        .bind(phones.to_vec())
        .execute(&server.state.db.write)
        .await
        .unwrap();

    let listed = list(&server, &computer.access_token).await;
    assert_eq!(listed.len(), 2, "{listed:?}");
    assert_ne!(listed[1].id, phones);
    assert_eq!(listed[1].device, Some(DeviceKind::Iphone));
    assert_eq!(
        end(&server, &computer.access_token, listed[1].id)
            .await
            .status(),
        204
    );
    assert_eq!(refresh_status(&server, &window).await, 401);
}

// --- tokens that name no sign-in -------------------------------------------------

/// Servers before this minted access tokens that don't say which sign-in
/// they're from, so ending one couldn't reach them. They're refused at every
/// door, whatever time they have left, and an app renews a token that's
/// refused.
#[tokio::test]
async fn a_token_that_names_no_sign_in_is_refused_at_every_door() {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    let (_ws, session) = connect(&server, &host.access_token).await;
    let key = server.state.config.data_dir.join("jwt_ed25519.pk8");
    let now = linger_server::db::now_ms() / 1000;
    let before = jsonwebtoken::encode(
        &jsonwebtoken::Header::new(jsonwebtoken::Algorithm::EdDSA),
        &json!({ "sub": host.user.id, "iat": now, "exp": now + 900, "gen": 0 }),
        &jsonwebtoken::EncodingKey::from_ed_der(&std::fs::read(key).unwrap()),
    )
    .unwrap();

    assert!(!works(&server, &before).await);
    let identify = json!({ "op": "identify", "d": { "token": before, "client": "test/0" } });
    for first in [identify, resume(&before, &session)] {
        assert_signed_out(&mut opened(&server, first).await).await;
    }
    // What the app does about it.
    let renewed = refresh(&server, &host.refresh_token, None).await;
    assert!(works(&server, &renewed.access_token).await);
}

// --- resuming as another sign-in --------------------------------------------------

/// A session is resumed only by the sign-in that opened it. Another of the same
/// person's devices is told it's gone, as for anybody's, and the one that has it
/// keeps it, so signing either out closes what that one has open and no more.
#[tokio::test]
async fn a_session_is_resumed_only_by_the_sign_in_that_opened_it() {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    let computer = join_member(&server, &host.access_token, "sam").await;
    let phone = sign_in_on(&server, "sam", "android").await;
    let phones = own_id(&server, &phone.access_token).await;
    let (mut on_computer, session) = connect(&server, &computer.access_token).await;

    let mut ws = opened(&server, resume(&phone.access_token, &session)).await;
    let told = wait_for(&mut ws, "invalid_session").await;
    assert_eq!(told["d"]["reason"], "expired");
    assert_connected(&mut on_computer).await;

    assert_eq!(
        end(&server, &computer.access_token, phones).await.status(),
        204
    );
    assert_connected(&mut on_computer).await;
    drop(on_computer);
    let mut ws = opened(&server, resume(&computer.access_token, &session)).await;
    wait_for(&mut ws, "resumed").await;
}

/// A sign-in that has ended, or another person's, resumes nobody's session,
/// and asking doesn't take it from the sign-in that has it: ending that one
/// still closes it.
#[tokio::test]
async fn a_refused_resume_leaves_the_session_where_it_was() {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    let computer = join_member(&server, &host.access_token, "sam").await;
    let ended = sign_in(&server, "sam").await;
    logout(&server, &ended.refresh_token).await;
    let phone = sign_in_on(&server, "sam", "android").await;
    let phones = own_id(&server, &phone.access_token).await;
    let (mut on_phone, session) = connect(&server, &phone.access_token).await;

    for (token, reason) in [
        (&ended.access_token, "unauthenticated"),
        (&host.access_token, "expired"),
    ] {
        let mut ws = opened(&server, resume(token, &session)).await;
        let told = wait_for(&mut ws, "invalid_session").await;
        assert_eq!(told["d"]["reason"], reason);
    }
    assert_connected(&mut on_phone).await;
    assert_eq!(
        end(&server, &computer.access_token, phones).await.status(),
        204
    );
    assert_signed_out(&mut on_phone).await;
}
