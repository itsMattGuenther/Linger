//! Linger's voice forwarding server (#197): each person sends their voice
//! once, to the host's server, and the server passes it to everyone else in
//! the room. It replaces the mesh, where every laptop sent its microphone to
//! every other laptop, which stops working somewhere past ten people.
//!
//! **The server hears the audio it forwards.** Voice is still encrypted on the
//! wire (DTLS-SRTP), but each hop ends here, so a host could listen. SPEC
//! §4.14 says so; an encryption layer inside the audio is #200.
//!
//! How it fits together:
//!
//! - **One UDP socket for every voice connection**, so a host opens one port.
//!   `str0m` is sans-IO: it never touches a socket, and `accepts` says which
//!   connection an incoming packet belongs to.
//! - **The server drives every negotiation.** When somebody joins, the server
//!   offers them one m-line to send their microphone on and one to receive each
//!   person already there; the others get a new offer with one more m-line. The
//!   client only ever answers, and only one offer is out per connection, so
//!   two offers can never cross on one connection. Across a restart they can:
//!   an offer from the connection it replaced may still be on its way, and
//!   the app answers it. An answer that isn't for the offer that's out is
//!   ignored, and the offer stays out for the answer behind it (#1015).
//!   `Offer::tracks` says whose voice each receiving m-line carries.
//! - **Full ICE, with one host candidate**: the address clients reach the
//!   server at. The server never needs a client's candidates; it learns them
//!   from the connectivity checks that arrive, from wherever they come (a TURN
//!   relay included), and checks each connection itself from then on (#210).
//! - **Audio only, Opus only**, forwarded packet by packet with nothing decoded.
//! - **The six loudest voices at once** ([`floor`]): a room passes on at most
//!   [`LOUDEST`] voices, by the audio level each app puts on its packets, and
//!   never passes on silence, so a dozen people cheering at once can't ask
//!   the server for more than it has (#197).
//!
//! Everything runs on one thread with a blocking socket, the shape `str0m`'s
//! own forwarding example uses. The rest of the server talks to it through a
//! channel and hears back through [`Notify`].

pub mod floor;

use std::collections::HashMap;
use std::io::{self, ErrorKind};
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use str0m::change::{SdpAnswer, SdpPendingOffer};
use str0m::crypto::{from_feature_flags, CryptoProvider};
use str0m::media::{Direction, MediaData, MediaKind, Mid};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, Input, Output, Rtc};

use floor::Floor;
pub use floor::LOUDEST;

/// The longest the loop waits on the socket before looking at its commands
/// again, so a join or an answer never waits behind a quiet room. With
/// nobody in voice it doesn't wait on the socket at all (#522).
const TICK: Duration = Duration::from_millis(20);

/// How many times an offer is drawn again for a repeated mid (`negotiate`).
/// A repeat is rare even in a room of sixty, and two in a row rarer still;
/// this only stops a loop that can't end.
const DRAWS: usize = 32;

/// How long an offer can go unanswered before its connection is started
/// afresh (#1015): an app answers in well under a second, so an offer out
/// this long won't be. An answer lost on the way, or an offer the app
/// couldn't apply, would otherwise leave that person with nothing agreed,
/// and nobody new in the room heard, for as long as they stayed.
const UNANSWERED: Duration = Duration::from_secs(10);

/// What everybody in a room of up to twenty sends their voice at, in bits a
/// second (#431): clearly better than the ~51 kbit/s Opus picks on its own,
/// and in a room this size the host's upload barely notices.
pub const SMALL_ROOM_BITS: u32 = 128_000;

/// What everybody in a bigger room sends at (#431). The forwarding server's
/// work is the same at any quality, since it passes on packets without
/// opening them; what grows is the host's upload, talkers × listeners ×
/// this, and at a raid's size the busiest moments are what it has to carry.
pub const BIG_ROOM_BITS: u32 = 96_000;

/// The size at which a room steps down to [`BIG_ROOM_BITS`].
pub const BIG_ROOM: usize = 21;

/// The size at which a room that stepped down steps back up. Lower than
/// [`BIG_ROOM`], so a room filling before a raid, with people drifting in and
/// out around twenty, doesn't change quality with every one of them.
pub const SMALL_AGAIN: usize = 16;

/// An offer for one session to answer: the SDP, and whose voice each of its
/// receiving m-lines carries. The m-line not in `tracks` is the one the
/// session sends its own microphone on. `bits` is what the room sends its
/// voice at, as of this offer (#431).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Offer {
    pub session: String,
    pub sdp: String,
    pub tracks: Vec<Track>,
    pub bits: u32,
}

/// One receiving m-line and the session whose voice it carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Track {
    pub mid: String,
    pub session: String,
}

/// How the forwarding server reaches a client: the gateway, in the real
/// server; a channel, in tests.
pub trait Notify: Send + 'static {
    fn offer(&self, offer: Offer);
}

impl<F: Fn(Offer) + Send + 'static> Notify for F {
    fn offer(&self, offer: Offer) {
        self(offer);
    }
}

enum Command {
    Join { session: String, room: String },
    Answer { session: String, sdp: String },
    Leave { session: String },
    Stop,
}

/// The running forwarding server. Dropping it stops the thread.
pub struct Sfu {
    commands: Sender<Command>,
    address: SocketAddr,
    thread: Option<JoinHandle<()>>,
}

impl Sfu {
    /// Bind `bind` and start forwarding. `public` is the address clients are
    /// told to reach it at: the host's public IP and the port forwarded to
    /// `bind`. A public port of 0 means "whatever port `bind` got", which is
    /// what tests use.
    ///
    /// # Errors
    ///
    /// When the socket can't be bound or the thread can't start.
    pub fn start(bind: SocketAddr, public: SocketAddr, notify: impl Notify) -> io::Result<Self> {
        let socket = UdpSocket::bind(bind)?;
        let local = socket.local_addr()?;
        let address = if public.port() == 0 {
            SocketAddr::new(public.ip(), local.port())
        } else {
            public
        };
        let (commands, receiver) = mpsc::channel();
        let crypto = Arc::new(from_feature_flags());
        let turns = Turns::default();
        let thread = thread::Builder::new()
            .name("linger-sfu".into())
            .spawn(move || {
                run(
                    &socket, address, &receiver, &notify, &crypto, &turns, UNANSWERED,
                );
            })?;
        Ok(Self {
            commands,
            address,
            thread: Some(thread),
        })
    }

    /// Where clients reach it.
    #[must_use]
    pub fn address(&self) -> SocketAddr {
        self.address
    }

    /// Put a session into a room's voice, leaving wherever it was. Joining
    /// again where it already is starts its connection afresh, which is how a
    /// client recovers one that failed.
    pub fn join(&self, session: &str, room: &str) {
        let _ = self.commands.send(Command::Join {
            session: session.to_owned(),
            room: room.to_owned(),
        });
    }

    /// A session's answer to its latest offer. One that isn't for the offer
    /// that's out (its m-lines aren't that offer's) is ignored, and the offer
    /// stays out for the answer behind it (#1015).
    pub fn answer(&self, session: &str, sdp: &str) {
        let _ = self.commands.send(Command::Answer {
            session: session.to_owned(),
            sdp: sdp.to_owned(),
        });
    }

    /// Take a session out of voice.
    pub fn leave(&self, session: &str) {
        let _ = self.commands.send(Command::Leave {
            session: session.to_owned(),
        });
    }
}

impl Drop for Sfu {
    fn drop(&mut self) {
        let _ = self.commands.send(Command::Stop);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// What one client's connection is doing with another client's voice.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OutState {
    /// Wanted, not yet offered.
    ToOpen,
    /// In an offer that hasn't been answered.
    Negotiating(Mid),
    /// Answered: voice goes out on it.
    Open(Mid),
    /// Its sender left; to be stopped in the next offer.
    ToStop(Mid),
    /// Stopped in an offer that hasn't been answered.
    NegotiatingStop(Mid),
}

#[derive(Debug)]
struct Out {
    /// The session whose voice this is.
    origin: String,
    state: OutState,
}

/// An offer out, waiting for its answer.
struct Pending {
    offer: SdpPendingOffer,
    /// Each of its m-lines' mid, in order: an answer to it has the same
    /// (`answers`), which is how one to another offer is told apart (#1015).
    mids: Vec<Option<String>>,
    /// When it went out: unanswered for [`UNANSWERED`], the connection is
    /// started afresh.
    since: Instant,
    /// An answer to another offer came while it was out, and was logged:
    /// one line per offer, however many come (#1015).
    ignored: bool,
}

/// What became of an answer (#1015).
enum Answered {
    /// It applied.
    Applied,
    /// No offer was out: an answer sent twice, or one that came late.
    NoOffer,
    /// It's for another offer: its m-lines aren't the ones of the offer
    /// that's out. One from a connection a restart replaced, still on its way
    /// when the app answered it, or an earlier offer's, answered again.
    Another,
    /// It's for the offer that's out, and didn't apply.
    Refused(String),
}

struct Client {
    session: String,
    room: String,
    rtc: Rtc,
    /// The m-line this client sends its microphone on, once offered.
    mic: Option<Mid>,
    /// The offer waiting for this client's answer. Only one at a time: what
    /// changes meanwhile waits for the next one.
    pending: Option<Pending>,
    /// The server started this connection afresh by itself, for an offer
    /// that went unanswered or an answer that didn't apply, and since then
    /// no answer has applied and its app hasn't restarted it (#1015). It
    /// doesn't again: a connection with nothing agreed has never been up,
    /// so the app's own restart comes next, and a client that can't answer
    /// isn't helped by more offers, nor its room by more of the offers each
    /// fresh start sends it.
    renewed: bool,
    outs: Vec<Out>,
    /// When `str0m` next wants the time, from its last `Output::Timeout`:
    /// only connections that are due are given it (#197).
    due: Instant,
    /// Something reached this connection since it was last asked what it
    /// has to send: a packet, voice to pass on, the time, an offer or an
    /// answer. Only these are asked (#197). Asking one with nothing new
    /// costs a walk over every m-line it has, one per person in the room,
    /// and asking all fifty of a raid on every packet that arrived, the
    /// listeners' own reports included, was a quarter of the forwarding's
    /// work with one person talking.
    stirred: bool,
    /// Voice was handed to this connection to pass on this turn, and it
    /// hasn't been given the time since: `str0m` turns what it was given into
    /// packets only then, so it gets the time once, before it is asked.
    fed: bool,
    /// What its room sends voice at (#431), the same for everybody in it,
    /// and told to this client on its next offer.
    bits: u32,
}

impl Client {
    /// Offer whatever has changed, unless an offer is already out.
    ///
    /// `str0m` names each new m-line with a random three-character mid and
    /// checks it only against m-lines already agreed, not against the others
    /// in the same offer. A newcomer's first offer adds one for everybody
    /// already in the room, so in a room of fifty two of them sometimes drew
    /// the same mid: the app saw an m-line it knew at a new position and
    /// refused the offer, and that person heard nobody (#197). Nothing
    /// changes until an offer is applied, so one with a repeated mid is
    /// thrown away and drawn again.
    fn negotiate(&mut self, notify: &dyn Notify) {
        if self.pending.is_some() {
            return;
        }
        for _ in 0..DRAWS {
            let mut change = self.rtc.sdp_api();
            let mut drawn: Vec<Mid> = Vec::new();
            let mic = if self.mic.is_none() {
                let mid = change.add_media(MediaKind::Audio, Direction::RecvOnly, None, None, None);
                drawn.push(mid);
                Some(mid)
            } else {
                None
            };
            let mut opened: Vec<(usize, Mid)> = Vec::new();
            let mut stopped: Vec<(usize, Mid)> = Vec::new();
            for (at, out) in self.outs.iter().enumerate() {
                match out.state {
                    OutState::ToOpen => {
                        let mid = change.add_media(
                            MediaKind::Audio,
                            Direction::SendOnly,
                            None,
                            None,
                            None,
                        );
                        drawn.push(mid);
                        opened.push((at, mid));
                    }
                    OutState::ToStop(mid) => {
                        change.stop_media(mid);
                        stopped.push((at, mid));
                    }
                    _ => {}
                }
            }
            let mut seen = std::collections::HashSet::with_capacity(drawn.len());
            if !drawn.iter().all(|mid| seen.insert(*mid)) {
                continue;
            }
            if !change.has_changes() {
                return;
            }
            let Some((offer, pending)) = change.apply() else {
                return;
            };
            if let Some(mid) = mic {
                self.mic = Some(mid);
            }
            for (at, mid) in opened {
                self.outs[at].state = OutState::Negotiating(mid);
            }
            for (at, mid) in stopped {
                self.outs[at].state = OutState::NegotiatingStop(mid);
            }
            let sdp = offer.to_sdp_string();
            self.pending = Some(Pending {
                offer: pending,
                mids: mids(&sdp),
                since: Instant::now(),
                ignored: false,
            });
            let tracks = self
                .outs
                .iter()
                .filter_map(|out| match out.state {
                    OutState::Negotiating(mid) | OutState::Open(mid) => Some(Track {
                        mid: mid.to_string(),
                        session: out.origin.clone(),
                    }),
                    _ => None,
                })
                .collect();
            notify.offer(Offer {
                session: self.session.clone(),
                sdp,
                tracks,
                bits: self.bits,
            });
            return;
        }
        tracing::warn!(session = %self.session, "voice: no offer without a repeated mid after {DRAWS} draws");
    }

    /// Apply the answer to the offer that's out, if it's for that offer.
    ///
    /// Whether it is, is settled before `str0m` sees it: `accept_answer`
    /// takes the offer, and can change the connection before it finds the
    /// answer doesn't fit, so trying one for another offer lost the offer
    /// that was out. The answer behind it then had nothing to apply to, and
    /// that person was left with nothing agreed: hearing nobody, heard by
    /// nobody (#1015).
    fn accept(&mut self, sdp: &str) -> Answered {
        match &self.pending {
            None => return Answered::NoOffer,
            Some(pending) if !answers(&pending.mids, &mids(sdp)) => return Answered::Another,
            Some(_) => {}
        }
        let answer = match SdpAnswer::from_sdp_string(sdp) {
            Ok(answer) => answer,
            Err(error) => return Answered::Refused(error.to_string()),
        };
        let Some(pending) = self.pending.take() else {
            return Answered::NoOffer;
        };
        if let Err(error) = self.rtc.sdp_api().accept_answer(pending.offer, answer) {
            return Answered::Refused(error.to_string());
        }
        self.renewed = false;
        for out in &mut self.outs {
            if let OutState::Negotiating(mid) = out.state {
                out.state = OutState::Open(mid);
            }
        }
        self.outs
            .retain(|out| !matches!(out.state, OutState::NegotiatingStop(_)));
        Answered::Applied
    }

    /// Stop passing on `origin`'s voice: it left.
    fn forget(&mut self, origin: &str) {
        self.outs.retain_mut(|out| {
            if out.origin != origin {
                return true;
            }
            match out.state {
                OutState::ToOpen => false,
                OutState::Negotiating(mid) | OutState::Open(mid) => {
                    out.state = OutState::ToStop(mid);
                    true
                }
                OutState::ToStop(_) | OutState::NegotiatingStop(_) => true,
            }
        });
    }

    /// The m-line `origin`'s voice goes out on, once answered.
    fn out_for(&self, origin: &str) -> Option<Mid> {
        self.outs.iter().find_map(|out| match out.state {
            OutState::Open(mid) if out.origin == origin => Some(mid),
            _ => None,
        })
    }
}

/// Every client, and what the loop needs to make new ones.
struct Hub<'a> {
    clients: Vec<Client>,
    /// Each room's seats: whose voice it passes on right now (#197).
    floors: HashMap<String, Floor>,
    address: SocketAddr,
    crypto: &'a Arc<CryptoProvider>,
    notify: &'a dyn Notify,
}

impl Hub<'_> {
    fn command(&mut self, command: Command) {
        match command {
            Command::Join { session, room } => {
                // Joining where it already is: the app's restart (#1015).
                if self
                    .clients
                    .iter()
                    .any(|c| c.session == session && c.room == room)
                {
                    tracing::info!(%session, %room, "voice: a connection started afresh, as its app asked");
                }
                self.join(session, room, false);
            }
            Command::Answer { session, sdp } => self.answer(&session, &sdp),
            Command::Leave { session } => self.remove(&session),
            Command::Stop => {}
        }
    }

    /// A session's answer (#1015). One that isn't for the offer that's out
    /// changes nothing. One for it that doesn't apply leaves nothing agreed,
    /// so the connection is started afresh, once: if the fresh one's answer
    /// doesn't apply either, its app's restart is next.
    fn answer(&mut self, session: &str, sdp: &str) {
        let notify = self.notify;
        let Some(client) = self.clients.iter_mut().find(|c| c.session == session) else {
            return;
        };
        match client.accept(sdp) {
            Answered::Applied => client.negotiate(notify),
            Answered::NoOffer => {
                tracing::debug!(%session, "voice: an answer with no offer out, ignored");
            }
            // At info, once per offer: it is the sign of an offer that
            // crossed a restart, which the log would otherwise never show
            // (#1015), and a client sending the same one again can't fill
            // the log with it.
            Answered::Another => match client.pending.as_mut() {
                Some(pending) if !pending.ignored => {
                    pending.ignored = true;
                    tracing::info!(%session, "voice: an answer to another offer, ignored");
                }
                _ => tracing::debug!(%session, "voice: an answer to another offer, ignored"),
            },
            Answered::Refused(error) if client.renewed => {
                tracing::warn!(%session, %error, "voice: an answer that didn't apply, on a connection started afresh already; its app's restart is next");
            }
            Answered::Refused(error) => {
                let room = client.room.clone();
                tracing::warn!(%session, %room, %error, "voice: an answer that didn't apply; the connection is started afresh");
                self.join(session.to_owned(), room, true);
            }
        }
    }

    /// Start afresh the connection of anybody whose offer has gone
    /// unanswered for `unanswered` (#1015), unless the server started it
    /// afresh already (`Client::renewed`). Answers whether it did any.
    fn backstop(&mut self, now: Instant, unanswered: Duration) -> bool {
        let late: Vec<(String, String)> = self
            .clients
            .iter()
            .filter(|c| {
                !c.renewed
                    && c.pending
                        .as_ref()
                        .is_some_and(|p| now.saturating_duration_since(p.since) >= unanswered)
            })
            .map(|c| (c.session.clone(), c.room.clone()))
            .collect();
        let any = !late.is_empty();
        for (session, room) in late {
            tracing::info!(%session, %room, "voice: an offer went unanswered; the connection is started afresh");
            self.join(session, room, true);
        }
        any
    }

    /// Put `session` in `room`'s voice on a new connection, leaving
    /// wherever it was. `renewed`: the server is starting it afresh by
    /// itself (`Client::renewed`).
    fn join(&mut self, session: String, room: String, renewed: bool) {
        self.remove(&session);
        // Full ICE, not ICE-lite (#210). An ICE-lite agent keeps a
        // connection only while the other side sends it STUN checks, and the
        // app's WebRTC stack sends those only when the line goes quiet: with
        // voice both ways, the server dropped everyone about 15 seconds in.
        // A full agent checks the app itself, every few seconds.
        // Voice is passed on the moment it arrives, even past a gap or out of
        // order (#438). By default `str0m` holds a voice back after a missing
        // packet, waiting up to fifteen packets (300 ms) for it to turn up, so
        // one packet lost on a talker's wifi stopped their voice for the
        // whole room and then delivered it in a lump the apps could only
        // throw away. Each app's own audio buffer covers gaps and reorders.
        let mut rtc = Rtc::builder()
            .set_ice_lite(false)
            .set_crypto_provider(Arc::clone(self.crypto))
            .clear_codecs()
            .enable_opus(true, false)
            .set_reordering_size_audio(0)
            .build(Instant::now());
        match Candidate::host(self.address, "udp") {
            Ok(candidate) => {
                rtc.add_local_candidate(candidate);
            }
            Err(error) => {
                tracing::warn!(%error, address = %self.address, "voice: no usable address to offer");
                return;
            }
        }
        let notify = self.notify;
        let bits = self.resize(&room, 1);
        let mut outs = Vec::new();
        for other in self.clients.iter_mut().filter(|c| c.room == room) {
            outs.push(Out {
                origin: other.session.clone(),
                state: OutState::ToOpen,
            });
            other.outs.push(Out {
                origin: session.clone(),
                state: OutState::ToOpen,
            });
            other.negotiate(notify);
        }
        let mut client = Client {
            session,
            room,
            rtc,
            mic: None,
            pending: None,
            renewed,
            outs,
            due: Instant::now(),
            stirred: true,
            fed: false,
            bits,
        };
        client.negotiate(notify);
        self.clients.push(client);
    }

    /// Settle what `room` sends voice at now that it holds `extra` more than
    /// the clients in it, and set it on each of them, ready for their next
    /// offers: a room's size changes only when somebody joins or leaves, and
    /// both send everybody in it a new offer.
    fn resize(&mut self, room: &str, extra: usize) -> u32 {
        let there = self.clients.iter().filter(|c| c.room == room);
        let before = there.clone().next().map_or(SMALL_ROOM_BITS, |c| c.bits);
        let bits = bits_for(there.count() + extra, before);
        for client in self.clients.iter_mut().filter(|c| c.room == room) {
            client.bits = bits;
        }
        bits
    }

    fn remove(&mut self, session: &str) {
        let Some(at) = self.clients.iter().position(|c| c.session == session) else {
            return;
        };
        let mut gone = self.clients.remove(at);
        gone.rtc.disconnect();
        if let Some(floor) = self.floors.get_mut(&gone.room) {
            floor.forget(session);
            if floor.is_empty() {
                self.floors.remove(&gone.room);
            }
        }
        self.resize(&gone.room, 0);
        let notify = self.notify;
        for other in self.clients.iter_mut().filter(|c| c.room == gone.room) {
            other.forget(session);
            other.negotiate(notify);
        }
    }

    /// Drop connections that ended on their own, and tell the room.
    fn sweep(&mut self) {
        let dead: Vec<(String, String)> = self
            .clients
            .iter()
            .filter(|c| !c.rtc.is_alive())
            .map(|c| (c.session.clone(), c.room.clone()))
            .collect();
        for (session, room) in dead {
            tracing::info!(%session, %room, "voice: a connection ended on its own");
            self.remove(&session);
        }
    }
}

/// What a room of `people` sends voice at, given what it sent at before
/// (#431): down at [`BIG_ROOM`], back up at [`SMALL_AGAIN`], and in between
/// whatever it was.
fn bits_for(people: usize, before: u32) -> u32 {
    if people >= BIG_ROOM {
        BIG_ROOM_BITS
    } else if people <= SMALL_AGAIN {
        SMALL_ROOM_BITS
    } else {
        before
    }
}

/// Each m-line's mid in `sdp`, in order (RFC 8843 `a=mid`), or `None` for
/// one that gives none.
fn mids(sdp: &str) -> Vec<Option<String>> {
    let mut found: Vec<Option<String>> = Vec::new();
    for line in sdp.lines().map(str::trim_end) {
        if line.starts_with("m=") {
            found.push(None);
        } else if let Some(mid) = line.strip_prefix("a=mid:") {
            if let Some(last) = found.last_mut() {
                *last = Some(mid.to_owned());
            }
        }
    }
    found
}

/// Whether an answer with `answer`'s mids is for an offer with `offered`'s
/// (#1015): as many m-lines, and none whose mid differs. An answer has one
/// m-line for each of the offer's, in its order (RFC 3264 §6), and a
/// connection names each with a mid of its own, drawn at random, so one for
/// another connection's offer, or for an offer with more or fewer m-lines,
/// differs somewhere. An m-line without a mid on either side says nothing:
/// `str0m` decides then.
fn answers(offered: &[Option<String>], answer: &[Option<String>]) -> bool {
    offered.len() == answer.len()
        && offered.iter().zip(answer).all(|pair| match pair {
            (Some(offered), Some(answered)) => offered == answered,
            _ => true,
        })
}

/// How often the loop has turned, and how often it has gone to wait for a
/// command instead because nobody was in voice (#522): what the tests read
/// to see that an idle server sleeps. Two counters bumped once a turn cost
/// nothing next to the turn.
#[derive(Default)]
struct Turns {
    taken: AtomicU64,
    slept: AtomicU64,
}

/// The forwarding loop. `unanswered` is [`UNANSWERED`], shorter in tests.
fn run(
    socket: &UdpSocket,
    address: SocketAddr,
    commands: &Receiver<Command>,
    notify: &dyn Notify,
    crypto: &Arc<CryptoProvider>,
    turns: &Turns,
    unanswered: Duration,
) {
    let mut hub = Hub {
        clients: Vec::new(),
        floors: HashMap::new(),
        address,
        crypto,
        notify,
    };
    let mut buffer = vec![0u8; 2000];
    loop {
        // Nobody in voice: nothing to send, nobody to pass anything on to,
        // and no connection that wants the time. Rather than turn every TICK
        // to find that out, fifty times a second on an idle server, the loop
        // waits for a command (#522).
        //
        // Nothing that reaches the socket meanwhile was for anybody. A client
        // learns where the server is, and the credentials its checks must
        // carry, only from its offer, made when its join is handled here; so
        // what arrives first is from connections already gone. It waits in
        // the socket's buffer and is read on the turns after the next join,
        // where no connection accepts it, as none did before.
        while hub.clients.is_empty() {
            turns.slept.fetch_add(1, Ordering::Relaxed);
            match commands.recv() {
                Ok(Command::Stop) | Err(_) => return,
                Ok(command) => hub.command(command),
            }
        }
        turns.taken.fetch_add(1, Ordering::Relaxed);
        let mut commanded = false;
        loop {
            match commands.try_recv() {
                Ok(Command::Stop) | Err(TryRecvError::Disconnected) => return,
                Ok(command) => {
                    hub.command(command);
                    commanded = true;
                }
                Err(TryRecvError::Empty) => break,
            }
        }
        // An offer out too long starts its connection afresh (#1015), which,
        // like a join, changes a whole room's.
        if hub.backstop(Instant::now(), unanswered) {
            commanded = true;
        }
        // A join, an answer or a leave changes the connections of a whole
        // room at once. They are rare next to packets, so everybody is asked.
        if commanded {
            for client in &mut hub.clients {
                client.stirred = true;
            }
        }

        // Everything each stirred connection wants to send, and the voice
        // that came in.
        let mut next = Instant::now() + TICK;
        let mut heard: Vec<(String, String, MediaData)> = Vec::new();
        for client in &mut hub.clients {
            if !std::mem::take(&mut client.stirred) {
                next = next.min(client.due);
                continue;
            }
            if std::mem::take(&mut client.fed) && client.rtc.is_alive() {
                let _ = client.rtc.handle_input(Input::Timeout(Instant::now()));
            }
            let mut rounds = 0;
            while client.rtc.is_alive() {
                match client.rtc.poll_output() {
                    Ok(Output::Transmit(transmit)) => {
                        if let Err(error) = socket.send_to(&transmit.contents, transmit.destination)
                        {
                            tracing::debug!(%error, "voice: a packet that didn't go");
                        }
                    }
                    // Without bandwidth estimation `str0m` sends one packet
                    // and then wants the time before it sends another: it
                    // asks for a moment already past. Given it here, in this
                    // pass, the rest go now, rather than each waiting for a
                    // turn of the loop of its own (#197).
                    Ok(Output::Timeout(at)) if at <= Instant::now() && rounds < ROUNDS => {
                        rounds += 1;
                        let _ = client.rtc.handle_input(Input::Timeout(Instant::now()));
                    }
                    Ok(Output::Timeout(at)) => {
                        client.due = at;
                        next = next.min(at);
                        break;
                    }
                    Ok(Output::Event(Event::MediaData(data))) => {
                        if Some(data.mid) == client.mic {
                            heard.push((client.session.clone(), client.room.clone(), data));
                        }
                    }
                    Ok(Output::Event(_)) => {}
                    Err(error) => {
                        tracing::debug!(session = %client.session, %error, "voice: a connection ended");
                        client.rtc.disconnect();
                    }
                }
            }
        }
        hub.sweep();

        // Pass each voice on to everyone else in its room, if it has one of
        // the room's seats (#197). What they now have to send goes out on the
        // next turn, straight away.
        if !heard.is_empty() {
            let now = Instant::now();
            for (origin, room, data) in &heard {
                let floor = hub.floors.entry(room.clone()).or_default();
                if !floor.hear(origin, data.ext_vals.audio_level, data.data.len(), now) {
                    continue;
                }
                for client in hub
                    .clients
                    .iter_mut()
                    .filter(|c| &c.room == room && &c.session != origin)
                {
                    let Some(mid) = client.out_for(origin) else {
                        continue;
                    };
                    let Some(writer) = client.rtc.writer(mid) else {
                        continue;
                    };
                    let Some(pt) = writer.match_params(data.params) else {
                        continue;
                    };
                    if let Err(error) =
                        writer.write(pt, data.network_time, data.time, data.data.clone())
                    {
                        tracing::debug!(%error, "voice: couldn't pass a packet on");
                    }
                    client.stirred = true;
                    client.fed = true;
                }
            }
            continue;
        }

        let wait = next
            .saturating_duration_since(Instant::now())
            .clamp(Duration::from_millis(1), TICK);
        if socket.set_read_timeout(Some(wait)).is_err() {
            return;
        }
        // Wait for the first packet, then take every one already waiting:
        // in a busy room, a turn per packet was a pass over every connection
        // per packet, and the time went there (#197).
        match socket.recv_from(&mut buffer) {
            Ok((size, source)) => {
                receive(&mut hub, address, &buffer[..size], source);
                if socket.set_nonblocking(true).is_err() {
                    return;
                }
                for _ in 0..MOST_AT_ONCE {
                    match socket.recv_from(&mut buffer) {
                        Ok((size, source)) => receive(&mut hub, address, &buffer[..size], source),
                        Err(error) if error.kind() == ErrorKind::WouldBlock => break,
                        Err(error) => {
                            tracing::warn!(%error, "voice: the forwarding socket failed");
                            return;
                        }
                    }
                }
                if socket.set_nonblocking(false).is_err() {
                    return;
                }
            }
            Err(error) if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            Err(error) => {
                tracing::warn!(%error, "voice: the forwarding socket failed");
                return;
            }
        }

        // The time, to the connections that asked for it by now and no
        // others: each says when next in its `Output::Timeout`.
        let now = Instant::now();
        for client in &mut hub.clients {
            if client.due <= now && client.rtc.is_alive() {
                let _ = client.rtc.handle_input(Input::Timeout(now));
                client.stirred = true;
            }
        }
    }
}

/// The most times one connection is given the time in one pass because it
/// asked for a moment already past: about one for each packet it has waiting
/// to go. A bound, so a connection that keeps asking can't hold up the rest.
const ROUNDS: usize = 64;

/// The most packets taken from the socket in one turn, before the
/// connections send what they now have to: a bound, so a flood can't starve
/// everybody's sending.
const MOST_AT_ONCE: usize = 256;

/// One packet in, to the connection it belongs to.
fn receive(hub: &mut Hub<'_>, address: SocketAddr, packet: &[u8], source: SocketAddr) {
    let Ok(contents) = packet.try_into() else {
        return;
    };
    let input = Input::Receive(
        Instant::now(),
        Receive {
            proto: Protocol::Udp,
            source,
            destination: address,
            contents,
        },
    );
    if let Some(client) = hub.clients.iter_mut().find(|c| c.rtc.accepts(&input)) {
        if let Err(error) = client.rtc.handle_input(input) {
            tracing::debug!(session = %client.session, %error, "voice: bad input");
            client.rtc.disconnect();
        }
        client.stirred = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The loop on a thread of its own, as [`Sfu::start`] runs it, with its
    /// counters where the test can read them.
    struct Running {
        commands: Sender<Command>,
        offers: Receiver<Offer>,
        turns: Arc<Turns>,
        thread: Option<JoinHandle<()>>,
    }

    impl Running {
        /// `unanswered`: how long an offer can go unanswered (`UNANSWERED`).
        fn start(unanswered: Duration) -> Self {
            let socket = UdpSocket::bind("127.0.0.1:0").expect("a socket");
            let address = socket.local_addr().expect("an address");
            let (commands, receiver) = mpsc::channel();
            let (offered, offers) = mpsc::channel();
            let turns = Arc::new(Turns::default());
            let counted = Arc::clone(&turns);
            let thread = thread::spawn(move || {
                let crypto = Arc::new(from_feature_flags());
                let notify = move |offer: Offer| {
                    let _ = offered.send(offer);
                };
                run(
                    &socket, address, &receiver, &notify, &crypto, &counted, unanswered,
                );
            });
            Self {
                commands,
                offers,
                turns,
                thread: Some(thread),
            }
        }

        fn join(&self, session: &str) {
            let _ = self.commands.send(Command::Join {
                session: session.into(),
                room: "room".into(),
            });
        }

        fn answer(&self, session: &str, sdp: String) {
            let _ = self.commands.send(Command::Answer {
                session: session.into(),
                sdp,
            });
        }

        /// The next offer for `session`, passing over anybody else's.
        fn offer_for(&self, session: &str, within: Duration) -> Option<Offer> {
            let deadline = Instant::now() + within;
            loop {
                let left = deadline.saturating_duration_since(Instant::now());
                match self.offers.recv_timeout(left) {
                    Ok(offer) if offer.session == session => return Some(offer),
                    Ok(_) => {}
                    Err(_) => return None,
                }
            }
        }

        fn taken(&self) -> u64 {
            self.turns.taken.load(Ordering::Relaxed)
        }

        fn slept(&self) -> u64 {
            self.turns.slept.load(Ordering::Relaxed)
        }

        /// Wait for `what` to hold, however busy the machine is: a test that
        /// waits a fixed time fails on a slow one (docs/testing-strategy.md).
        fn until(&self, why: &str, what: impl Fn(&Self) -> bool) {
            let deadline = Instant::now() + Duration::from_secs(30);
            while !what(self) {
                assert!(Instant::now() < deadline, "{why}");
                thread::sleep(Duration::from_millis(1));
            }
        }
    }

    impl Drop for Running {
        fn drop(&mut self) {
            let _ = self.commands.send(Command::Stop);
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    /// An app's answer to `offer`, made by a `str0m` peer of its own, as
    /// the stand-in clients in `tests/forwarding.rs` make theirs. Nothing
    /// needs to connect for the server to apply it.
    fn answer_to(offer: &Offer) -> String {
        let mut peer = Rtc::builder()
            .set_crypto_provider(Arc::new(from_feature_flags()))
            .clear_codecs()
            .enable_opus(true, false)
            .build(Instant::now());
        let address: SocketAddr = "127.0.0.1:40000".parse().expect("an address");
        peer.add_local_candidate(Candidate::host(address, "udp").expect("a candidate"));
        let sdp = str0m::change::SdpOffer::from_sdp_string(&offer.sdp).expect("the offer parses");
        peer.sdp_api()
            .accept_offer(sdp)
            .expect("the offer is acceptable")
            .to_sdp_string()
    }

    /// Which of the server's connections an offer is from.
    fn ufrag(offer: &Offer) -> String {
        offer
            .sdp
            .lines()
            .find_map(|line| line.trim_end().strip_prefix("a=ice-ufrag:"))
            .expect("an ICE username fragment")
            .to_owned()
    }

    /// An offer nobody answers (#1015): its connection is started afresh,
    /// with a new offer, after the time it was given, and only once, since
    /// a connection with nothing agreed has never been up and the app's own
    /// restart is next. Once an answer applies, an offer left unanswered is
    /// started afresh again.
    #[test]
    fn an_offer_left_unanswered_gets_a_fresh_connection_once() {
        let sfu = Running::start(Duration::from_millis(300));
        sfu.join("a");
        let first = sfu
            .offer_for("a", Duration::from_secs(30))
            .expect("the newcomer's offer");
        let fresh = sfu
            .offer_for("a", Duration::from_secs(30))
            .expect("no fresh offer for an unanswered one");
        assert_ne!(
            ufrag(&first),
            ufrag(&fresh),
            "the offer came again on the same connection"
        );
        assert!(
            sfu.offer_for("a", Duration::from_millis(1_500)).is_none(),
            "a connection the server started afresh was started afresh again"
        );

        sfu.answer("a", answer_to(&fresh));
        sfu.join("b");
        let more = sfu
            .offer_for("a", Duration::from_secs(30))
            .expect("an offer bringing b");
        assert_eq!(
            ufrag(&more),
            ufrag(&fresh),
            "b came on a new connection, not the answered one"
        );
        let again = sfu
            .offer_for("a", Duration::from_secs(30))
            .expect("no fresh offer once an answer had applied");
        assert_ne!(
            ufrag(&again),
            ufrag(&fresh),
            "the offer came again on the same connection"
        );
    }

    /// The app's own restart re-arms it too (#1015): after a fresh start
    /// the server made, the app asks for one (a join where it already is),
    /// and that connection's offer, left unanswered, is started afresh again.
    #[test]
    fn an_apps_restart_lets_the_server_start_afresh_again() {
        let sfu = Running::start(Duration::from_millis(300));
        sfu.join("a");
        let first = sfu
            .offer_for("a", Duration::from_secs(30))
            .expect("the newcomer's offer");
        let fresh = sfu
            .offer_for("a", Duration::from_secs(30))
            .expect("no fresh offer for an unanswered one");
        assert_ne!(ufrag(&first), ufrag(&fresh));

        sfu.join("a");
        let asked = sfu
            .offer_for("a", Duration::from_secs(30))
            .expect("no offer for the app's restart");
        assert_ne!(
            ufrag(&asked),
            ufrag(&fresh),
            "the restart kept the connection"
        );
        let again = sfu
            .offer_for("a", Duration::from_secs(30))
            .expect("no fresh offer after the app's restart");
        assert_ne!(
            ufrag(&again),
            ufrag(&asked),
            "the offer came again on the same connection"
        );
    }

    /// An answer for the offer that's out, which doesn't apply (#1015): the
    /// offer is gone with it, so the connection is started afresh at once,
    /// not after the backstop's wait. Only once: a second one that doesn't
    /// apply leaves it to the app's restart.
    #[test]
    fn an_answer_for_the_offer_that_doesnt_apply_gets_a_fresh_connection_once() {
        let sfu = Running::start(Duration::from_secs(600));
        let refused = |offer: &Offer| -> String {
            answer_to(offer)
                .lines()
                .filter(|line| !line.starts_with("a=fingerprint"))
                .map(|line| format!("{line}\r\n"))
                .collect()
        };
        sfu.join("a");
        let first = sfu
            .offer_for("a", Duration::from_secs(30))
            .expect("the newcomer's offer");
        sfu.answer("a", refused(&first));
        let fresh = sfu
            .offer_for("a", Duration::from_secs(30))
            .expect("no fresh offer after an answer that didn't apply");
        assert_ne!(
            ufrag(&first),
            ufrag(&fresh),
            "the offer came again on the same connection"
        );
        sfu.answer("a", refused(&fresh));
        assert!(
            sfu.offer_for("a", Duration::from_millis(1_500)).is_none(),
            "a connection the server started afresh was started afresh again"
        );
    }

    /// An answer is for an offer with the same mids in the same places
    /// (#1015); an m-line with no mid on one side says nothing.
    #[test]
    fn an_answer_is_for_the_offer_with_its_m_lines() {
        let sdp = |mids: &[Option<&str>]| -> String {
            let mut text = String::from("v=0\r\na=mid:session-level\r\n");
            for mid in mids {
                text.push_str("m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n");
                if let Some(mid) = mid {
                    text.push_str(&format!("a=mid:{mid}\r\n"));
                }
            }
            text
        };
        let offer = mids(&sdp(&[Some("abc"), Some("d3f"), Some("x9z")]));
        assert_eq!(
            offer,
            vec![
                Some("abc".to_owned()),
                Some("d3f".to_owned()),
                Some("x9z".to_owned())
            ]
        );
        assert!(answers(
            &offer,
            &mids(&sdp(&[Some("abc"), Some("d3f"), Some("x9z")]))
        ));
        assert!(answers(
            &offer,
            &mids(&sdp(&[Some("abc"), None, Some("x9z")]))
        ));
        assert!(!answers(
            &offer,
            &mids(&sdp(&[Some("abc"), Some("x9z"), Some("d3f")]))
        ));
        assert!(!answers(
            &offer,
            &mids(&sdp(&[Some("q1w"), Some("d3f"), Some("x9z")]))
        ));
        assert!(!answers(&offer, &mids(&sdp(&[Some("abc"), Some("d3f")]))));
        assert!(!answers(
            &offer,
            &mids(&sdp(&[Some("abc"), Some("d3f"), Some("x9z"), Some("r4t")]))
        ));
    }

    /// With nobody in voice the loop waits for a command instead of turning
    /// every TICK, fifty times a second on an idle server (#522); a join
    /// wakes it, and once the last person leaves it sleeps again.
    ///
    /// The waits for something to stop happening are the only fixed ones,
    /// and they can't fail on a slow machine: once the loop is waiting for a
    /// command, nothing but a command moves it.
    #[test]
    fn with_nobody_in_voice_the_loop_waits_for_a_command() {
        let sfu = Running::start(UNANSWERED);
        thread::sleep(Duration::from_millis(200));
        assert_eq!(
            sfu.taken(),
            0,
            "the loop turned {} times with nobody in voice",
            sfu.taken()
        );
        sfu.until("the loop never went to sleep", |sfu| sfu.slept() == 1);

        // Somebody joins: they get their offer, and the loop runs for them.
        let _ = sfu.commands.send(Command::Join {
            session: "a".into(),
            room: "room".into(),
        });
        let offer = sfu
            .offers
            .recv_timeout(Duration::from_secs(30))
            .expect("the newcomer's offer");
        assert_eq!(offer.session, "a");
        sfu.until("the loop never turned for somebody in voice", |sfu| {
            sfu.taken() >= 3
        });

        // They leave, and it goes back to sleep.
        let _ = sfu.commands.send(Command::Leave {
            session: "a".into(),
        });
        sfu.until("the loop never went back to sleep", |sfu| sfu.slept() == 2);
        let taken = sfu.taken();
        thread::sleep(Duration::from_millis(200));
        assert_eq!(
            sfu.taken(),
            taken,
            "the loop kept turning after everybody left"
        );
    }
}
