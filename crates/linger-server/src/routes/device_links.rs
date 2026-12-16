//! Add Another Device (PROTOCOL §2, SPEC §4.23, #1086): getting Linger onto a
//! new device from one that's signed in, with no address, username or password
//! to remember. What a code can do, and what becomes of it, is
//! `crate::device_links`; this is who may ask.
//!
//! The device that's signed in always shows the code and the new one always
//! reads it. The other way round, where a new device shows one and a signed-in
//! person is asked to enter it, is how people get talked into letting a
//! stranger in.

use axum::extract::State;
use axum::http::request::Parts;
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use linger_core::limits::{RATE_DEVICE_LINK_CLAIM, RATE_DEVICE_LINK_CREATE};
use linger_core::wire::{
    AnswerDeviceLinkRequest, ClaimDeviceLinkRequest, DeviceLink, DeviceLinkClaim, DeviceLinkState,
    DeviceLinkWait, ErrorCode, WaitDeviceLinkRequest,
};

use crate::auth::{self, AuthedUser, Proof};
use crate::db::now_ms;
use crate::device_links::{self, Maker, Unusable};
use crate::error::{wait_in_words, ApiError};
use crate::state::AppState;
use crate::{ratelimit, repo};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/me/device-link", post(make).get(mine).delete(stop))
        .route("/auth/device-link/answer", post(answer))
        .route("/auth/device-link/claim", post(claim))
        .route("/auth/device-link/wait", post(wait))
}

fn asking(auth: &AuthedUser) -> Maker {
    Maker {
        user_id: auth.id,
        sign_in: auth.sign_in,
    }
}

/// `POST /me/device-link`: a code for your own account. An access token is
/// enough, because a code lets nobody in: that takes the yes.
async fn make(
    State(state): State<AppState>,
    auth: AuthedUser,
) -> Result<Json<DeviceLink>, ApiError> {
    if let Err(retry) = state
        .limiter
        .check(&format!("device-link:{}", auth.id), RATE_DEVICE_LINK_CREATE)
    {
        return Err(ApiError::rate_limited_with(
            retry,
            format!(
                "You've made a lot of codes in the last hour. Try again in {}.",
                wait_in_words(retry)
            ),
        ));
    }
    Ok(Json(state.device_links.make(asking(&auth), now_ms()).await))
}

/// `GET /me/device-link`: whether anything has used it. Settings asks every
/// couple of seconds while it shows a code, so it reads memory and nothing
/// else, and no limit counts it.
async fn mine(State(state): State<AppState>, auth: AuthedUser) -> Json<DeviceLinkState> {
    Json(state.device_links.state(asking(&auth), now_ms()).await)
}

/// `DELETE /me/device-link`: stop showing it, and it stops working. Fine to
/// ask when there's none.
async fn stop(State(state): State<AppState>, auth: AuthedUser) -> StatusCode {
    state.device_links.stop(asking(&auth)).await;
    StatusCode::NO_CONTENT
}

fn unusable(why: Unusable) -> ApiError {
    let (status, code, message) = match why {
        Unusable::Invalid => (
            StatusCode::UNPROCESSABLE_ENTITY,
            ErrorCode::DeviceLinkInvalid,
            "That code doesn't work any more. Make a new one on your other device.",
        ),
        Unusable::Used => (
            StatusCode::CONFLICT,
            ErrorCode::DeviceLinkUsed,
            "Something else has used that code already. On your other device, press \
             Don't allow, then make a new code.",
        ),
        Unusable::NobodyYet => {
            return ApiError::conflict("No device has used that code yet.");
        }
        Unusable::AlreadyIn => {
            return ApiError::conflict(
                "That device is in already. You can sign it out under Where You're Signed In.",
            );
        }
    };
    ApiError {
        status,
        code,
        message: message.into(),
        retry_after_ms: None,
    }
}

/// `POST /auth/device-link/answer`: the yes or no. The refresh token says who's
/// answering, and it has to be from the sign-in that made the code: the person
/// is looking at that device, where the question and the number are.
async fn answer(
    State(state): State<AppState>,
    Json(req): Json<AnswerDeviceLinkRequest>,
) -> Result<StatusCode, ApiError> {
    let maker = match auth::prove(&state.db.read, &req.refresh_token).await? {
        Proof::Good { user_id, sign_in } => Maker { user_id, sign_in },
        Proof::Rejected => return Err(ApiError::unauthenticated()),
        Proof::Spent { user_id, sign_in } => {
            return Err(super::auth::replayed(&state, user_id, sign_in).await)
        }
    };
    state
        .device_links
        .answer(maker, &req.code, req.allow, now_ms())
        .await
        .map_err(unusable)?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /auth/device-link/claim`: a new device using a code, with no sign-in.
/// It's told the number the other device is showing, and whose account this
/// is, and it's let into nothing. It makes its own ticket, so one that asks
/// again after a lost reply isn't taken for somebody else.
async fn claim(
    State(state): State<AppState>,
    parts: Parts,
    Json(req): Json<ClaimDeviceLinkRequest>,
) -> Result<Json<DeviceLinkClaim>, ApiError> {
    // Before the code is looked at: this is the brake on guessing one.
    let ip = ratelimit::address_key(&auth::client_ip(&parts, &state.config.trusted_proxies));
    if let Err(retry) = state
        .limiter
        .check(&format!("device-link-claim:{ip}"), RATE_DEVICE_LINK_CLAIM)
    {
        return Err(ApiError::rate_limited_with(
            retry,
            format!(
                "Too many codes tried from your network in the last minute. Try again in {}.",
                wait_in_words(retry)
            ),
        ));
    }

    let now = now_ms();
    if !device_links::is_ticket(&req.ticket) {
        return Err(ApiError::validation(
            "A ticket is 32 random bytes, as 64 hex characters.",
        ));
    }
    let links = &state.device_links;
    let (maker, told) = links
        .maker(&req.code, &req.ticket, now)
        .await
        .map_err(unusable)?;
    // The device that used it, asking again because the reply was lost. What
    // has become of the code since is for `wait` to say.
    if let Some(told) = told {
        return Ok(Json(told));
    }
    let (going, username) = {
        let mut conn = state.db.read.acquire().await?;
        let going = repo::sign_ins::is_live(&mut conn, maker.user_id, maker.sign_in, now).await?;
        let username: Option<String> = sqlx::query_scalar(
            "SELECT username FROM users WHERE id = ? AND deactivated_at IS NULL",
        )
        .bind(maker.user_id.to_vec())
        .fetch_optional(&mut *conn)
        .await?;
        (going, username)
    };
    // The device that made it was signed out, so nobody's left to say yes, and
    // whose it was is nobody's business.
    let Some(username) = username.filter(|_| going) else {
        links.stop(maker).await;
        return Err(unusable(Unusable::Invalid));
    };
    let server_name: Option<String> =
        sqlx::query_scalar("SELECT value FROM server_config WHERE key = 'name'")
            .fetch_optional(&state.db.read)
            .await?;

    let server_name = server_name.unwrap_or_else(|| "a Linger server".into());
    links
        .claim(
            &req.code,
            &req.ticket,
            req.device,
            (server_name, username),
            now_ms(),
        )
        .await
        .map(Json)
        .map_err(unusable)
}

/// `POST /auth/device-link/wait`: has anybody said yes? The ticket is 256
/// random bits, so there's nothing to guess and no limit on asking.
async fn wait(
    State(state): State<AppState>,
    Json(req): Json<WaitDeviceLinkRequest>,
) -> Result<Json<DeviceLinkWait>, ApiError> {
    device_links::wait(&state, &req.ticket).await.map(Json)
}
