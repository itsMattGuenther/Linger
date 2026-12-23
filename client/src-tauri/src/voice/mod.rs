//! Voice: one connection to the server's voice forwarding (SPEC §4.14,
//! ARCHITECTURE §2, #197).
//!
//! Audio lives in Rust rather than in the WebView, and this is where. The
//! server offers one `RTCPeerConnection` per client: an m-line for the
//! microphone, and one per other person in the room. This end only answers.
//! The mesh that came before it, one connection per pair of people, is gone
//! (#306).
//!
//! **The whole path is here.** Real DTLS, real ICE, real RTP, real sound:
//! `audio::Source` frames are Opus-encoded once and written to the outbound
//! track, and every inbound track is decoded and handed to the `audio::Sink`,
//! which mixes. The devices behind those two traits are `device.rs`; the tests
//! use the stand-ins in `audio.rs`.
//!
//! **Loopback proves little about a real network.** AGENTS §"Where you will be
//! wrong" is explicit that WebRTC written from memory works on localhost and
//! dies behind carrier-grade NAT. What the tests prove is that two engines and
//! the forwarding server on one machine negotiate, carry packets, and that a
//! tone sent by one comes out of the other's sink; the real-network checks are
//! what count.

pub mod audio;
pub mod cleanup;
pub mod codec;
pub mod device;
pub mod level;
mod restart;

use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use bytes::Bytes;
use linger_core::gateway::{ClientFrame, VoiceControls, VoiceTrack};
use linger_core::RoomId;
use tokio::sync::{mpsc, Mutex};
use tokio::task::JoinHandle;
use webrtc::api::interceptor_registry::register_default_interceptors;
use webrtc::api::media_engine::{MediaEngine, MIME_TYPE_OPUS};
use webrtc::api::setting_engine::SettingEngine;
use webrtc::api::APIBuilder;
pub use webrtc::ice_transport::ice_server::RTCIceServer;
use webrtc::interceptor::registry::Registry;
use webrtc::media::Sample;
use webrtc::peer_connection::configuration::RTCConfiguration;
use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState;
use webrtc::peer_connection::sdp::session_description::RTCSessionDescription;
use webrtc::peer_connection::RTCPeerConnection;
use webrtc::rtp::extension::audio_level_extension::AudioLevelExtension;
use webrtc::rtp_transceiver::rtp_codec::{
    RTCRtpCodecCapability, RTCRtpHeaderExtensionCapability, RTPCodecType,
};
use webrtc::rtp_transceiver::rtp_transceiver_direction::RTCRtpTransceiverDirection;
use webrtc::rtp_transceiver::RTCRtpTransceiverInit;
use webrtc::track::track_local::track_local_static_sample::TrackLocalStaticSample;
use webrtc::track::track_remote::TrackRemote;

use audio::{Devices, Sink, Source};

/// Where a frame goes when this module wants to send one: joins, answers and
/// restarts, on their way to the gateway.
///
/// A trait rather than a channel to the gateway, so the tests can wire the
/// engines to a forwarding server in the same process and leave the gateway
/// out of it — a real socket in the middle would only make a failure harder
/// to read.
pub trait Signaller: Send + Sync + 'static {
    fn send(&self, frame: ClientFrame);
}

/// What the engine tells the app about.
///
/// Deliberately small: T-1404 draws the voice surface and will want more, but
/// inventing what it wants before it exists is how a callback ends up carrying
/// three fields nobody reads.
pub trait Watcher: Send + Sync + 'static {
    /// The connection carrying somebody's voice changed state — `connected`,
    /// `failed`, `closed` — named by their session id.
    fn peer_state(&self, peer: &str, state: &str);

    /// Our own audio changed state: `sending` when the microphone loop is
    /// running, `stopped` when it ended on its own — a device that went away
    /// — or a reason it could not start. Not a peer's business, so not
    /// `peer_state`.
    fn audio_state(&self, _state: &str) {}

    /// Somebody started or stopped talking. `None` is you — what the
    /// microphone is sending, after mute — so the surface can show that the
    /// mic is live in the same way it shows everybody else. Fired on change
    /// only (see `level::Gate`), so a quiet room sends nothing.
    fn speaking(&self, _peer: Option<&str>, _speaking: bool) {}

    /// The microphone picked by name wouldn't open, so the default is in its
    /// place, or (`None`) that's over: another device picked, or the call
    /// rejoined. Fired on change only (#398).
    fn microphone_refused(&self, _refused: Option<&audio::Refused>) {}
}

/// The one connection to the server's voice forwarding (#197). The server
/// makes every offer; this end only answers.
struct Forward {
    conn: Arc<RTCPeerConnection>,
    /// What we send the server: the microphone, once, for everybody.
    outbound: Arc<TrackLocalStaticSample>,
}

/// Voice, and everything it is doing.
pub struct Engine<S: Signaller, W: Watcher> {
    signaller: Arc<S>,
    watcher: Arc<W>,
    ice_servers: Vec<RTCIceServer>,
    /// Shared with the sending loop and every inbound track's reader, which
    /// is why it is an `Arc` rather than a field.
    inner: Arc<Mutex<Inner>>,
    /// Mute is yours and local (SPEC §4.14). The sending loop reads it every
    /// frame and sends silence while it is set — silence rather than nothing,
    /// so the far end's decoder keeps its clock.
    muted: Arc<AtomicBool>,
    /// Push-to-talk's closed microphone (#232): silence while the key is up,
    /// exactly as mute sends it, but never reported to the room. Not holding
    /// the key isn't muting yourself, so nobody is shown a mute for it; they
    /// hear you when you hold it, and the "talking" mark follows the audio.
    push_to_talk_closed: Arc<AtomicBool>,
    /// What the room's latest offer said to send at, in bits a second
    /// (#431); 0 when it said nothing, and Opus chooses. The sending loop
    /// reads it every frame and changes its encoder when it changes.
    bits: Arc<AtomicU32>,
}

#[derive(Default)]
struct Inner {
    controls: VoiceControls,
    /// Our own session id, once the gateway has told us. It names the
    /// microphone's track.
    me: Option<String>,
    room: Option<RoomId>,
    /// The microphone and the speakers, while we are in voice. Dropping them
    /// is what closes the devices.
    devices: Option<Devices>,
    /// The loop that carries microphone frames to the server.
    pump: Option<JoinHandle<()>>,
    /// STUN and TURN for this call, fetched from the server at join (T-1403).
    /// Empty means host candidates only: one network, and nothing beyond it.
    ice_servers: Vec<RTCIceServer>,
    /// The connection to the forwarding server, once it has offered one.
    forward: Option<Forward>,
    /// Whose voice each receiving m-line carries, by mid, from the latest
    /// `voice.offer`.
    tracks: BTreeMap<String, String>,
    /// While we're in voice, where the connection's ups and downs go: to the
    /// loop that decides when to start it afresh (`steer_restarts`, #656).
    /// Dropping it ends that loop.
    restarts: Option<mpsc::UnboundedSender<restart::Event>>,
}

impl<S: Signaller, W: Watcher> Engine<S, W> {
    /// `ice_servers` is STUN and, later, TURN (T-1403). Empty means host
    /// candidates only, which is enough for two machines on one network and
    /// nothing else — that is the whole reason T-1403 exists.
    #[must_use]
    pub fn new(signaller: Arc<S>, watcher: Arc<W>, ice_servers: Vec<RTCIceServer>) -> Self {
        Self {
            signaller,
            watcher,
            ice_servers,
            inner: Arc::new(Mutex::new(Inner::default())),
            muted: Arc::new(AtomicBool::new(false)),
            push_to_talk_closed: Arc::new(AtomicBool::new(false)),
            bits: Arc::new(AtomicU32::new(0)),
        }
    }

    /// Talk and listen through other devices in the call you are in, without
    /// leaving it (#249). `None` is the system default. Only a device that
    /// changed is reopened; the call carries on over the moment it takes.
    /// Answers whether there was a call to change: outside one, the choice
    /// is only Settings' and the next join opens it.
    pub async fn choose_devices(&self, input: Option<&str>, output: Option<&str>) -> bool {
        let inner = self.inner.lock().await;
        let Some(devices) = &inner.devices else {
            return false;
        };
        devices.source.choose(input);
        devices.sink.choose(output);
        true
    }

    /// Stop or resume sending what the microphone hears, and tell the room
    /// (SPEC §4.14): mute and deafen are choices the room can see. Local,
    /// instant, and nobody else's to change. Push-to-talk is not this; see
    /// `set_push_to_talk_closed`.
    pub async fn set_controls(&self, controls: VoiceControls) {
        let controls = controls.normalized();
        let mut inner = self.inner.lock().await;
        // Close the mic before silencing playback; reopen it only after the
        // speaker gate has been restored. Both choices are one serialized change.
        if controls.muted {
            self.muted.store(true, Ordering::Relaxed);
        }
        if let Some(devices) = &inner.devices {
            devices.sink.set_deafened(controls.deafened).await;
        }
        self.muted.store(controls.muted, Ordering::Relaxed);
        let changed = inner.controls != controls;
        inner.controls = controls;
        if changed {
            if let Some(room_id) = inner.room {
                self.signaller.send(ClientFrame::VoiceJoin {
                    room_id,
                    controls: Some(controls),
                    forwarding: Some(true),
                });
            }
        }
    }

    /// Whether mute or deafen has the microphone closed: the state the room
    /// is told about.
    #[must_use]
    pub fn is_muted(&self) -> bool {
        self.muted.load(Ordering::Relaxed)
    }

    /// Close or open the microphone for push-to-talk (#232): closed while the
    /// key is up, open while it is held. It sends silence just as mute does,
    /// but it is not a mute and nothing goes to the server: the room sees no
    /// "muted" for somebody who simply isn't holding the key. Mute and deafen
    /// still close the microphone whatever this says.
    ///
    /// Set before `join` when push-to-talk is on, so not one frame of the
    /// room goes out before the key is held.
    pub fn set_push_to_talk_closed(&self, closed: bool) {
        self.push_to_talk_closed.store(closed, Ordering::Relaxed);
    }

    /// Whether push-to-talk has the microphone closed.
    #[must_use]
    pub fn is_push_to_talk_closed(&self) -> bool {
        self.push_to_talk_closed.load(Ordering::Relaxed)
    }

    /// Whether there's a call: its microphone and speakers are open.
    pub async fn in_call(&self) -> bool {
        self.inner.lock().await.devices.is_some()
    }

    /// One of Linger's own sounds, into the call's own speakers, over the
    /// voices (#250). Answers whether there was a call to play it in.
    pub async fn cue(&self, samples: &[i16]) -> bool {
        let sink = self
            .inner
            .lock()
            .await
            .devices
            .as_ref()
            .map(|d| Arc::clone(&d.sink));
        sink.is_some_and(|sink| sink.cue(samples))
    }

    /// The sink of the call, while there is one.
    async fn sink(&self) -> Option<Arc<dyn Sink>> {
        self.inner
            .lock()
            .await
            .devices
            .as_ref()
            .map(|d| Arc::clone(&d.sink))
    }

    /// A shared screen's sound (#736) into the call's own speakers, over the
    /// voices: interleaved stereo at `SAMPLE_RATE`. Watching is being in
    /// voice, so there is always a call to play it in while somebody
    /// watches; answers whether there was.
    pub async fn screen_sound(&self, stereo: &[i16]) -> bool {
        self.sink()
            .await
            .is_some_and(|sink| sink.screen_sound(stereo))
    }

    /// How loud a shared screen's sound plays for you, 0 to 1.
    pub async fn screen_volume(&self, volume: f32) {
        if let Some(sink) = self.sink().await {
            sink.screen_volume(volume);
        }
    }

    /// Let go of a shared screen's sound waiting to play.
    pub async fn screen_quiet(&self) {
        if let Some(sink) = self.sink().await {
            sink.screen_quiet();
        }
    }

    /// How loud one peer plays for you. Nothing crosses the wire.
    pub async fn set_volume(&self, peer: &str, volume: f32) {
        let sink = self
            .inner
            .lock()
            .await
            .devices
            .as_ref()
            .map(|d| Arc::clone(&d.sink));
        if let Some(sink) = sink {
            sink.set_volume(peer, volume).await;
        }
    }

    /// Our own session id, from the gateway's `ready`.
    pub async fn set_session(&self, session_id: String) {
        self.inner.lock().await.me = Some(session_id);
    }

    /// Ask to join voice in a room, with the devices to do it through and the
    /// STUN/TURN servers the host's server handed out for it (T-1403).
    ///
    /// The connection is not built here — it is built when the server's
    /// `voice.offer` arrives (`on_offer`). What *does* start here is the
    /// sending loop: it encodes frames from the moment we join and writes them
    /// to the connection once it exists, so the first word after it comes up
    /// is not waiting on anything. The join says `forwarding`, which every
    /// server that carries voice now asks for (#306).
    pub async fn join(&self, room_id: RoomId, devices: Devices, ice_servers: Vec<RTCIceServer>) {
        let source = Arc::clone(&devices.source);
        let previous = {
            let mut inner = self.inner.lock().await;
            devices.sink.set_deafened(inner.controls.deafened).await;
            inner.room = Some(room_id);
            inner.devices = Some(devices);
            // The server's relay for this call, or whatever the engine was built
            // with when the server offered none.
            inner.ice_servers = if ice_servers.is_empty() {
                self.ice_servers.clone()
            } else {
                ice_servers
            };
            inner.pump.take()
        };
        if let Some(previous) = previous {
            previous.abort();
        }
        // A new room's quality comes on its first offer.
        self.bits.store(0, Ordering::Relaxed);
        let pump = tokio::spawn(pump(
            Arc::clone(&self.inner),
            source,
            Arc::clone(&self.watcher),
            Closed {
                muted: Arc::clone(&self.muted),
                push_to_talk: Arc::clone(&self.push_to_talk_closed),
            },
            Arc::clone(&self.bits),
        ));
        // A new call starts its restart rules fresh; the last call's loop
        // ends as its sender is replaced.
        let (restarts, events) = mpsc::unbounded_channel();
        tokio::spawn(steer_restarts(
            Arc::clone(&self.inner),
            Arc::clone(&self.signaller),
            Arc::clone(&self.watcher),
            events,
        ));
        let mut inner = self.inner.lock().await;
        inner.pump = Some(pump);
        inner.restarts = Some(restarts);
        self.signaller.send(ClientFrame::VoiceJoin {
            room_id,
            controls: Some(inner.controls),
            forwarding: Some(true),
        });
    }

    /// Leave, and close the connection whether or not the server answers.
    ///
    /// The devices go too: leaving voice is the microphone turning off, and
    /// dropping the `Devices` is what closes it.
    pub async fn leave(&self) {
        self.signaller.send(ClientFrame::VoiceLeave);
        let (devices, pump, forward, tracks) = {
            let mut inner = self.inner.lock().await;
            inner.room = None;
            inner.restarts = None;
            (
                inner.devices.take(),
                inner.pump.take(),
                inner.forward.take(),
                std::mem::take(&mut inner.tracks),
            )
        };
        if let Some(forward) = forward {
            let _ = forward.conn.close().await;
        }
        for session in tracks.into_values() {
            if let Some(devices) = &devices {
                devices.sink.forget(&session).await;
            }
            self.watcher.peer_state(&session, "closed");
        }
        if let Some(pump) = pump {
            // Abort, then wait for it to be gone: the loop holds the source,
            // and the microphone only closes once nobody does.
            pump.abort();
            let _ = pump.await;
        }
        // Closing the devices can block briefly while the audio threads are
        // joined, so it is done off the reactor.
        if let Some(devices) = devices {
            let _ = tokio::task::spawn_blocking(move || drop(devices)).await;
        }
    }

    /// The forwarding server's offer (#197): answer it, on the one connection.
    /// `bits` is the room's quality (#431), which the sending loop takes up
    /// on its next frame; `None` from a server that doesn't say.
    pub async fn on_offer(&self, sdp: &str, tracks: &[VoiceTrack], bits: Option<u32>) {
        self.bits.store(bits.unwrap_or(0), Ordering::Relaxed);
        if let Err(error) = self.apply_offer(sdp, tracks).await {
            tracing_error("the forwarding server", &error);
        }
    }

    async fn apply_offer(&self, sdp: &str, tracks: &[VoiceTrack]) -> Result<(), webrtc::Error> {
        let (conn, gone, sink) = {
            let mut inner = self.inner.lock().await;
            if inner.room.is_none() {
                return Ok(());
            }
            let named: BTreeMap<String, String> = tracks
                .iter()
                .map(|track| (track.mid.clone(), track.session_id.clone()))
                .collect();
            let still: BTreeSet<&String> = named.values().collect();
            let gone: Vec<String> = inner
                .tracks
                .values()
                .filter(|session| !still.contains(session))
                .cloned()
                .collect();
            inner.tracks = named;
            (
                inner
                    .forward
                    .as_ref()
                    .map(|forward| Arc::clone(&forward.conn)),
                gone,
                inner.devices.as_ref().map(|d| Arc::clone(&d.sink)),
            )
        };
        for session in gone {
            if let Some(sink) = &sink {
                sink.forget(&session).await;
            }
            self.watcher.peer_state(&session, "closed");
        }
        let conn = match conn {
            Some(conn) if !same_far_end(&conn, sdp).await => {
                self.replace_forward(&conn, tracks).await;
                None
            }
            conn => conn,
        };
        let (conn, fresh) = match conn {
            Some(conn) => (conn, false),
            None => (self.open_forward().await?, true),
        };
        conn.set_remote_description(RTCSessionDescription::offer(sdp.to_string())?)
            .await?;
        let answer = conn.create_answer(None).await?;
        conn.set_local_description(answer.clone()).await?;
        self.signaller
            .send(ClientFrame::VoiceAnswer { sdp: answer.sdp });
        // A new connection answered is the server's reply to a restart (or
        // to the join): the one in flight is over (#656).
        if fresh {
            self.steer(restart::Event::Answered).await;
        }
        // Somebody new, on a connection that's already up, is reachable now.
        if conn.connection_state() == RTCPeerConnectionState::Connected {
            for track in tracks {
                self.watcher.peer_state(&track.session_id, "connected");
            }
        }
        Ok(())
    }

    /// An offer from a connection the server started afresh arrived while we
    /// still hold one to its last (#656): a restart asked for twice, or one
    /// the server made by itself. Ours is closed so the offer gets a new
    /// one, as after a restart. Taken up by ours, ICE would carry on with
    /// the new end while the encryption was still agreed with the old one,
    /// and the call would stay up, and silent, with nothing to restart it.
    async fn replace_forward(&self, conn: &Arc<RTCPeerConnection>, tracks: &[VoiceTrack]) {
        let (replaced, sink) = {
            let mut inner = self.inner.lock().await;
            (
                inner
                    .forward
                    .take_if(|forward| Arc::ptr_eq(&forward.conn, conn)),
                inner.devices.as_ref().map(|d| Arc::clone(&d.sink)),
            )
        };
        if let Some(forward) = replaced {
            let _ = forward.conn.close().await;
        }
        for track in tracks {
            if let Some(sink) = &sink {
                sink.forget(&track.session_id).await;
            }
            self.watcher.peer_state(&track.session_id, "connecting");
        }
    }

    /// Build the connection to the forwarding server. The microphone's
    /// transceiver is made first, send-only and with no mid, so the server's
    /// receiving m-line takes it; every other m-line in the offer is somebody's
    /// voice coming in.
    async fn open_forward(&self) -> Result<Arc<RTCPeerConnection>, webrtc::Error> {
        let (ice_servers, me) = {
            let inner = self.inner.lock().await;
            (
                inner.ice_servers.clone(),
                inner.me.clone().unwrap_or_default(),
            )
        };
        let conn = Arc::new(
            build_api()?
                .new_peer_connection(RTCConfiguration {
                    ice_servers,
                    ..Default::default()
                })
                .await?,
        );
        let outbound = Arc::new(TrackLocalStaticSample::new(
            opus_capability(),
            "audio".to_owned(),
            format!("linger-{me}"),
        ));
        let transceiver = conn
            .add_transceiver_from_track(
                Arc::clone(&outbound) as Arc<_>,
                Some(RTCRtpTransceiverInit {
                    direction: RTCRtpTransceiverDirection::Sendonly,
                    send_encodings: vec![],
                }),
            )
            .await?;
        let sender = transceiver.sender().await;
        tokio::spawn(async move {
            let mut buffer = vec![0u8; 1500];
            while sender.read(&mut buffer).await.is_ok() {}
        });

        // Their voices, each on its own m-line: whose it is comes from the
        // latest offer, looked up as the packets arrive, since the server can
        // hand a stopped m-line to somebody else later.
        let inner = Arc::clone(&self.inner);
        let ears = Arc::clone(&self.watcher);
        conn.on_track(Box::new(move |track, _receiver, transceiver| {
            let inner = Arc::clone(&inner);
            let ears = Arc::clone(&ears);
            Box::pin(async move {
                let Some(mid) = transceiver.mid().map(|mid| mid.to_string()) else {
                    return;
                };
                let sink = inner
                    .lock()
                    .await
                    .devices
                    .as_ref()
                    .map(|d| Arc::clone(&d.sink));
                let Some(sink) = sink else { return };
                tokio::spawn(receive_forwarded(track, mid, inner, sink, ears));
            })
        }));

        // One connection carries everybody, so its state is everybody's. Its
        // ups and downs go to the restart rules (#656), which start it afresh
        // when it has gone quiet for good, so a network change doesn't leave
        // the room silent. Only the current connection's: one already
        // replaced is closing, and says so.
        let inner = Arc::clone(&self.inner);
        let watcher = Arc::clone(&self.watcher);
        let this = Arc::downgrade(&conn);
        conn.on_peer_connection_state_change(Box::new(move |state| {
            let inner = Arc::clone(&inner);
            let watcher = Arc::clone(&watcher);
            let this = this.clone();
            Box::pin(async move {
                let (sessions, restarts) = {
                    let held = inner.lock().await;
                    let current = held.forward.as_ref().is_some_and(|forward| {
                        std::ptr::eq(Arc::as_ptr(&forward.conn), this.as_ptr())
                    });
                    (
                        held.tracks.values().cloned().collect::<Vec<String>>(),
                        held.restarts.clone().filter(|_| current),
                    )
                };
                for session in &sessions {
                    watcher.peer_state(session, &state.to_string());
                }
                let event = match state {
                    RTCPeerConnectionState::Connected => Some(restart::Event::Connected),
                    RTCPeerConnectionState::Disconnected => Some(restart::Event::Disconnected),
                    RTCPeerConnectionState::Failed => Some(restart::Event::Failed),
                    _ => None,
                };
                if let (Some(event), Some(restarts)) = (event, restarts) {
                    let _ = restarts.send(event);
                }
            })
        }));

        self.inner.lock().await.forward = Some(Forward {
            conn: Arc::clone(&conn),
            outbound,
        });
        Ok(conn)
    }

    /// Start the connection to the forwarding server afresh, without leaving
    /// voice: the old one is closed and the server is asked for a new offer.
    /// The restart rules (`restart.rs`) do this on their own; public for the
    /// tests, and outside those rules.
    pub async fn restart_forward(&self) {
        restart_forward(&self.inner, &*self.signaller, &*self.watcher).await;
    }

    /// The gateway's socket came back and resumed its session (#656). In
    /// voice, that is the plainest sign the network under the call changed,
    /// so the connection to the forwarding server is started afresh to find
    /// the new way, rather than waiting until it notices by itself. Outside
    /// voice, nothing.
    pub async fn gateway_resumed(&self) {
        self.steer(restart::Event::GatewayResumed).await;
    }

    /// Hand the restart rules something that happened, while we're in voice.
    async fn steer(&self, event: restart::Event) {
        if let Some(restarts) = &self.inner.lock().await.restarts {
            let _ = restarts.send(event);
        }
    }

    /// What the room's latest offer said to send at (#431); `None` when it
    /// said nothing. Public for the tests.
    #[must_use]
    pub fn bits(&self) -> Option<u32> {
        let bits = self.bits.load(Ordering::Relaxed);
        (bits != 0).then_some(bits)
    }

    /// Whether the connection to the forwarding server is up.
    pub async fn is_forward_connected(&self) -> bool {
        let conn = self
            .inner
            .lock()
            .await
            .forward
            .as_ref()
            .map(|forward| Arc::clone(&forward.conn));
        conn.is_some_and(|conn| conn.connection_state() == RTCPeerConnectionState::Connected)
    }
}

/// The two things that close the microphone, as the sending loop reads them.
struct Closed {
    /// Mute or deafen: reported to the room.
    muted: Arc<AtomicBool>,
    /// Push-to-talk with its key up: not reported (#232).
    push_to_talk: Arc<AtomicBool>,
}

impl Closed {
    /// Whether this frame goes out as silence.
    fn now(&self) -> bool {
        self.muted.load(Ordering::Relaxed) || self.push_to_talk.load(Ordering::Relaxed)
    }
}

/// The sending loop: microphone frames, encoded once, to the server, which
/// passes them on to everybody else in the room (#197). The loop paces itself
/// on the source — a microphone delivers a frame every 20 ms, and so do the
/// stand-ins.
///
/// Mute and push-to-talk are applied here, by encoding a frame of zeros in
/// place of the real one; the level gate sees what is *sent*, so the "you
/// are talking" mark goes out when the microphone does. Silence isn't sent
/// at all (#197): Opus's DTX eases out over a few quiet frames and then
/// hands back only "still quiet", which stays here. It still moves the
/// track's clock on, so the next frame sent says how long the pause was.
///
/// It ends when the source does. That is a microphone that went away, and
/// until T-1405 makes it recover, the honest thing is to say so and stop.
async fn pump<W: Watcher>(
    inner: Arc<Mutex<Inner>>,
    source: Arc<dyn Source>,
    watcher: Arc<W>,
    closed: Closed,
    bits: Arc<AtomicU32>,
) {
    let mut encoder = match codec::Encoder::new() {
        Ok(encoder) => encoder,
        Err(error) => {
            watcher.audio_state(&format!("encoder: {error}"));
            return;
        }
    };
    // What the encoder sends at: the room's quality (#431), 0 for Opus's own.
    let mut sending_at = 0;
    let mut gate = level::Gate::default();
    let mut refused = None;
    let quiet = vec![0i16; audio::FRAME_SAMPLES];
    watcher.audio_state("sending");
    while let Some(frame) = source.frame().await {
        // Read on every frame, since the device under the source can change
        // in a call (#249); said only when it does.
        let now = source.refused();
        if now != refused {
            watcher.microphone_refused(now.as_ref());
            refused = now;
        }
        let frame = if closed.now() { &quiet } else { &frame };
        let wanted = bits.load(Ordering::Relaxed);
        if wanted != sending_at {
            match encoder.set_bits((wanted != 0).then_some(wanted)) {
                Ok(()) => sending_at = wanted,
                Err(error) => eprintln!("voice: bitrate {wanted}: {error}"),
            }
        }
        let loudness = level::rms(frame);
        if let Some(talking) = gate.update(loudness, Instant::now()) {
            watcher.speaking(None, talking);
        }
        let packet = match encoder.encode(frame) {
            Ok(packet) => packet,
            Err(error) => {
                eprintln!("voice: encode: {error}");
                continue;
            }
        };
        // Silence isn't sent (#197), as Discord doesn't send it: in a room of
        // fifty, everybody not talking sends nothing. Muted and push-to-talk
        // are silence too, so they stop sending as well.
        //
        // A sample with nothing in it sends no packet and only moves the
        // timestamp on, so the far end's clock keeps time across the pause.
        // It must not use up a packet number, as `prev_dropped_packets`
        // would: those start over after 65,535, and once a pause had skipped
        // more than half of them (11 minutes), the server took every packet
        // after it for an old one and dropped it (#1098).
        let silent = codec::is_silence(&packet) || encoder.was_silence();
        let data = if silent {
            Bytes::new()
        } else {
            Bytes::from(packet)
        };
        let track = inner
            .lock()
            .await
            .forward
            .as_ref()
            .map(|forward| Arc::clone(&forward.outbound));
        let sample = Sample {
            data,
            duration: Duration::from_millis(u64::from(audio::FRAME_MS)),
            ..Default::default()
        };
        if let Some(track) = track {
            // How loud this frame is goes with it (RFC 6464): the forwarding
            // server passes on a room's six loudest voices by it (#197). A
            // server that didn't agree to it is simply not told.
            let level = AudioLevelExtension {
                level: level::dbov(loudness),
                voice: gate.is_on(),
            };
            // A track whose connection is not up yet writes to nobody and
            // says so; that is the first second of every call, not an error.
            let _ = track
                .sample_writer()
                .with_audio_level(level)
                .write_sample(&sample)
                .await;
        }
    }
    if gate.is_on() {
        watcher.speaking(None, false);
    }
    watcher.audio_state("stopped");
}

/// The loop that starts the connection to the forwarding server afresh when
/// the restart rules say to (`restart.rs`, #656), for one call. It hears the
/// connection's ups and downs, the server's answers and the gateway coming
/// back, and wakes when the rules are waiting on the clock. It ends when the
/// call does: leaving, or joining again, drops its sender.
async fn steer_restarts<S: Signaller, W: Watcher>(
    inner: Arc<Mutex<Inner>>,
    signaller: Arc<S>,
    watcher: Arc<W>,
    mut events: mpsc::UnboundedReceiver<restart::Event>,
) {
    let mut rules = restart::Restarts::default();
    let mut wake: Option<Instant> = None;
    loop {
        let event = match wake {
            Some(at) => tokio::select! {
                event = events.recv() => event,
                () = tokio::time::sleep_until(tokio::time::Instant::from_std(at)) => {
                    Some(restart::Event::Tick)
                }
            },
            None => events.recv().await,
        };
        let Some(event) = event else {
            return;
        };
        let plan = rules.on(event, Instant::now());
        wake = plan.wake;
        if plan.restart {
            // Something to time a real network change by: nothing else says
            // when a call started afresh, or what set it off (`Tick` is the
            // rules' own wait running out).
            eprintln!("voice: asking the server for a fresh connection (on {event:?})");
            restart_forward(&inner, &*signaller, &*watcher).await;
        }
    }
}

/// Close the connection to the forwarding server, forget whose voice it
/// carried, and ask the server for a new offer. Nothing happens unless we're
/// in voice.
async fn restart_forward<S: Signaller, W: Watcher>(
    inner: &Mutex<Inner>,
    signaller: &S,
    watcher: &W,
) {
    let (forward, tracks, sink) = {
        let mut held = inner.lock().await;
        if held.room.is_none() {
            return;
        }
        (
            held.forward.take(),
            std::mem::take(&mut held.tracks),
            held.devices.as_ref().map(|d| Arc::clone(&d.sink)),
        )
    };
    if let Some(forward) = forward {
        let _ = forward.conn.close().await;
    }
    for session in tracks.into_values() {
        if let Some(sink) = &sink {
            sink.forget(&session).await;
        }
        watcher.peer_state(&session, "connecting");
    }
    signaller.send(ClientFrame::VoiceRestart);
}

/// How long ICE hears nothing before it calls the connection disconnected
/// (#656). Left to webrtc-ice's own timeouts, that was 5 s, failed came 25 s
/// after it, and only failed started the connection afresh: half a minute of
/// silence after a network change. Now the restart rules (`restart.rs`) start
/// it afresh 2 s after this, 5 s in all.
const ICE_DISCONNECTED_AFTER: Duration = Duration::from_secs(3);

/// How much longer, after disconnected, before ICE calls it failed. The
/// restart rules act sooner on a connection that was up, so this is the
/// backstop there; it is also what a new connection gets to come up at all,
/// since ICE gives its checks this and the disconnected time together: 9 s.
const ICE_FAILED_AFTER: Duration = Duration::from_secs(6);

/// How often ICE checks the line when nothing else crosses it. A room where
/// nobody talks sends no voice (#197), so these checks and the server's own
/// (every 3 s at most) are all the line carries, and only they keep it from
/// looking disconnected after the 3 s above. Once a second, rather than
/// webrtc-ice's own 2 s, so a check or two lost on a busy Wi-Fi doesn't do
/// it.
const ICE_KEEPALIVE: Duration = Duration::from_secs(1);

/// A WebRTC API with the default codecs and interceptors (NACKs, reports),
/// and the audio level each voice packet carries, which the forwarding server
/// offers and ranks a room's voices by (#197). ICE's timeouts are Linger's
/// own (#656), so a connection that went quiet is noticed in seconds.
fn build_api() -> Result<webrtc::api::API, webrtc::Error> {
    let mut media = MediaEngine::default();
    media.register_default_codecs()?;
    media.register_header_extension(
        RTCRtpHeaderExtensionCapability {
            uri: webrtc::sdp::extmap::AUDIO_LEVEL_URI.to_owned(),
        },
        RTPCodecType::Audio,
        None,
    )?;
    let mut registry = Registry::new();
    registry = register_default_interceptors(registry, &mut media)?;
    let mut settings = SettingEngine::default();
    settings.set_ice_timeouts(
        Some(ICE_DISCONNECTED_AFTER),
        Some(ICE_FAILED_AFTER),
        Some(ICE_KEEPALIVE),
    );
    Ok(APIBuilder::new()
        .with_media_engine(media)
        .with_interceptor_registry(registry)
        .with_setting_engine(settings)
        .build())
}

/// Whether an offer comes from the same connection at the server's end as
/// the one `conn` was last offered by (#656). Each connection the server
/// starts has an ICE username fragment of its own, and keeps it through
/// every offer after; one we can't read is taken as the same, as before.
async fn same_far_end(conn: &RTCPeerConnection, offer: &str) -> bool {
    let Some(current) = conn.remote_description().await else {
        return true;
    };
    ice_ufrag(&current.sdp) == ice_ufrag(offer)
}

/// The ICE username fragment an SDP gives (RFC 8839 §5.4).
fn ice_ufrag(sdp: &str) -> Option<&str> {
    sdp.lines()
        .find_map(|line| line.trim_end().strip_prefix("a=ice-ufrag:"))
}

/// Opus, as WebRTC audio is.
fn opus_capability() -> RTCRtpCodecCapability {
    RTCRtpCodecCapability {
        mime_type: MIME_TYPE_OPUS.to_owned(),
        clock_rate: audio::SAMPLE_RATE,
        channels: audio::CHANNELS,
        ..Default::default()
    }
}

/// The receiving loop for one m-line from the forwarding server (#197): RTP
/// in, frames to the sink. Whose voice it is comes from the latest offer,
/// looked up as packets arrive. A stopped m-line the server later reuses for
/// somebody else starts them with a fresh decoder, and the last person's
/// "talking" mark goes out.
///
/// An Opus RTP payload is one Opus packet (RFC 7587), so there is nothing to
/// reassemble. Each packet's place is read from its timestamp ([`arrival`]):
/// a missing frame is rebuilt from the copy the next packet carries, or
/// concealed where it can't be ([`fill_gap`], #655), so a lost packet is
/// nearly the real sound rather than a click and the far end's clock keeps
/// its place; a packet whose place has already been played is dropped
/// rather than played out of order (#462). A pause is told to the sink, so
/// it can tell one from a packet arriving late.
/// The level gate runs on what was decoded, so "they are talking" is judged
/// on the same samples that reach the speaker.
async fn receive_forwarded<W: Watcher>(
    track: Arc<TrackRemote>,
    mid: String,
    inner: Arc<Mutex<Inner>>,
    sink: Arc<dyn Sink>,
    watcher: Arc<W>,
) {
    let mut current: Option<(String, codec::Decoder, level::Gate)> = None;
    let mut expected: Option<u32> = None;
    loop {
        // Somebody who stops talking stops sending (#197), so their light
        // goes off when nothing has come for as long as a pause takes.
        let packet = match tokio::time::timeout(level::HANGOVER, track.read_rtp()).await {
            Ok(Ok((packet, _))) => packet,
            Ok(Err(_)) => break,
            Err(_quiet) => {
                if let Some((who, _, gate)) = current.as_mut() {
                    if let Some(talking) = gate.update(0.0, Instant::now()) {
                        watcher.speaking(Some(who), talking);
                    }
                }
                continue;
            }
        };
        let Some(peer) = inner.lock().await.tracks.get(&mid).cloned() else {
            continue;
        };
        if current.as_ref().is_none_or(|(who, _, _)| *who != peer) {
            if let Some((who, _, gate)) = current.take() {
                if gate.is_on() {
                    watcher.speaking(Some(&who), false);
                }
            }
            match codec::Decoder::new() {
                Ok(decoder) => current = Some((peer.clone(), decoder, level::Gate::default())),
                Err(error) => {
                    eprintln!("voice: {peer}: decoder: {error}");
                    return;
                }
            }
            expected = None;
        }
        let Some((who, decoder, gate)) = current.as_mut() else {
            continue;
        };
        let stamp = packet.header.timestamp;
        match arrival(expected, stamp) {
            Arrival::Late => continue,
            Arrival::After(missing) => {
                for frame in fill_gap(decoder, missing, &packet.payload) {
                    sink.play(who, &frame).await;
                }
            }
            // A gap the speaker shouldn't take for this frame being late
            // (#462).
            Arrival::Pause => sink.resume(who).await,
            Arrival::Next => {}
        }
        expected = Some(stamp.wrapping_add(FRAME_TICKS));
        if packet.payload.is_empty() {
            continue;
        }
        match decoder.decode(&packet.payload) {
            Ok(samples) => {
                if let Some(talking) = gate.update(level::rms(&samples), Instant::now()) {
                    watcher.speaking(Some(who), talking);
                }
                sink.play(who, &samples).await;
            }
            Err(error) => eprintln!("voice: {who}: decode: {error}"),
        }
    }
    if let Some((who, _, gate)) = current {
        if gate.is_on() {
            watcher.speaking(Some(&who), false);
        }
    }
}

/// One frame in RTP timestamp ticks. Opus's RTP clock is always 48 kHz (RFC
/// 7587), the rate the engine runs at, so a frame's ticks are its samples.
const FRAME_TICKS: u32 = audio::FRAME_SAMPLES as u32;

/// The most frames a packet can be behind and still count as late, rather
/// than the start of a fresh stream from the same person: 200 ms.
const LATE_FRAMES: u32 = 10;

/// Where an arriving packet goes in somebody's voice.
#[derive(Debug, PartialEq, Eq)]
enum Arrival {
    /// The frame after the last one, or the first: play it.
    Next,
    /// This many frames before it never came: fill them in ([`fill_gap`]),
    /// then play it.
    After(u32),
    /// They stopped sending for a while (#197): play it, nothing to conceal.
    Pause,
    /// Its place has been played already: drop it.
    Late,
}

/// Place a packet by its RTP timestamp against the one expected next.
///
/// Timestamps, not sequence numbers: the forwarding server numbers what it
/// passes on afresh, so a packet lost on the way to it, or two that reached
/// it out of order, look in order by number. Only the timestamp, which it
/// keeps, says where a frame belongs. Since #439 it passes packets on as they
/// arrive rather than putting them back in order, and a late one played as
/// it came would be a moment of a voice played backwards: a click (#462). A
/// gap of more than a few frames is somebody who stopped talking, so nothing
/// is concealed for it, and a packet far behind is a stream that started
/// again, not a late one.
fn arrival(expected: Option<u32>, stamp: u32) -> Arrival {
    let Some(expected) = expected else {
        return Arrival::Next;
    };
    let ahead = stamp.wrapping_sub(expected);
    if ahead < u32::MAX / 2 {
        match ahead / FRAME_TICKS {
            0 => Arrival::Next,
            missing @ 1..=4 => Arrival::After(missing),
            _ => Arrival::Pause,
        }
    } else if expected.wrapping_sub(stamp) <= LATE_FRAMES * FRAME_TICKS {
        Arrival::Late
    } else {
        Arrival::Pause
    }
}

/// The frames that go where `missing` packets never came, before `next`,
/// the packet that came after them (#655).
///
/// Every one is guessed at (concealed) but the last, which is rebuilt from
/// the copy of it `next` carries (in-band FEC, `codec::Decoder::rebuild`):
/// nearly the real sound, where a guess is a smear. Only the last can be
/// rebuilt, since a packet carries a copy of the one before it and no
/// further. `next` itself is not decoded here; the caller plays it after
/// these, as it plays any packet.
fn fill_gap(decoder: &mut codec::Decoder, missing: u32, next: &[u8]) -> Vec<Vec<i16>> {
    (1..=missing)
        .filter_map(|n| {
            let frame = if n == missing {
                decoder.rebuild(next)
            } else {
                decoder.conceal()
            };
            frame.ok()
        })
        .collect()
}

/// Somewhere for an error to go that is not a panic and not silence.
///
/// An offer that couldn't be answered is not fatal — the next offer, or a
/// restart, tries again — so a failure here has to be visible without taking
/// the call down with it.
fn tracing_error(peer: &str, error: &webrtc::Error) {
    eprintln!("voice: peer {peer}: {error}");
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A voice from a stream that starts at `base`, `n` frames in.
    fn at(base: u32, n: u32) -> u32 {
        base.wrapping_add(n * FRAME_TICKS)
    }

    #[test]
    fn frames_in_order_are_played_as_they_come() {
        assert_eq!(arrival(None, 1234), Arrival::Next);
        assert_eq!(arrival(Some(at(1234, 1)), at(1234, 1)), Arrival::Next);
    }

    /// Lost on either side of the server: its number may say nothing is
    /// missing, its timestamp says what is.
    #[test]
    fn a_missing_frame_is_concealed() {
        assert_eq!(arrival(Some(at(0, 5)), at(0, 6)), Arrival::After(1));
        assert_eq!(arrival(Some(at(0, 5)), at(0, 9)), Arrival::After(4));
    }

    /// Two packets that reached the server out of order (#462): the later
    /// one takes the earlier one's place, concealed, and the earlier one,
    /// arriving after, isn't played backwards.
    #[test]
    fn a_packet_whose_place_was_played_is_dropped() {
        let base = 4_000_000_000;
        assert_eq!(arrival(Some(at(base, 10)), at(base, 11)), Arrival::After(1));
        let expected = Some(at(base, 12));
        assert_eq!(arrival(expected, at(base, 10)), Arrival::Late);
        assert_eq!(arrival(expected, at(base, 12)), Arrival::Next);
    }

    /// Somebody who stopped talking sends nothing (#197): when they start
    /// again there's nothing to conceal.
    #[test]
    fn a_pause_is_not_concealed() {
        assert_eq!(arrival(Some(at(0, 5)), at(0, 5 + 50)), Arrival::Pause);
    }

    /// Far behind isn't late: it's the same person's voice starting over,
    /// and it's played rather than dropped for good.
    #[test]
    fn a_stream_starting_over_is_played() {
        assert_eq!(arrival(Some(at(0, 5000)), at(0, 7)), Arrival::Pause);
    }

    /// A gap is filled with one frame for every packet missing from it
    /// (#655): each guessed at but the last, which is rebuilt from the copy
    /// the packet after the gap carries, and that packet is left to be
    /// decoded as usual, once. Checked against a second decoder taken
    /// through those steps by hand, since libopus gives the same samples for
    /// the same steps, and against a third that guesses at every frame, as
    /// the app did before.
    #[test]
    fn a_gap_s_last_frame_is_rebuilt_from_the_packet_after_it() {
        let mut encoder = codec::Encoder::new().expect("encoder");
        let packets: Vec<Vec<u8>> = codec::tests::speech(40)
            .chunks(audio::FRAME_SAMPLES)
            .map(|frame| encoder.encode(frame).expect("encode"))
            .collect();
        // Packet 30 comes after the gap, in the loud part of a syllable.
        let next = &packets[30];
        for missing in [1, 3, 4] {
            let gap = usize::try_from(missing).expect("missing");
            let heard = 30 - gap;
            let mut decoder = codec::Decoder::new().expect("decoder");
            let mut by_hand = codec::Decoder::new().expect("decoder");
            let mut guessing = codec::Decoder::new().expect("decoder");
            for packet in &packets[..heard] {
                decoder.decode(packet).expect("decode");
                by_hand.decode(packet).expect("decode");
                guessing.decode(packet).expect("decode");
            }

            let filled = fill_gap(&mut decoder, missing, next);
            let played = decoder.decode(next).expect("decode");

            assert_eq!(filled.len(), gap, "a gap of {missing}");
            assert!(filled
                .iter()
                .chain([&played])
                .all(|frame| frame.len() == audio::FRAME_SAMPLES));
            let mut steps: Vec<Vec<i16>> = (1..missing)
                .map(|_| by_hand.conceal().expect("conceal"))
                .collect();
            steps.push(by_hand.rebuild(next).expect("rebuild"));
            // `assert!` rather than `assert_eq!`: a failure would print
            // thousands of samples that say nothing.
            assert!(
                filled == steps,
                "a gap of {missing}: not filled as it should be"
            );
            assert!(
                played == by_hand.decode(next).expect("decode"),
                "a gap of {missing}: the packet after it was decoded twice"
            );
            let guesses: Vec<Vec<i16>> = (0..missing)
                .map(|_| guessing.conceal().expect("conceal"))
                .collect();
            assert!(
                filled.last() != guesses.last(),
                "a gap of {missing}: the last frame was guessed at"
            );
        }
    }

    /// Which connection at the server's end an offer is from (#656): its
    /// ICE username fragment, wherever the offer puts it first.
    #[test]
    fn an_offer_names_its_far_end_by_its_ice_ufrag() {
        let offer = "v=0\r\no=- 1 2 IN IP4 0.0.0.0\r\ns=-\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n\
                     a=ice-ufrag:Abc1\r\na=ice-pwd:secret\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n\
                     a=ice-ufrag:Abc1\r\n";
        assert_eq!(ice_ufrag(offer), Some("Abc1"));
        assert_eq!(ice_ufrag("v=0\r\ns=-\r\n"), None);
    }

    /// Timestamps wrap around after about a day at 48 kHz; a frame across
    /// the wrap is still the next one.
    #[test]
    fn the_timestamp_wrapping_is_still_in_order() {
        let last = u32::MAX - FRAME_TICKS / 2;
        assert_eq!(
            arrival(
                Some(last.wrapping_add(FRAME_TICKS)),
                last.wrapping_add(FRAME_TICKS)
            ),
            Arrival::Next
        );
        assert_eq!(
            arrival(Some(last.wrapping_add(FRAME_TICKS)), last),
            Arrival::Late
        );
    }
}
