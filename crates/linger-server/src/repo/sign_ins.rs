//! Where somebody is signed in (PROTOCOL §5, SPEC §4.22, #1085): one entry for
//! each of their sign-ins still going. What ends one is `auth::end_sign_in`.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

use linger_core::wire::{DeviceKind, SignIn};
use linger_core::{SignInId, UserId};
use sqlx::{SqliteConnection, SqlitePool};

use crate::error::ApiError;

/// The live token of every sign-in this person has. Each sign-in has one: a
/// renewal revokes the last as it writes the next. `repo/plans.rs` holds it to
/// the index of live tokens, since the spent ones outnumber them by thousands.
pub(crate) const LIVE_SQL: &str = "SELECT family_id, device_label, part_of, created_at
       FROM refresh_tokens
      WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?";

/// Somebody's sign-ins, for them alone: the one asking first, then the rest by
/// when each was last used.
///
/// An iPhone's share window (#820) is part of its phone's: while the phone's
/// sign-in goes on it has no entry, and its use counts as the phone's. Once
/// that has run out (30 days with the app unopened, and only sharing used) it
/// is the only way in left on that phone, so it's shown, and can be ended.
pub async fn list(
    db: &SqlitePool,
    user_id: UserId,
    asking: SignInId,
    now: i64,
) -> Result<Vec<SignIn>, ApiError> {
    // (family_id, device_label, part_of, created_at)
    type Row = (Vec<u8>, Option<String>, Option<Vec<u8>>, i64);
    let rows: Vec<Row> = sqlx::query_as(LIVE_SQL)
        .bind(user_id.to_vec())
        .bind(now)
        .fetch_all(db)
        .await?;
    let going: HashSet<&Vec<u8>> = rows.iter().map(|(family, ..)| family).collect();
    // By the sign-in each is shown as: its own, or the one it's part of.
    let mut last_used: HashMap<&Vec<u8>, i64> = HashMap::new();
    for (family, _, part_of, renewed_at) in &rows {
        let shown = part_of
            .as_ref()
            .filter(|whole| going.contains(whole))
            .unwrap_or(family);
        let last = last_used.entry(shown).or_insert(*renewed_at);
        *last = (*last).max(*renewed_at);
    }
    let mut sign_ins = Vec::with_capacity(last_used.len());
    for (family, label, ..) in &rows {
        let Some(&last_used_at) = last_used.get(family) else {
            continue;
        };
        let id = SignInId::from_slice(family).map_err(anyhow::Error::from)?;
        sign_ins.push(SignIn {
            id,
            device: label.as_deref().map(DeviceKind::from_word),
            // Every sign-in's id holds when it began (`SignInId::began_at`).
            signed_in_at: id.began_at().unwrap_or(last_used_at),
            last_used_at,
            this_one: id == asking,
        });
    }
    sign_ins.sort_by_key(|one| (!one.this_one, Reverse(one.last_used_at)));
    Ok(sign_ins)
}

/// Whether this is one of this person's sign-ins, still going. Somebody
/// else's, one that has ended, and one that never was all answer the same.
pub async fn is_live(
    conn: &mut SqliteConnection,
    user_id: UserId,
    sign_in: SignInId,
    now: i64,
) -> Result<bool, ApiError> {
    let found: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM refresh_tokens
         WHERE user_id = ? AND family_id = ? AND revoked_at IS NULL AND expires_at > ?",
    )
    .bind(user_id.to_vec())
    .bind(sign_in.to_vec())
    .bind(now)
    .fetch_optional(conn)
    .await?;
    Ok(found.is_some())
}

/// What a live sign-in is running on, for the one that takes its place after a
/// password change.
pub async fn device(
    conn: &mut SqliteConnection,
    user_id: UserId,
    sign_in: SignInId,
) -> Result<Option<DeviceKind>, ApiError> {
    let label: Option<Option<String>> = sqlx::query_scalar(
        "SELECT device_label FROM refresh_tokens
         WHERE user_id = ? AND family_id = ? AND revoked_at IS NULL",
    )
    .bind(user_id.to_vec())
    .bind(sign_in.to_vec())
    .fetch_optional(conn)
    .await?;
    Ok(label.flatten().as_deref().map(DeviceKind::from_word))
}
