//! Where you're signed in, and signing one out (PROTOCOL §5, SPEC §4.22,
//! #1085): the way to sign out a phone you've lost without changing your
//! password, which signs out everything else with it.
//!
//! Both take an ordinary access token and no password. Anybody holding one
//! already is the person as far as the server can tell, and the worst they can
//! do here is sign a device out, which its owner undoes by signing in.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get};
use axum::{Json, Router};
use linger_core::wire::SignIns;
use linger_core::SignInId;

use crate::auth::{self, AuthedUser};
use crate::db::now_ms;
use crate::error::ApiError;
use crate::repo;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/me/sign-ins", get(mine))
        .route("/me/sign-ins/{id}", delete(end))
}

/// `GET /me/sign-ins`: your own, this one marked.
async fn mine(State(state): State<AppState>, auth: AuthedUser) -> Result<Json<SignIns>, ApiError> {
    let sign_ins = repo::sign_ins::list(&state.db.read, auth.id, auth.sign_in, now_ms()).await?;
    Ok(Json(SignIns { sign_ins }))
}

/// `DELETE /me/sign-ins/:id`: end one of your own, at once. Its tokens are
/// refused, its open connection is closed and its notifications stop, and the
/// same for the share window that's part of it.
async fn end(
    State(state): State<AppState>,
    auth: AuthedUser,
    Path(id): Path<SignInId>,
) -> Result<StatusCode, ApiError> {
    if auth::sign_out(&state, auth.id, id).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("That sign-in has already ended."))
    }
}
