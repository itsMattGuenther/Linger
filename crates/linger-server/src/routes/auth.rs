//! Auth endpoints (PROTOCOL §2): register through an invite, login, rotating
//! refresh, logout, and the unauthenticated invite preview.

use std::sync::atomic::{AtomicI64, Ordering};

use axum::extract::{Path, State};
use axum::http::request::Parts;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use linger_core::gateway::ServerEvent;
use linger_core::limits::{ACCESS_TOKEN_TTL_SECS, RATE_LOGIN_PER_IP, RATE_SHARE_SIGN_IN};
use linger_core::wire::{
    AuthResponse, DeviceKind, ErrorCode, InvitePreview, LoginRequest, RefreshRequest,
    RefreshResponse, RegisterRequest, ShareSignInResponse,
};
use linger_core::{SignInId, UserId};
use sqlx::SqliteExecutor;

use crate::auth::{self, RefreshOutcome, ShareOutcome};
use crate::db::now_ms;
use crate::error::{wait_in_words, ApiError};
use crate::state::AppState;
use crate::{ratelimit, repo, validate};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/auth/register", post(register))
        .route("/auth/login", post(login))
        .route("/auth/refresh", post(refresh))
        .route("/auth/logout", post(logout))
        .route("/auth/share-sign-in", post(share_sign_in))
        .route("/auth/invite/{code}", get(invite_preview))
}

/// Mint a full auth response: a new sign-in, on the kind of device its app said
/// it is (#1085), with its first access and refresh tokens.
///
/// Also the answer to a password change (#496), which has just ended every
/// sign-in the account had: the generation is read here, after that commit, so
/// this token belongs to the new one.
pub async fn auth_response(
    state: &AppState,
    user_id: UserId,
    device: Option<DeviceKind>,
) -> Result<AuthResponse, ApiError> {
    let generation = auth::token_generation(&state.db.read, user_id).await?;
    let (sign_in, refresh_token) =
        auth::issue_refresh_family(&state.db.write, user_id, device).await?;
    let (access_token, _) = state.jwt.mint(user_id, generation, sign_in)?;
    let user = repo::users::expect(&state.db.read, user_id).await?;
    Ok(AuthResponse {
        access_token,
        refresh_token,
        expires_in: ACCESS_TOKEN_TTL_SECS,
        user,
    })
}

async fn register(
    State(state): State<AppState>,
    parts: Parts,
    Json(req): Json<RegisterRequest>,
) -> Result<Json<AuthResponse>, ApiError> {
    let ip = ratelimit::address_key(&auth::client_ip(&parts, &state.config.trusted_proxies));
    if let Some(per_hour) = state.config.signups_per_hour {
        if let Err(retry) = state
            .limiter
            .check(&format!("register:{ip}"), (per_hour, 3_600))
        {
            if TELL_HOST_SIGNUPS_PAUSED.due(now_ms()) {
                tracing::warn!("{}", signups_paused_for_the_host(per_hour));
            }
            return Err(signups_paused(retry));
        }
    }

    validate::username(&req.username)?;
    validate::display_name(&req.display_name)?;
    validate::password(&req.password)?;
    let code = req.invite_code.trim().to_lowercase();

    // The invite before the password (#495). Hashing is the expensive half of
    // signing up, about 19 MB and a core for a moment, and it used to come
    // first, so anybody with no invite at all could make the server do it on
    // demand. This read reserves nothing: the guarded UPDATE below still
    // decides who gets an invite's last use, and a hash refused while the
    // server is busy has spent no use at all.
    if let Some(refusal) = invite_refusal(&state.db.read, &code, now_ms()).await? {
        return Err(refusal);
    }

    let password_hash = state.passwords.hash(req.password).await?;
    let user_id = UserId::new();
    // Read after the hash, which may have waited for a turn: an invite that
    // ran out meanwhile has run out.
    let now = now_ms();

    let mut tx = state.db.write.begin().await.map_err(ApiError::from)?;

    // Atomic consume: the guarded UPDATE is the whole race-safety story, and
    // the surrounding transaction returns the use if the user insert fails.
    let consumed = sqlx::query(
        "UPDATE invites SET uses = uses + 1
         WHERE code = ? AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > ?)
           AND (max_uses IS NULL OR uses < max_uses)",
    )
    .bind(&code)
    .bind(now)
    .execute(&mut *tx)
    .await?
    .rows_affected();

    if consumed == 0 {
        // It was good a moment ago: somebody else got the last use while
        // this one hashed, or it expired or was revoked meanwhile.
        return Err(invite_refusal(&mut *tx, &code, now)
            .await?
            .unwrap_or_else(invite_invalid));
    }

    // After the invite, so somebody without one learns nothing about who is
    // here. Inside the transaction, so a refusal hands the use back (#574).
    repo::users::refuse_look_alike(&mut tx, req.display_name.trim(), None).await?;

    let inserted = sqlx::query(
        "INSERT INTO users (id, username, display_name, password_hash, is_host, created_at)
         VALUES (?, ?, ?, ?, 0, ?)",
    )
    .bind(user_id.to_vec())
    .bind(&req.username)
    .bind(req.display_name.trim())
    .bind(&password_hash)
    .bind(now)
    .execute(&mut *tx)
    .await;

    match inserted {
        Ok(_) => {
            // Somewhere to start on the palette other than everyone's gray.
            crate::repo::colors::assign_starting_color(&mut tx, user_id).await?;
            tx.commit().await.map_err(ApiError::from)?;
        }
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            return Err(ApiError::conflict("That username is taken."));
        }
        Err(e) => return Err(e.into()),
    }

    let response = auth_response(&state, user_id, req.device).await?;

    // Nothing else tells a connected client that this person exists: the roster
    // is built from the `users` list in `ready`, and their presence frames have
    // no card to land on. `user.update` is "here is this person, whether or not
    // you had them" (PROTOCOL §8) and the client's fold appends an unknown id,
    // so one announcement is the whole fix.
    state
        .gateway
        .publish(ServerEvent::UserUpdate(response.user.clone()));
    Ok(Json(response))
}

/// What somebody is told when their network has used up its sign-ups for
/// now (#538). It isn't anything they did: a crowd joining from one school,
/// office or phone network looks like this. So it says what is happening, when
/// to come back, and who can change it.
fn signups_paused(retry_after_ms: u64) -> ApiError {
    ApiError::rate_limited_with(
        retry_after_ms,
        format!(
            "Lots of people have joined from your network in the last hour, so this server \
             is pausing new sign-ups from it. Try again in {}. If your group is joining \
             together, the host can raise this limit.",
            wait_in_words(retry_after_ms)
        ),
    )
}

/// The host's half of [`signups_paused`]: the log line that says people
/// were turned away and which setting lets more in. Never the address.
fn signups_paused_for_the_host(per_hour: u32) -> String {
    format!(
        "Sign-ups from one network reached this server's limit of {per_hour} an hour \
         (LINGER_SIGNUPS_PER_HOUR), so somebody was told to try again later. If a group is \
         joining together from one place, raise LINGER_SIGNUPS_PER_HOUR in .env, or set it \
         to off, and run `docker compose up -d` (docs/host-guide.md, \"A big group joining \
         at once\"). The address isn't logged, and this is said at most once every 5 minutes."
    )
}

/// [`signups_paused_for_the_host`] is said at most this often. A crowd
/// turned away all evening is one fact for the host, not a line a minute.
const TELL_HOST_EVERY_MS: i64 = 5 * 60 * 1_000;

/// When the host was last told that sign-ups were paused.
static TELL_HOST_SIGNUPS_PAUSED: Sometimes = Sometimes::new(TELL_HOST_EVERY_MS);

/// Says yes at most once every `every_ms`, however many ask at once.
struct Sometimes {
    last: AtomicI64,
    every_ms: i64,
}

impl Sometimes {
    const fn new(every_ms: i64) -> Self {
        Self {
            last: AtomicI64::new(i64::MIN),
            every_ms,
        }
    }

    /// Whether it's time again at `now` (unix ms). Only one of several
    /// asking at the same moment is told yes.
    fn due(&self, now: i64) -> bool {
        let last = self.last.load(Ordering::SeqCst);
        now.saturating_sub(last) >= self.every_ms
            && self
                .last
                .compare_exchange(last, now, Ordering::SeqCst, Ordering::SeqCst)
                .is_ok()
    }
}

/// What somebody is told when their network has had its sign-in tries for
/// the minute: the brake on guessing passwords (ARCHITECTURE §7), not
/// something a host can raise, so it doesn't say anybody can.
pub(super) fn sign_ins_paused(retry_after_ms: u64) -> ApiError {
    ApiError::rate_limited_with(
        retry_after_ms,
        format!(
            "Too many sign-in tries from your network in the last minute. Try again in {}.",
            wait_in_words(retry_after_ms)
        ),
    )
}

/// Why `code` can't let anybody in at `now`, as the refusal to send, or
/// `None` when it can. An expired invite is said to be expired whatever else
/// is wrong with it, unless it was revoked; every other reason, a made-up
/// code included, is "isn't valid".
async fn invite_refusal<'e>(
    db: impl SqliteExecutor<'e>,
    code: &str,
    now: i64,
) -> Result<Option<ApiError>, ApiError> {
    // (expires_at, max_uses, uses, revoked_at)
    type InviteRow = (Option<i64>, Option<u32>, u32, Option<i64>);
    let row: Option<InviteRow> =
        sqlx::query_as("SELECT expires_at, max_uses, uses, revoked_at FROM invites WHERE code = ?")
            .bind(code)
            .fetch_optional(db)
            .await?;
    Ok(match row {
        None | Some((_, _, _, Some(_))) => Some(invite_invalid()),
        Some((Some(at), _, _, None)) if at <= now => Some(ApiError {
            status: StatusCode::UNPROCESSABLE_ENTITY,
            code: ErrorCode::InviteExpired,
            message: "That invite has expired.".into(),
            retry_after_ms: None,
        }),
        Some((_, Some(max), uses, None)) if uses >= max => Some(invite_invalid()),
        Some(_) => None,
    })
}

fn invite_invalid() -> ApiError {
    ApiError {
        status: StatusCode::UNPROCESSABLE_ENTITY,
        code: ErrorCode::InviteInvalid,
        message: "That invite isn't valid.".into(),
        retry_after_ms: None,
    }
}

/// A stable argon2 hash to verify against when the username doesn't exist, so
/// unknown-user and wrong-password take comparable time.
fn dummy_hash() -> &'static str {
    static DUMMY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    DUMMY.get_or_init(|| auth::hash_password_sync("dummy-timing-password").unwrap_or_default())
}

async fn login(
    State(state): State<AppState>,
    parts: Parts,
    Json(req): Json<LoginRequest>,
) -> Result<Json<AuthResponse>, ApiError> {
    let ip = ratelimit::address_key(&auth::client_ip(&parts, &state.config.trusted_proxies));
    if let Err(retry) = state
        .limiter
        .check(&format!("login:{ip}"), RATE_LOGIN_PER_IP)
    {
        return Err(sign_ins_paused(retry));
    }

    let row: Option<(Vec<u8>, String)> = sqlx::query_as(
        "SELECT id, password_hash FROM users
         WHERE username = ? AND deactivated_at IS NULL",
    )
    .bind(req.username.trim().to_lowercase())
    .fetch_optional(&state.db.read)
    .await?;

    let (user_id, hash) = match row {
        Some((id, hash)) => (
            Some(UserId::from_slice(&id).map_err(anyhow::Error::from)?),
            hash,
        ),
        None => (None, dummy_hash().to_string()),
    };

    let verified = !hash.is_empty() && state.passwords.verify(req.password, hash).await?;
    let Some(user_id) = user_id.filter(|_| verified) else {
        return Err(ApiError::unauthenticated_with(
            "That username and password don't match.",
        ));
    };

    sqlx::query("UPDATE users SET last_seen_at = ? WHERE id = ?")
        .bind(now_ms())
        .bind(user_id.to_vec())
        .execute(&state.db.write)
        .await?;

    auth_response(&state, user_id, req.device).await.map(Json)
}

async fn refresh(
    State(state): State<AppState>,
    Json(req): Json<RefreshRequest>,
) -> Result<Json<RefreshResponse>, ApiError> {
    match auth::rotate_refresh(&state.db.write, &req.refresh_token, req.device).await? {
        RefreshOutcome::Rotated {
            user_id,
            sign_in,
            generation,
            new_token,
        } => {
            let (access_token, _) = state.jwt.mint(user_id, generation, sign_in)?;
            Ok(Json(RefreshResponse {
                access_token,
                refresh_token: new_token,
                expires_in: ACCESS_TOKEN_TTL_SECS,
            }))
        }
        RefreshOutcome::Rejected => Err(ApiError::unauthenticated()),
        RefreshOutcome::Spent { user_id, sign_in } => Err(replayed(&state, user_id, sign_in).await),
    }
}

/// A used refresh token turned up again, so somebody may have stolen it: end
/// its sign-in, whoever holds the newer one, and answer as for any bad token.
pub(super) async fn replayed(state: &AppState, user_id: UserId, sign_in: SignInId) -> ApiError {
    match auth::sign_out(state, user_id, sign_in).await {
        Ok(going) => {
            // One that had ended already is a signed-out app finding out.
            if going {
                tracing::warn!("refresh token reuse detected; family revoked");
            }
            ApiError::unauthenticated()
        }
        Err(err) => err,
    }
}

/// A sign-in of its own for the iPhone's share window (PROTOCOL §2, #820),
/// asked for with the app's current refresh token, which isn't spent.
async fn share_sign_in(
    State(state): State<AppState>,
    Json(req): Json<RefreshRequest>,
) -> Result<Json<ShareSignInResponse>, ApiError> {
    // Counted once the token is proved, per person, so nobody can use up
    // somebody else's, and before the new family is written, so a refused
    // request stores nothing (#822).
    let limiter = &state.limiter;
    let asked = auth::share_family(&state.db.write, &req.refresh_token, |user_id| {
        limiter.check(&format!("share-sign-in:{user_id}"), RATE_SHARE_SIGN_IN)
    })
    .await?;
    match asked {
        ShareOutcome::Rejected => Err(ApiError::unauthenticated()),
        ShareOutcome::Spent { user_id, sign_in } => Err(replayed(&state, user_id, sign_in).await),
        ShareOutcome::Held(retry) => Err(ApiError::rate_limited(retry)),
        ShareOutcome::Signed(refresh_token) => Ok(Json(ShareSignInResponse { refresh_token })),
    }
}

/// End the sign-in the presented token is from. Idempotent; an unknown token is
/// silently fine, and ends nothing.
async fn logout(
    State(state): State<AppState>,
    Json(req): Json<RefreshRequest>,
) -> Result<StatusCode, ApiError> {
    if let Some((user_id, sign_in)) = auth::sign_in_of(&state.db.read, &req.refresh_token).await? {
        auth::sign_out(&state, user_id, sign_in).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn invite_preview(
    State(state): State<AppState>,
    Path(code): Path<String>,
) -> Result<Json<InvitePreview>, ApiError> {
    // (expires_at, max_uses, uses, revoked_at)
    type InvitePreviewRow = (Option<i64>, Option<u32>, u32, Option<i64>);
    let row: Option<InvitePreviewRow> =
        sqlx::query_as("SELECT expires_at, max_uses, uses, revoked_at FROM invites WHERE code = ?")
            .bind(code.trim().to_lowercase())
            .fetch_optional(&state.db.read)
            .await?;

    let now = now_ms();
    let (valid, expires_at) = match row {
        Some((expires_at, max_uses, uses, revoked_at)) => {
            let alive = revoked_at.is_none()
                && expires_at.is_none_or(|at| at > now)
                && max_uses.is_none_or(|max| uses < max);
            (alive, expires_at)
        }
        None => (false, None),
    };

    let server_name: Option<String> = if valid {
        sqlx::query_scalar("SELECT value FROM server_config WHERE key = 'name'")
            .fetch_optional(&state.db.read)
            .await?
    } else {
        None
    };

    Ok(Json(InvitePreview {
        valid,
        server_name,
        expires_at,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_host_is_told_once_then_not_again_for_five_minutes() {
        let told = Sometimes::new(TELL_HOST_EVERY_MS);
        let start = 1_760_000_000_000;
        assert!(told.due(start));
        assert!(!told.due(start));
        assert!(!told.due(start + TELL_HOST_EVERY_MS - 1));
        assert!(told.due(start + TELL_HOST_EVERY_MS));
        assert!(!told.due(start + TELL_HOST_EVERY_MS + 1));
    }

    #[test]
    fn the_host_is_told_which_setting_raises_it() {
        // It's given no address, so it can't log one.
        let line = signups_paused_for_the_host(60);
        assert!(line.contains("60 an hour"), "{line}");
        assert!(line.contains("LINGER_SIGNUPS_PER_HOUR"), "{line}");
        assert!(line.contains("docs/host-guide.md"), "{line}");
    }

    #[test]
    fn each_limit_says_its_own_sentence_with_the_wait() {
        let paused = signups_paused(599_990);
        assert_eq!(paused.code, ErrorCode::RateLimited);
        assert_eq!(paused.retry_after_ms, Some(599_990));
        assert_eq!(
            paused.message,
            "Lots of people have joined from your network in the last hour, so this server is \
             pausing new sign-ups from it. Try again in about 10 minutes. If your group is \
             joining together, the host can raise this limit."
        );
        let paused = sign_ins_paused(11_250);
        assert_eq!(paused.code, ErrorCode::RateLimited);
        assert_eq!(
            paused.message,
            "Too many sign-in tries from your network in the last minute. Try again in 12 \
             seconds."
        );
    }
}
