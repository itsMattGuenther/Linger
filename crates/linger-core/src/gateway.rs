//! Gateway frames (PROTOCOL §8). JSON over WSS at `/api/v1/gateway`.
//!
//! Frames are `{ op, d, s? }`. `s` is a monotonically increasing sequence number,
//! present on server→client frames only — it is what makes resume replay possible.
//! Clients must ignore unknown `op` values and unknown fields (PROTOCOL §9), which
//! is why `ServerEvent`/`ClientEvent` may gain variants within v1 but never lose any.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::id::{MessageId, RoomId, UserId};
use crate::screen::ScreenShare;
use crate::wire::{CustomEmoji, Message, Post, PresenceEntry, PresenceState, Room, User};

// ---------------------------------------------------------------------------
// Client → server
// ---------------------------------------------------------------------------

/// A client frame is just `{ op, d }` — no sequence number in this direction.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "op", content = "d", rename_all = "snake_case")]
#[ts(export)]
pub enum ClientFrame {
    Identify {
        token: String,
        /// e.g. "linger-desktop/0.1.0"
        client: String,
        /// `true` from an app that knows boards (SPEC §4.21, #987). Only such
        /// a session gets `ready.boards` and frames that name a board, and it
        /// keeps that through every resume. Left out is no, which is every
        /// app from before boards: it can't read a board (PROTOCOL §9).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        boards: Option<bool>,
    },
    Resume {
        session_id: String,
        token: String,
        /// Last sequence number the client saw.
        #[ts(type = "number")]
        s: u64,
    },
    Heartbeat {
        /// Last sequence number seen, for the server's replay bookkeeping.
        #[ts(type = "number | null")]
        s: Option<u64>,
    },
    /// What a person is telling the server about themselves: in a room, around,
    /// idle, away — and an away message if they set one. Nothing about what
    /// application they have open (`docs/decisions.md`, 2026-08-28).
    #[serde(rename = "presence.update")]
    PresenceUpdate {
        state: PresenceState,
        away_message: Option<String>,
    },
    /// Fired when the client focuses a room. `room_id: None` means the user
    /// left the room (unfocused, backgrounded, or idle).
    #[serde(rename = "room.focus")]
    RoomFocus { room_id: Option<RoomId> },
    /// On a board `post_id` names the post being replied in, and one without
    /// it there is ignored (#987).
    #[serde(rename = "typing.start")]
    TypingStart {
        room_id: RoomId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        post_id: Option<MessageId>,
    },
    /// Turn your microphone on in a room you are already in (SPEC §4.14).
    /// Joining voice somewhere else leaves wherever you were.
    #[serde(rename = "voice.join")]
    VoiceJoin {
        room_id: RoomId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        controls: Option<VoiceControls>,
        /// This client takes its voice through the server's forwarding
        /// (#197). Sent by every app from 0.4.1; its value no longer matters,
        /// only that it's there. 0.4.1 to 0.4.3 sent `false` when Settings
        /// said "the old way", and are forwarded anyway. A join without it is
        /// an app from before 0.4.1, which spoke only the mesh, and is refused:
        /// the mesh is gone (#306).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        forwarding: Option<bool>,
    },
    /// No room id: you are in voice in at most one room, so there is only one
    /// thing this could mean.
    #[serde(rename = "voice.leave")]
    VoiceLeave,
    /// The answer to the server's latest `voice.offer` (#197). With
    /// forwarding, the server makes every offer and the client only answers.
    /// One that isn't for the offer that's out, such as an answer to an
    /// offer from the connection a restart replaced, is ignored (#1015).
    #[serde(rename = "voice.answer")]
    VoiceAnswer { sdp: String },
    /// Start this session's connection to the forwarding server afresh (#197):
    /// the client's connection failed, but it is still in voice. The server
    /// answers with a new `voice.offer`; nobody else sees a leave or a join.
    #[serde(rename = "voice.restart")]
    VoiceRestart,
}

/// One client in a voice room (SPEC §4.14).
///
/// Keyed by session rather than by person: somebody signed in on a laptop and
/// a desktop is two clients, each with its own connection to the server.
/// `user_id` is there so a client can draw a name against a session without
/// looking anything up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct VoicePeer {
    pub session_id: String,
    pub user_id: UserId,
    /// Absent on legacy clients/servers: unknown, never evidence of a live mic.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub controls: Option<VoiceControls>,
    /// Their voice goes through the server's forwarding (#197). Always
    /// `true` since the mesh was taken out (#306), because there is no other
    /// way: apps 0.4.1 to 0.4.3 read it to know they're forwarded, and
    /// without it would wait for a mesh nobody offers. An older server leaves
    /// it out for a room on the mesh, which this app can't join.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub forwarded: Option<bool>,
    /// This session is sharing its screen (#360, SPEC §4.20). Left out
    /// otherwise, and by a server from before screen sharing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screen: Option<ScreenShare>,
    /// The session whose screen this session is watching (#360). Left out
    /// otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub watching: Option<String>,
}

/// One receiving m-line in a `voice.offer`, and whose voice it carries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct VoiceTrack {
    pub mid: String,
    pub session_id: String,
}

/// Self-reported voice controls, visible only to the room's members.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct VoiceControls {
    pub muted: bool,
    pub deafened: bool,
}

impl VoiceControls {
    /// Deafen must never advertise an open microphone, even from a bad client.
    #[must_use]
    pub fn normalized(self) -> Self {
        Self {
            muted: self.muted || self.deafened,
            ..self
        }
    }
}

// ---------------------------------------------------------------------------
// Server → client
// ---------------------------------------------------------------------------

/// An occupied room's voice roster at sign-in, filtered by room membership.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct VoiceRoomState {
    pub room_id: RoomId,
    pub peers: Vec<VoicePeer>,
}

/// Payload of `ready`: everything a client needs to render without further fetches.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ReadyData {
    pub session_id: String,
    pub user: User,
    pub users: Vec<User>,
    /// The server's rooms — the same list for everybody.
    pub rooms: Vec<Room>,
    /// The DMs *this person* is in, which is a different list for everybody
    /// (SPEC §4.13). Separate from `rooms` rather than mixed into it, so a
    /// surface that draws the server's rooms cannot draw somebody's DM by
    /// forgetting a filter — it never had one to forget.
    pub dms: Vec<Room>,
    pub presence: Vec<PresenceEntry>,
    /// Older servers omit this; no microphone is opened by a snapshot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub voice: Option<Vec<VoiceRoomState>>,
    /// The server's own emoji (#359), the whole set. Servers from before
    /// custom emoji omit it, which an app reads as none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub emoji: Option<Vec<CustomEmoji>>,
    /// `true` from a server that takes any emoji as a reaction (#485).
    /// Servers from before omit it, and an app offers no reactions there:
    /// they'd refuse anything but the twelve names reactions used to have.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reactions: Option<bool>,
    /// `true` from a server that takes a DM with only you in it (#1129,
    /// PROTOCOL §3.1). Servers from before omit it, and an app keeps you out
    /// of its People there: your row would open a DM the server refuses.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub self_dm: Option<bool>,
    /// Every account deleted on this server (#650), so what they left behind
    /// says "Deleted account" rather than the "someone" a removed member's
    /// messages get. They are never in `users`. Servers from before omit it,
    /// which an app reads as none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub deleted_users: Option<Vec<UserId>>,
    /// Every board on the server (SPEC §4.21, #987), `[]` when there are
    /// none, and only for a session that said `boards: true` in `identify`.
    /// Left out for any other, and by a server from before boards, which an
    /// app reads as a server with no boards to offer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub boards: Option<Vec<Room>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "op", content = "d", rename_all = "snake_case")]
#[ts(export)]
pub enum ServerEvent {
    Hello {
        #[ts(type = "number")]
        heartbeat_interval_ms: u64,
    },
    /// Boxed, as the largest frame by far and sent once a connection: the
    /// rest needn't each be as big as it (clippy's `large_enum_variant`).
    /// The wire is the same either way.
    Ready(Box<ReadyData>),
    Resumed {
        /// Number of frames replayed after the resume.
        #[ts(type = "number")]
        replayed: u64,
    },
    InvalidSession {
        reason: String,
    },
    HeartbeatAck,
    #[serde(rename = "message.create")]
    MessageCreate(Message),
    #[serde(rename = "message.update")]
    MessageUpdate(Message),
    #[serde(rename = "message.delete")]
    MessageDelete {
        id: MessageId,
        room_id: RoomId,
    },
    /// One emoji's reactions on a message, as they now are (`ReactionGroup`);
    /// `count` 0 means nobody's is left. It never notifies anybody (#485).
    #[serde(rename = "reaction.update")]
    ReactionUpdate {
        message_id: MessageId,
        key: String,
        count: u32,
        user_ids: Vec<UserId>,
    },
    #[serde(rename = "presence.update")]
    PresenceUpdate(PresenceEntry),
    #[serde(rename = "room.occupancy")]
    RoomOccupancy {
        room_id: RoomId,
        user_ids: Vec<UserId>,
    },
    /// Sent only to clients in that room. It was for playing the person's
    /// entrance sound, which were cut (#974), and no app acts on it now.
    #[serde(rename = "room.enter")]
    RoomEnter {
        room_id: RoomId,
        user_id: UserId,
        /// Always null (#974), kept for older apps (PROTOCOL §9).
        entrance_sound: Option<String>,
    },
    #[serde(rename = "room.leave")]
    RoomLeave {
        room_id: RoomId,
        user_id: UserId,
    },
    /// The current state of this person, whether or not the client already had
    /// them. It carries a whole `User`, and the client's fold appends when the
    /// id is unknown — so this is also how somebody who was not on the roster a
    /// moment ago arrives on it: somebody who just registered (T-415), or a
    /// member restored after removal (T-413).
    #[serde(rename = "user.update")]
    UserUpdate(User),
    /// This person is off the server (T-413). The mirror of `user.update`, and
    /// it names an id rather than carrying a `User`, because there is no state
    /// left to describe: the wire `User` has no `deactivated_at` field and is
    /// not going to grow one to carry a tombstone.
    ///
    /// `deleted` is `true` when the account was deleted rather than removed
    /// (#650), so the app can label what they left behind "Deleted account".
    /// Left out for a removal, and by servers from before; an app from before
    /// drops them from the list either way.
    #[serde(rename = "user.remove")]
    UserRemove {
        user_id: UserId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        deleted: Option<bool>,
    },
    #[serde(rename = "room.create")]
    RoomCreate(Room),
    #[serde(rename = "room.update")]
    RoomUpdate(Room),
    /// This person left the group DM `room_id` (#565, PROTOCOL §3.1): it goes
    /// from their list. Sent to every session of the person who left and
    /// nobody else's, after they're out of its audience, so nothing about the
    /// DM reaches them after it. An app from before it ignores it, as any
    /// unknown frame, and finds the DM gone at its next fresh `ready`.
    #[serde(rename = "dm.remove")]
    DmRemove {
        room_id: RoomId,
    },
    Typing {
        room_id: RoomId,
        user_id: UserId,
        /// On a board, the post they're writing in (#987). Left out elsewhere.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        post_id: Option<MessageId>,
    },
    /// Who is in voice in a room (SPEC §4.14) — **the whole list, every time**.
    ///
    /// A snapshot rather than a delta, because a client that missed one still
    /// ends up right after the next one: getting this twice is harmless and
    /// missing one is not. It names a room, so it reaches that room's members
    /// and nobody else — a DM's voice room is as private as the DM (§4.13).
    #[serde(rename = "voice.state")]
    VoiceState {
        room_id: RoomId,
        peers: Vec<VoicePeer>,
    },
    /// The server's offer for this session's one connection to its voice
    /// forwarding (#197): an m-line to send the microphone on, and one per
    /// other person in the room. `tracks` says whose voice each receiving
    /// m-line carries; the one it doesn't name is the microphone's. Sent again,
    /// whole, whenever somebody joins or leaves.
    ///
    /// `bitrate` is what to send the microphone at, in bits a second (#431):
    /// the room's, the same for everybody in it, and set by its size, which
    /// changes only when somebody joins or leaves. A server from before it
    /// leaves it out, and the app lets Opus choose, as it always did.
    #[serde(rename = "voice.offer")]
    VoiceOffer {
        sdp: String,
        tracks: Vec<VoiceTrack>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        bitrate: Option<u32>,
    },
    /// The host took this session out of voice in `room_id` (#423), sent to
    /// that session alone, just before the room's `voice.state` without it.
    /// It says why the call ended, so the app can say so; leaving is the
    /// `voice.state`, which an app from before this frame acts on the same.
    /// Not a ban: the person can join again whenever they're back.
    #[serde(rename = "voice.removed")]
    VoiceRemoved {
        room_id: RoomId,
    },
    /// A nudge from one person to one person (SPEC §4.9, T-1101).
    ///
    /// Sent to the target's sessions and nobody else's — the only frame on the
    /// gateway with an audience of one. It carries who knocked and nothing
    /// else: no message, no id, nothing to reply to. The receiver draws a card
    /// that fades on its own, and nothing is stored at either end.
    Knock {
        from_user_id: UserId,
    },
    /// Somebody this person blocked or unblocked (PROTOCOL §5, T-1605). Sent
    /// to every session of the person who did it and nobody else's, so a
    /// block made on a phone holds on the computer at once.
    #[serde(rename = "block.update")]
    BlockUpdate {
        user_id: UserId,
        blocked: bool,
    },
    /// This person's place in a room moved forward, to `last_read_id`
    /// (PROTOCOL §4, #647). Sent to every session of the person who read and
    /// nobody else's, so what they read on a phone stops looking new on a
    /// computer that stayed open. Where somebody has read to is theirs alone:
    /// this is not a read receipt and must never become one. A position,
    /// never a count (AGENTS rule 3).
    ///
    /// With `post_id`, it's their place in that post on a board (#987).
    #[serde(rename = "read.update")]
    ReadUpdate {
        room_id: RoomId,
        last_read_id: MessageId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        post_id: Option<MessageId>,
    },
    /// A post on a board as it now is (SPEC §4.21, #987), after each message
    /// frame that changed it: a post started, a reply posted or deleted, the
    /// title edited, the post pinned or unpinned, its opening deleted. Never
    /// carries `read_id`, since it goes to everybody. Sent only to sessions
    /// that said `boards: true`.
    #[serde(rename = "post.update")]
    PostUpdate(Post),
    /// The host or a co-host deleted this post and every reply in it at once
    /// (#987). No `message.delete` comes for its messages. Sent only to
    /// sessions that said `boards: true`.
    #[serde(rename = "post.delete")]
    PostDelete {
        id: MessageId,
        room_id: RoomId,
    },
    /// The open reports changed: ask `GET /reports` again. Sent to the host's
    /// sessions and nobody else's, and with nothing in it: never a count
    /// (AGENTS rule 3).
    #[serde(rename = "reports.changed")]
    ReportsChanged {},
    /// The server's emoji changed (#359): one was added, renamed or removed.
    /// The whole set every time, like `voice.state`, so an app replaces what
    /// it had and a missed frame is mended by the next.
    #[serde(rename = "emoji.update")]
    EmojiUpdate {
        emoji: Vec<CustomEmoji>,
    },
}

/// A server frame: an event plus its sequence number. `hello`, `heartbeat_ack`,
/// and pre-`ready` traffic carry no `s`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ServerFrame {
    #[serde(flatten)]
    #[ts(flatten)]
    pub event: ServerEvent,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub s: Option<u64>,
}

impl ServerFrame {
    /// A frame that participates in resume replay (has a sequence number).
    #[must_use]
    pub fn sequenced(event: ServerEvent, s: u64) -> Self {
        Self { event, s: Some(s) }
    }

    /// A control frame outside the replay stream.
    #[must_use]
    pub fn control(event: ServerEvent) -> Self {
        Self { event, s: None }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_voice_controls_are_unknown_and_new_fields_are_additive() {
        let room_id = RoomId::new();
        let legacy = serde_json::json!({"op":"voice.join", "d":{"room_id":room_id}});
        assert!(matches!(
            serde_json::from_value::<ClientFrame>(legacy).unwrap(),
            ClientFrame::VoiceJoin { controls: None, .. }
        ));
        let peer: VoicePeer = serde_json::from_value(
            serde_json::json!({"session_id":"old", "user_id":UserId::new()}),
        )
        .unwrap();
        assert_eq!(peer.controls, None);
        assert!(serde_json::to_value(peer)
            .unwrap()
            .get("controls")
            .is_none());
        #[derive(Deserialize)]
        struct LegacyJoin {
            room_id: RoomId,
        }
        let modern = ClientFrame::VoiceJoin {
            room_id,
            controls: Some(VoiceControls {
                muted: true,
                deafened: true,
            }),
            forwarding: Some(true),
        };
        let wire = serde_json::to_value(modern).unwrap();
        let decoded: LegacyJoin = serde_json::from_value(wire["d"].clone()).unwrap();
        assert_eq!(decoded.room_id, room_id);
        // An app from before 0.4.1 never says it can forward, and a server
        // from before forwarding never says anybody is forwarded.
        assert!(matches!(
            serde_json::from_value::<ClientFrame>(
                serde_json::json!({"op":"voice.join", "d":{"room_id":room_id}})
            )
            .unwrap(),
            ClientFrame::VoiceJoin {
                forwarding: None,
                ..
            }
        ));
        assert_eq!(peer_forwarded_default(), None);
    }

    fn peer_forwarded_default() -> Option<bool> {
        let peer: VoicePeer = serde_json::from_value(
            serde_json::json!({"session_id":"old", "user_id":UserId::new()}),
        )
        .unwrap();
        peer.forwarded
    }

    #[test]
    fn a_voice_offer_and_answer_travel_as_named_frames() {
        let offer = ServerFrame::control(ServerEvent::VoiceOffer {
            sdp: "v=0".into(),
            tracks: vec![VoiceTrack {
                mid: "1".into(),
                session_id: "s-eli".into(),
            }],
            bitrate: Some(96_000),
        });
        let wire = serde_json::to_value(&offer).unwrap();
        assert_eq!(wire["op"], "voice.offer");
        assert_eq!(wire["d"]["tracks"][0]["session_id"], "s-eli");
        assert_eq!(wire["d"]["bitrate"], 96_000);
        // A server from before #431 says nothing about quality.
        let older: ServerFrame = serde_json::from_value(
            serde_json::json!({"op":"voice.offer","d":{"sdp":"v=0","tracks":[]}}),
        )
        .unwrap();
        assert!(matches!(
            older.event,
            ServerEvent::VoiceOffer { bitrate: None, .. }
        ));
        let answer: ClientFrame =
            serde_json::from_value(serde_json::json!({"op":"voice.answer","d":{"sdp":"v=0"}}))
                .unwrap();
        assert!(matches!(answer, ClientFrame::VoiceAnswer { sdp } if sdp == "v=0"));
    }

    #[test]
    fn client_heartbeat_matches_protocol() {
        let f = ClientFrame::Heartbeat { s: Some(41) };
        let json = serde_json::to_value(&f).unwrap();
        assert_eq!(json["op"], "heartbeat");
        assert_eq!(json["d"]["s"], 41);
    }

    #[test]
    fn dotted_op_names_survive_round_trip() {
        let f = ClientFrame::RoomFocus { room_id: None };
        let json = serde_json::to_string(&f).unwrap();
        assert!(json.contains(r#""op":"room.focus""#));
        let back: ClientFrame = serde_json::from_str(&json).unwrap();
        assert!(matches!(back, ClientFrame::RoomFocus { room_id: None }));
    }

    #[test]
    fn server_frame_flattens_op_d_s() {
        let f = ServerFrame::sequenced(
            ServerEvent::RoomLeave {
                room_id: RoomId::new(),
                user_id: UserId::new(),
            },
            7,
        );
        let json = serde_json::to_value(&f).unwrap();
        assert_eq!(json["op"], "room.leave");
        assert_eq!(json["s"], 7);
        assert!(json["d"]["room_id"].is_string());

        let hello = ServerFrame::control(ServerEvent::Hello {
            heartbeat_interval_ms: 30_000,
        });
        let json = serde_json::to_value(&hello).unwrap();
        assert_eq!(json["op"], "hello");
        assert!(
            json.get("s").is_none(),
            "control frames must omit s entirely"
        );
    }

    /// Leaving a group DM (#565) is its own frame, and an app from before it
    /// can't read it as anything it knows: a frame it can't parse is one it
    /// skips (PROTOCOL §9), where one it misread would change its list.
    #[test]
    fn leaving_a_dm_travels_as_its_own_frame() {
        let room_id = RoomId::new();
        let frame = ServerFrame::sequenced(ServerEvent::DmRemove { room_id }, 9);
        let wire = serde_json::to_value(&frame).unwrap();
        assert_eq!(wire["op"], "dm.remove");
        assert_eq!(wire["d"]["room_id"], room_id.to_string());
        assert_eq!(wire["s"], 9);
        let back: ServerFrame = serde_json::from_value(wire).unwrap();
        assert!(matches!(back.event, ServerEvent::DmRemove { room_id: id } if id == room_id));
    }

    /// Boards (#987) are additive: an app from before says nothing about
    /// them in `identify` or `typing.start`, and that still reads; a frame
    /// that names no post leaves `post_id` out on the wire.
    #[test]
    fn boards_are_additive_on_the_wire() {
        let identify: ClientFrame = serde_json::from_value(serde_json::json!({
            "op": "identify", "d": { "token": "t", "client": "linger-desktop/0.5.5" }
        }))
        .unwrap();
        assert!(matches!(
            identify,
            ClientFrame::Identify { boards: None, .. }
        ));
        let room_id = RoomId::new();
        let typing: ClientFrame = serde_json::from_value(serde_json::json!({
            "op": "typing.start", "d": { "room_id": room_id }
        }))
        .unwrap();
        assert!(matches!(
            typing,
            ClientFrame::TypingStart { post_id: None, .. }
        ));

        let typing = ServerFrame::sequenced(
            ServerEvent::Typing {
                room_id,
                user_id: UserId::new(),
                post_id: None,
            },
            3,
        );
        let wire = serde_json::to_value(&typing).unwrap();
        assert!(wire["d"].get("post_id").is_none(), "{wire}");
        let read = ServerFrame::sequenced(
            ServerEvent::ReadUpdate {
                room_id,
                last_read_id: MessageId::new(),
                post_id: None,
            },
            4,
        );
        let wire = serde_json::to_value(&read).unwrap();
        assert!(wire["d"].get("post_id").is_none(), "{wire}");

        let id = MessageId::new();
        let gone = ServerFrame::sequenced(ServerEvent::PostDelete { id, room_id }, 5);
        let wire = serde_json::to_value(&gone).unwrap();
        assert_eq!(wire["op"], "post.delete");
        assert_eq!(wire["d"]["id"], id.to_string());
    }

    /// `post.update` goes to everybody, so it never carries anybody's place
    /// in the post (#987).
    #[test]
    fn a_post_update_carries_no_read_place() {
        let id = MessageId::new();
        let post = crate::wire::Post {
            id,
            room_id: RoomId::new(),
            title: "WoW dungeon guides".into(),
            author_id: UserId::new(),
            created_at: 1,
            pinned_at: None,
            deleted_at: None,
            newest_id: id,
            newest_author_id: UserId::new(),
            newest_at: 1,
            cursor: "c".into(),
            read_id: None,
        };
        let wire =
            serde_json::to_value(ServerFrame::sequenced(ServerEvent::PostUpdate(post), 1)).unwrap();
        assert_eq!(wire["op"], "post.update");
        assert!(wire["d"].get("read_id").is_none(), "{wire}");
        // In an answer to GET a place nobody has is `null`, not left out.
        let mut answered: crate::wire::Post = serde_json::from_value(wire["d"].clone()).unwrap();
        answered.read_id = Some(None);
        let json = serde_json::to_value(&answered).unwrap();
        assert!(json["read_id"].is_null() && json.get("read_id").is_some());
        let back: crate::wire::Post = serde_json::from_value(json).unwrap();
        assert_eq!(back.read_id, Some(None));
    }

    #[test]
    fn server_frame_deserializes_from_wire_shape() {
        let raw = r#"{"op":"typing","d":{"room_id":"018f6f4a7b2c7d3e9f0a1b2c3d4e5f60","user_id":"018f6f4a7b2c7d3e9f0a1b2c3d4e5f61"},"s":12}"#;
        let f: ServerFrame = serde_json::from_str(raw).unwrap();
        assert_eq!(f.s, Some(12));
        assert!(matches!(f.event, ServerEvent::Typing { .. }));
    }
}
