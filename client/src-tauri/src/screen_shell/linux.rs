//! The screen itself, on Linux: the desktop's screen-sharing portal picks
//! it, PipeWire carries it, and GStreamer turns it into H.264 on the
//! graphics card where it can, and VP8 otherwise (#360, T-1907, #733).
//!
//! The portal (`org.freedesktop.portal.ScreenCast`) shows the desktop's own
//! picker, and answers with a PipeWire stream of what was picked: a node to
//! read and a connection to read it on. Nothing in the answer names a window
//! or an application, and nothing here asks (hard rule 2).
//!
//! GStreamer reads the stream in ordinary memory, not as GPU buffers. That
//! is the point of doing it here: WebKitGTK reads a shared screen only as GPU
//! buffers, and on a computer with two GPUs, or none it can use for this, it
//! can't turn them into pictures (T-1907 in TASKS.md). Every portal can hand
//! over ordinary memory. The pictures are scaled to fit the share's size
//! (720p at 30 frames a second, 1080p at 60), held to the share's speed, and
//! encoded the way the page encodes them (`client/src/lib/screen/presets.ts`):
//! in real time at the same bits a second, a key frame at least every ten
//! seconds. Each format is encoded only while somebody watching wants it.
//!
//! VP8 in software cost about 1.1 of a desktop CPU's cores for a busy 4K
//! screen at 60 frames a second, more than everything else in the share
//! together, and it spun the fans up (#733, measured 2026-10-27 through
//! wlroots' portal: the share took 1.9 cores with VP8 and 1.0 with NVIDIA's
//! encoder, which also kept to its 6 Mbit/s where VP8 managed 3.9). So H.264
//! is made on the graphics card where GStreamer has an encoder for it that
//! works (`h264_encoder`), and offered first, as the Windows app offers it;
//! every app plays it since #730.

use std::os::fd::{AsRawFd, OwnedFd};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use ashpd::desktop::screencast::{
    CursorMode, Screencast, SelectSourcesOptions, SourceType, StartCastOptions,
};
use ashpd::desktop::{CreateSessionOptions, PersistMode, Session};
use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_app as gst_app;
use linger_core::screen::{ScreenCodec, ScreenQuality};

use super::common::{
    fit, looks_black, packed, speed, Av1Headers, Ended, Outlets, Speed, KEYFRAME_EVERY_S, LOOK_FPS,
    LOOK_HEIGHT, LOOK_WIDTH, PREVIEW_FPS, PREVIEW_HEIGHT, PREVIEW_WIDTH, STILL_EVERY_MS,
};

/// Why there's no screen to share.
#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    /// The person closed the picker.
    Declined,
    /// This desktop has no screen-sharing portal, or it failed.
    NoScreen(String),
}

/// What was picked: the portal's session, which lasts as long as the share,
/// and where its pictures come from.
pub struct Picked {
    portal: Screencast,
    session: Session<Screencast>,
    remote: OwnedFd,
    /// A second connection to the portal's PipeWire, its own, for a start
    /// that shrinks the picture on the card (#1033): one that fails closes
    /// it and leaves `remote` untouched for the start on the processor.
    spare: Option<OwnedFd>,
    node: u32,
    /// How big the portal says the stream is, when it says.
    size: Option<(u32, u32)>,
}

impl Picked {
    /// End the portal's session, which takes the desktop's "sharing" mark
    /// away.
    pub async fn close(self) {
        let _ = self.session.close().await;
        drop(self.portal);
    }
}

/// Ask the desktop for a screen: its picker opens, and this waits for the
/// person. With `spare`, a second connection to its stream is asked for
/// too, for a start that shrinks the picture on the card (#1033).
pub async fn pick(spare: bool) -> Result<Picked, Refused> {
    let refused = |error: ashpd::Error| match error {
        ashpd::Error::Response(ashpd::desktop::ResponseError::Cancelled) => Refused::Declined,
        other => Refused::NoScreen(other.to_string()),
    };
    let portal = Screencast::new().await.map_err(refused)?;
    let session = portal
        .create_session(CreateSessionOptions::default())
        .await
        .map_err(refused)?;
    // One screen or one window, the pointer drawn in, nothing remembered for
    // next time.
    portal
        .select_sources(
            &session,
            SelectSourcesOptions::default()
                .set_cursor_mode(CursorMode::Embedded)
                .set_sources(SourceType::Monitor | SourceType::Window)
                .set_multiple(false)
                .set_persist_mode(PersistMode::DoNot),
        )
        .await
        .map_err(refused)?
        .response()
        .map_err(refused)?;
    let streams = portal
        .start(&session, None, StartCastOptions::default())
        .await
        .map_err(refused)?
        .response()
        .map_err(refused)?;
    // Only the stream's PipeWire node and how big it is, to ask for it at
    // the size it's sent: where it sits and which kind it is aren't needed,
    // and nothing names what it shows.
    let Some((node, size)) = streams.streams().first().map(|stream| {
        let size = stream.size().and_then(|(width, height)| {
            Some((u32::try_from(width).ok()?, u32::try_from(height).ok()?))
        });
        (stream.pipe_wire_node_id(), size)
    }) else {
        let _ = session.close().await;
        return Err(Refused::NoScreen(
            "the portal answered with no screen".into(),
        ));
    };
    let remote = match portal
        .open_pipe_wire_remote(&session, Default::default())
        .await
    {
        Ok(remote) => remote,
        Err(error) => {
            let _ = session.close().await;
            return Err(refused(error));
        }
    };
    // The portal opens a new connection each time it's asked
    // (`handle_open_pipewire_remote` in xdg-desktop-portal 1.22), the first
    // left as it was. Without one, the share shrinks on the processor, as
    // before.
    let spare = if spare {
        tokio::time::timeout(
            SPARE_WITHIN,
            portal.open_pipe_wire_remote(&session, Default::default()),
        )
        .await
        .ok()
        .and_then(Result::ok)
    } else {
        None
    };
    Ok(Picked {
        portal,
        session,
        remote,
        spare,
        node,
        size,
    })
}

/// Whether this desktop has a screen-sharing portal that shares screens.
/// It's a property read: nothing opens.
pub async fn portal_shares() -> bool {
    match Screencast::new().await {
        Ok(portal) => portal
            .available_source_types()
            .await
            .is_ok_and(|types| types.contains(SourceType::Monitor)),
        Err(_) => false,
    }
}

/// The GStreamer elements a share is made of, each from the system's
/// plugins: PipeWire's source (`gst-plugin-pipewire`), the converters, rate
/// and split (`gst-plugins-base` and GStreamer's own) and VP8
/// (`gst-plugins-good`).
const ELEMENTS: [&str; 9] = [
    "pipewiresrc",
    "capsfilter",
    "videoconvert",
    "videoscale",
    "videorate",
    "queue",
    "tee",
    "vp8enc",
    "appsink",
];

/// And the preview's, which a share goes without where it's missing: JPEG
/// (`gst-plugins-good`).
const PREVIEW_ELEMENTS: [&str; 1] = ["jpegenc"];

fn have(names: &[&str]) -> bool {
    names
        .iter()
        .all(|name| gst::ElementFactory::find(name).is_some())
}

/// Whether this computer's GStreamer has every element a share needs.
pub fn can_encode() -> bool {
    gst::init().is_ok() && have(&ELEMENTS)
}

/// The graphics card's H.264 encoders a share may use, best first:
/// NVIDIA's (`gst-plugins-bad`'s nvcodec), then VA-API's, for AMD's and
/// Intel's cards (`gst-plugin-va`). Both make Constrained Baseline with these
/// settings, which every watcher's decoder is set up for (measured
/// 2026-10-27 on an RTX 4090 and a Radeon 610M).
const HARDWARE_H264: [&str; 2] = ["nvh264enc", "vah264enc"];

/// The smallest picture the H.264 branch is used for: hardware encoders have
/// a smallest size, NVIDIA's 160 by 64, and a share of a tiny window under
/// one would fail where VP8 carries on.
const SMALLEST_H264: (u32, u32) = (320, 180);

/// Set once a share with the H.264 branch failed: the rest of this run
/// shares in VP8, rather than fail the same way again.
static H264_FAILED: AtomicBool = AtomicBool::new(false);

/// Where a share's picture is shrunk and turned into the encoders' format
/// (#1033).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scaler {
    /// On the processor, each picture read where the portal put it: what
    /// every share did before, and what one falls back to.
    Processor,
    /// On an NVIDIA card: the portal's pictures, left on the card
    /// (DMA-BUF), through OpenGL into CUDA, for NVIDIA's encoders.
    Cuda,
    /// On an AMD or Intel card: the portal's pictures into VA-API, for its
    /// encoders.
    Va,
}

/// The elements each card's scaling needs (`gst-plugins-bad`'s nvcodec and
/// OpenGL from `gst-plugins-base`, or `gst-plugin-va`).
const CUDA_ELEMENTS: [&str; 8] = [
    "glupload",
    "glcolorconvert",
    "glcolorscale",
    "gleffects_identity",
    "cudaupload",
    "cudaconvertscale",
    "cudaconvert",
    "cudadownload",
];
const VA_ELEMENTS: [&str; 1] = ["vapostproc"];

/// Set once a share couldn't shrink its picture on the card, or its card's
/// scaling failed after: the rest of this run's shares do it on the
/// processor, as before.
static CARD_SCALING_FAILED: AtomicBool = AtomicBool::new(false);

/// How long the portal has to hand over the second connection.
const SPARE_WITHIN: std::time::Duration = std::time::Duration::from_secs(2);

/// Whether a share would try shrinking its picture on the card: asked
/// before the picker, so a computer that won't asks the portal for nothing
/// more than before. Its first call tries the card's encoder, so not on the
/// async runtime.
pub fn may_scale_on_card() -> bool {
    scaler(Card {
        h264: h264_encoder(),
        av1: None,
    }) != Scaler::Processor
}

/// How long a share shrinking on the card has for its first picture, seen
/// back from the card and not black, before it starts again on the
/// processor. The portal sends one as the stream starts; black ones before
/// it (a game's loading screen) are waited past.
const FIRST_PICTURE_WITHIN: std::time::Duration = std::time::Duration::from_secs(3);

/// Where a share with `card`'s encoders shrinks its picture: on the card
/// whose encoders it uses, where this computer's GStreamer can, and none
/// of this run's shares failed to; else on the processor. A card's AV1
/// from another maker than its H.264 isn't used with it.
pub fn scaler(card: Card<'_>) -> Scaler {
    let ready = !CARD_SCALING_FAILED.load(Ordering::Relaxed) && gst::init().is_ok();
    let chosen = scaler_for(
        card,
        ready && have(&CUDA_ELEMENTS),
        ready && have(&VA_ELEMENTS),
    );
    if_taken(chosen, card, card_takes)
}

/// `chosen`, where the card's H.264 encoder takes the card's pictures
/// (`takes`, `card_takes`); else the processor, as before.
fn if_taken(
    chosen: Scaler,
    card: Card<'_>,
    takes: impl Fn(Scaler, ScreenCodec, &str) -> bool,
) -> Scaler {
    match card.h264 {
        Some(encoder)
            if chosen != Scaler::Processor && takes(chosen, ScreenCodec::Avc1, encoder) =>
        {
            chosen
        }
        _ => Scaler::Processor,
    }
}

/// Whether `encoder`, for `codec`, takes pictures out of `scaler`'s card
/// memory as a share shrinking on the card feeds it (#1033): a few plain
/// pictures shrunk on the card, as a share's are, and a frame out. The
/// start's own check sees a share's first picture come back off the card,
/// but its encoders are fed nothing until somebody watches; without this,
/// one that can't take the card's pictures would end the share then. Found
/// once a run for each encoder.
fn card_takes(scaler: Scaler, codec: ScreenCodec, encoder: &str) -> bool {
    static FOUND: Mutex<Option<std::collections::HashMap<String, bool>>> = Mutex::new(None);
    if scaler == Scaler::Processor {
        return true;
    }
    let mut found = lock(&FOUND);
    *found
        .get_or_insert_with(Default::default)
        .entry(format!("{scaler:?} {encoder}"))
        .or_insert_with(|| {
            let size = (640, 360);
            let speed = trial_speed(size);
            let (branch, sink, parser) = if codec == ScreenCodec::Av1 {
                (av1_branch_on(encoder, speed, scaler), "frames-av1", "av1parse")
            } else {
                (h264_branch_on(encoder, speed, scaler), "frames-avc1", "h264parse")
            };
            let (memory, shrink) = card_shrink(scaler, size);
            let text = format!(
                "videotestsrc num-buffers=10 ! video/x-raw,format=I420,width={w},height={h},framerate={fps}/1 \
                 ! {shrink} ! video/x-raw({memory}),format=NV12,width={w},height={h} ! tee name=split{branch}",
                w = size.0,
                h = size.1,
                fps = speed.fps,
            );
            let takes = made(&text, sink, parser, encoder);
            if !takes {
                eprintln!("linger: {encoder} doesn't take the card's pictures: shares go without it on the card");
            }
            takes
        })
}

/// What a card's pictures are kept in, and what shrinks them there to
/// `size` and makes them NV12 (#1033).
///
/// On NVIDIA's, OpenGL draws each picture into one of a few textures it uses
/// again and again, no bigger than the share, before CUDA has it (#1056).
/// `cudaupload` gives each texture it hasn't seen a buffer of the texture's
/// size and registers that with CUDA, and `glupload` wraps every picture of
/// the portal's in a new one: straight from one to the other took 6 ms for a
/// 4K picture, and at some point in some shares 24 from then on, while the
/// portal ran out of buffers. Drawn first it takes half of one.
/// `gleffects_identity` changes nothing: it's there because `glcolorscale`
/// hands on a picture already small enough as it is, and this never does.
/// `glcolorscale` keeps a picture's shape inside the size it's given, and
/// `cudaconvertscale` then puts the borders on.
fn card_shrink(scaler: Scaler, size: (u32, u32)) -> (&'static str, String) {
    let (width, height) = size;
    match scaler {
        Scaler::Va => (
            "memory:VAMemory",
            "vapostproc name=card-scale add-borders=true".into(),
        ),
        Scaler::Cuda | Scaler::Processor => (
            "memory:CUDAMemory",
            format!(
                "glupload name=card-gl ! glcolorconvert ! glcolorscale \
                 ! video/x-raw(memory:GLMemory),format=RGBA,width=[1,{width}],height=[1,{height}],pixel-aspect-ratio=1/1 \
                 ! gleffects_identity name=card-drawn \
                 ! cudaupload name=card-cuda ! cudaconvertscale name=card-scale add-borders=true"
            ),
        ),
    }
}

/// `scaler`'s choice, from whether CUDA's and VA-API's scaling can be used.
fn scaler_for(card: Card<'_>, cuda: bool, va: bool) -> Scaler {
    match card.h264 {
        Some("nvh264enc") if cuda => Scaler::Cuda,
        Some("vah264enc") if va => Scaler::Va,
        _ => Scaler::Processor,
    }
}

/// `card` as a share shrinking on `scaler`'s card feeds it: `fed_by`'s,
/// and its AV1 encoder only where it takes the card's pictures (`takes`,
/// `card_takes`), asked of none `fed_by` leaves out.
fn card_fed<'a>(
    card: Card<'a>,
    scaler: Scaler,
    takes: impl Fn(Scaler, ScreenCodec, &str) -> bool,
) -> Card<'a> {
    let fed = fed_by(card, scaler);
    Card {
        h264: fed.h264,
        av1: fed.av1.filter(|av1| takes(scaler, ScreenCodec::Av1, av1)),
    }
}

/// `card` as `scaler` can feed it: an encoder from another maker's card is
/// left out.
fn fed_by(card: Card<'_>, scaler: Scaler) -> Card<'_> {
    let ours = |encoder: &&str| match scaler {
        Scaler::Processor => true,
        Scaler::Cuda => encoder.starts_with("nv"),
        Scaler::Va => encoder.starts_with("va"),
    };
    Card {
        h264: card.h264.filter(ours),
        av1: card.av1.filter(ours),
    }
}

/// The graphics card's AV1 encoders a share may use (#1032), best first:
/// NVIDIA's (RTX 40 and up), then VA-API's (Radeon RX 7000 and up, Intel
/// Arc). Each puts the sequence header on every key frame (NVIDIA's
/// measured 2026-12-11 on an RTX 4090); one that doesn't has the last one
/// put back (`common::Av1Headers`).
const HARDWARE_AV1: [&str; 2] = ["nvav1enc", "vaav1enc"];

/// Set once a share's AV1 branch failed: the rest of this run shares
/// without it.
static AV1_FAILED: AtomicBool = AtomicBool::new(false);

/// One H.264 encoder's settings for `speed`: constant bits a second, no
/// B-frames, its slowest-to-quickest knob at quickest, a key frame at least
/// every `KEYFRAME_EVERY_S`.
fn h264_settings(encoder: &str, speed: Speed) -> String {
    let kbits = speed.bits_per_second / 1000;
    let keys = speed.fps * KEYFRAME_EVERY_S;
    if encoder == "nvh264enc" {
        format!("nvh264enc name=avc1enc preset=low-latency-hq rc-mode=cbr bitrate={kbits} gop-size={keys} bframes=0 zerolatency=true")
    } else {
        format!("vah264enc name=avc1enc rate-control=cbr bitrate={kbits} key-int-max={keys} b-frames=0 target-usage=7")
    }
}

/// The H.264 branch after the split: NV12, which the cards take, then
/// Constrained Baseline in Annex B with its parameter sets on every key
/// frame, as `ScreenCodec::Avc1` is. Its sink, like VP8's, doesn't hold the
/// pipeline up for a first frame (`async=false`): a format nobody wants yet
/// gets none, and the share stayed paused (2026-10-27).
fn h264_branch(encoder: &str, speed: Speed) -> String {
    h264_branch_on(encoder, speed, Scaler::Processor)
}

/// H.264's branch, its pictures from `scaler`: the card's are NV12 on the
/// card already, which its encoder takes as they are (#1033).
fn h264_branch_on(encoder: &str, speed: Speed, scaler: Scaler) -> String {
    format!(
        " split. ! queue name=avc1 max-size-buffers=2 max-size-bytes=0 max-size-time=0 leaky=downstream \
         {convert}! {settings} ! video/x-h264,profile=constrained-baseline \
         ! h264parse config-interval=-1 ! video/x-h264,stream-format=byte-stream,alignment=au \
         ! appsink name=frames-avc1 sync=false async=false max-buffers=8 emit-signals=false",
        convert = to_nv12(scaler),
        settings = h264_settings(encoder, speed)
    )
}

/// What turns a branch's pictures into NV12 for a card's encoder: the
/// processor's I420 converted, or nothing where the card made them NV12.
fn to_nv12(scaler: Scaler) -> &'static str {
    match scaler {
        Scaler::Processor => "! videoconvert ! video/x-raw,format=NV12 ",
        Scaler::Cuda | Scaler::Va => "",
    }
}

/// The first of `HARDWARE_H264` that really encodes here, found once a run
/// by encoding a few frames with a share's own settings: an encoder
/// GStreamer lists can still fail on the card, or its driver. None where
/// there's none.
pub fn h264_encoder() -> Option<&'static str> {
    static FOUND: std::sync::OnceLock<Option<&'static str>> = std::sync::OnceLock::new();
    let found = *FOUND.get_or_init(|| HARDWARE_H264.into_iter().find(|encoder| encodes(encoder)));
    found.filter(|_| !H264_FAILED.load(Ordering::Relaxed))
}

/// One AV1 encoder's settings for `speed`, as H.264's: constant bits a
/// second, at AV1's rate, nothing held back to be sent out of order, its
/// quickest. VA-API's groups frames to look ahead unless told not to,
/// which would hold each one back up to half a second.
fn av1_settings(encoder: &str, speed: Speed) -> String {
    let kbits = speed.av1_bits() / 1000;
    let keys = speed.fps * KEYFRAME_EVERY_S;
    if encoder == "nvav1enc" {
        format!("nvav1enc name=av1enc preset=low-latency-hq rc-mode=cbr bitrate={kbits} gop-size={keys} bframes=0 zerolatency=true")
    } else {
        format!("vaav1enc name=av1enc rate-control=cbr bitrate={kbits} key-int-max={keys} gf-group-size=1 hierarchical-level=1 target-usage=7")
    }
}

/// The AV1 branch after the split (#1032): NV12, then each frame a temporal
/// unit of OBUs with their sizes, as `ScreenCodec::Av1` is. Its sink holds
/// nothing up, as H.264's doesn't.
fn av1_branch(encoder: &str, speed: Speed) -> String {
    av1_branch_on(encoder, speed, Scaler::Processor)
}

/// AV1's branch, its pictures from `scaler`, as H.264's.
fn av1_branch_on(encoder: &str, speed: Speed, scaler: Scaler) -> String {
    format!(
        " split. ! queue name=av1 max-size-buffers=2 max-size-bytes=0 max-size-time=0 leaky=downstream \
         {convert}! {settings} ! av1parse name=av1-parse ! video/x-av1,stream-format=obu-stream,alignment=tu \
         ! appsink name=frames-av1 sync=false async=false max-buffers=8 emit-signals=false",
        // Named, so an error from it is AV1's (`in_av1_branch`).
        convert = if scaler == Scaler::Processor {
            "! videoconvert name=av1-convert ! video/x-raw,format=NV12 "
        } else {
            to_nv12(scaler)
        },
        settings = av1_settings(encoder, speed)
    )
}

/// The first of `HARDWARE_AV1` that really encodes here, found once a run
/// as H.264's is. None where there's none, as on every card before NVIDIA's
/// RTX 40, AMD's RX 7000 and Intel's Arc.
pub fn av1_encoder() -> Option<&'static str> {
    static FOUND: std::sync::OnceLock<Option<&'static str>> = std::sync::OnceLock::new();
    let found = *FOUND.get_or_init(|| {
        HARDWARE_AV1.into_iter().find(|encoder| {
            makes(
                &av1_branch(encoder, trial_speed((640, 360))),
                "frames-av1",
                "av1parse",
                encoder,
                (640, 360),
            )
        })
    });
    found.filter(|_| !AV1_FAILED.load(Ordering::Relaxed))
}

/// `av1_encoder`, where it also made a few frames at `size` in a trial, as
/// `biggest` tries H.264 at the big options': the first trial is at 640×360,
/// and a card can refuse a share's size. Found once a run for each size, as
/// a share starts at it; where it fails, that share is H.264's alone.
pub fn av1_encoder_at(size: (u32, u32)) -> Option<&'static str> {
    static TRIED: Mutex<Option<std::collections::HashMap<(u32, u32), bool>>> = Mutex::new(None);
    // Too small for the card's encoders, a share has none (`pipeline_text`).
    if size.0 < SMALLEST_H264.0 || size.1 < SMALLEST_H264.1 {
        return None;
    }
    let encoder = av1_encoder()?;
    let mut tried = TRIED
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let makes_it = *tried
        .get_or_insert_with(Default::default)
        .entry(size)
        .or_insert_with(|| {
            let made = makes(
                &av1_branch(encoder, trial_speed(size)),
                "frames-av1",
                "av1parse",
                encoder,
                size,
            );
            if !made {
                eprintln!(
                    "linger: AV1 isn't made at {}x{}: shares that size go in H.264",
                    size.0, size.1
                );
            }
            made
        });
    makes_it.then_some(encoder)
}

/// Whether the element named `name` is one of a share's AV1 branch
/// (`av1_branch`): its error is AV1's, and takes only AV1 with it.
fn in_av1_branch(name: &str) -> bool {
    name.starts_with("av1") || name == "frames-av1"
}

/// What a share's error came from, where it names it.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Part {
    /// The card's AV1 encoder.
    Av1,
    /// The card's scaling (#1033).
    Scaling,
    /// Anything else, the card's H.264 encoder among them.
    Unknown,
}

/// What a share's error turns off for the rest of the run.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Failed {
    av1: bool,
    h264: bool,
    scaling: bool,
}

/// What a share's error turns off for the rest of the run, from what it
/// came from and what the share used: what it names alone. One that names
/// neither takes the card's scaling away first, where the share used it, so
/// the next share is today's pipeline, judged by today's rule: then the
/// encoders it used.
fn failed_parts(from: Part, made_av1: bool, made_h264: bool, on_card: bool) -> Failed {
    match from {
        Part::Av1 => Failed {
            av1: made_av1,
            h264: false,
            scaling: false,
        },
        Part::Scaling | Part::Unknown if on_card => Failed {
            av1: false,
            h264: false,
            scaling: true,
        },
        Part::Scaling => Failed {
            av1: false,
            h264: false,
            scaling: false,
        },
        Part::Unknown => Failed {
            av1: made_av1,
            h264: made_h264,
            scaling: false,
        },
    }
}

/// The settings a trial encodes at `size` with.
fn trial_speed(size: (u32, u32)) -> Speed {
    speed(ScreenQuality::Original, true).fitted(size.0, size.1)
}

/// The biggest of Share's options this computer's card makes (#1031): a
/// few frames encoded at 4K, then at 1440p, with the encoder a share would
/// use. High where it makes neither, or makes no H.264. Found once a run.
pub fn biggest() -> ScreenQuality {
    static FOUND: std::sync::OnceLock<ScreenQuality> = std::sync::OnceLock::new();
    let Some(encoder) = h264_encoder() else {
        return ScreenQuality::High;
    };
    *FOUND.get_or_init(|| {
        [ScreenQuality::Original, ScreenQuality::Best]
            .into_iter()
            .find(|quality| {
                let speed = speed(*quality, true);
                encodes_at(encoder, (speed.max_width, speed.max_height))
            })
            .unwrap_or(ScreenQuality::High)
    })
}

/// The pipeline a trial runs: a few plain pictures `size` big, at the rate
/// a share at Original sends that size with (60 frames a second), into
/// `branch`. It checks that the encoder takes that setup, not how fast it
/// keeps up: a card that takes it but encodes slower sends fewer frames a
/// second, and nothing fails.
fn trial_text(branch: &str, size: (u32, u32)) -> String {
    format!(
        "videotestsrc num-buffers=10 ! video/x-raw,format=I420,width={},height={},framerate={}/1 ! tee name=split{branch}",
        size.0,
        size.1,
        trial_speed(size).fps,
    )
}

/// Whether `encoder` makes H.264 frames from a share's branch, within a few
/// seconds.
fn encodes(encoder: &str) -> bool {
    encodes_at(encoder, (640, 360))
}

/// `encodes`, at `size`.
fn encodes_at(encoder: &str, size: (u32, u32)) -> bool {
    makes(
        &h264_branch(encoder, trial_speed(size)),
        "frames-avc1",
        "h264parse",
        encoder,
        size,
    )
}

/// Whether `branch`, with `encoder` and its `parser`, makes a frame at
/// `sink` from a few plain pictures `size` big, within a few seconds.
fn makes(branch: &str, sink: &str, parser: &str, encoder: &str, size: (u32, u32)) -> bool {
    made(&trial_text(branch, size), sink, parser, encoder)
}

/// Whether the trial pipeline `text` brings a frame of `encoder`'s to the
/// appsink `sink`, through `parser`, within a few seconds.
fn made(text: &str, sink: &str, parser: &str, encoder: &str) -> bool {
    if gst::init().is_err() || gst::ElementFactory::find(encoder).is_none() || !have(&[parser]) {
        return false;
    }
    let Ok(pipeline) = gst::parse_launch(text).map(|element| element.downcast::<gst::Pipeline>())
    else {
        return false;
    };
    let Ok(pipeline) = pipeline else {
        return false;
    };
    let made = pipeline
        .by_name(sink)
        .and_then(|element| element.downcast::<gst_app::AppSink>().ok())
        .is_some_and(|sink| {
            pipeline.set_state(gst::State::Playing).is_ok()
                && sink
                    .try_pull_sample(gst::ClockTime::from_seconds(5))
                    .is_some()
        });
    let _ = pipeline.set_state(gst::State::Null);
    made
}

/// How many buffers PipeWire is asked to pass pictures in. With its default
/// of two, a portal that fills one while this holds the other (the last
/// picture, kept to send again while the screen is still) had none free and
/// sent one picture in all (sway's portal, 2026-10-25). Two are ever held
/// here at once, the last picture and the one being shrunk.
const BUFFERS: u32 = 8;

/// The pipeline's own name for its PipeWire source.
const SCREEN: &str = "screen";

/// What has PipeWire's source hand each picture on as it comes. As it is by
/// itself, it works out how late the first picture was, which waits for the
/// whole pipeline to start, and holds every later one back as long. Those
/// wait in the portal's own buffers, a fifth of a second of them at a time,
/// so the portal kept running out and skipped pictures until some came back:
/// 36 to 50 a second arrived of 60, with gaps of 140 ms (#1056).
const AS_THEY_COME: &str = r#"stream-properties="props,stream.is-live=false""#;

/// The most a picture's own time is believed to be behind, in nanoseconds.
/// One further back than this has a stamp that means nothing (a portal that
/// never moves its on), and goes by when it came.
const FURTHEST_BEHIND: u64 = 1_000_000_000;

/// When each picture was taken, on the share's clock. The portal stamps each
/// by a clock of its own, so how far apart the two are is read off the
/// pictures: the least there has been, which is the picture that reached us
/// quickest. Going by when each came instead would put this computer's busy
/// moments into the times watchers play them at.
///
/// Both count on the computer's own steady clock, from different moments
/// (PipeWire's source gives the share no clock of its own, `AS_THEY_COME`),
/// so they stay as far apart as they start, however long the share.
#[derive(Default)]
struct Times {
    apart: Option<i128>,
    last: u64,
}

impl Times {
    /// The time, on the share's clock, of a picture stamped `taken` that came
    /// at `now`, both in nanoseconds: no later than `now`, but always later
    /// than the picture's before it, even so. The portal's own stamps don't
    /// promise that. A still screen's repeat goes by how late the picture it
    /// repeats was, so a change right after it can be stamped before it. By a
    /// microsecond at least, what a frame's stamp is sent in: somebody
    /// watching takes two with one stamp for the same picture, and shows the
    /// first.
    fn at(&mut self, taken: u64, now: u64) -> u64 {
        let apart = i128::from(now) - i128::from(taken);
        let least = self.apart.map_or(apart, |least| least.min(apart));
        self.apart = Some(least);
        let at = u64::try_from(i128::from(taken) + least).unwrap_or(now);
        let at = if now.saturating_sub(at) > FURTHEST_BEHIND {
            now
        } else {
            at
        };
        self.last = at.max(self.last + 1_000);
        self.last
    }
}

/// What the share's clock says at `screen`, its source: how long the share
/// has run, and nothing until it does. The first pictures can come before
/// that. GStreamer gives each element the clock a moment before it says when
/// the share began, and between the two it answers with the clock's own
/// reading, hours or days, which every later picture would then be put after.
fn share_clock(screen: &gst::Element) -> gst::ClockTime {
    screen
        .base_time()
        .filter(|began| !began.is_zero())
        .and_then(|_| screen.current_running_time())
        .unwrap_or_default()
}

/// How much of a still stretch a moving screen may make up for afterwards,
/// in nanoseconds (`Pace`).
const MADE_UP_FOR: u64 = 500_000_000;

/// When the next picture may go, so a share keeps to its speed after the
/// screen was still (#1056).
///
/// `videorate` counts a place for each picture from the share's start, and
/// lets every one through until the places are full. A still screen leaves
/// 58 of 60 empty each second, so a minute of one was followed by minutes of
/// all the pictures the portal had, 165 a second from some, with the sharer's
/// upload and processor paying for each. This forgets places older than
/// `MADE_UP_FOR`. It keeps those, since a short scroll or a word typed is
/// shown whole that way: the last picture before the screen is still again,
/// let go for coming too soon, would only show with its repeat half a second
/// later.
#[derive(Default)]
struct Pace {
    due: u64,
}

impl Pace {
    /// Whether the picture at `at` goes, where they go `step` apart, both in
    /// nanoseconds.
    fn goes(&mut self, at: u64, step: u64) -> bool {
        let due = self.due.max(at.saturating_sub(MADE_UP_FOR));
        if at < due {
            return false;
        }
        self.due = due + step;
        true
    }
}

/// Hold each `videorate` in `pipeline` to the rate it's set to, however long
/// the screen was still (`Pace`).
fn keep_to_speed(pipeline: &gst::Pipeline) {
    for rate in pipeline.iterate_recurse().into_iter().flatten() {
        if rate.factory().is_none_or(|kind| kind.name() != "videorate") {
            continue;
        }
        let (Some(sink), Some(src)) = (rate.static_pad("sink"), rate.static_pad("src")) else {
            continue;
        };
        let pace = Mutex::new(Pace::default());
        sink.add_probe(gst::PadProbeType::BUFFER, move |_, info| {
            let step = src
                .current_caps()
                .and_then(|caps| caps.structure(0)?.get::<gst::Fraction>("framerate").ok())
                .and_then(|fps| {
                    gst::ClockTime::SECOND.mul_div_floor(
                        u64::try_from(fps.denom()).ok()?,
                        u64::try_from(fps.numer()).ok()?,
                    )
                });
            let at = info.buffer().and_then(|picture| picture.pts());
            match (at, step) {
                (Some(at), Some(step)) if !lock(&pace).goes(at.nseconds(), step.nseconds()) => {
                    gst::PadProbeReturn::Drop
                }
                _ => gst::PadProbeReturn::Ok,
            }
        });
    }
}

/// The size a share is sent at, from how big the portal says the stream is
/// and the share's speed. A portal that doesn't say gets the speed's
/// largest, and the picture is fitted into it with borders.
pub fn sent_size(stream: Option<(u32, u32)>, speed: Speed) -> (u32, u32) {
    match stream {
        Some((width, height)) => fit(width, height, speed.max_width, speed.max_height),
        None => (speed.max_width, speed.max_height),
    }
}

/// A screen's pixels are square, and no portal says so. Left unsaid, the
/// shape came out as the thinnest there is (1 to 2147483647), from which
/// GStreamer can't work out the borders a picture of another shape needs: a
/// window made wider or narrower while it was shared was stretched for
/// everybody watching, not fitted (#1056).
const SQUARE: &str = "pixel-aspect-ratio=1/1";

/// What PipeWire is asked for: the size it's sent at, which a portal that
/// can scale (a whole monitor, on Hyprland's) makes itself, or else the
/// stream as it is. Asked for as a range, a portal that can scale gave the
/// smallest it could, two pixels by two (2026-10-25), so the size is named.
pub fn source_caps(size: (u32, u32)) -> String {
    let (width, height) = size;
    format!("video/x-raw,width={width},height={height},{SQUARE};video/x-raw,{SQUARE}")
}

/// What PipeWire is asked for when the card shrinks the picture (#1033):
/// pictures left on the graphics card, at the size it's sent at or as they
/// are, as `source_caps`, and no more of them a second than the share
/// sends, where the portal takes that (`max-framerate`, which Hyprland's
/// does), and as many as it sends where it doesn't.
pub fn card_source_caps(size: (u32, u32), fps: u32) -> String {
    let dmabuf = format!("video/x-raw(memory:DMABuf),format=DMA_DRM,{SQUARE}");
    let (width, height) = size;
    format!(
        "{dmabuf},width={width},height={height},max-framerate={fps}/1;\
         {dmabuf},max-framerate={fps}/1;\
         {dmabuf},width={width},height={height};\
         {dmabuf}"
    )
}

/// The formats a screen comes in, as DRM names them: eight bits a colour,
/// with or without see-through, in either order, and ten bits for a screen
/// set to more colours.
const SCREEN_FORMATS: [&str; 8] = [
    "XR24", "AR24", "XB24", "AB24", "XR30", "AR30", "XB30", "AB30",
];

/// The layouts of a screen's formats that the card's scaling takes from the
/// portal, as `drm-format` names them ("XR24:0x0300000000606014"): asked of
/// the pipeline's own first card element, which knows once it has the card
/// open.
fn card_layouts(pipeline: &gst::Pipeline, scaler: Scaler) -> Vec<String> {
    let name = match scaler {
        Scaler::Processor => return Vec::new(),
        Scaler::Cuda => "card-gl",
        Scaler::Va => "card-scale",
    };
    let Some(taker) = pipeline.by_name(name) else {
        return Vec::new();
    };
    if taker.set_state(gst::State::Paused).is_err() {
        return Vec::new();
    }
    let Some(pad) = taker.static_pad("sink") else {
        return Vec::new();
    };
    let mut layouts = Vec::new();
    for structure in pad.query_caps(None).iter() {
        let Ok(value) = structure.value("drm-format") else {
            continue;
        };
        let named: Vec<String> = match value.get::<gst::List>() {
            Ok(list) => list
                .iter()
                .filter_map(|one| one.get::<String>().ok())
                .collect(),
            Err(_) => value.get::<String>().into_iter().collect(),
        };
        for layout in named {
            let format = layout.split(':').next().unwrap_or_default();
            if SCREEN_FORMATS.contains(&format) && !layouts.contains(&layout) {
                layouts.push(layout);
            }
        }
    }
    layouts
}

/// `caps` with the pictures left on the card asked for only in `layouts`.
/// Left open, the request named every format and layout the card's driver
/// knows: NVIDIA's gave 43 to 56 formats in 12 layouts each, in 24 versions
/// of the request, and `PipeWire` turned the whole message down, so every
/// share there was shrunk on the processor (#1056).
fn with_screen_layouts(caps: &gst::Caps, layouts: &[String]) -> gst::Caps {
    let mut caps = caps.clone();
    if layouts.is_empty() {
        return caps;
    }
    for structure in caps.make_mut().iter_mut() {
        if structure.get::<&str>("format") == Ok("DMA_DRM") {
            structure.set("drm-format", gst::List::new(layouts));
        }
    }
    caps
}

/// The pipeline, as GStreamer's launch syntax: `remote` and `node` are the
/// portal's, `size` the size it's sent at, and the preview is there when
/// `preview`. The look for whether it's black is always there. Each picture
/// is read where the portal put it, not copied first: a copy of a 4K
/// picture took 15 ms, most of the 17 there are at 60 frames a second
/// (#1056). The preview is switched where its branch starts (`Capture`'s
/// `preview`), not with GStreamer's `valve`: closing a valve there stopped
/// the whole share, and opening it again gave one picture (2026-10-25). Its
/// sink doesn't hold the pipeline up for a first picture (`async=false`):
/// one that starts hidden never gets one, and the share never started. Frames past the share's speed are
/// dropped first, the speed named as a frame rate: PipeWire's stream says it
/// has none, and `videorate`'s `max-rate` lets every frame of a stream like
/// that through, and the picture is made its size before its colours are
/// converted, which is the cheaper order from a big screen: from 4K at 60
/// frames a second this takes about one and a half cores of a desktop CPU,
/// with room for more than twice the frames (measured 2026-10-25). The
/// scaling and converting are spread over up to four threads; on one, they
/// alone held a 1440p screen to about 70 frames a second.
///
/// Shrunk on the card (#1033), the portal's pictures stay there: PipeWire
/// hands them over as they are, rather than copied into ordinary memory, the
/// card shrinks each and turns it into NV12, and its encoders take that as
/// it is. Only VP8, the preview and the look come off the card, each after
/// its own branch has taken the picture, and the preview and the look once
/// the card has made them small.
#[allow(clippy::too_many_arguments)] // The portal's stream, and the share's settings.
pub fn pipeline_text<'a>(
    remote: i32,
    node: u32,
    speed: Speed,
    threads: usize,
    size: (u32, u32),
    preview: bool,
    card: impl Into<Card<'a>>,
    scaler: Scaler,
) -> String {
    let source = format!(
        "pipewiresrc fd={remote} path={node} name={SCREEN} {AS_THEY_COME} do-timestamp=true keepalive-time={STILL_EVERY_MS} min-buffers={BUFFERS}"
    );
    pipeline_on(&source, speed, threads, size, preview, card, scaler)
}

/// The graphics card's encoders a share uses, where it has them: H.264's
/// alone, as the H.264 a test names, or with AV1's (#1032).
#[derive(Clone, Copy, Default)]
pub struct Card<'a> {
    pub h264: Option<&'a str>,
    pub av1: Option<&'a str>,
}

impl<'a> From<Option<&'a str>> for Card<'a> {
    fn from(h264: Option<&'a str>) -> Self {
        Self { h264, av1: None }
    }
}

/// The pipeline after its source, shrunk on the processor: a test's.
#[cfg_attr(not(test), allow(dead_code))]
fn pipeline_from<'a>(
    source: &str,
    speed: Speed,
    threads: usize,
    size: (u32, u32),
    preview: bool,
    card: impl Into<Card<'a>>,
) -> String {
    pipeline_on(
        source,
        speed,
        threads,
        size,
        preview,
        card,
        Scaler::Processor,
    )
}

/// The pipeline after its source, shrunk where `scaler` says.
fn pipeline_on<'a>(
    source: &str,
    speed: Speed,
    threads: usize,
    size: (u32, u32),
    preview: bool,
    card: impl Into<Card<'a>>,
    scaler: Scaler,
) -> String {
    if scaler != Scaler::Processor {
        return on_card(
            source,
            speed,
            size,
            preview,
            fed_by(card.into(), scaler),
            scaler,
        );
    }
    let Card { h264, av1 } = card.into();
    let (width, height) = size;
    let helpers = threads.min(4);
    let mut text = format!(
        "{source} \
         ! capsfilter name=source \
         ! videorate drop-only=true ! video/x-raw,framerate={fps}/1 \
         ! videoscale n-threads={helpers} add-borders=true ! video/x-raw,width={width},height={height},pixel-aspect-ratio=1/1 \
         ! videoconvert n-threads={helpers} ! video/x-raw,format=I420 \
         ! tee name=split \
         split. ! queue name=vp8 max-size-buffers=2 max-size-bytes=0 max-size-time=0 leaky=downstream \
         ! vp8enc name=encoder deadline=1 cpu-used={effort} end-usage=cbr target-bitrate={bits} \
           keyframe-max-dist={keys} lag-in-frames=0 static-threshold=100 threads={threads} \
         ! appsink name=frames sync=false async=false max-buffers=8 emit-signals=false",
        fps = speed.fps,
        effort = speed.effort,
        bits = speed.bits_per_second,
        keys = speed.fps * KEYFRAME_EVERY_S,
    );
    // Made on the card where it can be (#733, #1032), and only for a picture
    // big enough for its encoders.
    let big_enough = width >= SMALLEST_H264.0 && height >= SMALLEST_H264.1;
    if let Some(encoder) = h264.filter(|_| big_enough) {
        text.push_str(&h264_branch(encoder, speed));
    }
    if let Some(encoder) = av1.filter(|_| big_enough) {
        text.push_str(&av1_branch(encoder, speed));
    }
    if preview {
        let (small_width, small_height) = fit(width, height, PREVIEW_WIDTH, PREVIEW_HEIGHT);
        text.push_str(&format!(
            " split. ! queue name=preview max-size-buffers=1 max-size-bytes=0 max-size-time=0 leaky=downstream \
             ! videorate drop-only=true ! video/x-raw,framerate={PREVIEW_FPS}/1 \
             ! videoscale ! video/x-raw,width={small_width},height={small_height} \
             ! jpegenc quality=70 \
             ! appsink name=pictures sync=false async=false max-buffers=1 drop=true emit-signals=false"
        ));
    }
    // Plain RGB, three bytes a pixel, from the elements the share already
    // has; like the preview's, its sink holds nothing up.
    text.push_str(&format!(
            " split. ! queue name=look max-size-buffers=1 max-size-bytes=0 max-size-time=0 leaky=downstream \
             ! videorate drop-only=true ! video/x-raw,framerate={LOOK_FPS}/1 \
             ! videoscale ! video/x-raw,width={LOOK_WIDTH},height={LOOK_HEIGHT} \
             ! videoconvert ! video/x-raw,format=RGB \
             ! appsink name=looks sync=false async=false max-buffers=1 drop=true emit-signals=false"
        ));
    text
}

/// The pipeline after its source with the card shrinking the picture
/// (#1033): the same branches, by the same names, as `pipeline_from`'s.
fn on_card(
    source: &str,
    speed: Speed,
    size: (u32, u32),
    preview: bool,
    card: Card<'_>,
    scaler: Scaler,
) -> String {
    let (width, height) = size;
    let (memory, shrink) = card_shrink(scaler, size);
    let mut text = format!(
        "{source} \
         ! capsfilter name=source \
         ! videorate drop-only=true ! video/x-raw(ANY),framerate={fps}/1 \
         ! {shrink} ! video/x-raw({memory}),format=NV12,width={width},height={height},pixel-aspect-ratio=1/1 \
         ! tee name=split \
         split. ! queue name=vp8 max-size-buffers=2 max-size-bytes=0 max-size-time=0 leaky=downstream \
         {i420} ! vp8enc name=encoder deadline=1 cpu-used={effort} end-usage=cbr target-bitrate={bits} \
           keyframe-max-dist={keys} lag-in-frames=0 static-threshold=100 threads={threads} \
         ! appsink name=frames sync=false async=false max-buffers=8 emit-signals=false",
        fps = speed.fps,
        i420 = off_card(scaler, None, "I420"),
        effort = speed.effort,
        bits = speed.bits_per_second,
        keys = speed.fps * KEYFRAME_EVERY_S,
        threads = std::thread::available_parallelism().map_or(2, |count| count.get().min(8)),
    );
    let big_enough = width >= SMALLEST_H264.0 && height >= SMALLEST_H264.1;
    if let Some(encoder) = card.h264.filter(|_| big_enough) {
        text.push_str(&h264_branch_on(encoder, speed, scaler));
    }
    if let Some(encoder) = card.av1.filter(|_| big_enough) {
        text.push_str(&av1_branch_on(encoder, speed, scaler));
    }
    if preview {
        let small = fit(width, height, PREVIEW_WIDTH, PREVIEW_HEIGHT);
        text.push_str(&format!(
            " split. ! queue name=preview max-size-buffers=1 max-size-bytes=0 max-size-time=0 leaky=downstream \
             ! videorate drop-only=true ! video/x-raw({memory}),framerate={PREVIEW_FPS}/1 \
             {small} ! jpegenc quality=70 \
             ! appsink name=pictures sync=false async=false max-buffers=1 drop=true emit-signals=false",
            small = off_card(scaler, Some(small), "I420"),
        ));
    }
    text.push_str(&format!(
        " split. ! queue name=look max-size-buffers=1 max-size-bytes=0 max-size-time=0 leaky=downstream \
         ! videorate drop-only=true ! video/x-raw({memory}),framerate={LOOK_FPS}/1 \
         {small} ! appsink name=looks sync=false async=false max-buffers=1 drop=true emit-signals=false",
        small = off_card(scaler, Some((LOOK_WIDTH, LOOK_HEIGHT)), "RGB"),
    ));
    text
}

/// Off the card, as `format` in ordinary memory, made `size` big on the
/// card first where it's given.
fn off_card(scaler: Scaler, size: Option<(u32, u32)>, format: &str) -> String {
    let sized = size.map_or(String::new(), |(width, height)| {
        format!(",width={width},height={height}")
    });
    match scaler {
        Scaler::Va => format!(
            "! vapostproc ! video/x-raw{sized} ! videoconvert ! video/x-raw,format={format}"
        ),
        Scaler::Cuda | Scaler::Processor => {
            let convert = if size.is_some() {
                "cudaconvertscale"
            } else {
                "cudaconvert"
            };
            format!(
                "! {convert} ! video/x-raw(memory:CUDAMemory),format={format}{sized} \
                 ! cudadownload ! video/x-raw,format={format}"
            )
        }
    }
}

/// A share that couldn't start: why, and the portal's session, to close.
pub struct StartFailed {
    pub why: String,
    pub picked: Picked,
}

/// One format a share sends: where its frames come out, and whether
/// anybody watching wants it. Its branch drops every frame before the
/// encoder while nobody does, so an unwatched format costs nothing (#733).
struct Format {
    codec: ScreenCodec,
    frames: gst_app::AppSink,
    wanted: Arc<AtomicBool>,
}

/// A pipeline `Capture::run` started: its formats, the preview's switch,
/// and the thread watching its bus for an ending.
struct Ran {
    pipeline: gst::Pipeline,
    formats: Vec<Format>,
    switch: Option<Arc<AtomicBool>>,
    watching: std::thread::JoinHandle<()>,
}

/// Asks a running share for formats and key frames: the page's way
/// (`Capture`) and the way of the socket the shell sends it on, which holds
/// this (`sender.rs`). One kept past the share asks nobody.
#[derive(Clone)]
pub struct Asker(Arc<[Format]>);

impl Asker {
    /// Encode the formats somebody watching wants, and no others. One
    /// started again begins with a key frame.
    pub fn want(&self, codecs: &[ScreenCodec]) {
        for format in &*self.0 {
            let wanted = codecs.contains(&format.codec);
            if wanted && !format.wanted.swap(true, Ordering::Relaxed) {
                Self::ask_key(&format.frames);
            } else if !wanted {
                format.wanted.store(false, Ordering::Relaxed);
            }
        }
    }

    /// Make the next frame of `codec` a key frame, or of every format when
    /// it's None: somebody new is watching, or a watcher fell behind.
    pub fn keyframe(&self, codec: Option<ScreenCodec>) {
        for format in &*self.0 {
            if codec.is_none_or(|codec| codec == format.codec) {
                Self::ask_key(&format.frames);
            }
        }
    }

    /// GStreamer's own "force key unit" event, as gst-video builds it, sent
    /// up from the end of a format's branch to its encoder. From the sink's
    /// pad, never through the sink itself: that waits for the sink's state
    /// lock, which Stop holds while it waits for the frame being handed over,
    /// and handing a frame over is where a line that's behind asks from.
    fn ask_key(frames: &gst_app::AppSink) {
        let ask = gst::Structure::builder("GstForceKeyUnit")
            .field("running-time", u64::MAX)
            .field("all-headers", true)
            .field("count", 0u32)
            .build();
        if let Some(pad) = frames.static_pad("sink") {
            pad.push_event(gst::event::CustomUpstream::new(ask));
        }
    }
}

/// A share running: the picked screen through GStreamer.
pub struct Capture {
    pipeline: gst::Pipeline,
    asker: Asker,
    /// Whether the preview is shown, where there is one: its branch takes
    /// no frames while it isn't.
    preview: Option<Arc<AtomicBool>>,
    picked: Option<Picked>,
    /// The portal's second connection, which this share reads where the
    /// card shrinks its picture (#1033), kept open while it does.
    #[allow(dead_code)] // Held for the pipeline, never read.
    on_card: Option<OwnedFd>,
}

/// How a share shrinking on the card is getting on (#1033). Until its first
/// picture, seen back from the card and not black (`opened`), its ending is
/// the card's start failing, which starts the share again on the processor
/// and tells nobody; after, it's the share's.
enum Gate {
    Starting(std::sync::mpsc::Sender<Result<(), String>>),
    Running,
    Abandoned,
}

/// A share's outlets, kept so that a start on the card that fails can hand
/// them on to the start on the processor.
struct Kept<F, P, L, E> {
    frame: Arc<F>,
    picture: Arc<P>,
    looked: Arc<L>,
    ended: Arc<E>,
}

impl<F, P, L, E> Kept<F, P, L, E>
where
    F: Fn(Vec<u8>) + Send + Sync + 'static,
    P: Fn(Vec<u8>) + Send + Sync + 'static,
    L: Fn(bool) + Send + Sync + 'static,
    E: Fn(Ended) + Send + Sync + 'static,
{
    fn new(outlets: Outlets<F, P, L, E>) -> Self {
        Self {
            frame: Arc::new(outlets.frame),
            picture: Arc::new(outlets.picture),
            looked: Arc::new(outlets.looked),
            ended: Arc::new(outlets.ended),
        }
    }

    /// Outlets for one start, its ending told through `gate` where it has
    /// one: to the start while it waits for a first picture, to nobody once
    /// it's given up, and to the share's own once it runs.
    #[allow(clippy::type_complexity)] // `Outlets`, of the four it holds.
    fn outlets(
        &self,
        gate: Option<Arc<Mutex<Gate>>>,
    ) -> Outlets<
        impl Fn(Vec<u8>) + Send + Sync + 'static,
        impl Fn(Vec<u8>) + Send + Sync + 'static,
        impl Fn(bool) + Send + Sync + 'static,
        impl Fn(Ended) + Send + Sync + 'static,
    > {
        let (frame, picture, looked, ended) = (
            self.frame.clone(),
            self.picture.clone(),
            self.looked.clone(),
            self.ended.clone(),
        );
        Outlets {
            frame: move |bytes| frame(bytes),
            picture: move |bytes| picture(bytes),
            looked: move |black| looked(black),
            ended: move |why: Ended| {
                if let Some(gate) = &gate {
                    let mut state = lock(gate);
                    match std::mem::replace(&mut *state, Gate::Abandoned) {
                        Gate::Starting(told) => {
                            let _ = told.send(Err(match why {
                                Ended::Gone => "the stream ended".to_string(),
                                Ended::Failed(why) => why,
                            }));
                            return;
                        }
                        Gate::Abandoned => return,
                        Gate::Running => *state = Gate::Running,
                    }
                }
                ended(why);
            },
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Told a look at the share, through the card's scaling and back, the
/// start waiting on `gate` knows it runs, once one isn't black. A black one
/// is waited past: a picture the card couldn't read can come out black
/// without an error (#1033), but so does a game's loading screen, and only
/// none but black ones within `FIRST_PICTURE_WITHIN` starts it again on
/// the processor. Whether the share's own outlets hear of it.
fn opened(gate: &Mutex<Gate>, black: bool) -> bool {
    let mut state = lock(gate);
    match &*state {
        Gate::Starting(_) if black => false,
        Gate::Starting(told) => {
            let _ = told.send(Ok(()));
            *state = Gate::Running;
            true
        }
        Gate::Running => true,
        Gate::Abandoned => false,
    }
}

/// Take `pipeline` down, the thread watching its bus told first.
fn take_down(pipeline: &gst::Pipeline) {
    // Told to stop watching the bus first: stopped, the pipeline empties
    // its bus and takes no more messages, and the thread waited for one
    // for as long as the app ran, one more each share.
    if let Some(bus) = pipeline.bus() {
        let _ = bus.post(gst::message::Application::new(gst::Structure::new_empty(
            "linger-stop",
        )));
    }
    let _ = pipeline.set_state(gst::State::Null);
}

impl Capture {
    /// Start reading `picked` at `speed`, the preview shown or not: on the
    /// card where it can shrink the picture (#1033), else, or where that
    /// doesn't bring a first picture, on the processor, as before.
    pub fn start<F, P, L, E>(
        mut picked: Picked,
        speed: Speed,
        shown: bool,
        outlets: Outlets<F, P, L, E>,
    ) -> Result<Self, StartFailed>
    where
        F: Fn(Vec<u8>) + Send + Sync + 'static,
        P: Fn(Vec<u8>) + Send + Sync + 'static,
        L: Fn(bool) + Send + Sync + 'static,
        E: Fn(Ended) + Send + Sync + 'static,
    {
        let threads = std::thread::available_parallelism().map_or(2, |count| count.get().min(8));
        let size = sent_size(picked.size, speed);
        // Its rate for the size it's sent at, not the option's (#1031).
        let speed = speed.fitted(size.0, size.1);
        let preview = gst::init().is_ok() && have(&PREVIEW_ELEMENTS);
        let card = Card {
            h264: h264_encoder(),
            av1: av1_encoder_at(size),
        };
        let scaler = scaler(card);
        // On the card, the portal's second connection, so that the start on
        // the processor has the first as it was, whatever this one's does.
        let spare = picked.spare.take();
        let on_card = (scaler != Scaler::Processor)
            .then_some(spare)
            .flatten()
            .map(|remote| {
                let text = pipeline_text(
                    remote.as_raw_fd(),
                    picked.node,
                    speed,
                    threads,
                    size,
                    preview,
                    card_fed(card, scaler, card_takes),
                    scaler,
                );
                (remote, text)
            });
        let processor = pipeline_text(
            picked.remote.as_raw_fd(),
            picked.node,
            speed,
            threads,
            size,
            preview,
            card,
            Scaler::Processor,
        );
        let caps = card_source_caps(size, speed.fps);
        match Self::start_either(
            on_card
                .as_ref()
                .map(|(_, text)| (text.as_str(), caps.as_str())),
            (&processor, &source_caps(size)),
            scaler,
            &Kept::new(outlets),
        ) {
            Ok((ran, true)) => Ok(Self::running(
                ran,
                picked,
                on_card.map(|(remote, _)| remote),
                shown,
            )),
            Ok((ran, false)) => Ok(Self::running(ran, picked, None, shown)),
            Err(why) => Err(StartFailed { why, picked }),
        }
    }

    /// Start on the card, where `card` gives its pipeline and caps, and on
    /// the processor if that's not given or brings no first picture: the
    /// pipeline that runs, and whether it's the card's. A start on the card
    /// that fails turns the card's scaling off for the rest of the run.
    fn start_either<F, P, L, E>(
        card: Option<(&str, &str)>,
        processor: (&str, &str),
        scaler: Scaler,
        kept: &Kept<F, P, L, E>,
    ) -> Result<(Ran, bool), String>
    where
        F: Fn(Vec<u8>) + Send + Sync + 'static,
        P: Fn(Vec<u8>) + Send + Sync + 'static,
        L: Fn(bool) + Send + Sync + 'static,
        E: Fn(Ended) + Send + Sync + 'static,
    {
        if let Some((text, caps)) = card {
            match Self::start_gated(text, caps, scaler, kept) {
                Ok(ran) => return Ok((ran, true)),
                Err(why) => {
                    CARD_SCALING_FAILED.store(true, Ordering::Relaxed);
                    eprintln!("linger: shares shrink on the processor from now: {why}");
                }
            }
        }
        let (text, caps) = processor;
        Self::run_with(text, caps, Scaler::Processor, None, kept.outlets(None))
            .map(|ran| (ran, false))
    }

    fn running(ran: Ran, picked: Picked, on_card: Option<OwnedFd>, shown: bool) -> Self {
        let Ran {
            pipeline,
            formats,
            switch,
            watching,
        } = ran;
        // It runs on its own, and ends when the share does (`stop`).
        drop(watching);
        let capture = Self {
            pipeline,
            asker: Asker(formats.into()),
            preview: switch,
            picked: Some(picked),
            on_card,
        };
        capture.show_preview(shown);
        capture
    }

    /// Run `text`, shrinking on the card, and wait for its first picture:
    /// what failed, if it fails or none comes within
    /// `FIRST_PICTURE_WITHIN`, with the pipeline taken down and nothing
    /// said to anybody.
    fn start_gated<F, P, L, E>(
        text: &str,
        caps: &str,
        scaler: Scaler,
        kept: &Kept<F, P, L, E>,
    ) -> Result<Ran, String>
    where
        F: Fn(Vec<u8>) + Send + Sync + 'static,
        P: Fn(Vec<u8>) + Send + Sync + 'static,
        L: Fn(bool) + Send + Sync + 'static,
        E: Fn(Ended) + Send + Sync + 'static,
    {
        let (told, answer) = std::sync::mpsc::channel();
        let gate = Arc::new(Mutex::new(Gate::Starting(told)));
        let ran = Self::run_with(
            text,
            caps,
            scaler,
            Some(gate.clone()),
            kept.outlets(Some(gate.clone())),
        )?;
        let said = answer.recv_timeout(FIRST_PICTURE_WITHIN);
        let mut state = lock(&gate);
        if matches!(*state, Gate::Running) {
            return Ok(ran);
        }
        *state = Gate::Abandoned;
        drop(state);
        take_down(&ran.pipeline);
        Err(match said {
            Ok(Err(why)) => why,
            _ => format!(
                "no picture but black ones within {} s",
                FIRST_PICTURE_WITHIN.as_secs()
            ),
        })
    }

    /// Run `text`, shrunk on the processor, PipeWire asked for
    /// `source_caps`: the tests' way in.
    #[cfg_attr(not(test), allow(dead_code))]
    fn run<F, P, L, E>(
        text: &str,
        size: (u32, u32),
        outlets: Outlets<F, P, L, E>,
    ) -> Result<Ran, String>
    where
        F: Fn(Vec<u8>) + Send + Sync + 'static,
        P: Fn(Vec<u8>) + Send + Sync + 'static,
        L: Fn(bool) + Send + Sync + 'static,
        E: Fn(Ended) + Send + Sync + 'static,
    {
        Self::run_with(text, &source_caps(size), Scaler::Processor, None, outlets)
    }

    /// Run `text`, its source asked for `caps`, its picture shrunk where
    /// `scaler` says. With a `gate`, its first look is told to it
    /// (`opened`), and an error before then marks nothing failed: the start
    /// on the card is what failed.
    #[allow(clippy::too_many_lines)] // One pipeline's outlets, in order.
    fn run_with<F, P, L, E>(
        text: &str,
        caps: &str,
        scaler: Scaler,
        gate: Option<Arc<Mutex<Gate>>>,
        outlets: Outlets<F, P, L, E>,
    ) -> Result<Ran, String>
    where
        F: Fn(Vec<u8>) + Send + Sync + 'static,
        P: Fn(Vec<u8>) + Send + Sync + 'static,
        L: Fn(bool) + Send + Sync + 'static,
        E: Fn(Ended) + Send + Sync + 'static,
    {
        gst::init().map_err(|error| error.to_string())?;
        let pipeline = gst::parse_launch(text)
            .map_err(|error| error.to_string())?
            .downcast::<gst::Pipeline>()
            .map_err(|_| "not a pipeline".to_string())?;
        let mut caps = caps
            .parse::<gst::Caps>()
            .map_err(|error| error.to_string())?;
        if scaler != Scaler::Processor {
            caps = with_screen_layouts(&caps, &card_layouts(&pipeline, scaler));
        }
        pipeline
            .by_name("source")
            .ok_or("no source element")?
            .set_property("caps", &caps);
        let sink = |name: &str| {
            pipeline
                .by_name(name)
                .and_then(|element| element.downcast::<gst_app::AppSink>().ok())
        };
        let Outlets {
            frame,
            picture,
            looked,
            ended,
        } = outlets;
        let frame = Arc::new(frame);
        // The card's AV1, then its H.264, where it makes them: the order the
        // hello says them in, and the server sends the first every watcher
        // plays.
        let mut formats = Vec::new();
        for (codec, sink_name, branch) in [
            (ScreenCodec::Av1, "frames-av1", "av1"),
            (ScreenCodec::Avc1, "frames-avc1", "avc1"),
            (ScreenCodec::Vp8, "frames", "vp8"),
        ] {
            let Some(frames) = sink(sink_name) else {
                continue;
            };
            let frame = frame.clone();
            // AV1's sequence header, put back on a key frame without it.
            let headers = Mutex::new(Av1Headers::default());
            frames.set_callbacks(
                gst_app::AppSinkCallbacks::builder()
                    .new_sample(move |sink| {
                        let sample = sink.pull_sample().map_err(|_| gst::FlowError::Eos)?;
                        let Some(buffer) = sample.buffer() else {
                            return Ok(gst::FlowSuccess::Ok);
                        };
                        let key = !buffer.flags().contains(gst::BufferFlags::DELTA_UNIT);
                        let micros = buffer.pts().map_or(0, gst::ClockTime::useconds);
                        let Ok(map) = buffer.map_readable() else {
                            return Ok(gst::FlowSuccess::Ok);
                        };
                        if codec == ScreenCodec::Av1 {
                            let unit = headers
                                .lock()
                                .unwrap_or_else(std::sync::PoisonError::into_inner)
                                .with_header(map.as_slice(), key);
                            frame(packed(codec, key, micros, &unit));
                        } else {
                            frame(packed(codec, key, micros, map.as_slice()));
                        }
                        Ok(gst::FlowSuccess::Ok)
                    })
                    .build(),
            );
            // Nobody wants it until the page says so (`want`).
            let wanted = Arc::new(AtomicBool::new(false));
            if let Some(pad) = pipeline
                .by_name(branch)
                .and_then(|queue| queue.static_pad("sink"))
            {
                let asked = wanted.clone();
                pad.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
                    if asked.load(Ordering::Relaxed) {
                        gst::PadProbeReturn::Ok
                    } else {
                        gst::PadProbeReturn::Drop
                    }
                });
            }
            formats.push(Format {
                codec,
                frames,
                wanted,
            });
        }
        if !formats
            .iter()
            .any(|format| format.codec == ScreenCodec::Vp8)
        {
            return Err("no frames element".into());
        }
        let made_h264 = formats
            .iter()
            .any(|format| format.codec == ScreenCodec::Avc1);
        let made_av1 = formats
            .iter()
            .any(|format| format.codec == ScreenCodec::Av1);
        if let Some(pictures) = sink("pictures") {
            pictures.set_callbacks(
                gst_app::AppSinkCallbacks::builder()
                    .new_sample(move |sink| {
                        let sample = sink.pull_sample().map_err(|_| gst::FlowError::Eos)?;
                        if let Some(map) = sample
                            .buffer()
                            .and_then(|buffer| buffer.map_readable().ok())
                        {
                            picture(map.as_slice().to_vec());
                        }
                        Ok(gst::FlowSuccess::Ok)
                    })
                    .build(),
            );
        }
        if let Some(looks) = sink("looks") {
            let gate = gate.clone();
            looks.set_callbacks(
                gst_app::AppSinkCallbacks::builder()
                    .new_sample(move |sink| {
                        let sample = sink.pull_sample().map_err(|_| gst::FlowError::Eos)?;
                        if let Some(map) = sample
                            .buffer()
                            .and_then(|buffer| buffer.map_readable().ok())
                        {
                            let black = looks_black(map.as_slice());
                            if gate.as_ref().is_some_and(|gate| !opened(gate, black)) {
                                return Ok(gst::FlowSuccess::Ok);
                            }
                            looked(black);
                        }
                        Ok(gst::FlowSuccess::Ok)
                    })
                    .build(),
            );
        }
        // Hidden, the preview's branch drops each frame as it comes in, so it
        // holds none and does nothing; everything else carries on as it was.
        let switch = pipeline
            .by_name("preview")
            .and_then(|queue| queue.static_pad("sink"))
            .map(|pad| {
                let shown = Arc::new(AtomicBool::new(false));
                let asked = shown.clone();
                pad.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
                    if asked.load(Ordering::Relaxed) {
                        gst::PadProbeReturn::Ok
                    } else {
                        gst::PadProbeReturn::Drop
                    }
                });
                shown
            });
        if let Some(pad) = pipeline
            .by_name(SCREEN)
            .and_then(|screen| screen.static_pad("src"))
        {
            let times = Mutex::new(Times::default());
            pad.add_probe(gst::PadProbeType::BUFFER, move |pad, info| {
                let now = pad
                    .parent_element()
                    .map(|screen| share_clock(&screen))
                    .unwrap_or_default();
                if let Some(buffer) = info.buffer_mut() {
                    let taken = buffer.pts().unwrap_or(now);
                    let at = lock(&times).at(taken.nseconds(), now.nseconds());
                    let at = gst::ClockTime::from_nseconds(at);
                    let buffer = buffer.make_mut();
                    buffer.set_pts(at);
                    buffer.set_dts(at);
                }
                gst::PadProbeReturn::Ok
            });
        }
        keep_to_speed(&pipeline);
        let bus = pipeline.bus().ok_or("no bus")?;
        if let Err(error) = pipeline.set_state(gst::State::Playing) {
            let _ = pipeline.set_state(gst::State::Null);
            return Err(error.to_string());
        }
        // Watched from here on: the bus keeps what came before for it.
        let ended = Arc::new(ended);
        let watched = std::thread::Builder::new()
            .name("screen-share-bus".into())
            .spawn(move || {
                for message in bus.iter_timed(gst::ClockTime::NONE) {
                    match message.view() {
                        gst::MessageView::Eos(_) => {
                            ended(Ended::Gone);
                            break;
                        }
                        gst::MessageView::Error(error) => {
                            // The card's encoder may be what failed: the
                            // rest of this run shares without it (#733).
                            // AV1's branch's takes only AV1 with it (#1032),
                            // and the card's scaling, named, only itself
                            // (#1033). A start on the card that fails is
                            // the scaling's alone (`start_gated`).
                            let named = |prefix: &str| {
                                error
                                    .src()
                                    .is_some_and(|source| source.name().starts_with(prefix))
                            };
                            let starting = gate
                                .as_ref()
                                .is_some_and(|gate| !matches!(*lock(gate), Gate::Running));
                            if !starting {
                                let failed = failed_parts(
                                    if error
                                        .src()
                                        .is_some_and(|source| in_av1_branch(&source.name()))
                                    {
                                        Part::Av1
                                    } else if named("card-") {
                                        Part::Scaling
                                    } else {
                                        Part::Unknown
                                    },
                                    made_av1,
                                    made_h264,
                                    scaler != Scaler::Processor,
                                );
                                if failed.av1 {
                                    AV1_FAILED.store(true, Ordering::Relaxed);
                                }
                                if failed.h264 {
                                    H264_FAILED.store(true, Ordering::Relaxed);
                                }
                                if failed.scaling {
                                    CARD_SCALING_FAILED.store(true, Ordering::Relaxed);
                                }
                            }
                            ended(Ended::Failed(error.error().to_string()));
                            break;
                        }
                        // Posted by `stop`: nobody needs telling.
                        gst::MessageView::Application(_) => break,
                        _ => {}
                    }
                }
            });
        let watching = match watched {
            Ok(watching) => watching,
            Err(error) => {
                let _ = pipeline.set_state(gst::State::Null);
                return Err(error.to_string());
            }
        };
        Ok(Ran {
            pipeline,
            formats,
            switch,
            watching,
        })
    }

    /// The formats this share makes, best first, as its hello says them.
    pub fn formats(&self) -> Vec<ScreenCodec> {
        self.asker.0.iter().map(|format| format.codec).collect()
    }

    /// `Asker::want`, from the page.
    pub fn want(&self, codecs: &[ScreenCodec]) {
        self.asker.want(codecs);
    }

    /// What the socket the shell sends this share on asks of it.
    pub fn asker(&self) -> Asker {
        self.asker.clone()
    }

    /// Show the preview or hide it. Hidden, its pictures are dropped before
    /// they're made smaller or turned into JPEG, so it costs nothing.
    pub fn show_preview(&self, shown: bool) {
        if let Some(switch) = &self.preview {
            switch.store(shown, Ordering::Relaxed);
        }
    }

    /// `Asker::keyframe`, from the page.
    pub fn keyframe(&self, codec: Option<ScreenCodec>) {
        self.asker.keyframe(codec);
    }

    /// Stop reading and let the portal's session go. Returns the session to
    /// close, which is a call to the desktop.
    pub fn stop(mut self) -> Option<Picked> {
        take_down(&self.pipeline);
        self.picked.take()
    }

    /// Where this share shrinks its picture.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn scaler(&self) -> Scaler {
        if self.pipeline.by_name("card-gl").is_some() {
            Scaler::Cuda
        } else if self.pipeline.by_name("card-scale").is_some() {
            Scaler::Va
        } else {
            Scaler::Processor
        }
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        let _ = self.pipeline.set_state(gst::State::Null);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use linger_core::screen::ScreenFrameHead;

    /// What the page asks of a share once somebody watching plays VP8.
    fn want_vp8(formats: &[Format]) {
        for format in formats {
            format
                .wanted
                .store(format.codec == ScreenCodec::Vp8, Ordering::Relaxed);
        }
    }

    #[test]
    fn an_error_anywhere_in_the_av1_branch_is_av1s() {
        let branch = av1_branch("nvav1enc", trial_speed((640, 360)));
        for name in ["av1", "av1-convert", "av1enc", "av1-parse", "frames-av1"] {
            assert!(branch.contains(&format!("name={name} ")), "{name}");
            assert!(in_av1_branch(name), "{name}");
        }
        for name in ["pipewiresrc0", "h264enc", "frames-avc1", "split", "convert"] {
            assert!(!in_av1_branch(name), "{name}");
        }
    }

    #[test]
    fn av1_is_offered_only_at_a_size_the_card_made_in_a_trial() {
        let _ = gst::init();
        if av1_encoder().is_none() {
            eprintln!("skipped: no AV1 encoder on this card");
            return;
        }
        assert!(av1_encoder_at((1280, 720)).is_some());
        // Past what any card's AV1 encoder takes (NVIDIA's and VA-API's
        // stop at 8192 wide): that share goes in H.264.
        assert!(av1_encoder_at((8448, 4752)).is_none());
        assert!(
            av1_encoder().is_some(),
            "a size refused takes AV1 from no other size"
        );
        // Smaller than the card's encoders take: no trial, and no AV1.
        assert!(av1_encoder_at((300, 150)).is_none());
    }

    #[test]
    fn the_cards_trial_is_at_the_rate_a_big_share_is_sent_at() {
        let text = trial_text(
            &h264_branch("nvh264enc", trial_speed((3840, 2160))),
            (3840, 2160),
        );
        assert!(
            text.contains("width=3840,height=2160,framerate=60/1 "),
            "{text}"
        );
        assert_eq!(speed(ScreenQuality::Original, true).fps, 60);
        assert_eq!(speed(ScreenQuality::Best, true).fps, 60);
    }

    #[test]
    fn h264_is_made_on_the_card_as_every_watcher_plays_it_and_only_for_a_big_enough_picture() {
        let high = speed(ScreenQuality::High, false);
        let text = pipeline_text(
            1,
            2,
            high,
            4,
            (1920, 1080),
            false,
            Some("nvh264enc"),
            Scaler::Processor,
        );
        // NVIDIA's encoder at High's 6 Mbit/s, a key frame every ten seconds,
        // Constrained Baseline in Annex B with its parameter sets each key frame.
        for part in [
            "split. ! queue name=avc1 ",
            "! videoconvert ! video/x-raw,format=NV12 ",
            "! nvh264enc name=avc1enc preset=low-latency-hq rc-mode=cbr bitrate=6000 gop-size=600 bframes=0 zerolatency=true ",
            "! video/x-h264,profile=constrained-baseline ",
            "! h264parse config-interval=-1 ! video/x-h264,stream-format=byte-stream,alignment=au ",
            "! appsink name=frames-avc1 ",
        ] {
            assert!(text.contains(part), "no {part:?} in {text}");
        }
        // VP8 stays, for whoever can't play H.264.
        assert!(
            text.contains("split. ! queue name=vp8 ") && text.contains("! vp8enc name=encoder ")
        );
        // VA-API's, for AMD's and Intel's cards, at Low's 2.5 Mbit/s.
        let low = speed(ScreenQuality::Low, false);
        let text = pipeline_text(
            1,
            2,
            low,
            4,
            (1280, 720),
            false,
            Some("vah264enc"),
            Scaler::Processor,
        );
        assert!(text.contains("! vah264enc name=avc1enc rate-control=cbr bitrate=2500 key-int-max=300 b-frames=0 target-usage=7 "));
        // A tiny window's picture is under the cards' smallest: VP8 alone.
        assert!(!pipeline_text(
            1,
            2,
            low,
            4,
            (300, 200),
            false,
            Some("nvh264enc"),
            Scaler::Processor
        )
        .contains("avc1"));
        assert!(!pipeline_text(
            1,
            2,
            low,
            4,
            (640, 170),
            false,
            Some("nvh264enc"),
            Scaler::Processor
        )
        .contains("avc1"));
        // No encoder for it here: VP8 alone.
        assert!(
            !pipeline_text(1, 2, high, 4, (1920, 1080), false, None, Scaler::Processor)
                .contains("avc1")
        );
    }

    /// Nothing's encoded until somebody watching wants it, and it stops when
    /// nobody does: an unwatched share costs no encoding (#733). Skipped
    /// where this computer's GStreamer lacks the elements.
    #[test]
    fn a_format_is_encoded_only_while_somebody_wants_it() {
        use std::sync::atomic::AtomicUsize;
        use std::time::Duration;
        if gst::init().is_err() || !have(&ELEMENTS[1..]) || !have(&["videotestsrc"]) {
            eprintln!("skipped: this GStreamer can't run a share's pipeline");
            return;
        }
        let source = "videotestsrc is-live=true pattern=ball ! video/x-raw,width=640,height=360,framerate=30/1";
        let text = pipeline_from(
            source,
            speed(ScreenQuality::Low, false),
            2,
            (640, 360),
            false,
            None,
        );
        let frames = Arc::new(AtomicUsize::new(0));
        let counted = frames.clone();
        let Ran {
            pipeline,
            formats,
            switch,
            ..
        } = Capture::run(
            &text,
            (640, 360),
            Outlets {
                frame: move |_| {
                    counted.fetch_add(1, Ordering::Relaxed);
                },
                picture: |_| {},
                looked: |_| {},
                ended: |_| {},
            },
        )
        .expect("the pipeline runs");
        let capture = Capture {
            pipeline,
            asker: Asker(formats.into()),
            preview: switch,
            picked: None,
            on_card: None,
        };
        assert_eq!(capture.formats(), [ScreenCodec::Vp8]);
        let over = |wait: Duration| {
            let before = frames.load(Ordering::Relaxed);
            std::thread::sleep(wait);
            frames.load(Ordering::Relaxed) - before
        };
        let wait = Duration::from_millis(1_200);
        assert_eq!(over(wait), 0, "frames were encoded with nobody watching");
        capture.want(&[ScreenCodec::Vp8]);
        let watched = over(wait);
        assert!(watched > 10, "wanted, only {watched} frames came");
        capture.want(&[]);
        let _ = over(Duration::from_millis(300));
        assert_eq!(
            over(wait),
            0,
            "frames were still encoded once nobody wanted them"
        );
        assert!(capture.stop().is_none());
    }

    /// The card's own H.264, where this computer has an encoder for it, as a
    /// share runs: wanted, its frames come as H.264, a key frame first, and
    /// VP8's don't; given up, they stop. Skipped elsewhere: CI's runners
    /// have no graphics card.
    #[test]
    fn the_cards_h264_comes_when_wanted_a_key_frame_first() {
        use std::sync::Mutex;
        use std::time::Duration;
        let Some(encoder) = h264_encoder() else {
            eprintln!("skipped: no graphics card's H.264 encoder here");
            return;
        };
        if !have(&["videotestsrc"]) {
            eprintln!("skipped: no test picture");
            return;
        }
        let source = "videotestsrc is-live=true pattern=ball ! video/x-raw,width=640,height=360,framerate=60/1";
        let text = pipeline_from(
            source,
            speed(ScreenQuality::High, false),
            2,
            (640, 360),
            false,
            Some(encoder),
        );
        let seen: Arc<Mutex<Vec<ScreenFrameHead>>> = Arc::default();
        let heard = seen.clone();
        let Ran {
            pipeline,
            formats,
            switch,
            ..
        } = Capture::run(
            &text,
            (640, 360),
            Outlets {
                frame: move |frame: Vec<u8>| {
                    if let Some(head) = ScreenFrameHead::read(&frame) {
                        heard
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner)
                            .push(head);
                    }
                },
                picture: |_| {},
                looked: |_| {},
                ended: |_| {},
            },
        )
        .expect("the pipeline runs");
        let capture = Capture {
            pipeline,
            asker: Asker(formats.into()),
            preview: switch,
            picked: None,
            on_card: None,
        };
        assert_eq!(capture.formats(), [ScreenCodec::Avc1, ScreenCodec::Vp8]);
        capture.want(&[ScreenCodec::Avc1]);
        std::thread::sleep(Duration::from_millis(1_500));
        let heads = std::mem::take(
            &mut *seen
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        );
        assert!(heads.len() > 10, "{encoder}: only {} frames", heads.len());
        assert!(
            heads.iter().all(|head| head.codec == ScreenCodec::Avc1),
            "{encoder}: {heads:?}"
        );
        assert!(
            heads[0].key,
            "{encoder}: the first frame wasn't a key frame"
        );
        capture.want(&[ScreenCodec::Vp8]);
        std::thread::sleep(Duration::from_millis(300));
        seen.lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
        std::thread::sleep(Duration::from_millis(1_000));
        let heads = std::mem::take(
            &mut *seen
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        );
        assert!(
            !heads.is_empty() && heads.iter().all(|head| head.codec == ScreenCodec::Vp8),
            "{encoder}: {heads:?}"
        );
        assert!(capture.stop().is_none());
    }

    #[test]
    fn the_cards_av1_comes_first_and_when_wanted_each_key_frame_with_its_header() {
        use std::time::Duration;
        let (Some(h264), Some(av1)) = (h264_encoder(), av1_encoder()) else {
            eprintln!("skipped: no graphics card's AV1 and H.264 encoders here");
            return;
        };
        if !have(&["videotestsrc"]) {
            eprintln!("skipped: no test picture");
            return;
        }
        let source = "videotestsrc is-live=true pattern=ball ! video/x-raw,width=640,height=360,framerate=60/1";
        let card = Card {
            h264: Some(h264),
            av1: Some(av1),
        };
        let text = pipeline_from(
            source,
            speed(ScreenQuality::High, true),
            2,
            (640, 360),
            false,
            card,
        );
        let seen: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
        let heard = seen.clone();
        let Ran {
            pipeline,
            formats,
            switch,
            ..
        } = Capture::run(
            &text,
            (640, 360),
            Outlets {
                frame: move |frame: Vec<u8>| {
                    heard
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .push(frame);
                },
                picture: |_| {},
                looked: |_| {},
                ended: |_| {},
            },
        )
        .expect("the pipeline runs");
        let capture = Capture {
            pipeline,
            asker: Asker(formats.into()),
            preview: switch,
            picked: None,
            on_card: None,
        };
        assert_eq!(
            capture.formats(),
            [ScreenCodec::Av1, ScreenCodec::Avc1, ScreenCodec::Vp8]
        );
        capture.want(&[ScreenCodec::Av1]);
        std::thread::sleep(Duration::from_millis(1_000));
        // A key frame asked for, as the server asks when somebody starts
        // watching: it carries its header too.
        capture.keyframe(Some(ScreenCodec::Av1));
        std::thread::sleep(Duration::from_millis(1_000));
        let frames = std::mem::take(
            &mut *seen
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        );
        assert!(frames.len() > 8, "{av1}: only {} frames", frames.len());
        let heads: Vec<ScreenFrameHead> = frames
            .iter()
            .filter_map(|frame| ScreenFrameHead::read(frame))
            .collect();
        assert!(
            heads.iter().all(|head| head.codec == ScreenCodec::Av1),
            "{av1}: {heads:?}"
        );
        assert_eq!(frames[0][1], 3, "AV1 is format 3 in a frame's header");
        assert!(heads[0].key, "{av1}: the first frame wasn't a key frame");
        let keys: Vec<&Vec<u8>> = frames
            .iter()
            .zip(&heads)
            .filter(|(_, head)| head.key)
            .map(|(frame, _)| frame)
            .collect();
        assert!(keys.len() >= 2, "{av1}: {} key frames", keys.len());
        for key in keys {
            let obus = super::super::common::obus(&key[12..]).expect("readable OBUs");
            assert!(
                obus.iter().any(|(kind, ..)| *kind == 1),
                "{av1}: a key frame without its sequence header"
            );
        }
        // Somebody who plays only H.264: H.264 from here, a key frame first.
        capture.want(&[ScreenCodec::Avc1]);
        std::thread::sleep(Duration::from_millis(300));
        seen.lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
        std::thread::sleep(Duration::from_millis(1_500));
        let heads: Vec<ScreenFrameHead> = std::mem::take(
            &mut *seen
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        )
        .iter()
        .filter_map(|frame| ScreenFrameHead::read(frame))
        .collect();
        assert!(
            !heads.is_empty() && heads.iter().all(|head| head.codec == ScreenCodec::Avc1),
            "{h264}: {heads:?}"
        );
        assert!(capture.stop().is_none());
    }

    #[test]
    fn an_av1_encoder_this_computer_hasnt_is_turned_down_quickly() {
        // This computer's NVIDIA card has no VA-API driver, so no vaav1enc:
        // a card without one offers H.264 and VP8 as before (#1032).
        if gst::init().is_err() || gst::ElementFactory::find("vaav1enc").is_some() {
            return;
        }
        let began = std::time::Instant::now();
        assert!(!makes(
            &av1_branch("vaav1enc", trial_speed((640, 360))),
            "frames-av1",
            "av1parse",
            "vaav1enc",
            (640, 360),
        ));
        assert!(began.elapsed() < std::time::Duration::from_secs(1));
        // An encoder that's here but takes none of AV1's settings makes
        // nothing either, within the trial's few seconds.
        let began = std::time::Instant::now();
        assert!(!makes(
            " split. ! queue ! videoconvert ! identity name=av1enc bitrate=1 ! appsink name=frames-av1",
            "frames-av1",
            "identity",
            "identity",
            (640, 360),
        ));
        assert!(began.elapsed() < std::time::Duration::from_secs(10));
    }

    /// A share started the way `Capture::start` starts one, from `card`'s
    /// pipeline and caps, if any, then the processor's, with what it sends
    /// counted, by format, and every ending kept.
    struct Started {
        capture: Capture,
        frames: Arc<Mutex<Vec<ScreenCodec>>>,
        pictures: Arc<std::sync::atomic::AtomicUsize>,
        looks: Arc<std::sync::atomic::AtomicUsize>,
        endings: Arc<Mutex<Vec<String>>>,
    }

    fn start_either(
        card: Option<(&str, &str)>,
        processor: (&str, &str),
        scaler: Scaler,
    ) -> Started {
        use std::sync::atomic::AtomicUsize;
        let frames: Arc<Mutex<Vec<ScreenCodec>>> = Arc::default();
        let pictures = Arc::new(AtomicUsize::new(0));
        let looks = Arc::new(AtomicUsize::new(0));
        let endings: Arc<Mutex<Vec<String>>> = Arc::default();
        let kept = Kept::new(Outlets {
            frame: {
                let frames = frames.clone();
                move |frame: Vec<u8>| {
                    if let Some(head) = ScreenFrameHead::read(&frame) {
                        lock(&frames).push(head.codec);
                    }
                }
            },
            picture: {
                let pictures = pictures.clone();
                move |_| {
                    pictures.fetch_add(1, Ordering::Relaxed);
                }
            },
            looked: {
                let looks = looks.clone();
                move |_| {
                    looks.fetch_add(1, Ordering::Relaxed);
                }
            },
            ended: {
                let endings = endings.clone();
                move |why: Ended| {
                    lock(&endings).push(match why {
                        Ended::Gone => "gone".into(),
                        Ended::Failed(why) => why,
                    });
                }
            },
        });
        let (ran, _) =
            Capture::start_either(card, processor, scaler, &kept).expect("a share starts");
        let Ran {
            pipeline,
            formats,
            switch,
            watching,
        } = ran;
        drop(watching);
        let capture = Capture {
            pipeline,
            asker: Asker(formats.into()),
            preview: switch,
            picked: None,
            on_card: None,
        };
        capture.show_preview(true);
        Started {
            capture,
            frames,
            pictures,
            looks,
            endings,
        }
    }

    /// Held by each test that has GStreamer use OpenGL: a process has one
    /// share at a time, and OpenGL's state from one test's pipeline isn't
    /// another's business.
    static ONE_GL_AT_A_TIME: Mutex<()> = Mutex::new(());

    /// A Linux share goes to the server from here (#1056): from a capture,
    /// over the shell's own socket, only in what the server wants, from a key
    /// frame on, with another when it's asked for, and it closes as a stop.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_share_goes_to_the_server_from_the_shell() {
        use crate::screen_shell::sender;
        use futures_util::{SinkExt, StreamExt};
        use std::sync::OnceLock;
        use std::time::Duration;
        use tokio_tungstenite::tungstenite::protocol::Message;
        if !can_encode() {
            eprintln!("skipped: no VP8 here");
            return;
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let port = listener.local_addr().expect("an address").port();
        let line: Arc<OnceLock<Arc<sender::Line>>> = Arc::default();
        let source = "videotestsrc is-live=true pattern=ball ! video/x-raw,width=640,height=360,framerate=30/1";
        let speed = speed(ScreenQuality::Low, false);
        let text = pipeline_from(source, speed, 2, (640, 360), false, None);
        let sent = line.clone();
        let Ran {
            pipeline,
            formats,
            switch,
            ..
        } = Capture::run(
            &text,
            (640, 360),
            Outlets {
                frame: move |frame| {
                    if let Some(line) = sent.get() {
                        line.frame(frame);
                    }
                },
                picture: |_| {},
                looked: |_| {},
                ended: |_| {},
            },
        )
        .expect("the pipeline runs");
        let capture = Capture {
            pipeline,
            asker: Asker(formats.into()),
            preview: switch,
            picked: None,
            on_card: None,
        };
        let asker = capture.asker();
        let dial = sender::Dial {
            base_url: format!("http://127.0.0.1:{port}"),
            session_id: "s-1".into(),
            fps: 30,
            encode: capture.formats(),
            sound: false,
            frame_bytes: speed.frame_bytes(),
            most_waiting: speed.most_waiting(),
        };
        let opening = sender::open(
            dial,
            "token-1".into(),
            move |ask| match ask {
                sender::Ask::Want(codecs) => asker.want(&codecs),
                sender::Ask::Keyframe(codec) => asker.keyframe(Some(codec)),
            },
            |_| {},
            sender::Timing::default(),
        );
        let accepting = async {
            let (stream, _) = listener.accept().await.expect("accept");
            tokio_tungstenite::accept_async(stream)
                .await
                .expect("upgrade")
        };
        let (opened, mut served) = tokio::join!(opening, accepting);
        let (sending, run) = opened.expect("connected");
        let _ = line.set(sending.line());
        tokio::spawn(run);
        let Some(Ok(Message::Text(hello))) = served.next().await else {
            panic!("the hello first");
        };
        let hello: serde_json::Value = serde_json::from_str(&hello).expect("json");
        assert_eq!(hello["op"], "share");
        assert_eq!(hello["encode"], serde_json::json!(["vp8"]));
        // Nobody watching yet: nothing comes.
        let quiet = tokio::time::timeout(Duration::from_millis(400), served.next()).await;
        assert!(quiet.is_err(), "{quiet:?}");
        // The next frame there is, as its header reads.
        async fn frame(
            served: &mut (impl StreamExt<Item = Result<Message, tokio_tungstenite::tungstenite::Error>>
                      + Unpin),
        ) -> linger_core::screen::ScreenFrameHead {
            loop {
                let next = tokio::time::timeout(Duration::from_secs(10), served.next())
                    .await
                    .expect("a frame in time");
                if let Some(Ok(Message::Binary(data))) = next {
                    return linger_core::screen::ScreenFrameHead::read(&data).expect("a header");
                }
            }
        }
        served
            .send(Message::Text(
                r#"{"op":"want","codecs":["vp8"],"sound":false}"#.into(),
            ))
            .await
            .expect("want");
        let first = frame(&mut served).await;
        assert!(first.key && first.codec == ScreenCodec::Vp8);
        for _ in 0..10 {
            assert!(
                !frame(&mut served).await.key,
                "a key frame nobody asked for"
            );
        }
        served
            .send(Message::Text(r#"{"op":"keyframe","codec":"vp8"}"#.into()))
            .await
            .expect("keyframe");
        let mut came = 0;
        while !frame(&mut served).await.key {
            came += 1;
            assert!(came < 30, "no key frame within a second of asking");
        }
        // Stop: the socket closes as a stop.
        assert!(capture.stop().is_none());
        sending.stop();
        let closed = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                match served.next().await {
                    Some(Ok(Message::Close(why))) => return why.map(|why| u16::from(why.code)),
                    Some(Ok(_)) => {}
                    _ => return None,
                }
            }
        })
        .await
        .expect("closed in time");
        assert_eq!(closed, Some(1000));
    }

    /// Whether this computer can try the card's scaling: NVIDIA's encoder
    /// and CUDA, and a test picture.
    fn cuda_here() -> bool {
        if h264_encoder() != Some("nvh264enc")
            || !have(&CUDA_ELEMENTS)
            || !have(&["videotestsrc", "gltestsrc"])
        {
            eprintln!("skipped: no NVIDIA encoder and CUDA here");
            return false;
        }
        true
    }

    #[test]
    fn the_card_shrinks_a_4k_picture_and_every_branch_gets_its_own() {
        use std::time::Duration;
        let _gl = lock(&ONE_GL_AT_A_TIME);
        if !cuda_here() {
            return;
        }
        let card = Card {
            h264: h264_encoder(),
            av1: av1_encoder(),
        };
        // Drawn on the card, as the portal's pictures are there: the card's
        // scaling takes those as they are.
        let source = "gltestsrc is-live=true pattern=smpte ! video/x-raw(memory:GLMemory),width=3840,height=2160,framerate=60/1,pixel-aspect-ratio=1/1";
        let speed = speed(ScreenQuality::High, true);
        let text = on_card(source, speed, (1920, 1080), true, card, Scaler::Cuda);
        let started = start_either(
            Some((&text, "video/x-raw(memory:GLMemory)")),
            ("fakesrc", "video/x-raw"),
            Scaler::Cuda,
        );
        assert_eq!(started.capture.scaler(), Scaler::Cuda);
        let mut made = started.capture.formats();
        made.sort_by_key(|codec| codec.byte());
        assert!(made.contains(&ScreenCodec::Avc1) && made.contains(&ScreenCodec::Vp8));
        // Each format, wanted in turn, comes from the card's own picture:
        // the card's encoders at the share's rate, VP8, made on the
        // processor, slower.
        for codec in made {
            started.capture.want(&[codec]);
            // What the format before was still making goes first.
            std::thread::sleep(Duration::from_millis(300));
            lock(&started.frames).clear();
            std::thread::sleep(Duration::from_millis(1_000));
            let came = lock(&started.frames).clone();
            let enough = if codec == ScreenCodec::Vp8 { 5 } else { 30 };
            assert!(
                came.len() >= enough && came.iter().all(|&came| came == codec),
                "{codec:?}: {} frames",
                came.len()
            );
        }
        started.capture.want(&[]);
        assert!(started.pictures.load(Ordering::Relaxed) > 0, "no preview");
        assert!(started.looks.load(Ordering::Relaxed) > 0, "no look");
        assert!(lock(&started.endings).is_empty());
        assert!(started.capture.stop().is_none());
    }

    #[test]
    #[ignore = "needs a running PipeWire, and puts a test video source in it for a few seconds"]
    fn a_pipewire_stream_the_card_cant_take_is_read_again_on_the_processor() {
        use std::os::unix::net::UnixStream;
        use std::time::Duration;
        let _gl = lock(&ONE_GL_AT_A_TIME);
        if !cuda_here() || !have(&["pipewiresrc", "pipewiresink"]) {
            return;
        }
        let Some(socket) = std::env::var_os("XDG_RUNTIME_DIR")
            .map(|dir| std::path::PathBuf::from(dir).join("pipewire-0"))
            .filter(|socket| socket.exists())
        else {
            eprintln!("skipped: no PipeWire running");
            return;
        };
        // A stream in ordinary memory, as a portal whose pictures the card
        // can't read gives, offered the way the portal's are.
        let name = format!("linger-test-{}", std::process::id());
        let provider = gst::parse_launch(&format!(
            "videotestsrc is-live=true pattern=smpte ! video/x-raw,format=BGRx,width=1280,height=720,framerate=30/1 ! pipewiresink mode=provide stream-properties=\"p,media.class=Video/Source,node.name={name}\""
        ))
        .expect("the provider");
        provider.set_state(gst::State::Playing).expect("it plays");
        std::thread::sleep(Duration::from_millis(1_000));
        // Two connections, as the portal hands out.
        let first: OwnedFd = UnixStream::connect(&socket).expect("PipeWire").into();
        let second: OwnedFd = UnixStream::connect(&socket).expect("PipeWire").into();
        let card = Card {
            h264: h264_encoder(),
            av1: None,
        };
        let speed = speed(ScreenQuality::Low, true);
        let text = |remote: &OwnedFd, scaler| {
            pipeline_text(
                remote.as_raw_fd(),
                0,
                speed,
                2,
                (1280, 720),
                false,
                card,
                scaler,
            )
            .replace(" path=0 ", &format!(" target-object={name} "))
        };
        let on_card = text(&second, Scaler::Cuda);
        let processor = text(&first, Scaler::Processor);
        let began = std::time::Instant::now();
        let started = start_either(
            Some((&on_card, &card_source_caps((1280, 720), 30))),
            (&processor, &source_caps((1280, 720))),
            Scaler::Cuda,
        );
        eprintln!("started on the processor after {:?}", began.elapsed());
        assert_eq!(started.capture.scaler(), Scaler::Processor);
        drop(second);
        started.capture.want(&[ScreenCodec::Avc1]);
        std::thread::sleep(Duration::from_millis(1_500));
        let frames = lock(&started.frames).len();
        assert!(frames > 20, "{frames} frames");
        assert!(lock(&started.endings).is_empty());
        assert!(started.capture.stop().is_none());
        drop(first);
        let _ = provider.set_state(gst::State::Null);
    }

    #[test]
    fn a_source_the_card_cant_take_starts_again_on_the_processor_and_says_nothing() {
        use std::time::Duration;
        let _gl = lock(&ONE_GL_AT_A_TIME);
        if !cuda_here() {
            return;
        }
        let card = Card {
            h264: h264_encoder(),
            av1: None,
        };
        let source = "videotestsrc is-live=true pattern=ball ! video/x-raw,width=1280,height=720,framerate=30/1";
        let speed = speed(ScreenQuality::Low, true);
        // The card's start asks for pictures left on the card, which the
        // test picture never is, as a portal that can't would.
        let text = on_card(source, speed, (1280, 720), false, card, Scaler::Cuda);
        let processor = pipeline_from(source, speed, 2, (1280, 720), false, card);
        let began = std::time::Instant::now();
        let started = start_either(
            Some((&text, &card_source_caps((1280, 720), 30))),
            (&processor, &source_caps((1280, 720))),
            Scaler::Cuda,
        );
        assert!(
            began.elapsed() < FIRST_PICTURE_WITHIN,
            "it waited out the window"
        );
        assert_eq!(started.capture.scaler(), Scaler::Processor);
        started.capture.want(&[ScreenCodec::Avc1]);
        std::thread::sleep(Duration::from_millis(1_000));
        assert!(lock(&started.frames).len() > 10);
        // The card's failure wasn't the share's: nobody was told it ended.
        assert!(lock(&started.endings).is_empty());
        assert!(started.capture.stop().is_none());
    }

    #[test]
    fn a_card_start_with_no_first_picture_in_time_starts_again_on_the_processor() {
        use std::time::Duration;
        if gst::init().is_err() || !have(&["videotestsrc", "valve"]) {
            return;
        }
        // A source that sends nothing, as a portal might: the card's start
        // waits its window out, then the processor's goes.
        let silent = "videotestsrc is-live=true ! video/x-raw,width=640,height=360,framerate=30/1 ! valve drop=true";
        let source = "videotestsrc is-live=true pattern=ball ! video/x-raw,width=640,height=360,framerate=30/1";
        let speed = speed(ScreenQuality::Low, true);
        let text = pipeline_from(silent, speed, 2, (640, 360), false, None);
        let processor = pipeline_from(source, speed, 2, (640, 360), false, None);
        let began = std::time::Instant::now();
        let started = start_either(
            Some((&text, "video/x-raw")),
            (&processor, &source_caps((640, 360))),
            Scaler::Cuda,
        );
        assert!(began.elapsed() >= FIRST_PICTURE_WITHIN);
        started.capture.want(&[ScreenCodec::Vp8]);
        std::thread::sleep(Duration::from_millis(1_000));
        assert!(lock(&started.frames).len() > 10);
        assert!(lock(&started.endings).is_empty());
        assert!(started.capture.stop().is_none());
    }

    #[test]
    fn a_card_starts_on_its_first_picture_that_isnt_black() {
        let (told, answer) = std::sync::mpsc::channel();
        let gate = Mutex::new(Gate::Starting(told));
        // A black one (a loading screen, or the card misreading) is waited past.
        assert!(!opened(&gate, true));
        assert!(!opened(&gate, true));
        assert!(answer.try_recv().is_err());
        assert!(matches!(*lock(&gate), Gate::Starting(_)));
        // The first that isn't black: it runs, and the share hears of it.
        assert!(opened(&gate, false));
        assert!(matches!(answer.try_recv(), Ok(Ok(()))));
        assert!(matches!(*lock(&gate), Gate::Running));
        assert!(opened(&gate, true));
    }

    #[test]
    fn a_card_start_whose_pictures_stay_black_starts_again_on_the_processor() {
        use std::time::Duration;
        if gst::init().is_err() || !have(&["videotestsrc"]) {
            return;
        }
        // A picture the card couldn't read can come out black with no error.
        let black = "videotestsrc is-live=true pattern=black ! video/x-raw,width=640,height=360,framerate=30/1";
        let source = "videotestsrc is-live=true pattern=smpte ! video/x-raw,width=640,height=360,framerate=30/1";
        let speed = speed(ScreenQuality::Low, true);
        let text = pipeline_from(black, speed, 2, (640, 360), false, None);
        let processor = pipeline_from(source, speed, 2, (640, 360), false, None);
        let began = std::time::Instant::now();
        let started = start_either(
            Some((&text, "video/x-raw")),
            (&processor, &source_caps((640, 360))),
            Scaler::Cuda,
        );
        assert!(
            began.elapsed() >= FIRST_PICTURE_WITHIN,
            "it waited past the black ones for the window"
        );
        started.capture.want(&[ScreenCodec::Vp8]);
        std::thread::sleep(Duration::from_millis(1_000));
        assert!(lock(&started.frames).len() > 10);
        // The black looks were the card's start's, not the share's.
        assert!(started.looks.load(Ordering::Relaxed) >= 1);
        assert!(lock(&started.endings).is_empty());
        assert!(started.capture.stop().is_none());
    }

    #[test]
    fn a_card_whose_encoder_wont_take_its_pictures_shrinks_on_the_processor() {
        let nvidia = Card {
            h264: Some("nvh264enc"),
            av1: Some("nvav1enc"),
        };
        assert_eq!(if_taken(Scaler::Cuda, nvidia, |_, _, _| true), Scaler::Cuda);
        assert_eq!(
            if_taken(Scaler::Cuda, nvidia, |_, _, _| false),
            Scaler::Processor
        );
        // Asked of the H.264 encoder, for the card chosen, and of nothing
        // when the processor was.
        let asked = Mutex::new(Vec::new());
        if_taken(Scaler::Cuda, nvidia, |scaler, codec, encoder| {
            lock(&asked).push((scaler, codec, encoder.to_string()));
            true
        });
        assert_eq!(
            *lock(&asked),
            [(Scaler::Cuda, ScreenCodec::Avc1, "nvh264enc".to_string())]
        );
        assert_eq!(
            if_taken(Scaler::Processor, nvidia, |_, _, _| unreachable!()),
            Scaler::Processor
        );
    }

    #[test]
    fn a_share_on_the_card_asks_only_its_own_makers_av1_whether_it_takes_the_cards_pictures() {
        let asked = Mutex::new(Vec::new());
        let takes = |answer: bool| {
            let asked = &asked;
            move |_: Scaler, codec: ScreenCodec, encoder: &str| {
                lock(asked).push((codec, encoder.to_string()));
                answer
            }
        };
        let nvidia = Card {
            h264: Some("nvh264enc"),
            av1: Some("nvav1enc"),
        };
        let fed = card_fed(nvidia, Scaler::Cuda, takes(true));
        assert_eq!((fed.h264, fed.av1), (Some("nvh264enc"), Some("nvav1enc")));
        let fed = card_fed(nvidia, Scaler::Cuda, takes(false));
        assert_eq!((fed.h264, fed.av1), (Some("nvh264enc"), None));
        assert_eq!(lock(&asked).len(), 2);
        // Another maker's AV1 is left out unasked: no trial for nothing.
        lock(&asked).clear();
        let mixed = Card {
            h264: Some("nvh264enc"),
            av1: Some("vaav1enc"),
        };
        let fed = card_fed(mixed, Scaler::Cuda, takes(true));
        assert_eq!((fed.h264, fed.av1), (Some("nvh264enc"), None));
        assert!(lock(&asked).is_empty());
    }

    #[test]
    fn the_cards_encoders_take_its_pictures_and_anothers_dont() {
        let _gl = lock(&ONE_GL_AT_A_TIME);
        if !cuda_here() {
            return;
        }
        assert!(card_takes(Scaler::Cuda, ScreenCodec::Avc1, "nvh264enc"));
        if gst::ElementFactory::find("nvav1enc").is_some() {
            assert!(card_takes(Scaler::Cuda, ScreenCodec::Av1, "nvav1enc"));
        }
        // VA-API's encoder can't take CUDA's memory (or isn't here).
        assert!(!card_takes(Scaler::Cuda, ScreenCodec::Avc1, "vah264enc"));
    }

    #[test]
    fn the_card_shrinks_only_for_its_own_encoders() {
        let nvidia = Card {
            h264: Some("nvh264enc"),
            av1: Some("nvav1enc"),
        };
        let va = Card {
            h264: Some("vah264enc"),
            av1: None,
        };
        assert_eq!(scaler_for(nvidia, true, true), Scaler::Cuda);
        assert_eq!(scaler_for(va, true, true), Scaler::Va);
        // Without the card's elements, or without its encoder: as before.
        assert_eq!(scaler_for(nvidia, false, true), Scaler::Processor);
        assert_eq!(scaler_for(va, true, false), Scaler::Processor);
        assert_eq!(scaler_for(Card::default(), true, true), Scaler::Processor);
        // Another maker's AV1 isn't fed from this card's memory.
        let mixed = Card {
            h264: Some("nvh264enc"),
            av1: Some("vaav1enc"),
        };
        assert_eq!(fed_by(mixed, Scaler::Cuda).av1, None);
        assert_eq!(fed_by(mixed, Scaler::Processor).av1, Some("vaav1enc"));
    }

    #[test]
    fn the_card_leaves_the_portals_pictures_on_it_and_asks_for_the_shares_rate() {
        gst::init().expect("GStreamer");
        let speed = speed(ScreenQuality::High, true);
        let card = Card {
            h264: Some("nvh264enc"),
            av1: None,
        };
        let on = pipeline_text(5, 6, speed, 4, (1920, 1080), true, card, Scaler::Cuda);
        assert!(
            !on.contains("videoscale")
                && !on.contains(" ! videoconvert ! video/x-raw,format=I420 ! tee")
        );
        assert!(on.contains("cudaconvertscale name=card-scale"));
        // CUDA has each picture from a texture drawn into again and again,
        // never from the portal's own, whatever the share's size (#1056).
        assert!(on.contains("glcolorscale ! video/x-raw(memory:GLMemory),format=RGBA,width=[1,1920],height=[1,1080],pixel-aspect-ratio=1/1 ! gleffects_identity name=card-drawn ! cudaupload "));
        // H.264 takes the card's NV12 as it is.
        let avc1 = &on[on.find("queue name=avc1").expect("H.264")..];
        assert!(avc1
            .split(" split. ")
            .next()
            .is_some_and(|branch| !branch.contains("videoconvert")));
        let processor = pipeline_text(5, 6, speed, 4, (1920, 1080), true, card, Scaler::Processor);
        // Neither copies a picture before it's shrunk.
        assert!(!on.contains("always-copy") && !processor.contains("always-copy"));
        let caps = card_source_caps((1920, 1080), 60);
        assert!(caps.starts_with(
            "video/x-raw(memory:DMABuf),format=DMA_DRM,pixel-aspect-ratio=1/1,width=1920,height=1080,max-framerate=60/1;"
        ));
        assert!(caps.ends_with(";video/x-raw(memory:DMABuf),format=DMA_DRM,pixel-aspect-ratio=1/1"));
        assert!(caps.parse::<gst::Caps>().is_ok());
    }

    #[test]
    fn va_apis_card_shrinks_into_its_own_memory_and_its_encoders_take_that() {
        let speed = speed(ScreenQuality::High, true);
        let card = Card {
            h264: Some("vah264enc"),
            av1: Some("vaav1enc"),
        };
        let on = pipeline_text(5, 6, speed, 4, (1920, 1080), true, card, Scaler::Va);
        assert!(!on.contains("cuda") && !on.contains("glupload"));
        assert!(on.contains(
            "! vapostproc name=card-scale add-borders=true \
             ! video/x-raw(memory:VAMemory),format=NV12,width=1920,height=1080,pixel-aspect-ratio=1/1 ! tee name=split"
        ));
        // Each encoder takes the card's NV12 as it is.
        for name in ["queue name=avc1", "queue name=av1"] {
            let branch = &on[on.find(name).expect(name)..];
            let branch = branch.split(" split. ").next().unwrap_or(branch);
            assert!(!branch.contains("videoconvert"), "{branch}");
            assert!(branch.contains("vah264enc") || branch.contains("vaav1enc"));
        }
        // VP8, the preview and the look come off the card, made small there.
        assert!(on.contains(
            "! vapostproc ! video/x-raw ! videoconvert ! video/x-raw,format=I420 ! vp8enc"
        ));
        assert!(on.contains(&format!(
            "! vapostproc ! video/x-raw,width={LOOK_WIDTH},height={LOOK_HEIGHT} ! videoconvert ! video/x-raw,format=RGB"
        )));
    }

    #[test]
    fn a_failure_takes_what_it_names_and_otherwise_the_cards_scaling_first() {
        let failed = |av1, h264, scaling| Failed { av1, h264, scaling };
        // AV1's own encoder failed: H.264 and the scaling stay on the card.
        assert_eq!(
            failed_parts(Part::Av1, true, true, true),
            failed(true, false, false)
        );
        // The card's scaling failed: its encoders stay (#1033).
        assert_eq!(
            failed_parts(Part::Scaling, true, true, true),
            failed(false, false, true)
        );
        // Something else failed on the card: its scaling goes first, so the
        // next share is today's pipeline, encoders and all.
        assert_eq!(
            failed_parts(Part::Unknown, true, true, true),
            failed(false, false, true)
        );
        // And failing there too, by today's rule: the encoders it used.
        assert_eq!(
            failed_parts(Part::Unknown, true, true, false),
            failed(true, true, false)
        );
        assert_eq!(
            failed_parts(Part::Unknown, false, true, false),
            failed(false, true, false)
        );
        // The scaling named on a share that didn't use it: nothing.
        assert_eq!(
            failed_parts(Part::Scaling, true, true, false),
            failed(false, false, false)
        );
        // A share that used nothing on the card turns nothing off.
        assert_eq!(
            failed_parts(Part::Unknown, false, false, false),
            failed(false, false, false)
        );
    }

    #[test]
    fn av1_is_made_on_the_card_at_its_own_rate_with_nothing_held_back() {
        let high = speed(ScreenQuality::High, true);
        let card = Card {
            h264: Some("nvh264enc"),
            av1: Some("nvav1enc"),
        };
        let text = pipeline_text(1, 2, high, 4, (1920, 1080), false, card, Scaler::Processor);
        assert!(text.contains(
            "! nvav1enc name=av1enc preset=low-latency-hq rc-mode=cbr bitrate=5333 gop-size=600 bframes=0 zerolatency=true "
        ));
        assert!(text.contains(
            "! av1parse name=av1-parse ! video/x-av1,stream-format=obu-stream,alignment=tu "
        ));
        assert!(text.contains("appsink name=frames-av1 "));
        let card = Card {
            h264: Some("vah264enc"),
            av1: Some("vaav1enc"),
        };
        let text = pipeline_text(1, 2, high, 4, (1920, 1080), false, card, Scaler::Processor);
        assert!(text.contains(
            "! vaav1enc name=av1enc rate-control=cbr bitrate=5333 key-int-max=600 gf-group-size=1 hierarchical-level=1 target-usage=7 "
        ));
        // Not for a picture too small for the card, nor without AV1.
        assert!(
            !pipeline_text(1, 2, high, 4, (300, 200), false, card, Scaler::Processor)
                .contains("av1")
        );
        assert!(!pipeline_text(
            1,
            2,
            high,
            4,
            (1920, 1080),
            false,
            Some("nvh264enc"),
            Scaler::Processor
        )
        .contains("av1"));
    }

    #[test]
    fn the_pipeline_reads_the_portals_stream_and_keeps_to_the_speed() {
        let text = pipeline_text(
            42,
            77,
            speed(ScreenQuality::High, false),
            4,
            (1920, 1080),
            true,
            None,
            Scaler::Processor,
        );
        assert!(text.starts_with("pipewiresrc fd=42 path=77 "));
        // Named as a rate, which holds a stream with no rate of its own to it.
        assert!(text.contains("videorate drop-only=true ! video/x-raw,framerate=60/1"));
        assert!(!text.contains("max-rate"));
        assert!(text.contains("target-bitrate=6000000"));
        assert!(text.contains("keyframe-max-dist=600"));
        assert!(text.contains("video/x-raw,width=1920,height=1080,pixel-aspect-ratio=1/1"));
        // Made its size before the colours are converted, on four threads at most.
        assert!(
            text.find("videoscale").unwrap_or(usize::MAX) < text.find("videoconvert").unwrap_or(0)
        );
        assert!(
            text.contains("videoscale n-threads=4") && text.contains("videoconvert n-threads=4")
        );
        // Ordinary memory: nothing asks PipeWire for GPU buffers.
        assert!(!text.contains("DMABuf"));
        // The pipeline reads the stream and nothing else: no file, no network.
        for part in text.split('!') {
            let element = part.split_whitespace().next().unwrap_or("");
            let element = element.strip_prefix("split.").map_or(element, str::trim);
            assert!(
                element.is_empty()
                    || ELEMENTS.contains(&element)
                    || PREVIEW_ELEMENTS.contains(&element)
                    || element.starts_with("video/x-raw")
                    || element == "split.",
                "{element} isn't one of the share's elements"
            );
        }
    }

    /// Both ways a share is shrunk, as their pipelines read the portal.
    fn both_ways() -> [String; 2] {
        [Scaler::Processor, Scaler::Cuda].map(|scaler| {
            let speed = speed(ScreenQuality::High, true);
            pipeline_text(5, 6, speed, 4, (1920, 1080), true, None, scaler)
        })
    }

    #[test]
    fn no_picture_waits_for_as_long_as_the_first_was_late() {
        for text in both_ways() {
            let source = text.split('!').next().unwrap_or_default();
            assert!(source.contains(r#"stream-properties="props,stream.is-live=false""#));
            assert!(source.contains(" name=screen "));
        }
        // The source itself agrees, where there's one to ask.
        gst::init().expect("GStreamer");
        if have(&["pipewiresrc"]) {
            let text = format!("pipewiresrc name={SCREEN} {AS_THEY_COME}");
            let source = gst::parse_launch(&text).expect("a source");
            let said = source.property::<Option<gst::Structure>>("stream-properties");
            assert_eq!(
                said.and_then(|said| said
                    .value("stream.is-live")
                    .map(|live| live.get::<bool>())
                    .ok()
                    .and_then(Result::ok)),
                Some(false)
            );
        }
    }

    #[test]
    fn a_picture_keeps_the_time_it_was_taken_at() {
        const MS: u64 = 1_000_000;
        let mut times = Times::default();
        // The portal's clock is far ahead of the share's. The first picture
        // waited 200 ms for the pipeline to start, the second 190 and the
        // third came at once: each goes by when it came, until one shows how
        // far apart the clocks really are.
        let start = 56_000_000 * MS;
        assert_eq!(times.at(start, 200 * MS), 200 * MS);
        assert_eq!(times.at(start + 12 * MS, 202 * MS), 202 * MS);
        assert_eq!(times.at(start + 204 * MS, 205 * MS), 205 * MS);
        // From there, one that's 9 ms late on a busy computer is put back
        // where it was taken, and the next isn't moved.
        assert_eq!(times.at(start + 216 * MS, 226 * MS), 217 * MS);
        assert_eq!(times.at(start + 228 * MS, 229 * MS), 229 * MS);
    }

    #[test]
    fn a_picture_with_a_time_that_means_nothing_goes_by_when_it_came() {
        const MS: u64 = 1_000_000;
        // A portal that stamps every picture the same, or with nothing.
        let mut times = Times::default();
        for second in 2..6 {
            let now = second * 1_000 * MS;
            times.at(0, now - 1_000 * MS);
            assert_eq!(times.at(0, now + MS), now + MS);
        }
        // And a share's times always move on while the portal's do.
        let mut times = Times::default();
        let mut last = 0;
        for (taken, now) in [
            (50, 90),
            (62, 91),
            (74, 120),
            (86, 121),
            (99, 99),
            (110, 160),
        ] {
            let at = times.at(taken * MS, now.max(last / MS) * MS);
            assert!(at > last, "{at} after {last}");
            last = at;
        }
    }

    #[test]
    fn a_picture_stamped_before_the_one_ahead_of_it_still_comes_after_it() {
        const MS: u64 = 1_000_000;
        const MICRO: u64 = 1_000;
        let mut times = Times::default();
        let start = 56_000_000 * MS;
        assert_eq!(times.at(start, 10 * MS), 10 * MS);
        // A still screen's repeat, half a second on by the share's clock, and
        // then a change taken 4 ms before it that took longer to come.
        assert_eq!(times.at(start + 500 * MS, 510 * MS), 510 * MS);
        assert_eq!(times.at(start + 496 * MS, 512 * MS), 510 * MS + MICRO);
        assert_eq!(times.at(start + 497 * MS, 512 * MS), 510 * MS + 2 * MICRO);
        assert_eq!(times.at(start + 520 * MS, 531 * MS), 530 * MS);
        // And one from before the share began goes by when it came.
        assert_eq!(times.at(0, 540 * MS), 540 * MS);
    }

    #[test]
    fn a_picture_before_the_share_runs_never_gets_the_clocks_own_reading() {
        use gst::prelude::ClockExt;
        gst::init().expect("GStreamer");
        let screen = gst::ElementFactory::make("fakesrc")
            .build()
            .expect("an element");
        assert_eq!(share_clock(&screen), gst::ClockTime::ZERO);
        // Given its clock, and not yet when the share began.
        let clock = gst::SystemClock::obtain();
        screen.set_clock(Some(&clock)).expect("a clock");
        assert_eq!(share_clock(&screen), gst::ClockTime::ZERO);
        let second = gst::ClockTime::SECOND;
        let now = clock.time().expect("the time");
        screen.set_base_time(now.saturating_sub(second));
        let ran = share_clock(&screen);
        assert!(ran >= second && ran < second * 10, "{ran}");
    }

    /// The times of the pictures that go on, of those at `times` in
    /// milliseconds, through a share's own rate step at 60 a second.
    fn kept_of(times: &[u64]) -> Vec<u64> {
        gst::init().expect("GStreamer");
        let pipeline = gst::parse_launch(
            "appsrc name=from format=time caps=video/x-raw,format=GRAY8,width=16,height=16,framerate=0/1 \
             ! videorate drop-only=true ! video/x-raw,framerate=60/1 ! appsink name=frames sync=false",
        )
        .expect("a pipeline")
        .downcast::<gst::Pipeline>()
        .expect("a pipeline");
        keep_to_speed(&pipeline);
        let from = pipeline
            .by_name("from")
            .and_then(|from| from.downcast::<gst_app::AppSrc>().ok())
            .expect("the source");
        let frames = pipeline
            .by_name("frames")
            .and_then(|frames| frames.downcast::<gst_app::AppSink>().ok())
            .expect("the sink");
        pipeline.set_state(gst::State::Playing).expect("playing");
        for time in times {
            let mut picture = gst::Buffer::with_size(16 * 16).expect("a buffer");
            picture
                .make_mut()
                .set_pts(gst::ClockTime::from_mseconds(*time));
            from.push_buffer(picture).expect("a picture taken");
        }
        from.end_of_stream().expect("the end");
        let mut kept = Vec::new();
        while let Ok(sample) = frames.pull_sample() {
            let at = sample.buffer().and_then(gst::BufferRef::pts);
            kept.push(at.expect("a time").mseconds());
        }
        pipeline.set_state(gst::State::Null).expect("stopped");
        kept
    }

    #[test]
    fn a_share_keeps_its_speed_after_a_still_minute() {
        // A minute of a still screen's repeats, then one at 165 Hz moving.
        let still = (0..120).map(|half| 300 + half * 500);
        let moving = 60_300;
        let times: Vec<u64> = still
            .chain((0..165 * 4).map(|picture| moving + picture * 1_000 / 165))
            .collect();
        let kept = kept_of(&times);
        assert!(times[..120].iter().all(|time| kept.contains(time)));
        // Half a second's worth made up for, and 60 a second from there.
        let second = |from: u64| {
            kept.iter()
                .filter(|time| (from..from + 1_000).contains(*time))
                .count()
        };
        assert!(second(moving) <= 92, "{} at once", second(moving));
        for from in [moving + 1_000, moving + 2_000, moving + 3_000] {
            assert!((59..=61).contains(&second(from)), "{}", second(from));
        }
    }

    #[test]
    fn a_short_scroll_after_a_still_moment_is_shown_whole() {
        // A fifth of a second at 165 Hz, then still again: every picture
        // goes, the last one too, not half a second later as its repeat.
        let times: Vec<u64> = (0..4)
            .map(|half| 300 + half * 500)
            .chain((0..33).map(|picture| 2_100 + picture * 1_000 / 165))
            .collect();
        assert_eq!(kept_of(&times), times);
    }

    #[test]
    fn a_key_frame_asked_for_while_a_frame_is_handed_over_never_holds_up_a_stop() {
        gst::init().expect("GStreamer");
        let pipeline = gst::parse_launch("videotestsrc is-live=true ! appsink name=frames")
            .expect("a pipeline")
            .downcast::<gst::Pipeline>()
            .expect("a pipeline");
        let frames = pipeline
            .by_name("frames")
            .and_then(|frames| frames.downcast::<gst_app::AppSink>().ok())
            .expect("the sink");
        let soon = std::time::Duration::from_secs(10);
        let (handing, handed) = std::sync::mpsc::channel();
        let (stopping, under_way) = std::sync::mpsc::channel::<()>();
        frames.set_callbacks(
            gst_app::AppSinkCallbacks::builder()
                .new_sample(move |sink| {
                    let _ = sink.pull_sample();
                    // A frame held until the stop is under way (its end of
                    // the channel dropped, so no later frame waits), and a
                    // moment for it to reach the sink. Then it asks, as a
                    // line that's behind does (`sender.rs`).
                    let _ = handing.send(());
                    let _ = under_way.recv_timeout(soon);
                    std::thread::sleep(std::time::Duration::from_millis(300));
                    Asker::ask_key(sink);
                    Ok(gst::FlowSuccess::Ok)
                })
                .build(),
        );
        pipeline.set_state(gst::State::Playing).expect("playing");
        handed.recv_timeout(soon).expect("a frame handed over");
        let (stopped, stop) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            drop(stopping);
            take_down(&pipeline);
            let _ = stopped.send(());
        });
        assert!(stop.recv_timeout(soon).is_ok(), "the stop never came back");
    }

    #[test]
    fn a_window_made_another_shape_keeps_its_own() {
        gst::init().expect("GStreamer");
        // As PipeWire's source offers a portal's pictures: the pixels' shape
        // left open.
        let offered: gst::Caps =
            "video/x-raw,format=BGRA,width=800,height=600,pixel-aspect-ratio=[1/2147483647,2147483647/1]"
                .parse()
                .expect("caps");
        let asked: gst::Caps = source_caps((1920, 1080)).parse().expect("caps");
        let mut settled = offered.intersect(&asked);
        settled.fixate();
        assert_eq!(
            settled
                .structure(0)
                .and_then(|one| one.get::<gst::Fraction>("pixel-aspect-ratio").ok()),
            Some(gst::Fraction::new(1, 1))
        );
        let card = card_source_caps((1920, 1080), 60);
        assert_eq!(card.matches("pixel-aspect-ratio=1/1").count(), 4, "{card}");
    }

    #[test]
    fn the_card_is_offered_only_a_screens_formats() {
        gst::init().expect("GStreamer");
        let asked: gst::Caps = card_source_caps((1920, 1080), 60).parse().expect("caps");
        let layouts = ["XR24:0x0300000000606014".to_string(), "AR24".to_string()];
        let named = with_screen_layouts(&asked, &layouts);
        assert_eq!(named.size(), asked.size());
        for structure in named.iter() {
            let formats: Vec<String> = structure
                .get::<gst::List>("drm-format")
                .expect("named formats")
                .iter()
                .filter_map(|one| one.get().ok())
                .collect();
            assert_eq!(formats, layouts);
        }
        // None to name leaves the request as it was.
        assert_eq!(with_screen_layouts(&asked, &[]), asked);
    }

    #[test]
    fn cuda_has_each_picture_from_a_few_textures_drawn_into_again_and_again() {
        use std::collections::HashSet;
        let _gl = lock(&ONE_GL_AT_A_TIME);
        if !cuda_here() {
            return;
        }
        let share = (1920, 1080);
        // The share's own size, which nothing shrinks; a 4K screen; and a
        // window of another shape, drawn at its own.
        for (picture, drawn) in [
            (share, share),
            ((3840, 2160), share),
            ((3000, 2000), (1620, 1080)),
        ] {
            let (memory, shrink) = card_shrink(Scaler::Cuda, share);
            let text = format!(
                "gltestsrc num-buffers=40 ! video/x-raw(memory:GLMemory),width={},height={},framerate=60/1,pixel-aspect-ratio=1/1 \
                 ! {shrink} ! video/x-raw({memory}),format=NV12,width={},height={},pixel-aspect-ratio=1/1 \
                 ! fakesink name=end sync=false",
                picture.0, picture.1, share.0, share.1
            );
            let pipeline = gst::parse_launch(&text)
                .expect("a pipeline")
                .downcast::<gst::Pipeline>()
                .expect("a pipeline");
            let textures = |name: &str| {
                let seen = Arc::new(Mutex::new((HashSet::new(), None::<(u32, u32)>)));
                let sees = seen.clone();
                let pad = pipeline
                    .by_name(name)
                    .and_then(|element| element.static_pad("sink"))
                    .expect("its pad");
                pad.add_probe(gst::PadProbeType::BUFFER, move |pad, info| {
                    if let Some(gst::PadProbeData::Buffer(buffer)) = &info.data {
                        let mut sees = lock(&sees);
                        sees.0.insert(buffer.peek_memory(0).as_ptr() as usize);
                        sees.1 = pad.current_caps().and_then(|caps| {
                            let caps = caps.structure(0)?;
                            let side = |name| caps.get::<i32>(name).ok()?.try_into().ok();
                            Some((side("width")?, side("height")?))
                        });
                    }
                    gst::PadProbeReturn::Ok
                });
                seen
            };
            let (given, taken) = (textures("card-gl"), textures("card-cuda"));
            pipeline
                .set_state(gst::State::Playing)
                .expect("the card's pipeline");
            let ended = pipeline.bus().expect("a bus").timed_pop_filtered(
                gst::ClockTime::from_seconds(20),
                &[gst::MessageType::Eos, gst::MessageType::Error],
            );
            let _ = pipeline.set_state(gst::State::Null);
            assert!(
                ended.is_some_and(|message| message.type_() == gst::MessageType::Eos),
                "{picture:?} didn't get through"
            );
            let (given, taken) = (lock(&given), lock(&taken));
            assert!(
                given.0.is_disjoint(&taken.0),
                "{picture:?}: CUDA had a texture as it came"
            );
            assert!(
                (1..=8).contains(&taken.0.len()),
                "{picture:?}: {} textures for 40 pictures",
                taken.0.len()
            );
            assert_eq!(taken.1, Some(drawn), "{picture:?} drawn out of shape");
        }
    }

    #[test]
    fn the_cards_own_layouts_are_few_enough_to_ask_for() {
        let _gl = lock(&ONE_GL_AT_A_TIME);
        if !cuda_here() {
            return;
        }
        let speed = speed(ScreenQuality::High, true);
        let text = pipeline_text(5, 6, speed, 4, (1920, 1080), false, None, Scaler::Cuda);
        let pipeline = gst::parse_launch(&text)
            .expect("a pipeline")
            .downcast::<gst::Pipeline>()
            .expect("a pipeline");
        let layouts = card_layouts(&pipeline, Scaler::Cuda);
        let _ = pipeline.set_state(gst::State::Null);
        assert!(
            layouts.iter().any(|layout| layout.starts_with("XR24")),
            "{layouts:?}"
        );
        // PipeWire turned down the whole list, of 43 formats and more.
        assert!(
            layouts.len() <= SCREEN_FORMATS.len() * 13,
            "{}",
            layouts.len()
        );
    }

    #[test]
    fn a_still_screen_keeps_sending_and_key_frames_come_often_enough() {
        let text = pipeline_text(
            3,
            4,
            speed(ScreenQuality::Low, false),
            2,
            (1280, 720),
            false,
            None,
            Scaler::Processor,
        );
        assert!(text.contains(&format!("keepalive-time={STILL_EVERY_MS}")));
        assert!(text.contains("keyframe-max-dist=300"));
    }

    #[test]
    fn a_big_screen_is_sent_at_the_speeds_size_its_shape_kept_and_a_small_one_as_it_is() {
        let high = speed(ScreenQuality::High, false);
        assert_eq!(sent_size(Some((3840, 2160)), high), (1920, 1080));
        assert_eq!(sent_size(Some((2560, 1440)), high), (1920, 1080));
        // An ultrawide keeps its shape, and the numbers stay even.
        assert_eq!(sent_size(Some((3440, 1440)), high), (1920, 804));
        assert_eq!(sent_size(Some((1896, 1040)), high), (1896, 1040));
        assert_eq!(sent_size(Some((801, 601)), high), (800, 600));
        // Low quality fits 720p (#732); a small window is still its own size.
        let low = speed(ScreenQuality::Low, false);
        assert_eq!(sent_size(Some((3840, 2160)), low), (1280, 720));
        assert_eq!(sent_size(Some((1920, 1080)), low), (1280, 720));
        assert_eq!(sent_size(Some((801, 601)), low), (800, 600));
        // A portal that doesn't say: the speed's largest, fitted with borders.
        assert_eq!(sent_size(None, high), (1920, 1080));
        assert_eq!(sent_size(None, low), (1280, 720));
        assert_eq!(fit(0, 0, 1920, 1080), (1920, 1080));
    }

    #[test]
    fn the_size_is_asked_for_by_name_never_as_a_range() {
        // A range gave two pixels by two from a portal that scales (2026-10-25).
        let caps = source_caps((1920, 1080));
        assert_eq!(caps, "video/x-raw,width=1920,height=1080,pixel-aspect-ratio=1/1;video/x-raw,pixel-aspect-ratio=1/1");
        assert!(!caps.contains('['));
    }

    #[test]
    fn the_preview_is_small_slow_and_switched_off_until_shown() {
        let text = pipeline_text(
            1,
            2,
            speed(ScreenQuality::Low, false),
            2,
            (1920, 1080),
            true,
            None,
            Scaler::Processor,
        );
        let preview = &text[text.find("queue name=preview").expect("a preview")..];
        // Switched at its start, not with a valve, which stopped the whole share.
        assert!(!text.contains("valve"));
        assert!(preview.contains(&format!("framerate={PREVIEW_FPS}/1")));
        assert!(preview.contains("width=480,height=270"));
        assert!(preview.contains("jpegenc"));
        // A preview that starts hidden doesn't hold the share up.
        assert!(preview.contains("appsink name=pictures sync=false async=false"));
        // Without the preview's elements, a share goes without one.
        assert!(!pipeline_text(
            1,
            2,
            speed(ScreenQuality::Low, false),
            2,
            (1920, 1080),
            false,
            None,
            Scaler::Processor,
        )
        .contains("preview"));
    }

    #[test]
    fn a_share_is_looked_at_small_and_once_a_second_with_its_preview_or_without() {
        for preview in [true, false] {
            let text = pipeline_text(
                1,
                2,
                speed(ScreenQuality::High, false),
                2,
                (1920, 1080),
                preview,
                None,
                Scaler::Processor,
            );
            let looks = &text[text.find("queue name=look ").expect("a look")..];
            assert!(looks.contains("framerate=1/1"));
            assert!(looks.contains("width=160,height=90"));
            assert!(looks.contains("format=RGB"));
            // It holds nothing up, and keeps at most the newest.
            assert!(
                looks.contains("appsink name=looks sync=false async=false max-buffers=1 drop=true")
            );
        }
    }

    /// The look as it runs, on GStreamer's black test picture and its moving
    /// ball, beside the share and its preview as the app runs them: black,
    /// then not, once a second, and the share's frames going out all the
    /// while. Skipped where this computer's GStreamer lacks the elements.
    #[test]
    fn a_black_window_is_seen_black_and_a_moving_one_isnt() {
        use std::sync::atomic::AtomicUsize;
        use std::sync::Mutex;
        use std::time::Duration;
        if gst::init().is_err()
            || !have(&ELEMENTS[1..])
            || !have(&PREVIEW_ELEMENTS)
            || !have(&["videotestsrc"])
        {
            eprintln!("skipped: this GStreamer can't run a share's pipeline");
            return;
        }
        for (pattern, black) in [("black", true), ("ball", false)] {
            let source = format!(
                "videotestsrc is-live=true pattern={pattern} ! video/x-raw,width=640,height=360,framerate=30/1"
            );
            let text = pipeline_from(
                &source,
                speed(ScreenQuality::Low, false),
                2,
                (640, 360),
                true,
                None,
            );
            let seen = Arc::new(Mutex::new(Vec::new()));
            let heard = seen.clone();
            let frames = Arc::new(AtomicUsize::new(0));
            let counted = frames.clone();
            let Ran {
                pipeline, formats, ..
            } = Capture::run(
                &text,
                (640, 360),
                Outlets {
                    frame: move |_| {
                        counted.fetch_add(1, Ordering::Relaxed);
                    },
                    picture: |_| {},
                    looked: move |looked| {
                        heard
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner)
                            .push(looked);
                    },
                    ended: |_| {},
                },
            )
            .expect("the pipeline runs");
            want_vp8(&formats);
            std::thread::sleep(Duration::from_millis(2_500));
            let _ = pipeline.set_state(gst::State::Null);
            let seen = seen
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clone();
            // Once a second: two or three in two and a half, at least one on a busy machine.
            assert!(
                !seen.is_empty() && seen.len() <= 4,
                "{pattern}: looked {} times",
                seen.len()
            );
            assert!(
                seen.iter().all(|&looked| looked == black),
                "{pattern}: {seen:?}"
            );
            let frames = frames.load(Ordering::Relaxed);
            assert!(frames > 20, "{pattern}: the share sent {frames} frames");
        }
    }

    /// A share nobody watches yet makes no frames (#733), and still looks at
    /// the picture once a second: the look is what tells the page the
    /// screen is coming, which it waits 8 seconds for (#1030). Skipped where
    /// this computer's GStreamer lacks the elements.
    #[test]
    fn a_share_nobody_watches_makes_no_frames_and_still_looks() {
        use std::sync::atomic::AtomicUsize;
        use std::time::Duration;
        if gst::init().is_err() || !have(&ELEMENTS[1..]) || !have(&["videotestsrc"]) {
            eprintln!("skipped: this GStreamer can't run a share's pipeline");
            return;
        }
        let source = "videotestsrc is-live=true pattern=ball ! video/x-raw,width=640,height=360,framerate=30/1";
        let text = pipeline_from(
            source,
            speed(ScreenQuality::Low, false),
            2,
            (640, 360),
            false,
            None,
        );
        let frames = Arc::new(AtomicUsize::new(0));
        let looks = Arc::new(AtomicUsize::new(0));
        let (counted, seen) = (frames.clone(), looks.clone());
        let Ran {
            pipeline,
            formats,
            switch,
            watching,
        } = Capture::run(
            &text,
            (640, 360),
            Outlets {
                frame: move |_| {
                    counted.fetch_add(1, Ordering::Relaxed);
                },
                picture: |_| {},
                looked: move |_| {
                    seen.fetch_add(1, Ordering::Relaxed);
                },
                ended: |_| {},
            },
        )
        .expect("the pipeline runs");
        std::thread::sleep(Duration::from_millis(2_500));
        // Stopped as the app's Stop does, so the bus thread ends too.
        let capture = Capture {
            pipeline,
            asker: Asker(formats.into()),
            preview: switch,
            picked: None,
            on_card: None,
        };
        assert!(capture.stop().is_none());
        let until = std::time::Instant::now() + Duration::from_secs(2);
        while !watching.is_finished() && std::time::Instant::now() < until {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(watching.is_finished(), "the bus thread was still waiting");
        assert_eq!(
            frames.load(Ordering::Relaxed),
            0,
            "frames with nobody watching"
        );
        assert!(
            looks.load(Ordering::Relaxed) >= 1,
            "no look with nobody watching"
        );
    }

    /// Original size and Best quality on this computer's card (#1031): 60
    /// frames a second hold, and every frame stays under the biggest the
    /// server takes. Run by hand on a computer with a card that makes them:
    /// `cargo test --lib big_shares_hold -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs a graphics card that encodes H.264 at 4K"]
    fn big_shares_hold_60_fps_on_the_card() {
        use std::sync::atomic::AtomicUsize;
        use std::sync::Mutex;
        use std::time::{Duration, Instant};
        let encoder = h264_encoder().expect("H.264 on the card");
        // Moving bars, and an 8-pixel checkerboard, a hard picture to
        // squeeze: GStreamer makes both quicker than 60 a second at 4K, where
        // its ball makes 39 (measured 2026-12-12).
        for (quality, pattern) in [
            (ScreenQuality::Original, "smpte"),
            (ScreenQuality::Original, "checkers-8"),
            (ScreenQuality::Best, "checkers-8"),
        ] {
            let speed = speed(quality, true);
            let size = (speed.max_width, speed.max_height);
            let speed = speed.fitted(size.0, size.1);
            let source = format!(
                "videotestsrc is-live=true pattern={pattern} horizontal-speed=8 ! video/x-raw,format=I420,width={},height={},framerate=60/1",
                size.0, size.1
            );
            let threads =
                std::thread::available_parallelism().map_or(2, |count| count.get().min(8));
            let text = pipeline_from(&source, speed, threads, size, false, Some(encoder));
            let frames = Arc::new(AtomicUsize::new(0));
            let biggest = Arc::new(Mutex::new((0usize, 0usize)));
            let (counted, sized) = (frames.clone(), biggest.clone());
            let Ran {
                pipeline, formats, ..
            } = Capture::run(
                &text,
                size,
                Outlets {
                    frame: move |frame: Vec<u8>| {
                        counted.fetch_add(1, Ordering::Relaxed);
                        let key = ScreenFrameHead::read(&frame).is_some_and(|head| head.key);
                        let mut held = sized
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        if key {
                            held.0 = held.0.max(frame.len());
                        } else {
                            held.1 = held.1.max(frame.len());
                        }
                    },
                    picture: |_| {},
                    looked: |_| {},
                    ended: |_| {},
                },
            )
            .expect("the pipeline runs");
            for format in &formats {
                format
                    .wanted
                    .store(format.codec == ScreenCodec::Avc1, Ordering::Relaxed);
            }
            std::thread::sleep(Duration::from_secs(2));
            let from = (Instant::now(), frames.load(Ordering::Relaxed));
            std::thread::sleep(Duration::from_secs(5));
            let fps =
                (frames.load(Ordering::Relaxed) - from.1) as f64 / from.0.elapsed().as_secs_f64();
            let _ = pipeline.set_state(gst::State::Null);
            let (key, other) = *biggest
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            eprintln!(
                "{quality:?} {}x{} {pattern}: {fps:.1} fps, biggest key frame {} KB, other {} KB",
                size.0,
                size.1,
                key / 1024,
                other / 1024
            );
            assert!(fps > 57.0, "{quality:?} {pattern}: {fps:.1} fps");
            assert!(key.max(other) < speed.frame_bytes());
        }
    }

    /// Stop ends the thread that watched the share's bus, as the app's Stop
    /// does it. Skipped where this computer's GStreamer lacks the elements.
    #[test]
    fn stopping_a_share_ends_the_thread_that_watched_it() {
        use std::time::{Duration, Instant};
        if gst::init().is_err() || !have(&ELEMENTS[1..]) || !have(&["videotestsrc"]) {
            eprintln!("skipped: this GStreamer can't run a share's pipeline");
            return;
        }
        let source = "videotestsrc is-live=true pattern=ball ! video/x-raw,width=640,height=360,framerate=30/1";
        let text = pipeline_from(
            source,
            speed(ScreenQuality::Low, false),
            2,
            (640, 360),
            false,
            None,
        );
        let Ran {
            pipeline,
            formats,
            switch,
            watching,
        } = Capture::run(
            &text,
            (640, 360),
            Outlets {
                frame: |_| {},
                picture: |_| {},
                looked: |_| {},
                ended: |_| {},
            },
        )
        .expect("the pipeline runs");
        std::thread::sleep(Duration::from_millis(300));
        let capture = Capture {
            pipeline,
            asker: Asker(formats.into()),
            preview: switch,
            picked: None,
            on_card: None,
        };
        assert!(capture.stop().is_none());
        let until = Instant::now() + Duration::from_secs(2);
        while !watching.is_finished() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(watching.is_finished(), "the bus thread was still waiting");
    }

    /// The pipeline as it runs, from GStreamer's moving test picture in
    /// place of the portal's stream: the share's frames and the preview's
    /// pictures counted while the preview is hidden, shown, hidden and shown
    /// again. Skipped where this computer's GStreamer lacks the elements.
    #[test]
    fn hiding_the_preview_keeps_the_share_going_and_showing_it_brings_it_back() {
        use std::sync::atomic::AtomicUsize;
        use std::time::Duration;
        if gst::init().is_err()
            || !have(&ELEMENTS[1..])
            || !have(&PREVIEW_ELEMENTS)
            || !have(&["videotestsrc"])
        {
            eprintln!("skipped: this GStreamer can't run a share's pipeline");
            return;
        }
        let source = "videotestsrc is-live=true pattern=ball ! video/x-raw,width=640,height=360,framerate=30/1";
        let text = pipeline_from(
            source,
            speed(ScreenQuality::Low, false),
            2,
            (640, 360),
            true,
            None,
        );
        let frames = Arc::new(AtomicUsize::new(0));
        let pictures = Arc::new(AtomicUsize::new(0));
        let (counted, shown) = (frames.clone(), pictures.clone());
        let Ran {
            pipeline,
            switch,
            formats,
            ..
        } = Capture::run(
            &text,
            (640, 360),
            Outlets {
                frame: move |_| {
                    counted.fetch_add(1, Ordering::Relaxed);
                },
                picture: move |_| {
                    shown.fetch_add(1, Ordering::Relaxed);
                },
                looked: |_| {},
                ended: |_| {},
            },
        )
        .expect("the pipeline runs");
        want_vp8(&formats);
        let switch = switch.expect("a preview");
        // Over a while, how many frames and pictures came: at 30 and 4 a
        // second, 45 and 6 in a second and a half, held to far less so a
        // busy machine still passes.
        let over = |wait: Duration| {
            let before = (
                frames.load(Ordering::Relaxed),
                pictures.load(Ordering::Relaxed),
            );
            std::thread::sleep(wait);
            (
                frames.load(Ordering::Relaxed) - before.0,
                pictures.load(Ordering::Relaxed) - before.1,
            )
        };
        let wait = Duration::from_millis(1_500);
        let hidden = over(wait);
        assert!(
            hidden.0 > 10,
            "the share ran with the preview hidden: {hidden:?}"
        );
        assert_eq!(hidden.1, 0, "a hidden preview made pictures");
        switch.store(true, Ordering::Relaxed);
        let shown = over(wait);
        assert!(shown.0 > 10 && shown.1 >= 2, "shown: {shown:?}");
        switch.store(false, Ordering::Relaxed);
        let _ = over(Duration::from_millis(300));
        let hidden_again = over(wait);
        // A valve here stopped the whole share (2026-10-25).
        assert!(
            hidden_again.0 > 10,
            "the share stopped when the preview was hidden: {hidden_again:?}"
        );
        assert_eq!(hidden_again.1, 0);
        switch.store(true, Ordering::Relaxed);
        let back = over(wait);
        // And opening it again gave one picture, then none.
        assert!(back.0 > 10 && back.1 >= 2, "shown again: {back:?}");
        let _ = pipeline.set_state(gst::State::Null);
    }

    /// A measurement, not a check (#1056): a share picked from this
    /// session's own portal, as the app runs one, for ten seconds, with what
    /// each step passed on a second.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "opens the desktop's screen picker"]
    async fn measure_a_share_from_the_portal() {
        use std::sync::atomic::AtomicU64;
        let speed = speed(ScreenQuality::High, true);
        // LINGER_MEASURE_PROCESSOR measures the share shrunk on the processor.
        if std::env::var_os("LINGER_MEASURE_PROCESSOR").is_some() {
            CARD_SCALING_FAILED.store(true, Ordering::Relaxed);
        }
        let spare = tokio::task::spawn_blocking(may_scale_on_card)
            .await
            .unwrap();
        println!("card would be tried: {spare}");
        let picked = pick(spare).await.unwrap();
        println!("stream says it is {:?}", picked.size);
        let stamps = Arc::new(Mutex::new(Vec::<(std::time::Instant, u64, usize)>::new()));
        let kept = stamps.clone();
        let outlets = Outlets {
            frame: move |bytes: Vec<u8>| {
                let micros = u64::from_be_bytes(bytes[4..12].try_into().unwrap());
                lock(&kept).push((std::time::Instant::now(), micros, bytes.len()));
            },
            picture: |_| {},
            looked: |_| {},
            ended: |why| println!("ended: {why:?}"),
        };
        let capture = match tokio::task::spawn_blocking(move || {
            Capture::start(picked, speed, false, outlets)
        })
        .await
        .unwrap()
        {
            Ok(capture) => capture,
            Err(failed) => panic!("{}", failed.why),
        };
        println!("shrinks on: {:?}", capture.scaler());
        let mut counts = Vec::new();
        for element in capture.pipeline.iterate_elements().into_iter().flatten() {
            let Some(pad) = element.static_pad("src") else {
                continue;
            };
            let count = Arc::new(AtomicU64::new(0));
            let seen = count.clone();
            pad.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
                seen.fetch_add(1, Ordering::Relaxed);
                gst::PadProbeReturn::Ok
            });
            counts.push((element.name().to_string(), count));
            if element.name() == SCREEN {
                println!(
                    "from the portal: {:?}",
                    pad.current_caps().map(|caps| caps.to_string())
                );
            }
        }
        counts.reverse();
        capture.want(&[ScreenCodec::Avc1]);
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        counts
            .iter()
            .for_each(|(_, count)| count.store(0, Ordering::Relaxed));
        lock(&stamps).clear();
        tokio::time::sleep(std::time::Duration::from_secs(10)).await;
        for (name, count) in &counts {
            println!(
                "{name}: {:.1} a second",
                count.load(Ordering::Relaxed) as f64 / 10.0
            );
        }
        let stamps = std::mem::take(&mut *lock(&stamps));
        let mut gaps: Vec<f64> = stamps
            .windows(2)
            .map(|two| (two[1].1 as f64 - two[0].1 as f64) / 1000.0)
            .collect();
        gaps.sort_by(f64::total_cmp);
        let at = |part: f64| gaps[((gaps.len() - 1) as f64 * part) as usize];
        println!(
            "frames made: {:.1} a second; gaps ms: least {:.1}, middle {:.1}, 95% {:.1}, 99% {:.1}, most {:.1}",
            stamps.len() as f64 / 10.0, at(0.0), at(0.5), at(0.95), at(0.99), at(1.0)
        );
        if let Some(picked) = capture.stop() {
            picked.close().await;
        }
    }
}
