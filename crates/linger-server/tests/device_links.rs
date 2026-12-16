//! Add Another Device (#1086, PROTOCOL §2): a device that's signed in makes a
//! code, a new one uses it, and nothing happens until the first says yes.
//! Most of this is about who doesn't get in.

mod common;

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use common::{bootstrap_host, join_member, sign_in, spawn_server, TestServer};
use linger_core::wire::{
    AuthResponse, DeviceKind, DeviceLink, DeviceLinkClaim, DeviceLinkState, DeviceLinkWait,
    ErrorCode, ErrorEnvelope, SignIns,
};
use linger_server::auth;
use linger_server::device_links;
use serde_json::{json, Value};

const PASSWORD: &str = "a perfectly fine password";

fn http() -> reqwest::Client {
    reqwest::Client::new()
}

async fn post(server: &TestServer, path: &str, body: Value) -> reqwest::Response {
    http()
        .post(server.url(path))
        .json(&body)
        .send()
        .await
        .unwrap()
}

async fn ok<T: serde::de::DeserializeOwned>(resp: reqwest::Response) -> T {
    let status = resp.status();
    let text = resp.text().await.unwrap();
    assert_eq!(status, 200, "{text}");
    serde_json::from_str(&text).unwrap()
}

/// The status and code of a refusal.
async fn refusal(resp: reqwest::Response) -> (u16, ErrorCode) {
    let status = resp.status().as_u16();
    (
        status,
        resp.json::<ErrorEnvelope>().await.unwrap().error.code,
    )
}

async fn make(server: &TestServer, device: &AuthResponse) -> DeviceLink {
    let resp = http()
        .post(server.url("/me/device-link"))
        .bearer_auth(&device.access_token)
        .send();
    ok(resp.await.unwrap()).await
}

async fn state(server: &TestServer, device: &AuthResponse) -> DeviceLinkState {
    let resp = http()
        .get(server.url("/me/device-link"))
        .bearer_auth(&device.access_token)
        .send();
    ok(resp.await.unwrap()).await
}

async fn stop(server: &TestServer, device: &AuthResponse) {
    let resp = http()
        .delete(server.url("/me/device-link"))
        .bearer_auth(&device.access_token)
        .send();
    assert_eq!(resp.await.unwrap().status(), 204);
}

/// What a new device makes for itself: 64 hex characters nobody else has.
fn new_ticket() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    format!("{:064x}", NEXT.fetch_add(1, Ordering::Relaxed))
}

async fn claim_with(server: &TestServer, code: &str, ticket: &str) -> reqwest::Response {
    let body = json!({ "code": code, "ticket": ticket, "device": "iphone" });
    post(server, "/auth/device-link/claim", body).await
}

/// A device that hasn't asked before tries a code.
async fn try_claim(server: &TestServer, code: &str) -> reqwest::Response {
    claim_with(server, code, &new_ticket()).await
}

/// A device that has used a code: its ticket, and what it was told.
struct Claimed {
    ticket: String,
    told: DeviceLinkClaim,
}

impl std::ops::Deref for Claimed {
    type Target = DeviceLinkClaim;
    fn deref(&self) -> &DeviceLinkClaim {
        &self.told
    }
}

async fn claim(server: &TestServer, code: &str) -> Claimed {
    let ticket = new_ticket();
    let told = ok(claim_with(server, code, &ticket).await).await;
    Claimed { ticket, told }
}

async fn try_answer(
    server: &TestServer,
    device: &AuthResponse,
    code: &str,
    allow: bool,
) -> reqwest::Response {
    let body = json!({ "refresh_token": device.refresh_token, "code": code, "allow": allow });
    post(server, "/auth/device-link/answer", body).await
}

async fn answer(server: &TestServer, device: &AuthResponse, code: &str, allow: bool) {
    let resp = try_answer(server, device, code, allow).await;
    let status = resp.status();
    assert_eq!(status, 204, "{}", resp.text().await.unwrap());
}

async fn wait(server: &TestServer, ticket: &str) -> DeviceLinkWait {
    ok(post(
        server,
        "/auth/device-link/wait",
        json!({ "ticket": ticket }),
    )
    .await)
    .await
}

/// The sign-in a ticket got, or a failed test.
async fn let_in(server: &TestServer, ticket: &str) -> AuthResponse {
    match wait(server, ticket).await {
        DeviceLinkWait::In { auth } => *auth,
        other => panic!("not in: {other:?}"),
    }
}

async fn assert_gone(server: &TestServer, ticket: &str, why: &str) {
    let said = wait(server, ticket).await;
    assert!(matches!(said, DeviceLinkWait::Gone), "{why}: {said:?}");
}

/// Whether an access token still works.
async fn works(server: &TestServer, token: &str) -> bool {
    let resp = http().get(server.url("/me")).bearer_auth(token).send();
    match resp.await.unwrap().status().as_u16() {
        200 => true,
        401 => false,
        other => panic!("GET /me answered {other}"),
    }
}

/// Whether a refresh token still does, spending it.
async fn renews(server: &TestServer, token: &str) -> bool {
    let body = json!({ "refresh_token": token });
    match post(server, "/auth/refresh", body).await.status().as_u16() {
        200 => true,
        401 => false,
        other => panic!("POST /auth/refresh answered {other}"),
    }
}

/// How many sign-ins this account has ever had, ended ones too.
async fn ever_signed_in(server: &TestServer, who: &AuthResponse) -> i64 {
    sqlx::query_scalar("SELECT COUNT(DISTINCT family_id) FROM refresh_tokens WHERE user_id = ?")
        .bind(who.user.id.to_vec())
        .fetch_one(&server.state.db.read)
        .await
        .unwrap()
}

/// A server, its host, and a member with one sign-in.
async fn with_member() -> (TestServer, AuthResponse, AuthResponse) {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    let maya = join_member(&server, &host.access_token, "maya").await;
    (server, host, maya)
}

async fn sign_out(server: &TestServer, device: &AuthResponse) {
    let body = json!({ "refresh_token": device.refresh_token });
    assert_eq!(post(server, "/auth/logout", body).await.status(), 204);
}

async fn change_password(server: &TestServer, device: &AuthResponse) -> AuthResponse {
    let resp = http()
        .patch(server.url("/me/password"))
        .bearer_auth(&device.access_token)
        .json(&json!({ "current_password": PASSWORD, "new_password": "another fine password" }))
        .send();
    ok(resp.await.unwrap()).await
}

async fn remove(server: &TestServer, host: &AuthResponse, who: &AuthResponse) {
    let resp = http()
        .post(server.url(&format!("/users/{}/remove", who.user.id)))
        .bearer_auth(&host.access_token)
        .send();
    let resp = resp.await.unwrap();
    assert!(resp.status().is_success(), "{}", resp.text().await.unwrap());
}

// --- the way through ----------------------------------------------------------

#[tokio::test]
async fn a_new_device_gets_a_sign_in_of_its_own_once_the_other_says_yes() {
    let (server, _host, maya) = with_member().await;
    let link = make(&server, &maya).await;
    assert_eq!(state(&server, &maya).await, DeviceLinkState::Waiting);

    // Typed as it's shown, in capitals, as a phone's keyboard might.
    let (first, rest) = link.code.split_at(4);
    let typed = format!("{first}-{rest}").to_uppercase();
    let claimed = claim(&server, &typed).await;
    assert_eq!(claimed.username, "maya");
    assert_eq!(claimed.server_name, "test server");
    assert_eq!(claimed.expires_at, link.expires_at);
    assert!((10..=99).contains(&claimed.number), "{}", claimed.number);
    assert_eq!(
        state(&server, &maya).await,
        DeviceLinkState::Asked {
            device: DeviceKind::Iphone,
            number: claimed.number,
        }
    );
    let said = wait(&server, &claimed.ticket).await;
    assert!(matches!(said, DeviceLinkWait::Waiting), "{said:?}");
    assert_eq!(
        ever_signed_in(&server, &maya).await,
        1,
        "not before the yes"
    );

    answer(&server, &maya, &link.code, true).await;
    assert_eq!(state(&server, &maya).await, DeviceLinkState::Approved);
    let phone = let_in(&server, &claimed.ticket).await;
    assert_eq!(state(&server, &maya).await, DeviceLinkState::In);
    assert_eq!(phone.user.id, maya.user.id);

    // It's one of maya's sign-ins like any other, and says what it is.
    let resp = http()
        .get(server.url("/me/sign-ins"))
        .bearer_auth(&phone.access_token)
        .send();
    let listed: SignIns = ok(resp.await.unwrap()).await;
    assert_eq!(listed.sign_ins.len(), 2);
    assert_eq!(listed.sign_ins[0].device, Some(DeviceKind::Iphone));

    // Nothing else was signed out, and the yes spent nothing.
    assert!(works(&server, &maya.access_token).await);
    assert!(renews(&server, &maya.refresh_token).await);
    assert!(renews(&server, &phone.refresh_token).await);
}

#[tokio::test]
async fn the_host_can_add_a_device_to_their_own_account() {
    let server = spawn_server().await;
    let host = bootstrap_host(&server).await;
    let link = make(&server, &host).await;
    let claimed = claim(&server, &link.code).await;
    answer(&server, &host, &link.code, true).await;
    let phone = let_in(&server, &claimed.ticket).await;
    assert!(phone.user.is_host);
    assert!(works(&server, &phone.access_token).await);
}

// --- one use ------------------------------------------------------------------

#[tokio::test]
async fn of_two_people_using_one_code_at_once_one_gets_it_and_the_other_is_told() {
    let (server, _host, maya) = with_member().await;
    let link = make(&server, &maya).await;

    let tries = (0..9).map(|_| async {
        let ticket = new_ticket();
        let resp = claim_with(&server, &link.code, &ticket).await;
        (ticket, resp)
    });
    let mut tickets = Vec::new();
    for (ticket, resp) in futures_util::future::join_all(tries).await {
        if resp.status() == 200 {
            let told = resp.json().await.unwrap();
            tickets.push(Claimed { ticket, told });
        } else {
            assert_eq!(refusal(resp).await, (409, ErrorCode::DeviceLinkUsed));
        }
    }
    assert_eq!(tickets.len(), 1, "one claim, ever");

    // The question is about the one that has it, by its number.
    let asked = state(&server, &maya).await;
    let DeviceLinkState::Asked { number, .. } = asked else {
        panic!("{asked:?}");
    };
    assert_eq!(number, tickets[0].number);

    // And the one that lost hears the same after a yes, a pickup and a no.
    answer(&server, &maya, &link.code, true).await;
    let_in(&server, &tickets[0].ticket).await;
    let late = refusal(try_claim(&server, &link.code).await).await;
    assert_eq!(late, (409, ErrorCode::DeviceLinkUsed));
}

/// A phone whose signal went as the reply came back asks again, and mustn't be
/// told that somebody else has its code.
#[tokio::test]
async fn a_lost_reply_is_given_again_to_the_same_ticket_and_to_no_other() {
    for allow in [true, false] {
        // One each, or the claims would meet the limit on guessing.
        let (server, _host, maya) = with_member().await;
        let link = make(&server, &maya).await;
        let ticket = new_ticket();
        // However many ask, and at once.
        let asks = (0..4)
            .map(|_| async { ok::<Value>(claim_with(&server, &link.code, &ticket).await).await });
        let told = futures_util::future::join_all(asks).await;
        assert!(told.iter().all(|one| *one == told[0]), "{told:?}");
        let same = || async {
            let again: Value = ok(claim_with(&server, &link.code, &ticket).await).await;
            assert_eq!(again, told[0], "the same number and all");
            let other = refusal(try_claim(&server, &link.code).await).await;
            assert_eq!(other, (409, ErrorCode::DeviceLinkUsed));
        };
        let number = u8::try_from(told[0]["number"].as_u64().unwrap()).unwrap();
        let asked = DeviceLinkState::Asked {
            device: DeviceKind::Iphone,
            number,
        };
        assert_eq!(state(&server, &maya).await, asked);

        answer(&server, &maya, &link.code, allow).await;
        same().await;
        if allow {
            let_in(&server, &ticket).await;
            same().await;
        } else {
            let said = wait(&server, &ticket).await;
            assert!(matches!(said, DeviceLinkWait::Refused), "{said:?}");
        }
        let sign_ins = if allow { 2 } else { 1 };
        assert_eq!(ever_signed_in(&server, &maya).await, sign_ins);
    }
}

#[tokio::test]
async fn a_ticket_somebody_could_guess_is_refused_and_the_code_isnt_spent() {
    let (server, _host, maya) = with_member().await;
    let link = make(&server, &maya).await;
    let short = "a".repeat(63);
    let long = "a".repeat(65);
    let not_hex = "z".repeat(64);
    for ticket in ["", "1", &short, &long, &not_hex] {
        let said = refusal(claim_with(&server, &link.code, ticket).await).await;
        assert_eq!(said, (422, ErrorCode::ValidationFailed), "{ticket}");
    }
    assert_eq!(state(&server, &maya).await, DeviceLinkState::Waiting);
    claim(&server, &link.code).await;
}

#[tokio::test]
async fn a_code_that_never_was_lets_nobody_in() {
    let (server, _host, maya) = with_member().await;
    let link = make(&server, &maya).await;
    for made_up in ["k7qfm2xd", "", "nope", "../../me", &"k7qf".repeat(40)] {
        let said = refusal(try_claim(&server, made_up).await).await;
        assert_eq!(said, (422, ErrorCode::DeviceLinkInvalid), "{made_up}");
    }
    assert_gone(&server, "no such ticket", "a made-up ticket").await;
    assert_gone(&server, &link.code, "a code isn't a ticket").await;
    assert_eq!(state(&server, &maya).await, DeviceLinkState::Waiting);
}

// --- the yes ------------------------------------------------------------------

#[tokio::test]
async fn a_yes_before_anybody_asked_lets_nobody_in() {
    let (server, _host, maya) = with_member().await;
    let link = make(&server, &maya).await;
    let early = refusal(try_answer(&server, &maya, &link.code, true).await).await;
    assert_eq!(early, (409, ErrorCode::Conflict));

    // It isn't kept for whoever comes next, either.
    let claimed = claim(&server, &link.code).await;
    let said = wait(&server, &claimed.ticket).await;
    assert!(matches!(said, DeviceLinkWait::Waiting), "{said:?}");
    assert_eq!(ever_signed_in(&server, &maya).await, 1);
}

#[tokio::test]
async fn only_the_sign_in_that_made_a_code_can_answer_for_it_or_watch_it() {
    let (server, host, maya) = with_member().await;
    let laptop = sign_in(&server, "maya").await;
    let sam = join_member(&server, &host.access_token, "sam").await;
    let link = make(&server, &maya).await;
    let claimed = claim(&server, &link.code).await;

    for (other, who) in [
        (&laptop, "maya's laptop"),
        (&sam, "sam"),
        (&host, "the host"),
    ] {
        assert_eq!(state(&server, other).await, DeviceLinkState::Gone, "{who}");
        for allow in [true, false] {
            let said = refusal(try_answer(&server, other, &link.code, allow).await).await;
            assert_eq!(said, (422, ErrorCode::DeviceLinkInvalid), "{who}");
        }
        // Nor does making or stopping one of their own touch it.
        make(&server, other).await;
        stop(&server, other).await;
    }
    let said = wait(&server, &claimed.ticket).await;
    assert!(matches!(said, DeviceLinkWait::Waiting), "{said:?}");

    answer(&server, &maya, &link.code, true).await;
    let_in(&server, &claimed.ticket).await;
}

#[tokio::test]
async fn a_yes_takes_the_refresh_token_and_a_spent_one_ends_its_sign_in() {
    let (server, _host, maya) = with_member().await;
    let link = make(&server, &maya).await;
    let claimed = claim(&server, &link.code).await;

    // A leaked access token isn't enough.
    let body = json!({ "refresh_token": maya.access_token, "code": link.code, "allow": true });
    let resp = post(&server, "/auth/device-link/answer", body).await;
    assert_eq!(refusal(resp).await, (401, ErrorCode::Unauthenticated));

    // A spent refresh token turning up is a stolen one, here as at a refresh.
    assert!(renews(&server, &maya.refresh_token).await);
    let resp = try_answer(&server, &maya, &link.code, true).await;
    assert_eq!(refusal(resp).await, (401, ErrorCode::Unauthenticated));
    assert!(!works(&server, &maya.access_token).await, "signed out");
    assert_gone(&server, &claimed.ticket, "its maker is signed out").await;
    assert_eq!(ever_signed_in(&server, &maya).await, 1);
}

#[tokio::test]
async fn a_no_lets_nobody_in_and_is_final() {
    let (server, _host, maya) = with_member().await;
    let link = make(&server, &maya).await;
    let claimed = claim(&server, &link.code).await;
    answer(&server, &maya, &link.code, false).await;
    // Pressed twice, or sent again after an answer was lost.
    answer(&server, &maya, &link.code, false).await;

    let said = wait(&server, &claimed.ticket).await;
    assert!(matches!(said, DeviceLinkWait::Refused), "{said:?}");
    assert_eq!(state(&server, &maya).await, DeviceLinkState::Gone);
    let changed = refusal(try_answer(&server, &maya, &link.code, true).await).await;
    assert_eq!(changed, (422, ErrorCode::DeviceLinkInvalid));
    let again = refusal(try_claim(&server, &link.code).await).await;
    assert_eq!(again, (409, ErrorCode::DeviceLinkUsed));
    assert_eq!(ever_signed_in(&server, &maya).await, 1);
}

#[tokio::test]
async fn a_no_after_the_yes_counts_until_the_device_is_in() {
    let (server, _host, maya) = with_member().await;
    let link = make(&server, &maya).await;
    let claimed = claim(&server, &link.code).await;
    answer(&server, &maya, &link.code, true).await;
    answer(&server, &maya, &link.code, true).await;
    answer(&server, &maya, &link.code, false).await;
    let said = wait(&server, &claimed.ticket).await;
    assert!(matches!(said, DeviceLinkWait::Refused), "{said:?}");
    assert_eq!(ever_signed_in(&server, &maya).await, 1);

    let link = make(&server, &maya).await;
    let claimed = claim(&server, &link.code).await;
    answer(&server, &maya, &link.code, true).await;
    let phone = let_in(&server, &claimed.ticket).await;
    answer(&server, &maya, &link.code, true).await;
    let late = refusal(try_answer(&server, &maya, &link.code, false).await).await;
    assert_eq!(late, (409, ErrorCode::Conflict), "too late, and it says so");
    assert!(works(&server, &phone.access_token).await);
}

// --- picking the sign-in up ---------------------------------------------------

#[tokio::test]
async fn an_answer_lost_on_the_way_is_given_again() {
    let (server, _host, maya) = with_member().await;
    let link = make(&server, &maya).await;
    let claimed = claim(&server, &link.code).await;
    answer(&server, &maya, &link.code, true).await;

    // However many ask, and at once: one sign-in between them.
    let asks = (0..8).map(|_| let_in(&server, &claimed.ticket));
    let phones = futures_util::future::join_all(asks).await;
    let again = let_in(&server, &claimed.ticket).await;
    for phone in &phones {
        assert_eq!(phone.refresh_token, again.refresh_token);
        assert_eq!(phone.access_token, again.access_token);
    }
    assert_eq!(ever_signed_in(&server, &maya).await, 2);

    // Its maker's next code doesn't take it away.
    make(&server, &maya).await;
    assert_eq!(state(&server, &maya).await, DeviceLinkState::Waiting);
    let after = let_in(&server, &claimed.ticket).await;
    assert_eq!(after.refresh_token, again.refresh_token);

    // Signing that device out does: there's nothing left to hand over.
    sign_out(&server, &again).await;
    assert_gone(&server, &claimed.ticket, "its own sign-in has ended").await;
}

/// Ask with a ticket while something else has the database's one writer, and
/// come back once the request has got as far as waiting for it: past the early
/// look at whether the maker is still signed in, and not past the real one.
async fn held_up(
    server: &TestServer,
    ticket: &str,
) -> (
    sqlx::Transaction<'static, sqlx::Sqlite>,
    tokio::task::JoinHandle<DeviceLinkWait>,
) {
    let writer = server.state.db.write.begin().await.unwrap();
    let (state, ticket) = (server.state.clone(), ticket.to_owned());
    let asking = tokio::spawn(async move { device_links::wait(&state, &ticket).await.unwrap() });
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!asking.is_finished(), "waiting for the writer");
    (writer, asking)
}

#[tokio::test]
async fn a_device_that_hangs_up_while_its_sign_in_is_written_finds_it_waiting() {
    let (server, _host, maya) = with_member().await;
    let link = make(&server, &maya).await;
    let claimed = claim(&server, &link.code).await;
    answer(&server, &maya, &link.code, true).await;

    let (writer, asking) = held_up(&server, &claimed.ticket).await;
    // What the server does to a request whose phone went away.
    asking.abort();
    assert!(asking.await.unwrap_err().is_cancelled());
    writer.rollback().await.unwrap();

    tokio::time::timeout(Duration::from_secs(5), async {
        while state(&server, &maya).await != DeviceLinkState::In {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("carried on without the request");
    let phone = let_in(&server, &claimed.ticket).await;
    assert!(works(&server, &phone.access_token).await);
    assert_eq!(ever_signed_in(&server, &maya).await, 2, "and only the one");
}

#[tokio::test]
async fn a_new_code_or_stopping_takes_back_a_yes_that_wasnt_used() {
    let (server, _host, maya) = with_member().await;
    for stopped in [false, true] {
        let link = make(&server, &maya).await;
        let claimed = claim(&server, &link.code).await;
        answer(&server, &maya, &link.code, true).await;
        // At the worst moment: its sign-in is about to be written.
        let (writer, asking) = held_up(&server, &claimed.ticket).await;
        if stopped {
            stop(&server, &maya).await;
            assert_eq!(state(&server, &maya).await, DeviceLinkState::Gone);
        } else {
            make(&server, &maya).await;
            assert_eq!(state(&server, &maya).await, DeviceLinkState::Waiting);
        }
        writer.rollback().await.unwrap();
        let said = asking.await.unwrap();
        assert!(matches!(said, DeviceLinkWait::Gone), "{said:?}");
        assert_gone(&server, &claimed.ticket, "and later").await;
        let old = refusal(try_claim(&server, &link.code).await).await;
        assert_eq!(old, (422, ErrorCode::DeviceLinkInvalid));
    }
    assert_eq!(ever_signed_in(&server, &maya).await, 1);
}

#[tokio::test]
async fn a_no_as_the_sign_in_is_written_still_counts() {
    let (server, _host, maya) = with_member().await;
    let link = make(&server, &maya).await;
    let claimed = claim(&server, &link.code).await;
    answer(&server, &maya, &link.code, true).await;
    let (writer, asking) = held_up(&server, &claimed.ticket).await;
    answer(&server, &maya, &link.code, false).await;
    writer.rollback().await.unwrap();
    let said = asking.await.unwrap();
    assert!(matches!(said, DeviceLinkWait::Refused), "{said:?}");
    assert_eq!(ever_signed_in(&server, &maya).await, 1);
}

// --- the maker's own sign-in ending -------------------------------------------

/// What ends the sign-in that made a code.
#[derive(Debug, Clone, Copy)]
enum Ended {
    SignedOut,
    PasswordChanged,
    Removed,
}

const ENDINGS: [Ended; 3] = [Ended::SignedOut, Ended::PasswordChanged, Ended::Removed];

#[tokio::test]
async fn a_code_ends_with_the_sign_in_that_made_it_however_far_it_got() {
    for how in ENDINGS {
        for (used, said_yes) in [(false, false), (true, false), (true, true)] {
            let why = format!("{how:?}, used: {used}, said yes: {said_yes}");
            let (server, host, maya) = with_member().await;
            let link = make(&server, &maya).await;
            let ticket = if used {
                Some(claim(&server, &link.code).await.ticket)
            } else {
                None
            };
            if said_yes {
                answer(&server, &maya, &link.code, true).await;
            }
            let now_has = match how {
                Ended::SignedOut => {
                    sign_out(&server, &maya).await;
                    1
                }
                Ended::PasswordChanged => {
                    change_password(&server, &maya).await;
                    2
                }
                Ended::Removed => {
                    remove(&server, &host, &maya).await;
                    1
                }
            };
            match ticket {
                Some(ticket) => {
                    assert_gone(&server, &ticket, &why).await;
                    let yes = try_answer(&server, &maya, &link.code, true).await;
                    assert_eq!(
                        refusal(yes).await,
                        (401, ErrorCode::Unauthenticated),
                        "{why}"
                    );
                    assert_gone(&server, &ticket, &why).await;
                }
                None => {
                    let said = refusal(try_claim(&server, &link.code).await).await;
                    assert_eq!(said, (422, ErrorCode::DeviceLinkInvalid), "{why}");
                }
            }
            assert_eq!(ever_signed_in(&server, &maya).await, now_has, "{why}");
        }
    }
}

#[tokio::test]
async fn a_sign_in_being_written_as_its_maker_ends_is_not_written() {
    for how in ENDINGS {
        let (server, _host, maya) = with_member().await;
        let me = maya.user.id;
        let link = make(&server, &maya).await;
        let claimed = claim(&server, &link.code).await;
        answer(&server, &maya, &link.code, true).await;

        // The ending has the writer, and lands after the request looked and
        // before it writes.
        let (mut writer, asking) = held_up(&server, &claimed.ticket).await;
        match how {
            Ended::SignedOut => {
                sqlx::query("UPDATE refresh_tokens SET revoked_at = 1 WHERE user_id = ?")
                    .bind(me.to_vec())
                    .execute(&mut *writer)
                    .await
                    .unwrap();
            }
            Ended::PasswordChanged => auth::end_sign_ins(&mut writer, me, 1).await.unwrap(),
            Ended::Removed => {
                sqlx::query("UPDATE users SET deactivated_at = 1 WHERE id = ?")
                    .bind(me.to_vec())
                    .execute(&mut *writer)
                    .await
                    .unwrap();
            }
        }
        writer.commit().await.unwrap();

        let said = asking.await.unwrap();
        assert!(matches!(said, DeviceLinkWait::Gone), "{how:?}: {said:?}");
        assert_eq!(ever_signed_in(&server, &maya).await, 1, "{how:?}");
    }
}

#[tokio::test]
async fn a_password_change_and_a_pickup_at_once_never_leave_the_device_in() {
    // The change checks one password and hashes another before it writes, so
    // the pickup starts a little later each time, to land on either side.
    for later in 0..5 {
        let (server, _host, maya) = with_member().await;
        let link = make(&server, &maya).await;
        let claimed = claim(&server, &link.code).await;
        answer(&server, &maya, &link.code, true).await;
        let (said, mine) = tokio::join!(
            async {
                tokio::time::sleep(Duration::from_millis(later * 40)).await;
                wait(&server, &claimed.ticket).await
            },
            change_password(&server, &maya)
        );
        if let DeviceLinkWait::In { auth } = said {
            // It was first, so the change ended it with the rest.
            assert!(!works(&server, &auth.access_token).await);
            assert!(!renews(&server, &auth.refresh_token).await);
        }
        assert_gone(&server, &claimed.ticket, "either way").await;
        assert!(works(&server, &mine.access_token).await);
    }
}

#[tokio::test]
async fn once_in_a_device_outlives_the_one_that_let_it_in() {
    let (server, _host, maya) = with_member().await;
    let link = make(&server, &maya).await;
    let claimed = claim(&server, &link.code).await;
    answer(&server, &maya, &link.code, true).await;
    let phone = let_in(&server, &claimed.ticket).await;
    sign_out(&server, &maya).await;
    assert!(works(&server, &phone.access_token).await);
    let again = let_in(&server, &claimed.ticket).await;
    assert_eq!(again.refresh_token, phone.refresh_token);
}

// --- limits -------------------------------------------------------------------

#[tokio::test]
async fn watching_a_code_for_two_minutes_meets_no_limit_and_guessing_does() {
    let (server, host, maya) = with_member().await;
    let link = make(&server, &maya).await;
    // Every two seconds, as Settings asks, while the new device does too.
    let claimed = claim(&server, &link.code).await;
    for _ in 0..60 {
        let said = state(&server, &maya).await;
        assert!(matches!(said, DeviceLinkState::Asked { .. }), "{said:?}");
        wait(&server, &claimed.ticket).await;
    }

    for _ in 0..9 {
        assert_eq!(try_claim(&server, "k7qfm2xd").await.status(), 422);
    }
    let theirs = make(&server, &host).await;
    let resp = try_claim(&server, &theirs.code).await;
    assert_eq!(refusal(resp).await, (429, ErrorCode::RateLimited));
    let unused = state(&server, &host).await;
    assert_eq!(unused, DeviceLinkState::Waiting, "turned away, not used");
}

#[tokio::test]
async fn one_person_can_make_twenty_codes_an_hour() {
    let (server, host, maya) = with_member().await;
    for _ in 0..20 {
        make(&server, &maya).await;
    }
    let resp = http()
        .post(server.url("/me/device-link"))
        .bearer_auth(&maya.access_token)
        .send();
    assert_eq!(
        refusal(resp.await.unwrap()).await,
        (429, ErrorCode::RateLimited)
    );
    assert_eq!(
        state(&server, &maya).await,
        DeviceLinkState::Waiting,
        "the last one still works"
    );
    make(&server, &host).await;
}
