//! The codes that add another of your own devices (PROTOCOL §2, SPEC §4.23,
//! #1086).
//!
//! A device that's signed in makes a code, a new one uses it, and the first is
//! asked whether to let the second in. Everything here leans on that yes: a
//! code read off a shared screen gets a stranger a question on somebody
//! else's, never an account.
//!
//! Kept in memory and never in the database: a code is good for 15 minutes, so
//! a restart forgetting one costs its maker a press of a button. Codes and
//! tickets are kept as hashes. The one secret held as it is, is a sign-in just
//! handed out ([`Standing::In`]), for as long as its code had left, because the
//! answer carrying it can be lost on the way and a device can't be let in twice.
//!
//! Nothing waits for the database's one writer while it holds the lock on
//! these, or the two could end up waiting for each other: [`pick_up`], which
//! needs both, takes the writer first.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use linger_core::limits::{
    device_link_code, ACCESS_TOKEN_TTL_SECS, DEVICE_LINK_ALPHABET, DEVICE_LINK_CHARS,
    DEVICE_LINK_TTL_MINS,
};
use linger_core::wire::{
    AuthResponse, DeviceKind, DeviceLink, DeviceLinkClaim, DeviceLinkState, DeviceLinkWait,
};
use linger_core::{SignInId, UserId};
use rand::Rng as _;
use tokio::sync::Mutex;

use crate::auth::{self, token_hash};
use crate::db::now_ms;
use crate::error::ApiError;
use crate::repo;
use crate::state::AppState;

/// Every code there is, by its hash.
#[derive(Default)]
pub struct DeviceLinks {
    links: Mutex<HashMap<String, Link>>,
}

/// Which sign-in made a code: the only one that can watch it, stop it or
/// answer for it, and the one that has to be going still for it to let anybody
/// in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Maker {
    pub user_id: UserId,
    pub sign_in: SignInId,
}

struct Link {
    maker: Maker,
    expires_at: i64,
    /// Its maker's newest. One that has let a device in outlives the next
    /// code, for that device's sake alone.
    newest: bool,
    standing: Standing,
}

enum Standing {
    /// Nothing has used it.
    Unused,
    /// A device used it. `allowed` once its maker has said yes.
    Claimed { by: Claimed, allowed: bool },
    /// Its maker said no.
    Refused { by: Claimed },
    /// The device is in, as this sign-in, and this is what it was told.
    In {
        by: Claimed,
        sign_in: SignInId,
        told: Box<AuthResponse>,
    },
}

#[derive(Clone)]
struct Claimed {
    ticket_hash: String,
    device: DeviceKind,
    /// Kept to be told again, when the reply to it was lost.
    told: DeviceLinkClaim,
}

impl Standing {
    fn claimed_by(&self) -> Option<&Claimed> {
        match self {
            Self::Unused => None,
            Self::Claimed { by, .. } | Self::Refused { by } | Self::In { by, .. } => Some(by),
        }
    }
}

/// Why a code can't be used or answered for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unusable {
    /// Made up, run out, stopped or refused, or somebody else's.
    Invalid,
    /// Something used it already.
    Used,
    /// Nothing has used it, so there's nobody to answer about.
    NobodyYet,
    /// Too late to say no: the device is in.
    AlreadyIn,
}

/// A ticket as a new device makes one: 32 random bytes in hex. One anybody
/// could guess would let them collect its sign-in.
pub fn is_ticket(ticket: &str) -> bool {
    ticket.len() == 64 && ticket.bytes().all(|b| b.is_ascii_hexdigit())
}

impl DeviceLinks {
    /// A new code for this sign-in, in place of its last: somebody who makes
    /// another is done with the one before, whether it was never used, is
    /// waiting on them, or was let in and hasn't collected its sign-in.
    pub async fn make(&self, maker: Maker, now: i64) -> DeviceLink {
        let mut links = self.links.lock().await;
        links.retain(|_, link| link.expires_at > now);
        set_aside(&mut links, maker);
        let code = loop {
            let code = new_code();
            if !links.contains_key(&token_hash(&code)) {
                break code;
            }
        };
        let expires_at = now + DEVICE_LINK_TTL_MINS * 60_000;
        links.insert(
            token_hash(&code),
            Link {
                maker,
                expires_at,
                newest: true,
                standing: Standing::Unused,
            },
        );
        DeviceLink { code, expires_at }
    }

    /// Forget this sign-in's code: somebody has stopped showing it.
    pub async fn stop(&self, maker: Maker) {
        set_aside(&mut *self.links.lock().await, maker);
    }

    /// Where this sign-in's newest code has got to.
    pub async fn state(&self, maker: Maker, now: i64) -> DeviceLinkState {
        let links = self.links.lock().await;
        let mine = links
            .values()
            .find(|link| link.newest && link.maker == maker && link.expires_at > now);
        match mine.map(|link| &link.standing) {
            None | Some(Standing::Refused { .. }) => DeviceLinkState::Gone,
            Some(Standing::Unused) => DeviceLinkState::Waiting,
            Some(Standing::Claimed { allowed: true, .. }) => DeviceLinkState::Approved,
            Some(Standing::Claimed { by, .. }) => DeviceLinkState::Asked {
                device: by.device,
                number: by.told.number,
            },
            Some(Standing::In { .. }) => DeviceLinkState::In,
        }
    }

    /// Who made a code, without using it: what's left to check about them is in
    /// the database, and a code is better not spent on a server that couldn't
    /// look. With it, what this ticket was told, if it's the one that used it.
    pub async fn maker(
        &self,
        code: &str,
        ticket: &str,
        now: i64,
    ) -> Result<(Maker, Option<DeviceLinkClaim>), Unusable> {
        let mut links = self.links.lock().await;
        let link = free_for(&mut links, code, ticket, now)?;
        let told = link.standing.claimed_by().map(|by| by.told.clone());
        Ok((link.maker, told))
    }

    /// Use a code. The first to ask has it, and nobody else ever does: which
    /// one that was is settled under the lock. The same ticket asking again is
    /// the same device, which didn't hear, and is told the same.
    pub async fn claim(
        &self,
        code: &str,
        ticket: &str,
        device: DeviceKind,
        (server_name, username): (String, String),
        now: i64,
    ) -> Result<DeviceLinkClaim, Unusable> {
        let mut links = self.links.lock().await;
        let link = free_for(&mut links, code, ticket, now)?;
        if let Some(by) = link.standing.claimed_by() {
            return Ok(by.told.clone());
        }
        let told = DeviceLinkClaim {
            number: rand::rngs::OsRng.gen_range(10..=99),
            server_name,
            username,
            expires_at: link.expires_at,
        };
        link.standing = Standing::Claimed {
            by: Claimed {
                ticket_hash: token_hash(ticket),
                device,
                told: told.clone(),
            },
            allowed: false,
        };
        Ok(told)
    }

    /// Its maker's yes or no. Saying the same thing twice is fine, and a no
    /// after a yes still counts until the device has collected its sign-in.
    pub async fn answer(
        &self,
        maker: Maker,
        code: &str,
        allow: bool,
        now: i64,
    ) -> Result<(), Unusable> {
        let mut links = self.links.lock().await;
        let link = find(&mut links, code, now)
            // Another of the same person's sign-ins is told no more than a
            // stranger: the device in front of them didn't show this number.
            .filter(|link| link.maker == maker)
            .ok_or(Unusable::Invalid)?;
        let by = match &mut link.standing {
            Standing::Unused => return Err(Unusable::NobodyYet),
            Standing::In { .. } if allow => return Ok(()),
            Standing::In { .. } => return Err(Unusable::AlreadyIn),
            Standing::Refused { .. } if allow => return Err(Unusable::Invalid),
            Standing::Refused { .. } => return Ok(()),
            Standing::Claimed { allowed, .. } if allow => {
                *allowed = true;
                return Ok(());
            }
            Standing::Claimed { by, .. } => by.clone(),
        };
        link.standing = Standing::Refused { by };
        Ok(())
    }

    /// What a ticket is for: its code's hash, and where that has got to.
    async fn held(&self, ticket: &str, now: i64) -> Option<Held> {
        let hash = token_hash(ticket);
        let links = self.links.lock().await;
        links.iter().find_map(|(key, link)| {
            let by = link.standing.claimed_by()?;
            if by.ticket_hash != hash || link.expires_at <= now {
                return None;
            }
            Some(Held {
                key: key.clone(),
                maker: link.maker,
                device: by.device,
                // Once it's in, the sign-in that matters is its own.
                rests_on: match &link.standing {
                    Standing::In { sign_in, .. } => *sign_in,
                    _ => link.maker.sign_in,
                },
                allowed: matches!(link.standing, Standing::Claimed { allowed: true, .. }),
                answer: link.answer(),
            })
        })
    }

    async fn forget(&self, key: &str) {
        self.links.lock().await.remove(key);
    }

    /// Forget a code the moment its time is up. For one that has let a device
    /// in, which holds that device's sign-in: the rest can wait for the next
    /// code to be made, but on a quiet server that could be months.
    fn forget_in_time(self: &Arc<Self>, key: String, left_ms: i64) {
        let links = self.clone();
        let left = Duration::from_millis(u64::try_from(left_ms).unwrap_or(0));
        tokio::spawn(async move {
            tokio::time::sleep(left).await;
            links.forget(&key).await;
        });
    }
}

impl Link {
    /// What the device that used it is told, short of picking up a sign-in.
    fn answer(&self) -> DeviceLinkWait {
        match &self.standing {
            Standing::Unused | Standing::Claimed { .. } => DeviceLinkWait::Waiting,
            Standing::Refused { .. } => DeviceLinkWait::Refused,
            Standing::In { told, .. } => DeviceLinkWait::In { auth: told.clone() },
        }
    }
}

struct Held {
    key: String,
    maker: Maker,
    device: DeviceKind,
    rests_on: SignInId,
    allowed: bool,
    answer: DeviceLinkWait,
}

/// A code's link, unless its time is up.
fn find<'a>(links: &'a mut HashMap<String, Link>, code: &str, now: i64) -> Option<&'a mut Link> {
    links
        .get_mut(&token_hash(&device_link_code(code)?))
        .filter(|link| link.expires_at > now)
}

/// The same, for a device wanting to use it: nothing has, or this one did.
fn free_for<'a>(
    links: &'a mut HashMap<String, Link>,
    code: &str,
    ticket: &str,
    now: i64,
) -> Result<&'a mut Link, Unusable> {
    let link = find(links, code, now).ok_or(Unusable::Invalid)?;
    match link.standing.claimed_by() {
        Some(by) if by.ticket_hash != token_hash(ticket) => Err(Unusable::Used),
        _ => Ok(link),
    }
}

/// Done with this sign-in's newest code. One that let a device in stays, for
/// that device to ask about again, and its maker hears no more of it.
fn set_aside(links: &mut HashMap<String, Link>, maker: Maker) {
    links.retain(|_, link| link.maker != maker || matches!(link.standing, Standing::In { .. }));
    for link in links.values_mut().filter(|link| link.maker == maker) {
        link.newest = false;
    }
}

fn new_code() -> String {
    (0..DEVICE_LINK_CHARS)
        .map(|_| {
            let at = rand::rngs::OsRng.gen_range(0..DEVICE_LINK_ALPHABET.len());
            char::from(DEVICE_LINK_ALPHABET[at])
        })
        .collect()
}

/// What a device holding `ticket` is told, and its sign-in once its code's
/// maker has said yes.
///
/// A code dies with the sign-in that made it: one signed out, by its owner or
/// by a changed password, or whose owner was removed, can't say yes to
/// anybody, and its yes from before doesn't count either. Asked here so a
/// waiting device hears of it at once; what holds is [`pick_up`] asking again
/// as it writes.
pub async fn wait(state: &AppState, ticket: &str) -> Result<DeviceLinkWait, ApiError> {
    let now = now_ms();
    let Some(held) = state.device_links.held(ticket, now).await else {
        return Ok(DeviceLinkWait::Gone);
    };
    let going = {
        let mut conn = state.db.read.acquire().await?;
        repo::sign_ins::is_live(&mut conn, held.maker.user_id, held.rests_on, now).await?
    };
    if !going {
        state.device_links.forget(&held.key).await;
        return Ok(DeviceLinkWait::Gone);
    }
    if !held.allowed {
        return Ok(held.answer);
    }
    // In a task of its own, which the request only waits on. A request is
    // dropped where it stands when a phone loses its signal, and one dropped
    // between the sign-in being written and it being kept here would leave a
    // sign-in nobody holds.
    let state = state.clone();
    let picking_up = tokio::spawn(async move { pick_up(&state, &held).await });
    picking_up.await.map_err(anyhow::Error::from)?
}

/// Sign the device in: the one place a yes becomes a sign-in.
///
/// One transaction on the writer holds all of it: that the sign-in that made
/// the code is still going, the account's `token_generation`, and the new
/// sign-in. A password change, a removal or a sign-out of the maker either
/// came before, and there's no sign-in, or comes after, and ends this one with
/// the rest (a sign-out of the maker alone leaves it, as it leaves any other).
///
/// Committed with the codes locked, having looked that this one still says
/// yes. So there's no moment when the sign-in exists and its code has been
/// stopped or refused, and two requests with one ticket, which the writer takes
/// in turn, get one sign-in between them: the second finds it, and its own is
/// never committed.
async fn pick_up(state: &AppState, held: &Held) -> Result<DeviceLinkWait, ApiError> {
    let Maker { user_id, sign_in } = held.maker;
    let user = repo::users::by_id(&state.db.read, user_id).await?;
    let now = now_ms();
    let mut tx = state.db.write.begin().await?;
    let made = if repo::sign_ins::is_live(&mut tx, user_id, sign_in, now).await? {
        auth::add_sign_in(&mut tx, user_id, held.device, now).await?
    } else {
        None
    };
    let (Some(user), Some(made)) = (user, made) else {
        drop(tx);
        state.device_links.forget(&held.key).await;
        return Ok(DeviceLinkWait::Gone);
    };
    let (access_token, _) = state.jwt.mint(user_id, made.generation, made.id)?;
    let told = Box::new(AuthResponse {
        access_token,
        refresh_token: made.refresh_token,
        expires_in: ACCESS_TOKEN_TTL_SECS,
        user,
    });

    let mut links = state.device_links.links.lock().await;
    let Some(link) = links.get_mut(&held.key) else {
        return Ok(DeviceLinkWait::Gone);
    };
    let Standing::Claimed { by, allowed: true } = &link.standing else {
        return Ok(link.answer());
    };
    let by = by.clone();
    tx.commit().await?;
    link.standing = Standing::In {
        by,
        sign_in: made.id,
        told: told.clone(),
    };
    state
        .device_links
        .forget_in_time(held.key.clone(), link.expires_at - now);
    tracing::info!(user = %user_id, "a device was added");
    Ok(DeviceLinkWait::In { auth: told })
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_760_000_000_000;

    fn maker() -> Maker {
        Maker {
            user_id: UserId::new(),
            sign_in: SignInId::new(),
        }
    }

    const TICKET: &str = "5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a";

    async fn claim(
        links: &DeviceLinks,
        link: &DeviceLink,
        now: i64,
    ) -> Result<DeviceLinkClaim, Unusable> {
        let names = ("The Treehouse".into(), "maya".into());
        links
            .claim(&link.code, TICKET, DeviceKind::Iphone, names, now)
            .await
    }

    #[test]
    fn a_ticket_is_thirty_two_bytes_in_hex() {
        assert!(is_ticket(TICKET));
        for no in ["", &TICKET[1..], &format!("{TICKET}5"), &"g".repeat(64)] {
            assert!(!is_ticket(no), "{no}");
        }
    }

    #[test]
    fn a_code_is_eight_of_the_letters_nobody_mixes_up() {
        for _ in 0..200 {
            let code = new_code();
            assert_eq!(device_link_code(&code), Some(code.clone()), "{code}");
        }
    }

    #[tokio::test]
    async fn a_code_works_for_fifteen_minutes_and_not_a_moment_more() {
        let links = DeviceLinks::default();
        let me = maker();
        let link = links.make(me, NOW).await;
        assert_eq!(link.expires_at, NOW + 15 * 60_000);
        let last = link.expires_at - 1;
        assert_eq!(links.state(me, last).await, DeviceLinkState::Waiting);
        let made = links.maker(&link.code, TICKET, last).await;
        assert_eq!(made.unwrap().0, me);

        let up = link.expires_at;
        assert_eq!(links.state(me, up).await, DeviceLinkState::Gone);
        let late = links.maker(&link.code, TICKET, up).await;
        assert_eq!(late.unwrap_err(), Unusable::Invalid);
        let late = claim(&links, &link, up).await;
        assert_eq!(late.unwrap_err(), Unusable::Invalid);

        // Used in time, it still runs out on the device that's waiting, and
        // on the yes.
        claim(&links, &link, last).await.unwrap();
        assert!(links.held(TICKET, last).await.is_some());
        assert!(links.held(TICKET, up).await.is_none());
        let late = links.answer(me, &link.code, true, up).await;
        assert_eq!(late, Err(Unusable::Invalid));
    }

    #[tokio::test]
    async fn making_one_clears_out_the_ones_that_ran_out() {
        let links = DeviceLinks::default();
        links.make(maker(), NOW).await;
        links.make(maker(), NOW + 1).await;
        assert_eq!(links.links.lock().await.len(), 2);
        links.make(maker(), NOW + 15 * 60_000).await;
        assert_eq!(links.links.lock().await.len(), 2, "the first has run out");
    }

    /// A sign-in is held as it is, so it can't wait there for the next code.
    #[tokio::test(start_paused = true)]
    async fn one_that_let_a_device_in_is_forgotten_as_its_time_is_up() {
        let links = Arc::new(DeviceLinks::default());
        let link = links.make(maker(), NOW).await;
        links.forget_in_time(token_hash(&link.code), link.expires_at - NOW);
        tokio::time::sleep(Duration::from_secs(15 * 60 - 1)).await;
        assert_eq!(links.links.lock().await.len(), 1);
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert!(links.links.lock().await.is_empty());
    }

    #[tokio::test]
    async fn neither_a_code_nor_a_ticket_is_kept_as_it_is() {
        let links = DeviceLinks::default();
        let link = links.make(maker(), NOW).await;
        claim(&links, &link, NOW).await.unwrap();
        let kept = links.links.lock().await;
        let (key, held) = kept.iter().next().unwrap();
        assert_ne!(*key, link.code);
        assert_ne!(held.standing.claimed_by().unwrap().ticket_hash, TICKET);
    }
}
