//! The screen socket, run by the shell (#1030, PROTOCOL §8 "Screen
//! sharing"): a Windows share made on the graphics card, and a Mac's share
//! (#1062), go to the server from here, with the computer's sound, and never
//! pass through the page.
//!
//! **Why here.** A game in front of Linger takes the computer, and the page
//! is the first thing Windows lets wait: WebView2 slows the timers and the
//! messages of a page that's covered or minimized. A frame that went
//! through the page waited with it. From here a frame goes from the card's
//! encoder to the socket on the shell's own threads, whatever the page is
//! doing. A Mac's Linger window is often covered by what it shares, and
//! WebKit holds a covered page back too.
//!
//! **What the page keeps.** Share, Stop, the box and its preview, and what
//! the person is told. It hands over the server, a token and the session
//! (`screen_share_send`), hears what the server asked (`want`), why the
//! socket ended for good (`closed`, with its code, so the words are the
//! page's own as before), the counts for the details line once a second,
//! and is asked for a fresh token before each try after a drop. A page held
//! back behind a game that doesn't answer in time has the newest token it
//! handed over tried instead, and that one turned away is a failed try, not
//! a sign-in ended. Its "no token" ends the share when the shell reads it
//! with no connection open: as the answer to its ask, or in the wait between
//! tries. Read while a try's connection is open, it changes nothing, and the
//! next ask hears it again if it's still so. One that lands just as a try
//! ends, or during the last, may end the share either way: as signed out,
//! or as dropped. The frontend owns tokens, as for the gateway
//! (`gateway.rs`).
//!
//! **The same rules as the page's socket** (`client/src/lib/screen/share.ts`),
//! so a share behaves the same whichever end sends it: one hello, then
//! frames only in the formats the server wants and only from a key frame
//! on; a frame skipped while the line to the server is behind (more than
//! `MOST_WAITING` bytes not yet handed to the system) or too big for the
//! server, the next one a key frame; the sound only while the server says
//! somebody wants it, and never queued behind a slow line; a drop tried
//! again `RETRIES` times, a second, two, four and eight apart; fifteen
//! seconds of hearing nothing, the server's `alive` included, taken as a
//! drop. Nagle is off, as on the server (#1038), so a frame isn't held for
//! an acknowledgement.
//!
//! **The fallback.** When the first connection can't be made at all (no
//! answer, or no WebSocket where one should be), `open` refuses before any
//! hello is sent, and the page sends instead, as it did before this: the
//! session has one share socket, and only one end ever opens it.
//!
//! Like `gateway.rs`, this knows nothing of Tauri: what it says and asks
//! goes through two functions, so the tests drive it over a real socket.
//!
//! Windows and the Mac send from the shell; on Linux the page still sends
//! what the shell makes, and this runs in the tests alone.
#![cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]

use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use futures_util::stream::SplitSink;
use futures_util::{SinkExt, StreamExt};
use linger_core::screen::{
    ScreenCodec, ScreenFrameHead, ScreenHello, ScreenShareSays, ScreenSoundHead,
    SCREEN_FRAME_HEADER_BYTES,
};
use serde::Serialize;
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio::time::{sleep, sleep_until, timeout, Instant};
use tokio_tungstenite::tungstenite::protocol::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

/// Where the screen socket is, under the server's address (PROTOCOL §8).
const SCREEN_PATH: &str = "/api/v1/screen";

/// How much may wait to be handed to the system before frames are skipped,
/// at Low and High: about two seconds at 6 Mbit/s, as the page's. Best and
/// Original wait for more (`Dial::most_waiting`, `common::Speed`).
pub const MOST_WAITING: usize = 1_500_000;

/// How far the sound's stamps may stray from the frames' clock before the
/// two are put together again, as the page's `SOUND_DRIFT_MICROS`: the
/// sound card's clock drifts from the computer's by a little a minute.
pub const SOUND_DRIFT_MICROS: i64 = 150_000;

/// How many times a dropped socket is tried again before the share ends, as
/// the page's `RETRIES`.
pub const RETRIES: u32 = 5;

/// Close codes the server ends a share with (PROTOCOL §8): 4001 to 4009.
/// Anything else is the line dropping, and is tried again.
fn dropped(code: u16) -> bool {
    !(4001..=4009).contains(&code)
}

/// What the screen socket's `closed` says when the page said it couldn't get
/// a token: the sign-in ended (4001's words), as the page's own sending says.
pub const NO_TOKEN: u16 = 4001;
/// What a socket that died without a closing code counts as.
pub const DROPPED: u16 = 1006;

/// How long each wait is. The tests shorten them.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// Dialling the server, the handshake included.
    pub dial: Duration,
    /// Hearing nothing, `alive` included, before the line counts as dropped
    /// (the page's `screenSilence`): three of the server's `alive`.
    pub silence: Duration,
    /// The first wait after a drop; each one after doubles, up to 8 of these.
    pub retry: Duration,
    /// Waiting for the page to hand over a token.
    pub token: Duration,
    /// How often the counts go to the page.
    pub counts: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            dial: Duration::from_secs(10),
            silence: Duration::from_secs(15),
            retry: Duration::from_secs(1),
            token: Duration::from_secs(20),
            counts: Duration::from_secs(1),
        }
    }
}

/// How long to wait before the `attempt`th try at a dropped socket: one,
/// two, four, then eight of `unit`, as the page's `retryAfter`.
fn retry_after(unit: Duration, attempt: u32) -> Duration {
    unit * 2u32.pow(attempt.min(3))
}

/// The share this socket is for, as the page knows it.
#[derive(Debug, Clone)]
pub struct Dial {
    /// The server's address, `https://…`.
    pub base_url: String,
    /// The gateway session sharing, which holds the voice seat.
    pub session_id: String,
    pub fps: u8,
    /// The formats this share makes, best first.
    pub encode: Vec<ScreenCodec>,
    /// Whether the computer's sound goes with it.
    pub sound: bool,
    /// The biggest frame sent: one over it is skipped, and a key frame
    /// asked for (`MAX_SCREEN_FRAME_BYTES` at Low and High, #1031).
    pub frame_bytes: usize,
    /// How much may wait before frames are skipped (`MOST_WAITING` at Low
    /// and High).
    pub most_waiting: usize,
}

/// What the socket asks of the capture.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ask {
    /// Encode exactly these, as the server said.
    Want(Vec<ScreenCodec>),
    /// The next frame of this format a key frame.
    Keyframe(ScreenCodec),
}

/// What the socket tells the page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Told {
    /// The server wants these, and the sound or not: the share is going.
    Want {
        codecs: Vec<ScreenCodec>,
        sound: bool,
    },
    /// A fresh access token, please (`Sender::token`): the socket is about
    /// to try again after a drop.
    Token,
    /// The socket ended for good with `code`; `after_drop` when that was on
    /// a try after a drop, which the page words as the connection going.
    Closed { code: u16, after_drop: bool },
    /// The counts so far, for the details line: once a second, and at once
    /// when the first frame comes, which is how the page knows one did.
    Counts(Counts),
}

/// What a share sent, since it started, for the details line (#1028).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Counts {
    /// Frames the capture made, one a picture.
    pub captured: u64,
    pub codecs: HashMap<ScreenCodec, CodecCounts>,
}

/// One format's part: what went, and what was skipped for the line.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct CodecCounts {
    pub sent: u64,
    pub bytes: u64,
    /// Skipped: the line to the server behind, or waiting for a key frame after.
    pub line_behind: u64,
    /// Too big for the server.
    pub too_big: u64,
}

/// Why `open` didn't: the server couldn't be reached at all, so the page
/// sends instead. What went wrong, for the app's error output.
#[derive(Debug)]
pub struct Refused(pub String);

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
type Writer = SplitSink<Socket, Message>;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The socket open now: its queue, and how many bytes wait in it.
struct Open {
    queue: mpsc::UnboundedSender<Message>,
    waiting: Arc<AtomicUsize>,
}

struct State {
    open: Option<Open>,
    wanted: Vec<ScreenCodec>,
    sound_wanted: bool,
    /// Formats whose next frame sent must be a key frame: all of them on a
    /// new socket, and one after a frame of it was skipped.
    waits_for_key: Vec<ScreenCodec>,
    /// The newest frame's stamp, and when it came: the clock the sound is
    /// stamped on.
    clock: Option<(u64, std::time::Instant)>,
    /// From the sound's clock to the frames'.
    sound_offset: Option<i64>,
    counts: Counts,
    /// The first frame has been counted, and the page told at once.
    told_first: bool,
}

/// Where the capture's frames and sound go: called from the capture's own
/// threads, it never waits on the socket.
pub struct Line {
    /// What the share makes, best first: the first is counted until the
    /// server says what it wants.
    codecs: Vec<ScreenCodec>,
    /// `Dial::frame_bytes` and `Dial::most_waiting`.
    frame_bytes: usize,
    most_waiting: usize,
    state: Mutex<State>,
    asks: Box<dyn Fn(Ask) + Send + Sync>,
    tell: Box<dyn Fn(Told) + Send + Sync>,
}

/// What `Line::frame` decided, done once the lock is let go.
struct Then {
    key: Option<ScreenCodec>,
    first: Option<Counts>,
}

impl Line {
    /// One frame, in the socket's shape (the 12-byte header, then the frame).
    pub fn frame(&self, frame: Vec<u8>) {
        let Some(head) = ScreenFrameHead::read(&frame) else {
            return;
        };
        let micros = stamp_of(&frame);
        let then = {
            let mut state = lock(&self.state);
            state.clock = Some((micros, std::time::Instant::now()));
            let counted = state
                .wanted
                .first()
                .or(self.codecs.first())
                .copied()
                .unwrap_or(head.codec);
            let mut first = None;
            if head.codec == counted {
                state.counts.captured += 1;
                if !state.told_first {
                    state.told_first = true;
                    first = Some(state.counts.clone());
                }
            }
            Then {
                key: self.send_frame(&mut state, head, frame),
                first,
            }
        };
        if let Some(counts) = then.first {
            (self.tell)(Told::Counts(counts));
        }
        if let Some(codec) = then.key {
            (self.asks)(Ask::Keyframe(codec));
        }
    }

    /// Send `frame` if it should go; answers a format whose next frame
    /// should be a key frame, after one was skipped.
    fn send_frame(
        &self,
        state: &mut State,
        head: ScreenFrameHead,
        frame: Vec<u8>,
    ) -> Option<ScreenCodec> {
        let codec = head.codec;
        if !state.wanted.contains(&codec) {
            return None;
        }
        let Some(open) = &state.open else {
            return None;
        };
        let waiting = open.waiting.load(Ordering::Relaxed);
        let queue = open.queue.clone();
        let waiting_count = open.waiting.clone();
        let counts = state.counts.codecs.entry(codec).or_default();
        // After one skipped, the frames until a key frame have nothing to build on.
        if state.waits_for_key.contains(&codec) && !head.key {
            counts.line_behind += 1;
            return None;
        }
        // Bigger than the server passes on: not sent, and the next a key frame.
        if frame.len() > self.frame_bytes {
            counts.too_big += 1;
            wait_for_key(&mut state.waits_for_key, codec);
            return Some(codec);
        }
        // The line to the server is behind: skip it rather than queue it.
        if waiting > self.most_waiting {
            counts.line_behind += 1;
            wait_for_key(&mut state.waits_for_key, codec);
            return Some(codec);
        }
        let bytes = frame.len();
        waiting_count.fetch_add(bytes, Ordering::Relaxed);
        if queue.send(Message::Binary(frame.into())).is_err() {
            waiting_count.fetch_sub(bytes, Ordering::Relaxed);
            return None;
        }
        state.waits_for_key.retain(|waits| *waits != codec);
        counts.sent += 1;
        counts.bytes += bytes as u64;
        None
    }

    /// One packet of the computer's sound, in the socket's shape, stamped on
    /// the sound's own clock: sent, stamped on the frames' clock, only while
    /// the server says somebody watching wants it, and dropped rather than
    /// queued while the line is behind.
    pub fn sound(&self, mut packet: Vec<u8>) {
        let Some(head) = ScreenSoundHead::read(&packet) else {
            return;
        };
        let mut state = lock(&self.state);
        if !state.sound_wanted {
            return;
        }
        let Some(open) = &state.open else {
            return;
        };
        if open.waiting.load(Ordering::Relaxed) > self.most_waiting {
            return;
        }
        let (queue, waiting) = (open.queue.clone(), open.waiting.clone());
        let heard = i64::try_from(head.micros).unwrap_or(i64::MAX / 2);
        let now = state.clock.map_or(heard, |(micros, at)| {
            let since = i64::try_from(at.elapsed().as_micros()).unwrap_or(0);
            i64::try_from(micros).unwrap_or(i64::MAX / 2) + since
        });
        let offset = match state.sound_offset {
            Some(offset) if (heard + offset - now).abs() <= SOUND_DRIFT_MICROS => offset,
            _ => now - heard,
        };
        state.sound_offset = Some(offset);
        let stamped = u64::try_from((heard + offset).max(0)).unwrap_or(0);
        packet[4..SCREEN_FRAME_HEADER_BYTES].copy_from_slice(&stamped.to_be_bytes());
        let bytes = packet.len();
        waiting.fetch_add(bytes, Ordering::Relaxed);
        if queue.send(Message::Binary(packet.into())).is_err() {
            waiting.fetch_sub(bytes, Ordering::Relaxed);
        }
    }

    fn opened(&self, open: Open) {
        let mut state = lock(&self.state);
        state.open = Some(open);
        state.wanted.clear();
        state.sound_wanted = false;
        state.waits_for_key.clone_from(&self.codecs);
    }

    fn shut(&self) {
        lock(&self.state).open = None;
    }

    fn want(&self, codecs: &[ScreenCodec], sound: bool) {
        let mut state = lock(&self.state);
        state.wanted = codecs.to_vec();
        state.sound_wanted = sound;
    }

    fn counts(&self) -> Counts {
        lock(&self.state).counts.clone()
    }
}

fn wait_for_key(waits: &mut Vec<ScreenCodec>, codec: ScreenCodec) {
    if !waits.contains(&codec) {
        waits.push(codec);
    }
}

/// A frame's stamp, from its header.
fn stamp_of(frame: &[u8]) -> u64 {
    let mut micros = [0u8; 8];
    micros.copy_from_slice(&frame[4..SCREEN_FRAME_HEADER_BYTES]);
    u64::from_be_bytes(micros)
}

enum Cmd {
    Token(Option<String>),
    Stop,
}

/// The page's grip on the socket: a token when asked, and stop. Dropping
/// it stops the socket too.
pub struct Sender {
    line: Arc<Line>,
    cmd: mpsc::UnboundedSender<Cmd>,
}

impl Sender {
    /// Where the capture's frames and sound go.
    pub fn line(&self) -> Arc<Line> {
        self.line.clone()
    }

    /// The token asked for (`Told::Token`), or none: the page couldn't get one.
    pub fn token(&self, token: Option<String>) {
        let _ = self.cmd.send(Cmd::Token(token));
    }

    /// Close the socket (1000) and stop.
    pub fn stop(&self) {
        let _ = self.cmd.send(Cmd::Stop);
    }
}

impl Drop for Sender {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Connect to the server for `dial`'s share: once the socket is open,
/// answers the page's grip on it, and the task that runs it, which the
/// caller spawns; nothing is sent until it runs. Refused when the server
/// couldn't be reached at all, before any hello, so the page can send
/// instead.
///
/// # Errors
///
/// `Refused`, with what went wrong.
pub async fn open(
    dial: Dial,
    token: String,
    asks: impl Fn(Ask) + Send + Sync + 'static,
    tell: impl Fn(Told) + Send + Sync + 'static,
    timing: Timing,
) -> Result<(Sender, impl Future<Output = ()> + Send), Refused> {
    let (url, _tls) = crate::gateway::socket_url(&dial.base_url, SCREEN_PATH)
        .ok_or_else(|| Refused("not a server's address".into()))?;
    crate::gateway::install_crypto_provider();
    let socket = connect(&url, timing.dial).await.map_err(Refused)?;
    let line = Arc::new(Line {
        codecs: dial.encode.clone(),
        frame_bytes: dial.frame_bytes,
        most_waiting: dial.most_waiting,
        state: Mutex::new(State {
            open: None,
            wanted: Vec::new(),
            sound_wanted: false,
            waits_for_key: dial.encode.clone(),
            clock: None,
            sound_offset: None,
            counts: Counts::default(),
            told_first: false,
        }),
        asks: Box::new(asks),
        tell: Box::new(tell),
    });
    let (cmd, commands) = mpsc::unbounded_channel();
    let runner = Runner {
        dial,
        url,
        line: line.clone(),
        commands,
        timing,
        held: String::new(),
    };
    Ok((Sender { line, cmd }, runner.run(socket, token)))
}

async fn connect(url: &str, wait: Duration) -> Result<Socket, String> {
    match timeout(
        wait,
        tokio_tungstenite::connect_async_with_config(url, None, true),
    )
    .await
    {
        Ok(Ok((socket, _))) => Ok(socket),
        Ok(Err(error)) => Err(error.to_string()),
        Err(_) => Err("no answer".into()),
    }
}

struct Runner {
    dial: Dial,
    url: String,
    line: Arc<Line>,
    commands: mpsc::UnboundedReceiver<Cmd>,
    timing: Timing,
    /// The newest token the page handed over, whenever it came: tried again
    /// when the page doesn't answer in time, as it's usually still good.
    held: String,
}

/// How one socket ended.
enum Over {
    Closed(u16),
    Stop,
}

/// What the page answered when asked for a token.
enum Fresh {
    Token(String),
    /// It said it couldn't get one.
    None,
    /// It didn't answer in time: held back behind a game, say.
    Late,
    Stop,
}

impl Runner {
    async fn run(mut self, first: Socket, token: String) {
        self.held.clone_from(&token);
        // Whether the try's token is one the page just handed over, or the
        // held one, tried while the page was late.
        let mut next = Some((first, token, true));
        let mut attempts: u32 = 0;
        loop {
            let code = match next.take() {
                Some((socket, token, fresh)) => {
                    match self.session(socket, &token, &mut attempts).await {
                        Over::Stop => return,
                        // A held token can have run out (they last 15
                        // minutes): turned away, it's a failed try, not
                        // a person signed out.
                        Over::Closed(NO_TOKEN) if !fresh => DROPPED,
                        Over::Closed(code) => code,
                    }
                }
                // A try that couldn't connect: a drop like any other.
                None => DROPPED,
            };
            if !dropped(code) || attempts >= RETRIES {
                self.end(code, attempts > 0);
                return;
            }
            let wait = retry_after(self.timing.retry, attempts);
            attempts += 1;
            if self.pause(wait).await.is_none() {
                return;
            }
            let (token, fresh) = match self.fresh_token().await {
                Fresh::Token(token) => (token, true),
                Fresh::None => {
                    self.end(NO_TOKEN, true);
                    return;
                }
                // A page that doesn't answer (held back behind a game) isn't
                // a person signed out: the last token is tried.
                Fresh::Late => (self.held.clone(), false),
                Fresh::Stop => return,
            };
            if let Ok(socket) = connect(&self.url, self.timing.dial).await {
                next = Some((socket, token, fresh));
            }
        }
    }

    fn end(&self, code: u16, after_drop: bool) {
        self.line.shut();
        (self.line.tell)(Told::Closed { code, after_drop });
    }

    /// Wait `wait`, or less if the page says stop, or says late that it
    /// has no token, which ends the share: then None.
    async fn pause(&mut self, wait: Duration) -> Option<()> {
        let until = Instant::now() + wait;
        loop {
            tokio::select! {
                () = sleep_until(until) => return Some(()),
                cmd = self.commands.recv() => match cmd {
                    // A late answer between tries: a token is kept for
                    // the next, and none ends the share as signed out.
                    Some(Cmd::Token(Some(token))) => self.held = token,
                    Some(Cmd::Token(None)) => {
                        self.end(NO_TOKEN, true);
                        return None;
                    }
                    Some(Cmd::Stop) | None => return None,
                },
            }
        }
    }

    /// Ask the page for a token.
    async fn fresh_token(&mut self) -> Fresh {
        (self.line.tell)(Told::Token);
        tokio::select! {
            () = sleep(self.timing.token) => Fresh::Late,
            cmd = self.commands.recv() => match cmd {
                Some(Cmd::Token(Some(token))) => {
                    self.held.clone_from(&token);
                    Fresh::Token(token)
                }
                Some(Cmd::Token(None)) => Fresh::None,
                Some(Cmd::Stop) | None => Fresh::Stop,
            },
        }
    }

    /// One socket, from its hello until it ends.
    async fn session(&mut self, socket: Socket, token: &str, attempts: &mut u32) -> Over {
        let (writer, mut reader) = socket.split();
        let (queue, queued) = mpsc::unbounded_channel();
        let waiting = Arc::new(AtomicUsize::new(0));
        let hello = ScreenHello::Share {
            token: token.to_string(),
            session_id: self.dial.session_id.clone(),
            fps: self.dial.fps,
            encode: self.dial.encode.clone(),
            sound: self.dial.sound.then_some(true),
        };
        let Ok(hello) = serde_json::to_string(&hello) else {
            return Over::Closed(DROPPED);
        };
        // The hello goes first: nothing else is queued before it.
        let _ = queue.send(Message::Text(hello.into()));
        self.line.opened(Open {
            queue: queue.clone(),
            waiting: waiting.clone(),
        });
        let writing = write(writer, queued, waiting);
        tokio::pin!(writing);
        let mut heard = Instant::now();
        let mut counts_at = Instant::now() + self.timing.counts;
        let over = loop {
            tokio::select! {
                read = reader.next() => match read {
                    Some(Ok(Message::Text(text))) => {
                        heard = Instant::now();
                        self.said(&text, attempts);
                    }
                    Some(Ok(Message::Close(frame))) => {
                        break Over::Closed(frame.map_or(1005, |frame| u16::from(frame.code)));
                    }
                    // Pings (answered by the socket itself), pongs, and
                    // anything else: the line is alive.
                    Some(Ok(_)) => heard = Instant::now(),
                    Some(Err(_)) | None => break Over::Closed(DROPPED),
                },
                () = &mut writing => break Over::Closed(DROPPED),
                () = sleep_until(heard + self.timing.silence) => break Over::Closed(DROPPED),
                () = sleep_until(counts_at) => {
                    counts_at = Instant::now() + self.timing.counts;
                    (self.line.tell)(Told::Counts(self.line.counts()));
                }
                cmd = self.commands.recv() => match cmd {
                    // A late answer read while this try's connection is
                    // open: a token is kept for a later try; none changes
                    // nothing now, and the next ask hears it again if it's
                    // still so.
                    Some(Cmd::Token(Some(token))) => self.held = token,
                    Some(Cmd::Token(None)) => {}
                    Some(Cmd::Stop) | None => {
                        self.line.shut();
                        let _ = queue.send(Message::Close(Some(
                            tokio_tungstenite::tungstenite::protocol::CloseFrame {
                                code: 1000.into(),
                                reason: "".into(),
                            },
                        )));
                        drop(queue);
                        // The close frame out, briefly: the server learns
                        // at once that the share stopped.
                        let _ = timeout(Duration::from_millis(750), &mut writing).await;
                        return Over::Stop;
                    }
                },
            }
        };
        self.line.shut();
        over
    }

    /// A text message from the server.
    fn said(&self, text: &str, attempts: &mut u32) {
        // Ops it doesn't know are ignored (PROTOCOL §9).
        let Ok(said) = serde_json::from_str::<ScreenShareSays>(text) else {
            return;
        };
        match said {
            ScreenShareSays::Want { codecs, sound } => {
                *attempts = 0;
                let sound = sound == Some(true);
                self.line.want(&codecs, sound);
                (self.line.asks)(Ask::Want(codecs.clone()));
                // Somebody new is watching: they needn't wait for the screen to change.
                for codec in &codecs {
                    (self.line.asks)(Ask::Keyframe(*codec));
                }
                (self.line.tell)(Told::Want { codecs, sound });
            }
            ScreenShareSays::Keyframe { codec } => (self.line.asks)(Ask::Keyframe(codec)),
            ScreenShareSays::Alive => {}
        }
    }
}

/// Hand what's queued to the socket, one message at a time, each flushed:
/// `waiting` counts what's queued and not yet handed to the system. Ends
/// when the socket fails or the queue is let go.
async fn write(
    mut writer: Writer,
    mut queued: mpsc::UnboundedReceiver<Message>,
    waiting: Arc<AtomicUsize>,
) {
    while let Some(message) = queued.recv().await {
        let bytes = match &message {
            Message::Binary(data) => data.len(),
            _ => 0,
        };
        let sent = writer.send(message).await;
        waiting.fetch_sub(bytes, Ordering::Relaxed);
        if sent.is_err() {
            return;
        }
    }
    // Let go, on Stop: whatever was queued has gone, the close frame last.
    let _ = writer.flush().await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use linger_core::limits::MAX_SCREEN_FRAME_BYTES;
    use linger_core::screen::{ScreenQuality, ScreenSoundHead};
    use tokio::net::TcpListener;
    use tokio_tungstenite::tungstenite::protocol::CloseFrame;

    type Served = WebSocketStream<TcpStream>;

    const AVC1: ScreenCodec = ScreenCodec::Avc1;
    const VP8: ScreenCodec = ScreenCodec::Vp8;

    fn quick() -> Timing {
        Timing {
            dial: Duration::from_secs(2),
            silence: Duration::from_secs(5),
            retry: Duration::from_millis(10),
            token: Duration::from_secs(2),
            counts: Duration::from_millis(100),
        }
    }

    fn dial(port: u16, encode: Vec<ScreenCodec>, sound: bool) -> Dial {
        Dial {
            base_url: format!("http://127.0.0.1:{port}"),
            session_id: "s-1".into(),
            fps: 60,
            encode,
            sound,
            frame_bytes: MAX_SCREEN_FRAME_BYTES,
            most_waiting: MOST_WAITING,
        }
    }

    /// What the socket asked of the capture and told the page.
    struct Heard {
        asks: Arc<Mutex<Vec<Ask>>>,
        told: mpsc::UnboundedReceiver<Told>,
    }

    impl Heard {
        async fn told(&mut self, wanted: impl Fn(&Told) -> bool) -> Told {
            loop {
                let told = timeout(Duration::from_secs(10), self.told.recv())
                    .await
                    .expect("told something in time")
                    .expect("still telling");
                if wanted(&told) {
                    return told;
                }
            }
        }

        fn asked(&self) -> Vec<Ask> {
            lock(&self.asks).clone()
        }
    }

    async fn listen() -> (TcpListener, u16) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("address").port();
        (listener, port)
    }

    async fn accept(listener: &TcpListener) -> Served {
        let (stream, _) = timeout(Duration::from_secs(10), listener.accept())
            .await
            .expect("a connection in time")
            .expect("accept");
        tokio_tungstenite::accept_async(stream)
            .await
            .expect("upgrade")
    }

    async fn share(dial: Dial, timing: Timing) -> (Sender, Heard) {
        let asks = Arc::new(Mutex::new(Vec::new()));
        let (tells, told) = mpsc::unbounded_channel();
        let (sender, run) = open(
            dial,
            "token-1".into(),
            {
                let asks = asks.clone();
                move |ask| lock(&asks).push(ask)
            },
            move |told| {
                let _ = tells.send(told);
            },
            timing,
        )
        .await
        .expect("connected");
        tokio::spawn(run);
        (sender, Heard { asks, told })
    }

    /// A share dialled and the stand-in server's end of it, at once: the
    /// handshake needs both.
    async fn connected(
        dial: Dial,
        timing: Timing,
        listener: &TcpListener,
    ) -> (Sender, Heard, Served) {
        let ((sender, heard), served) = tokio::join!(share(dial, timing), accept(listener));
        (sender, heard, served)
    }

    async fn next(served: &mut Served) -> Message {
        loop {
            let message = timeout(Duration::from_secs(10), served.next())
                .await
                .expect("a message in time")
                .expect("still open")
                .expect("a message");
            if !matches!(message, Message::Ping(_) | Message::Pong(_)) {
                return message;
            }
        }
    }

    async fn hello(served: &mut Served) -> serde_json::Value {
        let Message::Text(text) = next(served).await else {
            panic!("the hello first");
        };
        serde_json::from_str(&text).expect("json")
    }

    async fn binary(served: &mut Served) -> Vec<u8> {
        match next(served).await {
            Message::Binary(data) => data.to_vec(),
            other => panic!("wanted a frame, got {other:?}"),
        }
    }

    async fn say(served: &mut Served, said: serde_json::Value) {
        served
            .send(Message::Text(said.to_string().into()))
            .await
            .expect("said");
    }

    fn frame(codec: ScreenCodec, key: bool, micros: u64, len: usize) -> Vec<u8> {
        super::super::common::packed(codec, key, micros, &vec![7u8; len])
    }

    fn sound(micros: u64) -> Vec<u8> {
        let mut packet = ScreenSoundHead { micros }.write().to_vec();
        packet.extend_from_slice(&[0xfc, 0xff, 0xfe]);
        packet
    }

    /// The server takes a frame's key flag and stamp as they were packed.
    fn read(frame: &[u8]) -> (ScreenFrameHead, u64) {
        (
            ScreenFrameHead::read(frame).expect("a frame"),
            stamp_of(frame),
        )
    }

    #[tokio::test]
    async fn the_hello_comes_first_then_only_wanted_frames_from_a_key_frame() {
        let (listener, port) = listen().await;
        let (sender, mut heard, mut served) =
            connected(dial(port, vec![AVC1, VP8], true), quick(), &listener).await;
        let said = hello(&mut served).await;
        assert_eq!(
            said,
            serde_json::json!({ "op": "share", "token": "token-1", "session_id": "s-1", "fps": 60, "encode": ["avc1", "vp8"], "sound": true })
        );
        let line = sender.line();
        // Nothing is wanted yet: nothing goes.
        line.frame(frame(AVC1, true, 1_000, 10));
        say(
            &mut served,
            serde_json::json!({ "op": "want", "codecs": ["avc1"] }),
        )
        .await;
        assert_eq!(
            heard.told(|told| matches!(told, Told::Want { .. })).await,
            Told::Want {
                codecs: vec![AVC1],
                sound: false
            }
        );
        assert_eq!(
            heard.asked(),
            vec![Ask::Want(vec![AVC1]), Ask::Keyframe(AVC1)]
        );
        // Not a key frame yet: it has nothing to build on, and is let go.
        line.frame(frame(AVC1, false, 2_000, 10));
        // VP8 isn't wanted.
        line.frame(frame(VP8, true, 2_000, 10));
        line.frame(frame(AVC1, true, 3_000, 10));
        line.frame(frame(AVC1, false, 4_000, 10));
        let (first, at) = read(&binary(&mut served).await);
        assert_eq!((first.codec, first.key, at), (AVC1, true, 3_000));
        let (second, at) = read(&binary(&mut served).await);
        assert_eq!((second.codec, second.key, at), (AVC1, false, 4_000));
        let counts = line.counts();
        let avc1 = &counts.codecs[&AVC1];
        assert_eq!((counts.captured, avc1.sent, avc1.line_behind), (4, 2, 1));
        assert_eq!(avc1.bytes, 2 * (SCREEN_FRAME_HEADER_BYTES as u64 + 10));
        drop(sender);
    }

    #[tokio::test]
    async fn the_first_frame_is_told_at_once_for_the_pages_watch() {
        let (listener, port) = listen().await;
        let mut slow = quick();
        slow.counts = Duration::from_secs(60);
        let (sender, mut heard, _served) =
            connected(dial(port, vec![AVC1], false), slow, &listener).await;
        sender.line().frame(frame(AVC1, true, 1_000, 10));
        let told = heard.told(|told| matches!(told, Told::Counts(_))).await;
        let Told::Counts(counts) = told else {
            unreachable!()
        };
        assert_eq!(counts.captured, 1);
    }

    #[tokio::test]
    async fn a_key_frame_the_server_asks_for_reaches_the_capture() {
        let (listener, port) = listen().await;
        let (_sender, mut heard, mut served) =
            connected(dial(port, vec![AVC1], false), quick(), &listener).await;
        hello(&mut served).await;
        say(
            &mut served,
            serde_json::json!({ "op": "keyframe", "codec": "avc1" }),
        )
        .await;
        // An op this app doesn't know is let be (PROTOCOL §9).
        say(
            &mut served,
            serde_json::json!({ "op": "later", "codecs": ["avc1"] }),
        )
        .await;
        say(
            &mut served,
            serde_json::json!({ "op": "want", "codecs": [] }),
        )
        .await;
        heard.told(|told| matches!(told, Told::Want { .. })).await;
        assert_eq!(heard.asked(), vec![Ask::Keyframe(AVC1), Ask::Want(vec![])]);
    }

    #[tokio::test]
    async fn the_sound_goes_only_while_wanted_on_the_frames_clock() {
        let (listener, port) = listen().await;
        let (sender, mut heard, mut served) =
            connected(dial(port, vec![AVC1], true), quick(), &listener).await;
        hello(&mut served).await;
        let line = sender.line();
        say(
            &mut served,
            serde_json::json!({ "op": "want", "codecs": ["avc1"] }),
        )
        .await;
        heard.told(|told| matches!(told, Told::Want { .. })).await;
        // Not wanted: not sent.
        line.sound(sound(5_000_000));
        say(
            &mut served,
            serde_json::json!({ "op": "want", "codecs": ["avc1"], "sound": true }),
        )
        .await;
        assert_eq!(
            heard.told(|told| matches!(told, Told::Want { .. })).await,
            Told::Want {
                codecs: vec![AVC1],
                sound: true
            }
        );
        // The frames' clock is at 1 s; the sound's at 5 s: it's put on the frames'.
        line.frame(frame(AVC1, true, 1_000_000, 10));
        line.sound(sound(5_000_000));
        line.sound(sound(5_020_000));
        let first = binary(&mut served).await;
        assert!(read(&first).0.key);
        let one = ScreenSoundHead::read(&binary(&mut served).await)
            .expect("sound")
            .micros;
        let two = ScreenSoundHead::read(&binary(&mut served).await)
            .expect("sound")
            .micros;
        assert!((1_000_000..1_100_000).contains(&one), "stamped {one}");
        assert_eq!(two - one, 20_000, "the gap between packets is kept");
        // The server says nobody wants it any more: none goes.
        say(
            &mut served,
            serde_json::json!({ "op": "want", "codecs": ["avc1"] }),
        )
        .await;
        heard
            .told(|told| matches!(told, Told::Want { sound: false, .. }))
            .await;
        line.sound(sound(5_040_000));
        line.frame(frame(AVC1, false, 1_040_000, 10));
        let (after, _) = read(&binary(&mut served).await);
        assert!(!after.key, "the frame, and no sound before it");
    }

    #[tokio::test]
    async fn a_frame_too_big_for_the_server_isnt_sent_and_the_next_is_a_key_frame() {
        let (listener, port) = listen().await;
        let (sender, mut heard, mut served) =
            connected(dial(port, vec![AVC1], false), quick(), &listener).await;
        hello(&mut served).await;
        say(
            &mut served,
            serde_json::json!({ "op": "want", "codecs": ["avc1"] }),
        )
        .await;
        heard.told(|told| matches!(told, Told::Want { .. })).await;
        let line = sender.line();
        line.frame(frame(AVC1, true, 1_000, 10));
        line.frame(frame(AVC1, false, 2_000, MAX_SCREEN_FRAME_BYTES));
        line.frame(frame(AVC1, false, 3_000, 10));
        line.frame(frame(AVC1, true, 4_000, 10));
        assert_eq!(read(&binary(&mut served).await).1, 1_000);
        assert_eq!(read(&binary(&mut served).await).1, 4_000);
        let counts = line.counts();
        assert_eq!(
            (
                counts.codecs[&AVC1].too_big,
                counts.codecs[&AVC1].line_behind
            ),
            (1, 1)
        );
        assert_eq!(heard.asked().last(), Some(&Ask::Keyframe(AVC1)));
    }

    #[tokio::test]
    async fn a_bigger_options_frames_go_up_to_its_own_limit() {
        // Original size (#1031): frames up to 4 MiB, to a server that says
        // it takes them; past that, skipped as at High.
        let (listener, port) = listen().await;
        let big = crate::screen_shell::common::speed(ScreenQuality::Original, true);
        let dial = Dial {
            frame_bytes: big.frame_bytes(),
            most_waiting: big.most_waiting(),
            ..dial(port, vec![AVC1], false)
        };
        let (sender, mut heard, mut served) = connected(dial, quick(), &listener).await;
        hello(&mut served).await;
        say(
            &mut served,
            serde_json::json!({ "op": "want", "codecs": ["avc1"] }),
        )
        .await;
        heard.told(|told| matches!(told, Told::Want { .. })).await;
        let line = sender.line();
        line.frame(frame(AVC1, true, 1_000, 3 * 1024 * 1024));
        line.frame(frame(AVC1, true, 2_000, big.frame_bytes()));
        line.frame(frame(AVC1, true, 3_000, 10));
        assert_eq!(read(&binary(&mut served).await).1, 1_000);
        assert_eq!(read(&binary(&mut served).await).1, 3_000);
        assert_eq!(line.counts().codecs[&AVC1].too_big, 1);
    }

    #[test]
    fn a_line_behind_skips_frames_until_a_key_frame_and_drops_the_sound() {
        let asked = Arc::new(Mutex::new(Vec::new()));
        let line = Line {
            codecs: vec![AVC1],
            frame_bytes: MAX_SCREEN_FRAME_BYTES,
            most_waiting: MOST_WAITING,
            state: Mutex::new(State {
                open: None,
                wanted: Vec::new(),
                sound_wanted: false,
                waits_for_key: vec![AVC1],
                clock: None,
                sound_offset: None,
                counts: Counts::default(),
                told_first: false,
            }),
            asks: Box::new({
                let asked = asked.clone();
                move |ask| lock(&asked).push(ask)
            }),
            tell: Box::new(|_| {}),
        };
        // A socket that never takes anything: what's queued stays waiting.
        let (queue, mut queued) = mpsc::unbounded_channel();
        let waiting = Arc::new(AtomicUsize::new(0));
        line.opened(Open {
            queue,
            waiting: waiting.clone(),
        });
        line.want(&[AVC1], true);
        let big = 600_000;
        line.frame(frame(AVC1, true, 1, big));
        line.frame(frame(AVC1, false, 2, big));
        line.frame(frame(AVC1, false, 3, big));
        assert!(waiting.load(Ordering::Relaxed) > MOST_WAITING);
        // Behind: skipped, a key frame asked for, and the frames after it wait for one.
        line.frame(frame(AVC1, false, 4, 10));
        line.sound(sound(5));
        line.frame(frame(AVC1, false, 6, 10));
        let mut sent = 0;
        while queued.try_recv().is_ok() {
            sent += 1;
        }
        assert_eq!(sent, 3);
        let counts = line.counts();
        assert_eq!(
            (counts.codecs[&AVC1].sent, counts.codecs[&AVC1].line_behind),
            (3, 2)
        );
        assert_eq!(lock(&asked).as_slice(), [Ask::Keyframe(AVC1)]);
        // Taken by the system: the line has room, and a key frame goes again.
        waiting.store(0, Ordering::Relaxed);
        line.frame(frame(AVC1, false, 7, 10));
        line.frame(frame(AVC1, true, 8, 10));
        let (frame, at) = match queued.try_recv() {
            Ok(Message::Binary(data)) => read(&data),
            other => panic!("wanted the key frame, got {other:?}"),
        };
        assert_eq!((frame.key, at), (true, 8));
    }

    #[tokio::test]
    async fn pings_are_answered_while_nothing_is_sent() {
        let (listener, port) = listen().await;
        let (_sender, _heard, mut served) =
            connected(dial(port, vec![AVC1], false), quick(), &listener).await;
        hello(&mut served).await;
        say(
            &mut served,
            serde_json::json!({ "op": "want", "codecs": [] }),
        )
        .await;
        served
            .send(Message::Ping(vec![4, 2].into()))
            .await
            .expect("ping");
        let pong = timeout(Duration::from_secs(2), async {
            loop {
                match served.next().await {
                    Some(Ok(Message::Pong(data))) => return data.to_vec(),
                    Some(Ok(_)) => {}
                    other => panic!("the socket went: {other:?}"),
                }
            }
        })
        .await
        .expect("a pong in time");
        assert_eq!(pong, vec![4, 2]);
    }

    #[tokio::test]
    async fn a_dropped_line_comes_back_with_a_fresh_token_from_a_key_frame() {
        let (listener, port) = listen().await;
        let (sender, mut heard, mut served) =
            connected(dial(port, vec![AVC1], false), quick(), &listener).await;
        hello(&mut served).await;
        say(
            &mut served,
            serde_json::json!({ "op": "want", "codecs": ["avc1"] }),
        )
        .await;
        heard.told(|told| matches!(told, Told::Want { .. })).await;
        let line = sender.line();
        line.frame(frame(AVC1, true, 1_000, 10));
        assert_eq!(read(&binary(&mut served).await).1, 1_000);
        // The line drops, without a closing frame.
        drop(served);
        heard.told(|told| *told == Told::Token).await;
        sender.token(Some("token-2".into()));
        let mut served = accept(&listener).await;
        let said = hello(&mut served).await;
        assert_eq!(said["token"], "token-2");
        // Until the server says again, nothing goes; then from a key frame.
        line.frame(frame(AVC1, false, 2_000, 10));
        say(
            &mut served,
            serde_json::json!({ "op": "want", "codecs": ["avc1"] }),
        )
        .await;
        heard.told(|told| matches!(told, Told::Want { .. })).await;
        line.frame(frame(AVC1, false, 3_000, 10));
        line.frame(frame(AVC1, true, 4_000, 10));
        let (key, at) = read(&binary(&mut served).await);
        assert_eq!((key.key, at), (true, 4_000));
        // A closing code after the drop ends it, said as after a drop.
        served
            .close(Some(CloseFrame {
                code: 4007.into(),
                reason: "".into(),
            }))
            .await
            .expect("closed");
        assert_eq!(
            heard.told(|told| matches!(told, Told::Closed { .. })).await,
            Told::Closed {
                code: 4007,
                after_drop: false
            }
        );
    }

    #[tokio::test]
    async fn a_line_that_goes_quiet_counts_as_dropped() {
        let (listener, port) = listen().await;
        let mut timing = quick();
        timing.silence = Duration::from_millis(300);
        let (_sender, mut heard, mut served) =
            connected(dial(port, vec![AVC1], false), timing, &listener).await;
        hello(&mut served).await;
        // Nothing more from the server, not even `alive`.
        heard.told(|told| *told == Told::Token).await;
        drop(served);
    }

    #[tokio::test]
    async fn the_servers_closing_code_ends_it_and_is_said() {
        for (code, after_drop) in [(4007_u16, false), (4006, false), (4002, false)] {
            let (listener, port) = listen().await;
            let (_sender, mut heard, mut served) =
                connected(dial(port, vec![AVC1], false), quick(), &listener).await;
            hello(&mut served).await;
            served
                .close(Some(CloseFrame {
                    code: code.into(),
                    reason: "".into(),
                }))
                .await
                .expect("closed");
            assert_eq!(
                heard
                    .told(|told| matches!(told, Told::Closed { .. } | Told::Token))
                    .await,
                Told::Closed { code, after_drop }
            );
        }
    }

    #[tokio::test]
    async fn tries_after_a_drop_run_out_and_it_ends_as_dropped() {
        let (listener, port) = listen().await;
        let (sender, mut heard, served) =
            connected(dial(port, vec![AVC1], false), quick(), &listener).await;
        drop(served);
        // Every try after it is let in and dropped at once.
        let refusing = tokio::spawn(async move {
            loop {
                if let Ok((stream, _)) = listener.accept().await {
                    drop(stream);
                }
            }
        });
        let mut tokens = 0;
        let closed = loop {
            match heard.told(|_| true).await {
                Told::Token => {
                    tokens += 1;
                    sender.token(Some(format!("token-{tokens}")));
                }
                Told::Closed { code, after_drop } => break (code, after_drop),
                _ => {}
            }
        };
        refusing.abort();
        assert_eq!(tokens, RETRIES);
        assert_eq!(closed, (DROPPED, true));
    }

    #[tokio::test]
    async fn no_token_after_a_drop_ends_it_as_signed_out() {
        let (listener, port) = listen().await;
        let (sender, mut heard, served) =
            connected(dial(port, vec![AVC1], false), quick(), &listener).await;
        drop(served);
        heard.told(|told| *told == Told::Token).await;
        sender.token(None);
        assert_eq!(
            heard.told(|told| matches!(told, Told::Closed { .. })).await,
            Told::Closed {
                code: NO_TOKEN,
                after_drop: true
            }
        );
    }

    #[tokio::test]
    async fn a_page_that_never_hands_over_a_token_has_the_last_one_tried() {
        let (listener, port) = listen().await;
        let timing = Timing {
            token: Duration::from_millis(50),
            ..quick()
        };
        let (_sender, mut heard, served) =
            connected(dial(port, vec![AVC1], false), timing, &listener).await;
        drop(served);
        // Asked, never answered: held back behind a game, not signed out.
        heard.told(|told| *told == Told::Token).await;
        let mut served = accept(&listener).await;
        assert_eq!(hello(&mut served).await["token"], "token-1");
    }

    #[tokio::test]
    async fn a_held_token_turned_away_is_a_failed_try_not_signed_out() {
        let (listener, port) = listen().await;
        let timing = Timing {
            token: Duration::from_millis(50),
            ..quick()
        };
        let (_sender, mut heard, served) =
            connected(dial(port, vec![AVC1], false), timing, &listener).await;
        drop(served);
        // The page never answers; each try's held token is turned away as
        // run out (they last 15 minutes).
        let refusing = tokio::spawn(async move {
            loop {
                let mut served = accept(&listener).await;
                hello(&mut served).await;
                let _ = served
                    .close(Some(CloseFrame {
                        code: NO_TOKEN.into(),
                        reason: "".into(),
                    }))
                    .await;
            }
        });
        let closed = loop {
            if let Told::Closed { code, after_drop } = heard.told(|_| true).await {
                break (code, after_drop);
            }
        };
        refusing.abort();
        assert_eq!(closed, (DROPPED, true));
    }

    /// A share back on the held token, the server wanting it, when the page
    /// answers its ask, late, with no token: as after #1043's fourth review.
    async fn back_on_the_held_token_then_no_token(
        listener: &TcpListener,
        port: u16,
    ) -> (Sender, Heard, Served) {
        let timing = Timing {
            token: Duration::from_millis(50),
            ..quick()
        };
        let (sender, mut heard, served) =
            connected(dial(port, vec![AVC1], false), timing, listener).await;
        drop(served);
        heard.told(|told| *told == Told::Token).await;
        let mut served = accept(listener).await;
        assert_eq!(hello(&mut served).await["token"], "token-1");
        say(
            &mut served,
            serde_json::json!({ "op": "want", "codecs": ["avc1"] }),
        )
        .await;
        heard.told(|told| matches!(told, Told::Want { .. })).await;
        sender.token(None);
        // Two rounds of counts: the session has read the answer by then.
        heard.told(|told| matches!(told, Told::Counts(_))).await;
        heard.told(|told| matches!(told, Told::Counts(_))).await;
        (sender, heard, served)
    }

    #[tokio::test]
    async fn no_token_said_while_the_share_runs_ends_nothing() {
        let (listener, port) = listen().await;
        let (_sender, mut heard, mut served) =
            back_on_the_held_token_then_no_token(&listener, port).await;
        // Another device takes the share over: said as that, not signed out.
        served
            .close(Some(CloseFrame {
                code: 4006.into(),
                reason: "".into(),
            }))
            .await
            .expect("closed");
        assert_eq!(
            heard.told(|told| matches!(told, Told::Closed { .. })).await,
            Told::Closed {
                code: 4006,
                after_drop: false
            }
        );
    }

    #[tokio::test]
    async fn no_token_said_while_the_share_runs_still_has_a_drop_tried_again() {
        let (listener, port) = listen().await;
        let (_sender, mut heard, served) =
            back_on_the_held_token_then_no_token(&listener, port).await;
        drop(served);
        assert_eq!(
            heard
                .told(|told| matches!(told, Told::Token | Told::Closed { .. }))
                .await,
            Told::Token
        );
    }

    #[tokio::test]
    async fn no_token_said_between_tries_ends_it_as_signed_out() {
        let (listener, port) = listen().await;
        let timing = Timing {
            token: Duration::from_millis(50),
            retry: Duration::from_secs(2),
            ..quick()
        };
        let (sender, mut heard, served) =
            connected(dial(port, vec![AVC1], false), timing, &listener).await;
        drop(served);
        // During the wait before the first try.
        tokio::time::sleep(Duration::from_millis(100)).await;
        sender.token(None);
        assert_eq!(
            heard
                .told(|told| matches!(told, Told::Token | Told::Closed { .. }))
                .await,
            Told::Closed {
                code: NO_TOKEN,
                after_drop: true
            }
        );
    }

    #[tokio::test]
    async fn a_fresh_token_turned_away_ends_it_as_signed_out() {
        let (listener, port) = listen().await;
        let (sender, mut heard, served) =
            connected(dial(port, vec![AVC1], false), quick(), &listener).await;
        drop(served);
        heard.told(|told| *told == Told::Token).await;
        sender.token(Some("token-2".into()));
        let mut served = accept(&listener).await;
        assert_eq!(hello(&mut served).await["token"], "token-2");
        served
            .close(Some(CloseFrame {
                code: NO_TOKEN.into(),
                reason: "".into(),
            }))
            .await
            .expect("closed");
        assert_eq!(
            heard.told(|told| matches!(told, Told::Closed { .. })).await,
            Told::Closed {
                code: NO_TOKEN,
                after_drop: true
            }
        );
    }

    #[tokio::test]
    async fn a_token_after_a_held_one_is_turned_away_brings_the_share_back() {
        let (listener, port) = listen().await;
        let timing = Timing {
            // Long enough that the second ask is answered in time on a busy
            // machine; the first is never answered.
            token: Duration::from_millis(500),
            ..quick()
        };
        let (sender, mut heard, served) =
            connected(dial(port, vec![AVC1], false), timing, &listener).await;
        drop(served);
        heard.told(|told| *told == Told::Token).await;
        // The page is late: the held token is tried, and has run out.
        let mut served = accept(&listener).await;
        assert_eq!(hello(&mut served).await["token"], "token-1");
        served
            .close(Some(CloseFrame {
                code: NO_TOKEN.into(),
                reason: "".into(),
            }))
            .await
            .expect("closed");
        // The next ask is answered.
        assert_eq!(
            heard
                .told(|told| matches!(told, Told::Token | Told::Closed { .. }))
                .await,
            Told::Token
        );
        sender.token(Some("token-2".into()));
        let mut served = accept(&listener).await;
        assert_eq!(hello(&mut served).await["token"], "token-2");
        say(
            &mut served,
            serde_json::json!({ "op": "want", "codecs": ["avc1"] }),
        )
        .await;
        heard.told(|told| matches!(told, Told::Want { .. })).await;
    }

    #[tokio::test]
    async fn a_token_that_comes_late_is_the_one_tried_next() {
        let (listener, port) = listen().await;
        let timing = Timing {
            token: Duration::from_millis(50),
            retry: Duration::from_millis(300),
            ..quick()
        };
        let (sender, mut heard, served) =
            connected(dial(port, vec![AVC1], false), timing, &listener).await;
        drop(served);
        heard.told(|told| *told == Told::Token).await;
        // The first try, with the last token; refused, so it tries again.
        drop(accept(&listener).await);
        // The page's answer to the first ask comes during the wait after it.
        sender.token(Some("token-late".into()));
        heard.told(|told| *told == Told::Token).await;
        let mut served = accept(&listener).await;
        assert_eq!(hello(&mut served).await["token"], "token-late");
    }

    #[tokio::test]
    async fn a_server_that_cant_be_reached_is_refused_before_any_hello() {
        let (listener, port) = listen().await;
        drop(listener);
        let refused = open(
            dial(port, vec![AVC1], false),
            "token-1".into(),
            |_| {},
            |_| {},
            quick(),
        )
        .await;
        assert!(refused.is_err());
        // Not a server's address at all.
        let mut odd = dial(port, vec![AVC1], false);
        odd.base_url = "ftp://example".into();
        assert!(open(odd, "t".into(), |_| {}, |_| {}, quick())
            .await
            .is_err());
    }

    /// The sender against a real server, run by `scripts/screen-shell-check.mjs`,
    /// which starts the server, puts this session in voice, watches it, cuts
    /// the line and takes the share over, and reads what reached the
    /// watcher. Stand-in frames at 60 a second, a key frame every 2 s and
    /// whenever asked, and a sound packet every 20 ms: the server reads
    /// neither. It says what the socket told it on its output, one line each.
    #[tokio::test]
    #[ignore = "needs a real server: scripts/screen-shell-check.mjs runs it"]
    async fn sends_to_a_real_server() {
        let read = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} not set"));
        let dial = Dial {
            base_url: read("LINGER_SEND_BASE"),
            session_id: read("LINGER_SEND_SESSION"),
            fps: 60,
            encode: vec![AVC1],
            sound: true,
            frame_bytes: MAX_SCREEN_FRAME_BYTES,
            most_waiting: MOST_WAITING,
        };
        let token = read("LINGER_SEND_TOKEN");
        let seconds: u64 = read("LINGER_SEND_SECONDS").parse().expect("seconds");
        let key = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let (tells, mut told) = mpsc::unbounded_channel();
        let (sender, run) = open(
            dial,
            token.clone(),
            {
                let key = key.clone();
                move |ask| {
                    println!("ASK {ask:?}");
                    if matches!(ask, Ask::Keyframe(_)) {
                        key.store(true, Ordering::Relaxed);
                    }
                }
            },
            move |told| {
                let _ = tells.send(told);
            },
            Timing::default(),
        )
        .await
        .expect("connected");
        tokio::spawn(run);
        let line = sender.line();
        let started = std::time::Instant::now();
        let mut frame_at = Instant::now();
        let mut sound_at = Instant::now();
        let mut frames: u64 = 0;
        let mut last_key = std::time::Instant::now();
        loop {
            tokio::select! {
                () = sleep_until(frame_at) => {
                    frame_at += Duration::from_micros(16_667);
                    frames += 1;
                    let micros = u64::try_from(started.elapsed().as_micros()).unwrap_or(0);
                    let is_key = key.swap(false, Ordering::Relaxed) || last_key.elapsed() > Duration::from_secs(2);
                    if is_key {
                        last_key = std::time::Instant::now();
                    }
                    // About 6 Mbit/s: a key frame ten times the rest.
                    let size = if is_key { 100_000 } else { 10_000 + usize::try_from(frames % 7).unwrap_or(0) * 100 };
                    line.frame(super::super::common::packed(AVC1, is_key, micros, &vec![0x41; size]));
                }
                () = sleep_until(sound_at) => {
                    sound_at += Duration::from_millis(20);
                    let micros = u64::try_from(started.elapsed().as_micros()).unwrap_or(0);
                    line.sound(sound(micros));
                }
                said = told.recv() => match said {
                    Some(Told::Closed { code, after_drop }) => {
                        println!("CLOSED {code} {after_drop}");
                        return;
                    }
                    Some(Told::Token) => {
                        println!("TOKEN");
                        sender.token(Some(token.clone()));
                    }
                    Some(Told::Want { codecs, sound }) => println!("WANT {codecs:?} {sound}"),
                    Some(Told::Counts(counts)) => {
                        let avc1 = counts.codecs.get(&AVC1).cloned().unwrap_or_default();
                        println!("COUNTS {} {} {} {}", counts.captured, avc1.sent, avc1.line_behind, avc1.too_big);
                    }
                    None => return,
                },
                () = sleep(Duration::from_secs(seconds).saturating_sub(started.elapsed())) => {
                    println!("DONE");
                    sender.stop();
                    sleep(Duration::from_millis(500)).await;
                    return;
                }
            }
        }
    }

    #[tokio::test]
    async fn stop_closes_the_socket_as_a_stop() {
        let (listener, port) = listen().await;
        let (sender, _heard, mut served) =
            connected(dial(port, vec![AVC1], false), quick(), &listener).await;
        hello(&mut served).await;
        sender.stop();
        match next(&mut served).await {
            Message::Close(Some(frame)) => assert_eq!(u16::from(frame.code), 1000),
            other => panic!("wanted a close, got {other:?}"),
        }
    }
}
