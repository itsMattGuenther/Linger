//! The forwarding server, end to end on this machine: stand-in clients built
//! on `str0m` join, answer the server's offers, and hear each other through
//! it. Nothing here says anything about a real network (AGENTS "Where you will
//! be wrong"); it proves the negotiation and the forwarding.

use std::collections::HashMap;
use std::io::ErrorKind;
use std::net::{SocketAddr, UdpSocket};
use std::sync::mpsc::{self, Receiver};
use std::sync::Arc;
use std::time::{Duration, Instant};

use linger_sfu::floor::SILENCE_MAX;
use linger_sfu::{Offer, Sfu, BIG_ROOM, BIG_ROOM_BITS, LOUDEST, SMALL_AGAIN, SMALL_ROOM_BITS};
use str0m::change::SdpOffer;
use str0m::crypto::from_feature_flags;
use str0m::media::{MediaTime, Mid};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, Input, Output, Rtc};

/// A stand-in client: a full-ICE `str0m` peer on its own socket.
struct Client {
    rtc: Rtc,
    socket: UdpSocket,
    /// The m-line it sends on: the one the latest offer didn't name.
    mic: Option<Mid>,
    /// Whose voice each receiving m-line carries, from the latest offer.
    tracks: Vec<(Mid, String)>,
    connected: bool,
    /// Voice heard, by the session it came from.
    heard: Vec<String>,
    sent: u64,
    /// What the latest offer said to send voice at (#431).
    bits: Option<u32>,
    /// The next voice packet it sends is lost on the way.
    lose_next_voice: bool,
    /// How loud it says it is on each packet (RFC 6464, negative decibels),
    /// as the desktop engine does from 0.4.9; `None` for an older app.
    level: Option<i8>,
    /// How long each "voice" packet is: a short talking frame, or Opus's
    /// three bytes of silence, as an app from before 0.4.9 sends it.
    payload: usize,
    /// It only listens.
    quiet: bool,
    /// The ICE username fragment of the server connection its last answer
    /// was for: an offer with another is from a connection the server
    /// started afresh (#656), and is answered on a new connection.
    far_end: Option<String>,
}

/// A frame of talking, as short as the least an app sends (16 kbit/s).
const VOICE_BYTES: usize = 40;

impl Client {
    fn new() -> Self {
        let socket = UdpSocket::bind("127.0.0.1:0").expect("a client socket");
        socket.set_nonblocking(true).expect("non-blocking");
        Self {
            rtc: connection(&socket),
            socket,
            mic: None,
            tracks: Vec::new(),
            connected: false,
            heard: Vec::new(),
            sent: 0,
            bits: None,
            lose_next_voice: false,
            level: Some(-30),
            payload: VOICE_BYTES,
            quiet: false,
            far_end: None,
        }
    }

    /// Its connection failed: it closes it and asks the server for a fresh
    /// one (`voice.restart`), and the next offer it gets is answered on a
    /// new one, whichever offer that is (#1015).
    fn restart(&mut self) {
        self.rtc.disconnect();
        self.rtc = connection(&self.socket);
        self.mic = None;
        self.connected = false;
        self.far_end = None;
    }

    /// Answer an offer from the server, as the desktop engine does: on the
    /// connection it holds, or on a new one when the offer is from a
    /// connection the server started afresh (#656).
    fn answer(&mut self, offer: &Offer) -> String {
        let far_end = ice_ufrag(&offer.sdp);
        if self.far_end.is_some() && self.far_end != far_end {
            self.restart();
        }
        self.far_end = far_end;
        let sdp = SdpOffer::from_sdp_string(&offer.sdp).expect("the server's SDP parses");
        let answer = self
            .rtc
            .sdp_api()
            .accept_offer(sdp)
            .expect("the offer is acceptable");
        self.tracks = offer
            .tracks
            .iter()
            .map(|track| (Mid::from(track.mid.as_str()), track.session.clone()))
            .collect();
        self.bits = Some(offer.bits);
        if let Some(mic) = mic_in(&offer.sdp) {
            self.mic = Some(mic);
        }
        answer.to_sdp_string()
    }

    /// One turn: send what it wants to, read what arrived, move time on.
    fn turn(&mut self) {
        loop {
            match self.rtc.poll_output().expect("output") {
                Output::Transmit(transmit) => {
                    if self.lose_next_voice && is_rtp(&transmit.contents) {
                        self.lose_next_voice = false;
                        continue;
                    }
                    let _ = self
                        .socket
                        .send_to(&transmit.contents, transmit.destination);
                }
                Output::Timeout(_) => break,
                Output::Event(Event::Connected) => self.connected = true,
                Output::Event(Event::MediaData(data)) => {
                    if let Some((_, from)) = self.tracks.iter().find(|(mid, _)| *mid == data.mid) {
                        self.heard.push(from.clone());
                    }
                }
                Output::Event(_) => {}
            }
        }
        let mut buffer = vec![0u8; 2000];
        loop {
            match self.socket.recv_from(&mut buffer) {
                Ok((size, source)) => {
                    let destination = self.socket.local_addr().expect("an address");
                    if let Ok(contents) = buffer[..size].try_into() {
                        let _ = self.rtc.handle_input(Input::Receive(
                            Instant::now(),
                            Receive {
                                proto: Protocol::Udp,
                                source,
                                destination,
                                contents,
                            },
                        ));
                    }
                }
                Err(error) if error.kind() == ErrorKind::WouldBlock => break,
                Err(error) => panic!("client socket: {error}"),
            }
        }
        let _ = self.rtc.handle_input(Input::Timeout(Instant::now()));
    }

    /// A frame of "voice": the server never decodes it, so any bytes do, as
    /// long as there are more of them than silence has (#197).
    fn speak(&mut self) {
        let (Some(mic), true, false) = (self.mic, self.connected, self.quiet) else {
            return;
        };
        let Some(writer) = self.rtc.writer(mic) else {
            return;
        };
        let Some(pt) = writer.payload_params().next().map(|params| params.pt()) else {
            return;
        };
        self.sent += 1;
        let time = MediaTime::new(self.sent * 960, str0m::media::Frequency::FORTY_EIGHT_KHZ);
        let writer = match self.level {
            Some(level) => writer.audio_level(level, true),
            None => writer,
        };
        let _ = writer.write(pt, Instant::now(), time, vec![0xF8; self.payload]);
    }
}

/// A connection of a stand-in client's, on its socket.
fn connection(socket: &UdpSocket) -> Rtc {
    let mut rtc = Rtc::builder()
        .set_crypto_provider(Arc::new(from_feature_flags()))
        .clear_codecs()
        .enable_opus(true, false)
        .build(Instant::now());
    let local = socket.local_addr().expect("an address");
    rtc.add_local_candidate(Candidate::host(local, "udp").expect("a candidate"));
    rtc
}

/// The m-line a client sends its voice on: the one the server only receives
/// on. Read from the offer, not from the m-lines a turn sees added: answered
/// twice between two turns, a client saw one the second offer stopped and
/// took it for its own (#1015).
fn mic_in(sdp: &str) -> Option<Mid> {
    sdp.split("\nm=").skip(1).find_map(|section| {
        let lines = || section.lines().map(str::trim_end);
        if !lines().any(|line| line == "a=recvonly") {
            return None;
        }
        lines().find_map(|line| line.strip_prefix("a=mid:").map(Mid::from))
    })
}

/// The ICE username fragment an SDP gives (RFC 8839 §5.4): which of the
/// server's connections an offer is from.
fn ice_ufrag(sdp: &str) -> Option<String> {
    sdp.lines()
        .find_map(|line| line.trim_end().strip_prefix("a=ice-ufrag:"))
        .map(str::to_owned)
}

/// RTP, as opposed to RTCP, STUN or DTLS sharing the socket (RFC 5761, 7983):
/// version 2, and a second byte that isn't one of RTCP's packet types.
fn is_rtp(packet: &[u8]) -> bool {
    packet.len() > 1 && packet[0] & 0xC0 == 0x80 && !(192..=223).contains(&packet[1])
}

fn start() -> (Sfu, Receiver<Offer>) {
    let (sender, offers) = mpsc::channel();
    let local: SocketAddr = "127.0.0.1:0".parse().expect("an address");
    let sfu = Sfu::start(local, local, move |offer: Offer| {
        let _ = sender.send(offer);
    })
    .expect("the forwarding server starts");
    (sfu, offers)
}

/// Run clients and hand each offer to its client, until `done` or a timeout.
fn drive(
    sfu: &Sfu,
    offers: &Receiver<Offer>,
    clients: &mut [(&str, &mut Client)],
    done: impl Fn(&[(&str, &mut Client)]) -> bool,
) -> bool {
    let until = Instant::now() + Duration::from_secs(10);
    while Instant::now() < until {
        while let Ok(offer) = offers.try_recv() {
            if let Some((_, client)) = clients.iter_mut().find(|(name, _)| *name == offer.session) {
                let answer = client.answer(&offer);
                sfu.answer(&offer.session, &answer);
            }
        }
        for (_, client) in clients.iter_mut() {
            client.turn();
            client.speak();
        }
        if done(clients) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    false
}

#[test]
fn two_people_in_a_room_hear_each_other_through_it() {
    let (sfu, offers) = start();
    let mut a = Client::new();
    let mut b = Client::new();
    sfu.join("a", "room");
    sfu.join("b", "room");
    let heard = drive(
        &sfu,
        &offers,
        &mut [("a", &mut a), ("b", &mut b)],
        |clients| {
            clients
                .iter()
                .all(|(name, client)| client.heard.iter().any(|from| from != name))
        },
    );
    assert!(heard, "a heard {:?}, b heard {:?}", a.heard, b.heard);
    assert!(
        a.heard.iter().all(|from| from == "b"),
        "a heard somebody who isn't b: {:?}",
        a.heard
    );
    assert!(
        b.heard.iter().all(|from| from == "a"),
        "b heard somebody who isn't a: {:?}",
        b.heard
    );
}

#[test]
fn voice_stays_in_its_room() {
    let (sfu, offers) = start();
    let mut a = Client::new();
    let mut b = Client::new();
    let mut c = Client::new();
    sfu.join("a", "one");
    sfu.join("b", "one");
    sfu.join("c", "two");
    let heard = drive(
        &sfu,
        &offers,
        &mut [("a", &mut a), ("b", &mut b), ("c", &mut c)],
        |clients| clients[0].1.heard.len() > 20 && clients[1].1.heard.len() > 20,
    );
    assert!(heard, "a and b never heard each other");
    assert!(
        c.heard.is_empty(),
        "c, in another room, heard {:?}",
        c.heard
    );
    assert!(
        c.tracks.is_empty(),
        "c was offered somebody else's voice: {:?}",
        c.tracks
    );
}

#[test]
fn somebody_leaving_is_taken_out_of_the_others_offers() {
    let (sfu, offers) = start();
    let mut a = Client::new();
    let mut b = Client::new();
    let mut c = Client::new();
    sfu.join("a", "room");
    sfu.join("b", "room");
    sfu.join("c", "room");
    assert!(drive(
        &sfu,
        &offers,
        &mut [("a", &mut a), ("b", &mut b), ("c", &mut c)],
        |clients| {
            clients
                .iter()
                .all(|(_, client)| client.tracks.len() == 2 && client.heard.len() > 5)
        }
    ));
    sfu.leave("c");
    let settled = drive(
        &sfu,
        &offers,
        &mut [("a", &mut a), ("b", &mut b)],
        |clients| {
            clients.iter().all(|(_, client)| {
                client.tracks.iter().all(|(_, from)| from != "c") && client.tracks.len() == 1
            })
        },
    );
    assert!(
        settled,
        "a still has {:?}, b still has {:?}",
        a.tracks, b.tracks
    );
}

/// A room filling at once, as a raid does: no offer names an m-line twice
/// (#197). `str0m` draws each new mid at random and used to check it only
/// against the agreed ones, so a newcomer's first offer, an m-line for
/// everybody there, could repeat one: the app refused it as reordered, and
/// that person heard nobody. Every offer is checked as it goes out.
#[test]
fn a_room_filling_at_once_never_names_an_m_line_twice() {
    let (sfu, offers) = start();
    let names: Vec<String> = (0..40).map(|n| format!("p{n:02}")).collect();
    let mut clients: Vec<Client> = names.iter().map(|_| Client::new()).collect();
    for name in &names {
        sfu.join(name, "raid");
    }
    let until = Instant::now() + Duration::from_secs(60);
    loop {
        while let Ok(offer) = offers.try_recv() {
            let mids: Vec<&str> = offer
                .sdp
                .lines()
                .filter_map(|line| line.strip_prefix("a=mid:"))
                .collect();
            let distinct: std::collections::HashSet<&str> = mids.iter().copied().collect();
            assert_eq!(
                distinct.len(),
                mids.len(),
                "an offer named an m-line twice: {mids:?}"
            );
            let at = names
                .iter()
                .position(|name| *name == offer.session)
                .expect("an offer for somebody in the room");
            let answer = clients[at].answer(&offer);
            sfu.answer(&offer.session, &answer);
        }
        for client in &mut clients {
            client.turn();
        }
        if clients
            .iter()
            .all(|client| client.connected && client.tracks.len() == names.len() - 1)
        {
            break;
        }
        assert!(Instant::now() < until, "the room never settled");
        std::thread::sleep(Duration::from_millis(2));
    }
}

/// Answer offers until everybody in `room` has an m-line for each of the
/// others, and say what each was last told to send at.
fn settle(sfu: &Sfu, offers: &Receiver<Offer>, room: &mut [(String, Client)]) -> Vec<u32> {
    let until = Instant::now() + Duration::from_secs(60);
    loop {
        while let Ok(offer) = offers.try_recv() {
            if let Some((_, client)) = room.iter_mut().find(|(name, _)| *name == offer.session) {
                let answer = client.answer(&offer);
                sfu.answer(&offer.session, &answer);
            }
        }
        if room
            .iter()
            .all(|(_, client)| client.tracks.len() == room.len() - 1)
        {
            return room
                .iter()
                .map(|(_, client)| client.bits.expect("an offer"))
                .collect();
        }
        assert!(Instant::now() < until, "the room never settled");
        std::thread::sleep(Duration::from_millis(2));
    }
}

/// A room sends voice at the better quality until it holds twenty-one, then
/// steps down, and steps back up only once it is down to sixteen (#431), and
/// everybody in it is told on the offer their join or leave brought.
#[test]
fn a_room_steps_its_quality_down_at_twenty_one_and_back_up_at_sixteen() {
    let (sfu, offers) = start();
    let mut room: Vec<(String, Client)> = Vec::new();
    let join = |room: &mut Vec<(String, Client)>| {
        let name = format!("p{:02}", room.len());
        sfu.join(&name, "raid");
        room.push((name, Client::new()));
    };
    let leave = |room: &mut Vec<(String, Client)>| {
        let (name, _) = room.pop().expect("somebody to leave");
        sfu.leave(&name);
    };

    for _ in 0..BIG_ROOM - 1 {
        join(&mut room);
    }
    let all = |bits: u32, n: usize| vec![bits; n];
    assert_eq!(
        settle(&sfu, &offers, &mut room),
        all(SMALL_ROOM_BITS, BIG_ROOM - 1),
        "twenty send at the better quality"
    );

    join(&mut room);
    assert_eq!(
        settle(&sfu, &offers, &mut room),
        all(BIG_ROOM_BITS, BIG_ROOM),
        "the twenty-first steps everybody down"
    );

    while room.len() > SMALL_AGAIN + 1 {
        leave(&mut room);
    }
    assert_eq!(
        settle(&sfu, &offers, &mut room),
        all(BIG_ROOM_BITS, SMALL_AGAIN + 1),
        "down to seventeen, the room stays where it was"
    );

    leave(&mut room);
    assert_eq!(
        settle(&sfu, &offers, &mut room),
        all(SMALL_ROOM_BITS, SMALL_AGAIN),
        "at sixteen it steps back up"
    );

    join(&mut room);
    assert_eq!(
        settle(&sfu, &offers, &mut room),
        all(SMALL_ROOM_BITS, SMALL_AGAIN + 1),
        "and seventeen again doesn't step it down"
    );
}

#[test]
fn a_packet_lost_on_the_way_in_doesnt_hold_up_the_voice_after_it() {
    let (sfu, offers) = start();
    let mut a = Client::new();
    let mut b = Client::new();
    sfu.join("a", "room");
    sfu.join("b", "room");
    let talking = drive(
        &sfu,
        &offers,
        &mut [("a", &mut a), ("b", &mut b)],
        |clients| clients[1].1.heard.iter().any(|from| from == "a"),
    );
    assert!(talking, "b never heard a");
    // What's in flight lands, with nobody talking.
    let until = Instant::now() + Duration::from_millis(200);
    while Instant::now() < until {
        a.turn();
        b.turn();
        std::thread::sleep(Duration::from_millis(2));
    }

    // One packet lost on a's way in, then ten more, a frame's 20 ms apart.
    // `str0m` held a voice back after a gap until fifteen more had arrived
    // (300 ms) by default, so b heard none of these while a said them (#438).
    a.lose_next_voice = true;
    a.speak();
    let before = b.heard.len();
    for _ in 0..10 {
        let next = Instant::now() + Duration::from_millis(20);
        a.speak();
        while Instant::now() < next {
            a.turn();
            b.turn();
            std::thread::sleep(Duration::from_millis(2));
        }
    }
    let until = Instant::now() + Duration::from_millis(40);
    while Instant::now() < until {
        a.turn();
        b.turn();
        std::thread::sleep(Duration::from_millis(2));
    }
    let heard = b.heard[before..].iter().filter(|from| *from == "a").count();
    assert!(
        heard >= 5,
        "b heard {heard} of the ten frames a said after the lost one, while a said them"
    );
    assert!(
        !a.lose_next_voice,
        "a never sent the packet that was to be lost"
    );
}

/// Turn the clients and answer offers for `long`, whatever happens.
fn run_for(sfu: &Sfu, offers: &Receiver<Offer>, clients: &mut [(String, Client)], long: Duration) {
    let until = Instant::now() + long;
    while Instant::now() < until {
        while let Ok(offer) = offers.try_recv() {
            if let Some((_, client)) = clients.iter_mut().find(|(name, _)| *name == offer.session) {
                let answer = client.answer(&offer);
                sfu.answer(&offer.session, &answer);
            }
        }
        for (_, client) in clients.iter_mut() {
            client.turn();
            client.speak();
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// Everybody cheering at once (#197): a room passes on its six loudest voices
/// and no more, so the server's work stops growing at six, whatever happens in
/// the game. Eight talk, each 8 dB quieter than the last, and one listens.
#[test]
fn a_room_passes_on_its_six_loudest_voices_and_no_more() {
    let (sfu, offers) = start();
    let mut room: Vec<(String, Client)> = (0..8_i8)
        .map(|n| {
            let mut client = Client::new();
            client.level = Some(-10 - n * 8);
            (format!("t{n}"), client)
        })
        .collect();
    let mut ear = Client::new();
    ear.quiet = true;
    room.push(("ear".to_owned(), ear));
    for (name, _) in &room {
        sfu.join(name, "raid");
    }
    // Everybody connected and talking, and the seats settled on the loudest.
    run_for(&sfu, &offers, &mut room, Duration::from_secs(3));
    let ear = room.len() - 1;
    assert_eq!(
        room[ear].1.tracks.len(),
        8,
        "the listener was offered all eight voices"
    );
    room[ear].1.heard.clear();
    run_for(&sfu, &offers, &mut room, Duration::from_millis(600));

    let heard: std::collections::BTreeSet<String> = room[ear].1.heard.iter().cloned().collect();
    let loudest: std::collections::BTreeSet<String> =
        (0..LOUDEST).map(|n| format!("t{n}")).collect();
    assert_eq!(heard, loudest, "the listener heard {heard:?}");
    // The two quietest still went to the server; it just didn't pass them on.
    assert!(room[6].1.sent > 20 && room[7].1.sent > 20);
}

/// Opus's three bytes of silence, fifty a second from an app from before
/// 0.4.9 while it's muted, are never passed on (#197): they cost the server
/// the reading and nothing more.
#[test]
fn silence_is_never_passed_on() {
    let (sfu, offers) = start();
    let mut room: Vec<(String, Client)> = vec![("talker".to_owned(), Client::new())];
    let mut old = Client::new();
    old.level = None;
    old.payload = SILENCE_MAX;
    room.push(("old".to_owned(), old));
    let mut ear = Client::new();
    ear.quiet = true;
    room.push(("ear".to_owned(), ear));
    for (name, _) in &room {
        sfu.join(name, "room");
    }
    run_for(&sfu, &offers, &mut room, Duration::from_secs(2));
    let ear = &room[2].1;
    assert!(
        ear.heard.iter().filter(|from| *from == "talker").count() > 20,
        "the listener never heard the talker"
    );
    assert!(room[1].1.sent > 20, "the old app never sent anything");
    assert!(
        !ear.heard.iter().any(|from| from == "old"),
        "silence was passed on"
    );
}

/// A room that emptied and filled again (#522). With nobody in voice the
/// forwarding server stops reading its socket and waits for a join, so what
/// the old connections still send in the meantime sits there until it wakes.
/// None of it is for the new connections, which still connect and hear each
/// other.
#[test]
fn people_joining_a_room_that_emptied_still_hear_each_other() {
    let (sfu, offers) = start();
    let mut a = Client::new();
    let mut b = Client::new();
    sfu.join("a", "room");
    sfu.join("b", "room");
    assert!(
        drive(
            &sfu,
            &offers,
            &mut [("a", &mut a), ("b", &mut b)],
            |clients| clients.iter().all(|(_, client)| client.heard.len() > 5),
        ),
        "the first two never heard each other"
    );

    // Everybody leaves, and their old connections, not yet told, keep
    // talking at a server with nobody in voice.
    sfu.leave("a");
    sfu.leave("b");
    for _ in 0..40 {
        a.turn();
        a.speak();
        b.turn();
        b.speak();
        std::thread::sleep(Duration::from_millis(5));
    }

    // Two more join, on new connections. (Not as a and b again: the offer b
    // was sent when a left may still be waiting, and it was for the old one.)
    let mut c = Client::new();
    let mut d = Client::new();
    sfu.join("c", "room");
    sfu.join("d", "room");
    let heard = drive(
        &sfu,
        &offers,
        &mut [("c", &mut c), ("d", &mut d)],
        |clients| {
            clients
                .iter()
                .all(|(name, client)| client.heard.iter().any(|from| from != name))
        },
    );
    assert!(heard, "c heard {:?}, d heard {:?}", c.heard, d.heard);
}

/// Answer everybody's offers and turn every client until `done`, for at most
/// `long`, counting the offers each was sent meanwhile.
fn pump(
    sfu: &Sfu,
    offers: &Receiver<Offer>,
    clients: &mut [(&str, &mut Client)],
    long: Duration,
    done: impl Fn(&[(&str, &mut Client)]) -> bool,
) -> (bool, HashMap<String, usize>) {
    let mut offered = HashMap::new();
    let until = Instant::now() + long;
    while Instant::now() < until {
        while let Ok(offer) = offers.try_recv() {
            *offered.entry(offer.session.clone()).or_insert(0) += 1;
            if let Some((_, client)) = clients.iter_mut().find(|(name, _)| *name == offer.session) {
                let answer = client.answer(&offer);
                sfu.answer(&offer.session, &answer);
            }
        }
        for (_, client) in clients.iter_mut() {
            client.turn();
            client.speak();
        }
        if done(clients) {
            return (true, offered);
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    (false, offered)
}

/// The next offer for `name`, held rather than answered, as if still on its
/// way, while everybody else's are answered and every client turns.
fn hold_next(
    sfu: &Sfu,
    offers: &Receiver<Offer>,
    name: &str,
    clients: &mut [(&str, &mut Client)],
) -> Offer {
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        while let Ok(offer) = offers.try_recv() {
            if offer.session == name {
                return offer;
            }
            if let Some((_, client)) = clients.iter_mut().find(|(who, _)| *who == offer.session) {
                let answer = client.answer(&offer);
                sfu.answer(&offer.session, &answer);
            }
        }
        for (_, client) in clients.iter_mut() {
            client.turn();
            client.speak();
        }
        assert!(Instant::now() < until, "no offer for {name}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// Whose voices a client heard, each once.
fn voices(client: &Client) -> std::collections::BTreeSet<&str> {
    client.heard.iter().map(String::as_str).collect()
}

/// Whether the client at `at` heard `from`.
fn heard(clients: &[(&str, &mut Client)], at: usize, from: &str) -> bool {
    clients[at].1.heard.iter().any(|who| who == from)
}

/// The server's warnings, as a test's output, to see what it made of an
/// answer (`--nocapture`).
fn show_warnings() {
    let _ = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::WARN)
        .with_test_writer()
        .try_init();
}

/// How long these tests give a room to settle: well inside the ten seconds
/// after which the server starts an unanswered offer's connection afresh by
/// itself (#1015), so what they see is the answer that fits applying, not
/// that.
const INSIDE_THE_BACKSTOP: Duration = Duration::from_secs(6);

/// A restart that crosses an offer already on its way (#1015). c joins, and
/// the server offers a c's voice; before that offer arrives, a's connection
/// fails and a asks for a fresh one. The old connection's offer reaches a
/// first, and a answers it on its new connection, as the app answers any
/// offer after a restart; the fresh connection's offer comes right behind.
/// The server tried the first answer against the fresh offer, failed, and
/// dropped the offer with it: the right answer then had nothing to apply to,
/// and a heard nobody and nobody heard a.
#[test]
fn a_restart_crossing_an_offer_on_its_way_leaves_everybody_hearing() {
    show_warnings();
    let (sfu, offers) = start();
    let (mut a, mut b, mut c) = (Client::new(), Client::new(), Client::new());
    sfu.join("a", "room");
    sfu.join("b", "room");
    assert!(
        drive(
            &sfu,
            &offers,
            &mut [("a", &mut a), ("b", &mut b)],
            |clients| clients.iter().all(|(_, client)| client.heard.len() > 5),
        ),
        "a and b never heard each other"
    );

    sfu.join("c", "room");
    let on_its_way = hold_next(
        &sfu,
        &offers,
        "a",
        &mut [("a", &mut a), ("b", &mut b), ("c", &mut c)],
    );
    a.restart();
    sfu.join("a", "room");
    let stale = a.answer(&on_its_way);
    sfu.answer("a", &stale);
    for client in [&mut a, &mut b, &mut c] {
        client.heard.clear();
    }

    let room = &mut [("a", &mut a), ("b", &mut b), ("c", &mut c)];
    let (settled, offered) = pump(&sfu, &offers, room, INSIDE_THE_BACKSTOP, |clients| {
        heard(clients, 0, "b")
            && heard(clients, 0, "c")
            && heard(clients, 1, "a")
            && heard(clients, 2, "a")
    });
    assert!(
        settled,
        "after the restart a heard {:?}, b heard {:?}, c heard {:?}",
        voices(&a),
        voices(&b),
        voices(&c)
    );
    assert_eq!(
        offered.get("a"),
        Some(&1),
        "a should have needed only the fresh connection's offer"
    );
}

/// An answer to the offer before the one that's out (#1015): a's answer to
/// the offer that brought c, arriving again once the offer bringing d is out.
/// Its m-lines aren't that offer's, so it's ignored, and the answer to it
/// that comes next applies. The server used to try it, fail on the count of
/// m-lines, and drop the offer, so a never heard d.
#[test]
fn an_answer_to_an_earlier_offer_is_ignored_and_the_right_one_applies() {
    show_warnings();
    let (sfu, offers) = start();
    let (mut a, mut b, mut c, mut d) = (Client::new(), Client::new(), Client::new(), Client::new());
    sfu.join("a", "room");
    sfu.join("b", "room");
    assert!(
        drive(
            &sfu,
            &offers,
            &mut [("a", &mut a), ("b", &mut b)],
            |clients| clients.iter().all(|(_, client)| client.heard.len() > 5),
        ),
        "a and b never heard each other"
    );

    sfu.join("c", "room");
    let first = hold_next(
        &sfu,
        &offers,
        "a",
        &mut [("a", &mut a), ("b", &mut b), ("c", &mut c)],
    );
    let earlier = a.answer(&first);
    sfu.answer("a", &earlier);
    sfu.join("d", "room");
    let second = hold_next(
        &sfu,
        &offers,
        "a",
        &mut [("a", &mut a), ("b", &mut b), ("c", &mut c), ("d", &mut d)],
    );
    sfu.answer("a", &earlier);
    let right = a.answer(&second);
    sfu.answer("a", &right);
    for client in [&mut a, &mut b, &mut c, &mut d] {
        client.heard.clear();
    }

    let room = &mut [("a", &mut a), ("b", &mut b), ("c", &mut c), ("d", &mut d)];
    let (settled, offered) = pump(&sfu, &offers, room, INSIDE_THE_BACKSTOP, |clients| {
        heard(clients, 0, "b")
            && heard(clients, 0, "c")
            && heard(clients, 0, "d")
            && heard(clients, 3, "a")
    });
    assert!(
        settled,
        "a heard {:?}, d heard {:?}",
        voices(&a),
        voices(&d)
    );
    assert_eq!(offered.get("a"), None, "a was offered again");
}

/// Two offers with the same m-lines (#1015): c joins and leaves, and the
/// offer that stops c's m-line names the same mids, in the same places, as
/// the one that opened it. An answer to the first, arriving again against the
/// second, can't be told from an answer to it by its mids: it applies, or it
/// doesn't and the server starts a's connection afresh. Either way a is never
/// left with nothing agreed: it still hears b, and somebody joining after
/// still reaches it.
#[test]
fn an_answer_to_an_offer_with_the_same_m_lines_never_leaves_it_stuck() {
    show_warnings();
    let (sfu, offers) = start();
    let (mut a, mut b, mut c, mut d) = (Client::new(), Client::new(), Client::new(), Client::new());
    sfu.join("a", "room");
    sfu.join("b", "room");
    assert!(
        drive(
            &sfu,
            &offers,
            &mut [("a", &mut a), ("b", &mut b)],
            |clients| clients.iter().all(|(_, client)| client.heard.len() > 5),
        ),
        "a and b never heard each other"
    );

    sfu.join("c", "room");
    let first = hold_next(
        &sfu,
        &offers,
        "a",
        &mut [("a", &mut a), ("b", &mut b), ("c", &mut c)],
    );
    let earlier = a.answer(&first);
    sfu.answer("a", &earlier);
    sfu.leave("c");
    let second = hold_next(&sfu, &offers, "a", &mut [("a", &mut a), ("b", &mut b)]);
    let mids = |sdp: &str| -> Vec<String> {
        sdp.lines()
            .filter_map(|line| line.strip_prefix("a=mid:"))
            .map(str::to_owned)
            .collect()
    };
    assert_eq!(
        mids(&first.sdp),
        mids(&second.sdp),
        "the offer stopping c's m-line should name the same mids"
    );
    sfu.answer("a", &earlier);
    let right = a.answer(&second);
    sfu.answer("a", &right);
    sfu.join("d", "room");
    for client in [&mut a, &mut b, &mut d] {
        client.heard.clear();
    }

    let room = &mut [("a", &mut a), ("b", &mut b), ("d", &mut d)];
    let (settled, _) = pump(&sfu, &offers, room, INSIDE_THE_BACKSTOP, |clients| {
        heard(clients, 0, "b")
            && heard(clients, 0, "d")
            && heard(clients, 1, "a")
            && heard(clients, 2, "a")
    });
    assert!(
        settled,
        "a heard {:?}, b heard {:?}, d heard {:?}",
        voices(&a),
        voices(&b),
        voices(&d)
    );
}
