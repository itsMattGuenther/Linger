//! Sharing a screen from the Mac app (#1062, SPEC §4.20): picked in macOS's
//! own picker, captured by ScreenCaptureKit, and encoded in H.264 by the
//! Mac's own encoder, so the picture is never copied on the processor on
//! its way to the socket.
//!
//! - **macOS's own picker** (`SCContentSharingPicker`, macOS 14, the Mac
//!   app's lowest): the system draws it and hands back what was picked as a
//!   filter, a window or a whole screen. Nothing here lists windows or asks
//!   what's in them (hard rule 2): the filter gives pictures, and how big
//!   they are.
//! - **ScreenCaptureKit** shrinks the picture to the share's size itself and
//!   hands it over in the encoder's own format (NV12), at no more than the
//!   share's frame rate. A screen that isn't changing gives nothing new; the
//!   last picture is sent again every `STILL_EVERY_MS`.
//! - **H.264 from VideoToolbox**, the Mac's hardware encoder where it has
//!   one (every Mac that runs macOS 14 does), Apple's software one
//!   otherwise. Its frames go out in the screen socket's shape, as the
//!   other shells' do.
//! - **The computer's sound** comes from the same capture, less everything
//!   Linger itself plays (`excludesCurrentProcessAudio`): the voices and
//!   chimes play from this process. macOS gives sound by program, so a
//!   whole screen sends every program's but Linger's, and one window sends
//!   that window's program's (Matt, 2026-12-14).
//!
//! Threads: ScreenCaptureKit hands each picture and each stretch of sound to
//! a queue of its own; one thread here (`Pump`) encodes, sends a still
//! screen's picture again, and makes the preview and the look for black;
//! VideoToolbox hands back each frame it made on a thread of its own.

use std::ffi::c_void;
use std::ptr::{self, NonNull};
use std::sync::{mpsc, Arc, Condvar, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use block2::RcBlock;
use dispatch2::DispatchQueue;
use linger_core::screen::{ScreenCodec, ScreenQuality};
use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass, Message};
use objc2_core_audio_types::{
    kAudioFormatFlagIsFloat, kAudioFormatFlagIsNonInterleaved, AudioBuffer,
    AudioStreamBasicDescription,
};
use objc2_core_foundation::{
    CFBoolean, CFDictionary, CFMutableData, CFNumber, CFRetained, CFString, CFType,
};
use objc2_core_graphics::CGImage;
use objc2_core_media::{
    kCMTimeInvalid, kCMVideoCodecType_H264, CMAudioFormatDescriptionGetStreamBasicDescription,
    CMBlockBuffer, CMFormatDescription, CMSampleBuffer, CMTime,
    CMVideoFormatDescriptionGetH264ParameterSetAtIndex,
};
use objc2_core_video::{
    kCVPixelBufferIOSurfacePropertiesKey, kCVPixelFormatType_32BGRA,
    kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, CVPixelBuffer, CVPixelBufferCreate,
    CVPixelBufferGetBaseAddress, CVPixelBufferGetBytesPerRow, CVPixelBufferGetHeight,
    CVPixelBufferGetWidth, CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags,
    CVPixelBufferUnlockBaseAddress,
};
use objc2_foundation::{
    NSArray, NSDictionary, NSError, NSNumber, NSObject, NSObjectProtocol, NSOperatingSystemVersion,
    NSProcessInfo, NSString,
};
use objc2_image_io::{kCGImageDestinationLossyCompressionQuality, CGImageDestination};
use objc2_screen_capture_kit::{
    SCContentFilter, SCContentSharingPicker, SCContentSharingPickerConfiguration,
    SCContentSharingPickerMode, SCContentSharingPickerObserver, SCFrameStatus, SCStream,
    SCStreamConfiguration, SCStreamDelegate, SCStreamErrorCode, SCStreamFrameInfoStatus,
    SCStreamOutput, SCStreamOutputType,
};
use objc2_video_toolbox::{
    kVTCompressionPropertyKey_AllowFrameReordering, kVTCompressionPropertyKey_AverageBitRate,
    kVTCompressionPropertyKey_DataRateLimits, kVTCompressionPropertyKey_ExpectedFrameRate,
    kVTCompressionPropertyKey_MaxKeyFrameInterval,
    kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, kVTCompressionPropertyKey_ProfileLevel,
    kVTCompressionPropertyKey_RealTime, kVTEncodeFrameOptionKey_ForceKeyFrame,
    kVTProfileLevel_H264_ConstrainedBaseline_AutoLevel,
    kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder,
    kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder, VTCompressionSession,
    VTCreateCGImageFromCVPixelBuffer, VTEncodeInfoFlags, VTPixelTransferSession,
    VTSessionSetProperty,
};

use super::common::{
    annex_b_from_lengths, fit, looks_black, nal_types, packed, with_parameter_sets, Ended, Outlets,
    Speed, KEYFRAME_EVERY_S, LOOK_FPS, LOOK_HEIGHT, LOOK_WIDTH, PREVIEW_FPS, PREVIEW_HEIGHT,
    PREVIEW_WIDTH, STILL_EVERY_MS,
};

/// The smallest picture sent, as on Windows (`windows.rs`): an encoder has
/// a smallest size, so a tiny window goes out at this size, black around it.
const SMALLEST: (u32, u32) = (320, 180);
/// How long the encoder has to make a frame when asked whether it works.
const TRIAL_FOR: Duration = Duration::from_secs(5);
/// How long the capture has to start, or to stop, before it counts as failed.
const CAPTURE_WAIT: Duration = Duration::from_secs(10);
/// Pictures ScreenCaptureKit keeps ready: a few more than the encoder holds.
const QUEUE_DEPTH: isize = 6;
/// The preview's JPEG quality, 0 to 1: a small copy, looked at in passing.
const PREVIEW_QUALITY: f64 = 0.7;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Why the picker gave nothing.
#[derive(Debug)]
pub enum Refused {
    /// The person closed it.
    Declined,
    /// macOS gave none: its reason, for the log.
    NoScreen(String),
}

/// Why a share couldn't start.
#[derive(Debug)]
pub enum StartFailed {
    /// macOS didn't start the capture: its Screen Recording setting, or the
    /// screen gone. Its reason, for the log.
    Capture(String),
    /// The encoder, or what makes the preview, couldn't be made.
    Encoder(String),
}

impl std::fmt::Display for StartFailed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Capture(why) => write!(f, "the capture: {why}"),
            Self::Encoder(why) => write!(f, "the encoder: {why}"),
        }
    }
}

/// What the person picked: a window or a whole screen, as macOS's filter
/// for it, which says nothing of what's in it.
pub struct Picked(Retained<SCContentFilter>);

// SAFETY: a content filter is an immutable value once the picker has made
// it; it's only read, on whichever thread starts the capture.
unsafe impl Send for Picked {}

/// Whether this Mac shares from here: macOS 14 or later, whose picker this
/// uses, and an H.264 encoder that makes a few frames (found once a run).
/// Asking opens nothing. A share that fails doesn't change it: with no page
/// to share from instead, the next Share tries again.
pub fn available() -> bool {
    static FOUND: OnceLock<bool> = OnceLock::new();
    *FOUND.get_or_init(|| {
        if !at_least_macos_14() {
            eprintln!("linger: screens share from macOS 14 on");
            return false;
        }
        match trial((640, 360), Hardware::Prefer) {
            Ok(()) => true,
            Err(why) => {
                eprintln!("linger: this Mac can't share a screen: {why}");
                false
            }
        }
    })
}

fn at_least_macos_14() -> bool {
    let wanted = NSOperatingSystemVersion {
        majorVersion: 14,
        minorVersion: 0,
        patchVersion: 0,
    };
    NSProcessInfo::processInfo().isOperatingSystemAtLeastVersion(wanted)
}

/// The biggest of Share's options this Mac makes (#1031): Original where its
/// hardware encoder makes a few frames at 4K, Best at 1440p, High otherwise.
/// Found once a run.
pub fn biggest() -> ScreenQuality {
    static FOUND: OnceLock<ScreenQuality> = OnceLock::new();
    if !available() {
        return ScreenQuality::High;
    }
    *FOUND.get_or_init(|| {
        for quality in [ScreenQuality::Original, ScreenQuality::Best] {
            let speed = super::common::speed(quality, true);
            match trial((speed.max_width, speed.max_height), Hardware::Require) {
                Ok(()) => return quality,
                Err(why) => eprintln!("linger: this Mac can't share at {quality:?}: {why}"),
            }
        }
        ScreenQuality::High
    })
}

/// Encode a few frames of a plain grey picture `size` big, as a share would.
fn trial(size: (u32, u32), hardware: Hardware) -> Result<(), String> {
    let (made, frames) = mpsc::channel();
    let failed = made.clone();
    let encoder = Encoder::open(
        size,
        super::common::speed(ScreenQuality::High, true).fitted(size.0, size.1),
        hardware,
        Made {
            frame: Box::new(move |frame| {
                let _ = made.send(Ok(frame));
            }),
            failed: Box::new(move |why| {
                let _ = failed.send(Err(why));
            }),
        },
    )?;
    let picture = Picture::grey(size)?;
    for (at, key) in [(0, true), (33_333, false), (66_666, false)] {
        encoder.encode(&picture, at, key)?;
    }
    encoder.flush();
    match frames.recv_timeout(TRIAL_FOR) {
        Ok(Ok(frame)) if !frame.is_empty() => Ok(()),
        Ok(Ok(_)) => Err("the encoder made an empty frame".into()),
        Ok(Err(why)) => Err(why),
        Err(_) => Err("the encoder made no frame".into()),
    }
}

// ---------------------------------------------------------------------------
// The picker.

/// The picker's observer while it's open, kept alive here: macOS holds it
/// weakly. One at a time.
static PICKING: Mutex<Option<Held<Chooser>>> = Mutex::new(None);

/// An Objective-C object held across threads.
struct Held<T: Message>(Retained<T>);

// SAFETY: a retained Objective-C object, whose retains and releases are safe
// on any thread. A `Held` is used under `PICKING`'s lock, or moved once to
// the main queue, which tells the picker to let go of it (`Chooser::answer`).
unsafe impl<T: Message> Send for Held<T> {}

struct ChooserState {
    answer: Mutex<Option<mpsc::Sender<Result<Picked, Refused>>>>,
}

define_class!(
    /// Hears what the person did with macOS's picker.
    #[unsafe(super(NSObject))]
    #[name = "LingerScreenChooser"]
    #[ivars = ChooserState]
    struct Chooser;

    unsafe impl NSObjectProtocol for Chooser {}

    unsafe impl SCContentSharingPickerObserver for Chooser {
        #[unsafe(method(contentSharingPicker:didCancelForStream:))]
        fn cancelled(&self, _picker: &SCContentSharingPicker, _stream: Option<&SCStream>) {
            self.answer(Err(Refused::Declined));
        }

        #[unsafe(method(contentSharingPicker:didUpdateWithFilter:forStream:))]
        fn picked(
            &self,
            _picker: &SCContentSharingPicker,
            filter: &SCContentFilter,
            _stream: Option<&SCStream>,
        ) {
            self.answer(Ok(Picked(filter.retain())));
        }

        #[unsafe(method(contentSharingPickerStartDidFailWithError:))]
        fn failed(&self, error: &NSError) {
            self.answer(Err(Refused::NoScreen(said(error))));
        }
    }
);

impl Chooser {
    fn new(answer: mpsc::Sender<Result<Picked, Refused>>) -> Retained<Self> {
        let this = Self::alloc().set_ivars(ChooserState {
            answer: Mutex::new(Some(answer)),
        });
        // SAFETY: NSObject's `init`, on a freshly allocated object.
        unsafe { msg_send![super(this), init] }
    }

    /// Answer once, then close the picker, so it stays out of the menu
    /// bar's Control Center until the next Share. Closing waits until
    /// ScreenCaptureKit's call to this observer has returned: taking an
    /// observer out of the picker, or letting go of the last hold on it
    /// (`PICKING`'s: macOS holds it weakly), from inside that call isn't
    /// safe. A newer Share's picker, opened meanwhile, is left open.
    fn answer(&self, answer: Result<Picked, Refused>) {
        let waiting = lock(&self.ivars().answer).take();
        if let Some(waiting) = waiting {
            let _ = waiting.send(answer);
        }
        let this = Held(self.retain());
        DispatchQueue::main().exec_async(move || {
            // SAFETY: the shared picker, and this observer, added by `pick`.
            unsafe {
                let picker = SCContentSharingPicker::sharedPicker();
                picker.removeObserver(ProtocolObject::from_ref(&*this.0));
                let mut held = lock(&PICKING);
                if held
                    .as_ref()
                    .is_some_and(|held| ptr::eq(&*held.0, &*this.0))
                {
                    held.take();
                    picker.setActive(false);
                }
            }
        });
    }
}

/// Open macOS's picker, offering one window or a whole screen, as Windows'
/// does. Answers on `answer` once the person picks or closes it. Called on
/// the main thread, where macOS's windows are asked for.
pub fn pick(answer: mpsc::Sender<Result<Picked, Refused>>) {
    // SAFETY: Apple's shared picker, set up and shown as its documentation
    // says: a configuration, an observer, active, then shown.
    unsafe {
        let picker = SCContentSharingPicker::sharedPicker();
        let config = SCContentSharingPickerConfiguration::new();
        config.setAllowedPickerModes(
            SCContentSharingPickerMode::SingleWindow | SCContentSharingPickerMode::SingleDisplay,
        );
        // What's shared is picked once: to share another, stop and share again.
        config.setAllowsChangingSelectedContent(false);
        picker.setDefaultConfiguration(&config);
        let chooser = Chooser::new(answer);
        picker.addObserver(ProtocolObject::from_ref(&*chooser));
        let before = lock(&PICKING).replace(Held(chooser));
        if let Some(before) = before {
            // An older Share still open: it gives nothing.
            picker.removeObserver(ProtocolObject::from_ref(&*before.0));
        }
        picker.setActive(true);
        picker.present();
    }
}

fn said(error: &NSError) -> String {
    format!("{} ({})", error.localizedDescription(), error.code())
}

// ---------------------------------------------------------------------------
// The encoder.

/// Whether the encoder may be Apple's software one.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Hardware {
    /// The hardware encoder where there is one, Apple's software one otherwise.
    Prefer,
    /// The hardware encoder or none: how big a share the Mac makes (`biggest`).
    Require,
}

/// One of the encoder's settings: its key, and its value.
type Setting<'a> = (&'a CFString, &'a CFType);

/// Where the encoder's frames go, from its own thread.
struct Made {
    frame: Box<dyn Fn(Vec<u8>) + Send + Sync>,
    failed: Box<dyn Fn(String) + Send + Sync>,
}

/// One H.264 encoder at one size.
struct Encoder {
    session: CFRetained<VTCompressionSession>,
    /// What `made_frame` hands frames to: `Arc::into_raw`, taken back once
    /// the session is gone.
    made: *const Made,
    /// "Make this one a key frame", for `VTCompressionSessionEncodeFrame`.
    key: CFRetained<CFDictionary<CFString, CFType>>,
}

// SAFETY: a compression session is used from one thread at a time (the
// pump's), and Apple's encoder calls `made_frame` on its own; `made` is an
// `Arc` of `Send + Sync` parts.
unsafe impl Send for Encoder {}

fn cf_bool(value: bool) -> &'static CFType {
    CFBoolean::new(value)
}

impl Encoder {
    fn open(
        size: (u32, u32),
        speed: Speed,
        hardware: Hardware,
        made: Made,
    ) -> Result<Self, String> {
        let width = i32::try_from(size.0).map_err(|_| "too wide")?;
        let height = i32::try_from(size.1).map_err(|_| "too tall")?;
        let spec_key = match hardware {
            // SAFETY: Apple's constant key.
            Hardware::Prefer => unsafe {
                kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder
            },
            Hardware::Require => unsafe {
                kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder
            },
        };
        let spec = CFDictionary::<CFString, CFType>::from_slices(&[spec_key], &[cf_bool(true)]);
        let made = Arc::into_raw(Arc::new(made));
        let mut session: *mut VTCompressionSession = ptr::null_mut();
        // SAFETY: every pointer is to a local or to `made`, which lives until
        // `Drop` has invalidated the session.
        let status = unsafe {
            VTCompressionSession::create(
                None,
                width,
                height,
                kCMVideoCodecType_H264,
                Some(spec.as_opaque()),
                None,
                None,
                Some(made_frame),
                made.cast_mut().cast(),
                NonNull::from(&mut session),
            )
        };
        let Some(session) = NonNull::new(session).filter(|_| status == 0) else {
            // SAFETY: from `Arc::into_raw` above, and no session holds it.
            drop(unsafe { Arc::from_raw(made) });
            return Err(format!("VideoToolbox gave no H.264 encoder ({status})"));
        };
        // SAFETY: `create` handed over a session we own.
        let session = unsafe { CFRetained::from_raw(session) };
        // SAFETY: Apple's constant key.
        let key_option = unsafe { kVTEncodeFrameOptionKey_ForceKeyFrame };
        let encoder = Self {
            session,
            made,
            key: CFDictionary::from_slices(&[key_option], &[cf_bool(true)]),
        };
        encoder.settings(speed)?;
        Ok(encoder)
    }

    /// The share's settings: in real time, no frame waits for a later one,
    /// at the share's rate and speed, a key frame at least every
    /// `KEYFRAME_EVERY_S`, in the profile the page's own H.264 has
    /// (`presets.ts`, Constrained Baseline).
    fn settings(&self, speed: Speed) -> Result<(), String> {
        let bits = CFNumber::new_i64(i64::from(speed.bits_per_second));
        let fps = CFNumber::new_i32(i32::try_from(speed.fps).unwrap_or(60));
        let gop = CFNumber::new_i32(i32::try_from(speed.fps * KEYFRAME_EVERY_S).unwrap_or(600));
        let gop_seconds = CFNumber::new_i32(i32::try_from(KEYFRAME_EVERY_S).unwrap_or(10));
        // No more than half again the rate in any one second, so a screen
        // that changes all at once doesn't swamp the line.
        let limit_bytes = CFNumber::new_i64(i64::from(speed.bits_per_second) / 8 * 3 / 2);
        let one_second = CFNumber::new_f64(1.0);
        let limits = objc2_core_foundation::CFArray::from_objects(&[&*limit_bytes, &*one_second]);
        // SAFETY: Apple's constant keys and values.
        let (required, optional): (Vec<Setting<'_>>, Vec<Setting<'_>>) = unsafe {
            (
                vec![
                    (kVTCompressionPropertyKey_RealTime, cf_bool(true)),
                    (
                        kVTCompressionPropertyKey_AllowFrameReordering,
                        cf_bool(false),
                    ),
                    (
                        kVTCompressionPropertyKey_ProfileLevel,
                        kVTProfileLevel_H264_ConstrainedBaseline_AutoLevel,
                    ),
                    (kVTCompressionPropertyKey_AverageBitRate, &bits),
                    (kVTCompressionPropertyKey_MaxKeyFrameInterval, &gop),
                ],
                vec![
                    (kVTCompressionPropertyKey_ExpectedFrameRate, &fps),
                    (
                        kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration,
                        &gop_seconds,
                    ),
                    (kVTCompressionPropertyKey_DataRateLimits, &limits),
                ],
            )
        };
        for (key, value) in required {
            // SAFETY: a live session, and a key and value of Apple's own types.
            let status = unsafe { VTSessionSetProperty(&self.session, key, Some(value)) };
            if status != 0 {
                return Err(format!("the encoder refused {key} ({status})"));
            }
        }
        for (key, value) in optional {
            // Not every encoder takes these: a hint, not a requirement.
            // SAFETY: as above.
            let _ = unsafe { VTSessionSetProperty(&self.session, key, Some(value)) };
        }
        // SAFETY: a live session.
        let status = unsafe { self.session.prepare_to_encode_frames() };
        if status != 0 {
            return Err(format!("the encoder didn't get ready ({status})"));
        }
        Ok(())
    }

    /// Hand the encoder `picture`, captured at `micros`, as a key frame if `key`.
    fn encode(&self, picture: &Picture, micros: u64, key: bool) -> Result<(), String> {
        let at = i64::try_from(micros).unwrap_or(i64::MAX);
        // SAFETY: a live session and picture; the time is in microseconds.
        let status = unsafe {
            self.session.encode_frame(
                &picture.0,
                CMTime::new(at, 1_000_000),
                kCMTimeInvalid,
                key.then(|| self.key.as_opaque()),
                ptr::null_mut(),
                ptr::null_mut(),
            )
        };
        if status == 0 {
            Ok(())
        } else {
            Err(format!("the encoder refused a picture ({status})"))
        }
    }

    /// Wait for every frame handed over so far to come out.
    fn flush(&self) {
        // SAFETY: a live session; an invalid time means every frame.
        unsafe {
            let _ = self.session.complete_frames(kCMTimeInvalid);
        }
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        self.flush();
        // SAFETY: a live session, ended here; once it is, nothing calls
        // `made_frame` again, so `made` can go.
        unsafe {
            self.session.invalidate();
            drop(Arc::from_raw(self.made));
        }
    }
}

/// VideoToolbox's call with each frame it made, on its own thread.
unsafe extern "C-unwind" fn made_frame(
    made: *mut c_void,
    _source: *mut c_void,
    status: i32,
    _flags: VTEncodeInfoFlags,
    sample: *mut CMSampleBuffer,
) {
    // SAFETY: the `Made` the session was opened with, alive until it's ended.
    let made = unsafe { &*made.cast_const().cast::<Made>() };
    if status != 0 {
        (made.failed)(format!("the encoder failed ({status})"));
        return;
    }
    // No sample: the encoder dropped that picture, which happens.
    // SAFETY: VideoToolbox's sample, alive for this call.
    let Some(sample) = (unsafe { sample.as_ref() }) else {
        return;
    };
    match annex_b(sample) {
        Some((micros, key, frame)) => (made.frame)(packed(ScreenCodec::Avc1, key, micros, &frame)),
        None => (made.failed)("the encoder made a frame that couldn't be read".into()),
    }
}

/// An encoded frame as the screen socket sends H.264 (PROTOCOL §8): Annex B,
/// a key frame with its SPS and PPS in front. VideoToolbox gives each NAL
/// unit after its length instead, and keeps the parameter sets aside.
fn annex_b(sample: &CMSampleBuffer) -> Option<(u64, bool, Vec<u8>)> {
    // SAFETY: a live sample buffer, read only.
    unsafe {
        let micros = micros_of(sample.presentation_time_stamp())?;
        let data = sample.data_buffer()?;
        let bytes = block_bytes(&data)?;
        let format = sample.format_description()?;
        let (sets, length_bytes) = parameter_sets(&format)?;
        let frame = annex_b_from_lengths(&bytes, length_bytes)?;
        let key = nal_types(&frame).contains(&5);
        let frame = if key {
            with_parameter_sets(&frame, &sets)
        } else {
            frame
        };
        Some((micros, key, frame))
    }
}

/// Every byte of a block buffer.
///
/// # Safety
///
/// `data` is a live block buffer.
unsafe fn block_bytes(data: &CMBlockBuffer) -> Option<Vec<u8>> {
    // SAFETY: as the caller says; the copy goes into a buffer its size.
    unsafe {
        let length = data.data_length();
        let mut bytes = vec![0u8; length];
        let into = NonNull::new(bytes.as_mut_ptr())?.cast();
        (data.copy_data_bytes(0, length, into) == 0).then_some(bytes)
    }
}

/// The SPS and PPS of an H.264 format, in Annex B, and how many bytes each
/// NAL unit's length takes in its frames.
///
/// # Safety
///
/// `format` is a live H.264 format description.
unsafe fn parameter_sets(format: &CMFormatDescription) -> Option<(Vec<u8>, usize)> {
    let mut count = 0usize;
    let mut length_bytes: i32 = 0;
    // SAFETY: the pointers are to locals; nulls ask for no set.
    let status = unsafe {
        CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
            format,
            0,
            ptr::null_mut(),
            ptr::null_mut(),
            &mut count,
            &mut length_bytes,
        )
    };
    if status != 0 {
        return None;
    }
    let mut sets = Vec::new();
    for index in 0..count {
        let mut set: *const u8 = ptr::null();
        let mut size = 0usize;
        // SAFETY: as above; the set is read while `format` is held.
        let status = unsafe {
            CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                format,
                index,
                &mut set,
                &mut size,
                ptr::null_mut(),
                ptr::null_mut(),
            )
        };
        if status != 0 || set.is_null() {
            return None;
        }
        sets.extend_from_slice(&[0, 0, 0, 1]);
        // SAFETY: VideoToolbox says `set` holds `size` bytes.
        sets.extend_from_slice(unsafe { std::slice::from_raw_parts(set, size) });
    }
    Some((sets, usize::try_from(length_bytes).ok()?))
}

/// A time ScreenCaptureKit or VideoToolbox gave, in microseconds: the
/// system's clock since it started, as both the picture and the sound use.
fn micros_of(time: CMTime) -> Option<u64> {
    if time.timescale <= 0 || time.value < 0 {
        return None;
    }
    let micros = i128::from(time.value) * 1_000_000 / i128::from(time.timescale);
    u64::try_from(micros).ok()
}

// ---------------------------------------------------------------------------
// Pictures.

/// A picture, as ScreenCaptureKit gives it or as made here.
struct Picture(CFRetained<CVPixelBuffer>);

// SAFETY: a pixel buffer is shared between threads by retaining it, and
// read here only while locked.
unsafe impl Send for Picture {}

impl Picture {
    /// An empty picture `size` big in `format`, on an IOSurface as
    /// ScreenCaptureKit's are, so the encoder and the scaler read it in place.
    fn new(size: (u32, u32), format: u32) -> Result<Self, String> {
        let empty = CFDictionary::<CFString, CFType>::empty();
        // SAFETY: Apple's constant key.
        let surface_key = unsafe { kCVPixelBufferIOSurfacePropertiesKey };
        let attributes = CFDictionary::<CFString, CFType>::from_slices(&[surface_key], &[&*empty]);
        let mut made: *mut CVPixelBuffer = ptr::null_mut();
        // SAFETY: every pointer is to a local.
        let status = unsafe {
            CVPixelBufferCreate(
                None,
                size.0 as usize,
                size.1 as usize,
                format,
                Some(attributes.as_opaque()),
                NonNull::from(&mut made),
            )
        };
        let made = NonNull::new(made)
            .filter(|_| status == 0)
            .ok_or_else(|| format!("no {}x{} picture ({status})", size.0, size.1))?;
        // SAFETY: `CVPixelBufferCreate` handed over a buffer we own.
        Ok(Self(unsafe { CFRetained::from_raw(made) }))
    }

    /// A plain mid-grey picture in the encoder's format, for its trial.
    fn grey(size: (u32, u32)) -> Result<Self, String> {
        let picture = Self::new(size, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange)?;
        picture.with_bytes(|planes| {
            for (bytes, _) in planes {
                bytes.fill(128);
            }
        })?;
        Ok(picture)
    }

    /// Each plane's bytes and the bytes in each of its rows, while locked.
    fn with_bytes<T>(
        &self,
        read: impl FnOnce(&mut [(&mut [u8], usize)]) -> T,
    ) -> Result<T, String> {
        let buffer: &CVPixelBuffer = &self.0;
        // SAFETY: locked before its memory is read, unlocked after; each
        // plane's span is its rows times the bytes in each.
        unsafe {
            if CVPixelBufferLockBaseAddress(buffer, CVPixelBufferLockFlags(0)) != 0 {
                return Err("the picture couldn't be read".into());
            }
            let planes = objc2_core_video::CVPixelBufferGetPlaneCount(buffer);
            let mut spans = Vec::new();
            if planes == 0 {
                let base = CVPixelBufferGetBaseAddress(buffer).cast::<u8>();
                let row = CVPixelBufferGetBytesPerRow(buffer);
                let rows = CVPixelBufferGetHeight(buffer);
                if !base.is_null() {
                    spans.push((std::slice::from_raw_parts_mut(base, row * rows), row));
                }
            } else {
                for plane in 0..planes {
                    let base = objc2_core_video::CVPixelBufferGetBaseAddressOfPlane(buffer, plane)
                        .cast::<u8>();
                    let row = objc2_core_video::CVPixelBufferGetBytesPerRowOfPlane(buffer, plane);
                    let rows = objc2_core_video::CVPixelBufferGetHeightOfPlane(buffer, plane);
                    if !base.is_null() {
                        spans.push((std::slice::from_raw_parts_mut(base, row * rows), row));
                    }
                }
            }
            let answer = read(&mut spans);
            CVPixelBufferUnlockBaseAddress(buffer, CVPixelBufferLockFlags(0));
            Ok(answer)
        }
    }

    fn size(&self) -> (u32, u32) {
        let width = CVPixelBufferGetWidth(&self.0);
        let height = CVPixelBufferGetHeight(&self.0);
        (
            u32::try_from(width).unwrap_or(0),
            u32::try_from(height).unwrap_or(0),
        )
    }
}

/// A small copy of the share, made on the graphics card: the preview's, or
/// the one looked at for black.
struct Small {
    scaler: CFRetained<VTPixelTransferSession>,
    picture: Picture,
}

// SAFETY: made where the share starts, then used only on the pump's thread.
unsafe impl Send for Small {}

impl Small {
    fn new(size: (u32, u32)) -> Result<Self, String> {
        let mut scaler: *mut VTPixelTransferSession = ptr::null_mut();
        // SAFETY: the pointer is to a local.
        let status = unsafe { VTPixelTransferSession::create(None, NonNull::from(&mut scaler)) };
        let scaler = NonNull::new(scaler)
            .filter(|_| status == 0)
            .ok_or_else(|| format!("no scaler ({status})"))?;
        Ok(Self {
            // SAFETY: `create` handed over a session we own.
            scaler: unsafe { CFRetained::from_raw(scaler) },
            picture: Picture::new(size, kCVPixelFormatType_32BGRA)?,
        })
    }

    /// `from`, shrunk into this one's picture.
    fn copy(&self, from: &Picture) -> Result<&Picture, String> {
        // SAFETY: two live pictures and a live session.
        let status = unsafe { self.scaler.transfer_image(&from.0, &self.picture.0) };
        if status == 0 {
            Ok(&self.picture)
        } else {
            Err(format!("the picture couldn't be shrunk ({status})"))
        }
    }

    /// Whether `from` is black, by the page's own rule (`looks_black`).
    fn black(&self, from: &Picture) -> Result<bool, String> {
        let small = self.copy(from)?;
        let (width, height) = small.size();
        small.with_bytes(|planes| {
            let Some((bytes, row)) = planes.first() else {
                return false;
            };
            let mut rgb = Vec::with_capacity(width as usize * height as usize * 3);
            for line in bytes.chunks(*row).take(height as usize) {
                for pixel in line.as_chunks::<4>().0.iter().take(width as usize) {
                    // BGRA.
                    rgb.extend_from_slice(&[pixel[2], pixel[1], pixel[0]]);
                }
            }
            looks_black(&rgb)
        })
    }

    /// `from` as a small JPEG, for the preview.
    fn jpeg(&self, from: &Picture) -> Result<Vec<u8>, String> {
        let small = self.copy(from)?;
        let mut image: *mut CGImage = ptr::null_mut();
        // SAFETY: a live picture; the pointer is to a local.
        let status =
            unsafe { VTCreateCGImageFromCVPixelBuffer(&small.0, None, NonNull::from(&mut image)) };
        let image = NonNull::new(image)
            .filter(|_| status == 0)
            .ok_or_else(|| format!("no image for the preview ({status})"))?;
        // SAFETY: handed over by VideoToolbox, ours to release.
        let image = unsafe { CFRetained::from_raw(image) };
        let data = CFMutableData::new(None, 0).ok_or("no room for the preview")?;
        let jpeg = CFString::from_static_str("public.jpeg");
        let quality = CFNumber::new_f64(PREVIEW_QUALITY);
        // SAFETY: Apple's constant key.
        let quality_key = unsafe { kCGImageDestinationLossyCompressionQuality };
        let options = CFDictionary::<CFString, CFType>::from_slices(&[quality_key], &[&*quality]);
        // SAFETY: a live image, written once into `data`.
        unsafe {
            let destination =
                CGImageDestination::with_data(&data, &jpeg, 1, None).ok_or("no JPEG writer")?;
            destination.add_image(&image, Some(options.as_opaque()));
            if !destination.finalize() {
                return Err("the preview couldn't be written".into());
            }
        }
        let length = usize::try_from(data.length()).unwrap_or(0);
        // SAFETY: `data` holds `length` bytes from its start.
        Ok(unsafe { std::slice::from_raw_parts(data.byte_ptr(), length) }.to_vec())
    }
}

// ---------------------------------------------------------------------------
// The capture.

/// What the pump is asked to do.
struct Asked {
    /// The newest picture ScreenCaptureKit gave, not encoded yet, and when.
    arrived: Option<(Picture, u64)>,
    key: bool,
    /// Whether somebody watching wants H.264, the one format made here.
    wanted: bool,
    shown: bool,
    stop: bool,
}

struct Shared {
    asked: Mutex<Asked>,
    wake: Condvar,
}

impl Shared {
    fn ask(&self, change: impl FnOnce(&mut Asked)) {
        change(&mut lock(&self.asked));
        self.wake.notify_all();
    }
}

/// How a share ended by itself, said once, and never after it's stopped.
struct Ending(Mutex<Option<Say>>);

/// Says how a share ended.
type Say = Box<dyn Fn(Ended) + Send + Sync>;

impl Ending {
    fn say(&self, ended: Ended) {
        let said = lock(&self.0).take();
        if let Some(say) = said {
            say(ended);
        }
    }

    fn hush(&self) {
        lock(&self.0).take();
    }
}

/// The computer's sound, while the share sends it.
type Heard = Box<dyn FnMut(Vec<u8>) + Send>;

/// Where the computer's sound goes while it's on.
struct SoundTo {
    packets: crate::screen_sound::Packets,
    heard: Heard,
}

/// What ScreenCaptureKit's queues hand pictures and sound to.
struct Taker {
    shared: Arc<Shared>,
    ending: Arc<Ending>,
    /// Where the sound goes while it's on. A share has one capture, so its
    /// sound has one owner (`SoundOn`) at a time.
    sound: Mutex<Option<SoundTo>>,
    /// Held while the sound is turned on or off, so where it goes and
    /// macOS's setting for it change together.
    sound_switch: Mutex<()>,
    /// Stretches of sound macOS handed over while it was on, silent or not:
    /// for the tests, which have nothing playing.
    #[cfg(test)]
    sound_heard: std::sync::atomic::AtomicUsize,
    /// Every stretch of sound macOS handed over, on or not: for the tests.
    #[cfg(test)]
    sound_given: std::sync::atomic::AtomicUsize,
}

impl Taker {
    fn took(&self, sample: &CMSampleBuffer, kind: SCStreamOutputType) {
        if kind == SCStreamOutputType::Screen {
            self.picture(sample);
        } else if kind == SCStreamOutputType::Audio {
            self.heard(sample);
        }
    }

    fn picture(&self, sample: &CMSampleBuffer) {
        match frame_status(sample) {
            Some(status) if status == SCFrameStatus::Complete => {}
            // The window shared closed, or the screen went.
            Some(status) if status == SCFrameStatus::Stopped => {
                self.ending.say(Ended::Gone);
                return;
            }
            // Nothing new (idle), or nothing to see for now (blank, suspended).
            _ => return,
        }
        // SAFETY: a live sample buffer, read only.
        let (picture, micros) = unsafe {
            let Some(picture) = sample.image_buffer() else {
                return;
            };
            let Some(micros) = micros_of(sample.presentation_time_stamp()) else {
                return;
            };
            (Picture(picture), micros)
        };
        self.shared
            .ask(|asked| asked.arrived = Some((picture, micros)));
    }

    fn heard(&self, sample: &CMSampleBuffer) {
        #[cfg(test)]
        self.sound_given
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let mut sound = lock(&self.sound);
        let Some(SoundTo { packets, heard, .. }) = sound.as_mut() else {
            return;
        };
        #[cfg(test)]
        self.sound_heard
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let Some((micros, samples)) = interleaved(sample) else {
            return;
        };
        for packet in packets.push(micros, &samples) {
            heard(packet);
        }
    }

    fn stopped(&self, error: &NSError) {
        let code = error.code();
        let gone = [
            SCStreamErrorCode::UserStopped,
            SCStreamErrorCode::SystemStoppedStream,
            SCStreamErrorCode::NoCaptureSource,
        ]
        .iter()
        .any(|gone| gone.0 == code);
        self.ending.say(if gone {
            Ended::Gone
        } else {
            Ended::Failed(said(error))
        });
    }
}

/// A picture's status, from what ScreenCaptureKit attached to it.
fn frame_status(sample: &CMSampleBuffer) -> Option<SCFrameStatus> {
    // SAFETY: the attachments are an array of dictionaries (CFArray and
    // NSArray are one type), read only while `sample` lives.
    unsafe {
        let attachments = sample.sample_attachments_array(false)?;
        let attachments: &NSArray<NSDictionary<NSString, NSNumber>> =
            &*(CFRetained::as_ptr(&attachments).as_ptr().cast());
        let first = attachments.firstObject()?;
        let status = first.objectForKey(SCStreamFrameInfoStatus)?;
        Some(SCFrameStatus(status.integerValue()))
    }
}

/// A stretch of ScreenCaptureKit's sound as interleaved stereo, 16 bits, and
/// when its first sample was captured. It gives 32-bit floats, a channel
/// after the other.
fn interleaved(sample: &CMSampleBuffer) -> Option<(u64, Vec<i16>)> {
    #[repr(C)]
    struct TwoBuffers {
        count: u32,
        buffers: [AudioBuffer; 2],
    }
    // SAFETY: a live sample buffer; the buffer list is a local the size it
    // says, and its data is read while the block buffer it points into is
    // held, which is released after.
    unsafe {
        let micros = micros_of(sample.presentation_time_stamp())?;
        let format = sample.format_description()?;
        let description: &AudioStreamBasicDescription =
            CMAudioFormatDescriptionGetStreamBasicDescription(&format).as_ref()?;
        if description.mFormatFlags & kAudioFormatFlagIsFloat == 0
            || description.mBitsPerChannel != 32
        {
            return None;
        }
        let mut list = TwoBuffers {
            count: 0,
            buffers: [AudioBuffer {
                mNumberChannels: 0,
                mDataByteSize: 0,
                mData: ptr::null_mut(),
            }; 2],
        };
        let mut block: *mut CMBlockBuffer = ptr::null_mut();
        let status = sample.audio_buffer_list_with_retained_block_buffer(
            ptr::null_mut(),
            (&mut list as *mut TwoBuffers).cast(),
            std::mem::size_of::<TwoBuffers>(),
            None,
            None,
            0,
            &mut block,
        );
        if status != 0 {
            return None;
        }
        let _block = NonNull::new(block).map(|block| CFRetained::from_raw(block));
        let floats = |buffer: &AudioBuffer| -> &[f32] {
            if buffer.mData.is_null() {
                return &[];
            }
            std::slice::from_raw_parts(
                buffer.mData.cast::<f32>(),
                buffer.mDataByteSize as usize / std::mem::size_of::<f32>(),
            )
        };
        let buffers = &list.buffers[..(list.count as usize).min(2)];
        let samples = if description.mFormatFlags & kAudioFormatFlagIsNonInterleaved != 0 {
            match buffers {
                [left, right] => {
                    crate::screen_sound::stereo_from_planes(floats(left), floats(right))
                }
                [only] => crate::screen_sound::stereo_from_planes(floats(only), floats(only)),
                _ => return None,
            }
        } else {
            let channels = description.mChannelsPerFrame as usize;
            crate::screen_sound::stereo_from_interleaved(floats(buffers.first()?), channels)
        };
        Some((micros, samples))
    }
}

define_class!(
    /// ScreenCaptureKit's outlet for a share: its pictures and sound, and
    /// how it stopped.
    #[unsafe(super(NSObject))]
    #[name = "LingerScreenOutput"]
    #[ivars = Arc<Taker>]
    struct Output;

    unsafe impl NSObjectProtocol for Output {}

    unsafe impl SCStreamOutput for Output {
        #[unsafe(method(stream:didOutputSampleBuffer:ofType:))]
        fn did_output(&self, _stream: &SCStream, sample: &CMSampleBuffer, kind: SCStreamOutputType) {
            self.ivars().took(sample, kind);
        }
    }

    unsafe impl SCStreamDelegate for Output {
        #[unsafe(method(stream:didStopWithError:))]
        fn did_stop(&self, _stream: &SCStream, error: &NSError) {
            self.ivars().stopped(error);
        }
    }
);

impl Output {
    fn new(taker: Arc<Taker>) -> Retained<Self> {
        let this = Self::alloc().set_ivars(taker);
        // SAFETY: NSObject's `init`, on a freshly allocated object.
        unsafe { msg_send![super(this), init] }
    }
}

/// Wait for one of ScreenCaptureKit's completions, and say how it went.
fn completed(start: impl FnOnce(&block2::DynBlock<dyn Fn(*mut NSError)>)) -> Result<(), String> {
    let (done, answer) = mpsc::channel();
    let block = RcBlock::new(move |error: *mut NSError| {
        // SAFETY: the error ScreenCaptureKit passed, alive for this call.
        let error = unsafe { error.as_ref() }.map(said);
        let _ = done.send(error);
    });
    start(&block);
    match answer.recv_timeout(CAPTURE_WAIT) {
        Ok(None) => Ok(()),
        Ok(Some(why)) => Err(why),
        Err(_) => Err("macOS didn't answer".into()),
    }
}

/// The stream, its settings, and its outlet.
struct Stream {
    stream: Retained<SCStream>,
    config: Retained<SCStreamConfiguration>,
    output: Retained<Output>,
    /// The queues its pictures and sound come on, held while it runs.
    _queues: (
        dispatch2::DispatchRetained<DispatchQueue>,
        dispatch2::DispatchRetained<DispatchQueue>,
    ),
}

// SAFETY: ScreenCaptureKit's stream is started, updated and stopped from any
// thread, and only those are done with it here.
unsafe impl Send for Stream {}
unsafe impl Sync for Stream {}

/// Turns the computer's sound on for a running share, from another thread.
#[derive(Clone)]
pub struct Sounder {
    stream: Arc<Stream>,
    taker: Arc<Taker>,
}

/// The computer's sound going with the share, its one owner; dropping it
/// stops it.
pub struct SoundOn {
    sounder: Sounder,
}

impl Sounder {
    /// Send the computer's sound, less Linger's own, each 20 ms Opus packet
    /// to `heard` in the socket's shape (PROTOCOL §8).
    ///
    /// # Errors
    ///
    /// Why it couldn't start: it's on already (a share's sound has one
    /// owner, so a second "send it" for the share goes without), no Opus
    /// encoder, or macOS refused the sound.
    pub fn start(&self, heard: impl FnMut(Vec<u8>) + Send + 'static) -> Result<SoundOn, String> {
        let _switch = lock(&self.taker.sound_switch);
        let packets = crate::screen_sound::Packets::new()?;
        {
            let mut sound = lock(&self.taker.sound);
            if sound.is_some() {
                return Err("the sound is on for this share already".into());
            }
            *sound = Some(SoundTo {
                packets,
                heard: Box::new(heard),
            });
        }
        // SAFETY: the stream's own settings, changed and handed back.
        let updated = unsafe {
            self.stream.config.setCapturesAudio(true);
            completed(|done| {
                self.stream
                    .stream
                    .updateConfiguration_completionHandler(&self.stream.config, Some(done));
            })
        };
        if let Err(why) = updated {
            lock(&self.taker.sound).take();
            self.capture_off();
            return Err(why);
        }
        Ok(SoundOn {
            sounder: self.clone(),
        })
    }

    /// Tell macOS to stop capturing the sound, so nothing is taken that
    /// isn't sent. A stream already stopped turns it down; nothing waits on
    /// the answer. Called with `sound_switch` held.
    fn capture_off(&self) {
        // SAFETY: the stream's own settings, changed and handed back.
        unsafe {
            self.stream.config.setCapturesAudio(false);
            self.stream
                .stream
                .updateConfiguration_completionHandler(&self.stream.config, None);
        }
    }
}

impl Drop for SoundOn {
    fn drop(&mut self) {
        let _switch = lock(&self.sounder.taker.sound_switch);
        lock(&self.sounder.taker.sound).take();
        self.sounder.capture_off();
    }
}

/// Asks a running share for H.264 and for key frames, from any thread.
#[derive(Clone)]
pub struct Asker(Arc<Shared>);

impl Asker {
    /// Encode while somebody watching wants H.264; started again, it begins
    /// with a key frame.
    pub fn want(&self, codecs: &[ScreenCodec]) {
        let wanted = codecs.contains(&ScreenCodec::Avc1);
        self.0.ask(|asked| {
            if wanted && !asked.wanted {
                asked.key = true;
            }
            asked.wanted = wanted;
        });
    }

    /// Make the next frame a key frame.
    pub fn keyframe(&self, codec: Option<ScreenCodec>) {
        if codec.is_none_or(|codec| codec == ScreenCodec::Avc1) {
            self.0.ask(|asked| asked.key = true);
        }
    }
}

/// A share from the shell, running.
pub struct Capture {
    shared: Arc<Shared>,
    ending: Arc<Ending>,
    taker: Arc<Taker>,
    stream: Option<Arc<Stream>>,
    pump: Option<std::thread::JoinHandle<()>>,
}

impl Capture {
    /// Share what was `picked` at `speed`: frames go to `outlets.frame` once
    /// `want` asks for H.264, the preview's pictures while it's `shown`.
    /// Answers once the capture runs, or why it couldn't start.
    pub fn start<F, P, L, E>(
        picked: Picked,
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
        let size = sent_size(&picked.0, speed);
        let speed = speed.fitted(size.0, size.1);
        let shared = Arc::new(Shared {
            asked: Mutex::new(Asked {
                arrived: None,
                key: false,
                wanted: false,
                shown,
                stop: false,
            }),
            wake: Condvar::new(),
        });
        let ending = Arc::new(Ending(Mutex::new(Some(Box::new(outlets.ended)))));
        let encoder = {
            let ending = ending.clone();
            Encoder::open(
                size,
                speed,
                Hardware::Prefer,
                Made {
                    frame: Box::new(outlets.frame),
                    failed: Box::new(move |why| ending.say(Ended::Failed(why))),
                },
            )
            .map_err(StartFailed::Encoder)?
        };
        let preview = Small::new(fit(size.0, size.1, PREVIEW_WIDTH, PREVIEW_HEIGHT))
            .map_err(StartFailed::Encoder)?;
        let look = Small::new(fit(size.0, size.1, LOOK_WIDTH, LOOK_HEIGHT))
            .map_err(StartFailed::Encoder)?;
        let taker = Arc::new(Taker {
            shared: shared.clone(),
            ending: ending.clone(),
            sound: Mutex::new(None),
            sound_switch: Mutex::new(()),
            #[cfg(test)]
            sound_heard: std::sync::atomic::AtomicUsize::new(0),
            #[cfg(test)]
            sound_given: std::sync::atomic::AtomicUsize::new(0),
        });
        let stream =
            Arc::new(open_stream(&picked.0, size, speed, &taker).map_err(StartFailed::Capture)?);
        let pump = Pump {
            encoder,
            preview,
            look,
            last: None,
            clock: Clock::default(),
        };
        let thread = std::thread::Builder::new()
            .name("linger-screen".into())
            .spawn({
                let shared = shared.clone();
                let ending = ending.clone();
                let picture = outlets.picture;
                let looked = outlets.looked;
                move || pump.run(&shared, &ending, &picture, &looked)
            })
            .map_err(|error| StartFailed::Encoder(format!("no thread: {error}")))?;
        let mut capture = Self {
            shared,
            ending,
            taker,
            stream: Some(stream.clone()),
            pump: Some(thread),
        };
        // SAFETY: a stream set up by `open_stream`, started once.
        let started = completed(|done| unsafe {
            stream.stream.startCaptureWithCompletionHandler(Some(done))
        });
        if let Err(why) = started {
            capture.halt();
            return Err(StartFailed::Capture(why));
        }
        Ok(capture)
    }

    /// The formats it makes: H.264 alone.
    pub fn formats(&self) -> Vec<ScreenCodec> {
        vec![ScreenCodec::Avc1]
    }

    /// Encode while somebody watching wants H.264, as the page says while it
    /// sends the share itself; started again, it begins with a key frame.
    pub fn want(&self, codecs: &[ScreenCodec]) {
        self.asker().want(codecs);
    }

    /// Make the next frame a key frame, when the page's watchers ask for one
    /// while it sends the share itself.
    pub fn keyframe(&self, codec: Option<ScreenCodec>) {
        self.asker().keyframe(codec);
    }

    /// What asks the share for formats and key frames from the screen
    /// socket the shell sends on (`sender.rs`).
    pub fn asker(&self) -> Asker {
        Asker(self.shared.clone())
    }

    /// What turns the computer's sound on for this share (`screen_share_send`).
    pub fn sounder(&self) -> Option<Sounder> {
        self.stream.as_ref().map(|stream| Sounder {
            stream: stream.clone(),
            taker: self.taker.clone(),
        })
    }

    /// Show the preview or hide it. Hidden, none of its pictures are made.
    pub fn show_preview(&self, shown: bool) {
        self.shared.ask(|asked| asked.shown = shown);
    }

    /// Stop: the capture, which takes macOS's "sharing" mark away, and the
    /// encoder and its thread. Says nothing of how it ended.
    pub fn stop(mut self) {
        self.halt();
    }

    fn halt(&mut self) {
        self.ending.hush();
        lock(&self.taker.sound).take();
        if let Some(stream) = self.stream.take() {
            // SAFETY: a running stream, stopped once.
            let stopped = completed(|done| unsafe {
                stream.stream.stopCaptureWithCompletionHandler(Some(done))
            });
            if let Err(why) = stopped {
                eprintln!("linger: the screen capture didn't stop cleanly: {why}");
            }
            // SAFETY: the outlet added in `open_stream`.
            unsafe {
                let output = ProtocolObject::from_ref(&*stream.output);
                let _ = stream
                    .stream
                    .removeStreamOutput_type_error(output, SCStreamOutputType::Screen);
                let _ = stream
                    .stream
                    .removeStreamOutput_type_error(output, SCStreamOutputType::Audio);
            }
        }
        self.shared.ask(|asked| asked.stop = true);
        if let Some(pump) = self.pump.take() {
            let _ = pump.join();
        }
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        self.halt();
    }
}

/// The size a share of what was picked is sent at: fitted to the speed's
/// largest, its shape kept, never bigger, and never smaller than `SMALLEST`.
fn sent_size(filter: &SCContentFilter, speed: Speed) -> (u32, u32) {
    // SAFETY: a live filter, read only. Both are macOS 14's, the app's lowest.
    let (rect, scale) = unsafe { (filter.contentRect(), filter.pointPixelScale()) };
    let pixels = |points: f64| -> u32 {
        let pixels = (points * f64::from(scale)).round();
        if pixels.is_finite() && pixels > 0.0 && pixels < f64::from(u32::MAX) {
            // In range: checked just above.
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            {
                pixels as u32
            }
        } else {
            0
        }
    };
    let (width, height) = fit(
        pixels(rect.size.width),
        pixels(rect.size.height),
        speed.max_width,
        speed.max_height,
    );
    (width.max(SMALLEST.0), height.max(SMALLEST.1))
}

/// ScreenCaptureKit's stream for `filter`, at `size` and the share's rate,
/// in the encoder's format, with the pointer, its sound off until a share
/// sends it (`Sounder`), and never Linger's own sound.
fn open_stream(
    filter: &SCContentFilter,
    size: (u32, u32),
    speed: Speed,
    taker: &Arc<Taker>,
) -> Result<Stream, String> {
    let output = Output::new(taker.clone());
    let pictures = DispatchQueue::new("im.linger.screen.pictures", None);
    let sound = DispatchQueue::new("im.linger.screen.sound", None);
    // SAFETY: a fresh configuration and stream, set up before it starts, as
    // ScreenCaptureKit's documentation does.
    unsafe {
        let config = SCStreamConfiguration::new();
        config.setWidth(size.0 as usize);
        config.setHeight(size.1 as usize);
        config.setPixelFormat(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange);
        config.setMinimumFrameInterval(CMTime::new(1, i32::try_from(speed.fps).unwrap_or(60)));
        config.setQueueDepth(QUEUE_DEPTH);
        config.setShowsCursor(true);
        config.setCapturesAudio(false);
        config.setExcludesCurrentProcessAudio(true);
        config.setSampleRate(48_000);
        config.setChannelCount(2);
        let stream = SCStream::initWithFilter_configuration_delegate(
            SCStream::alloc(),
            filter,
            &config,
            Some(ProtocolObject::from_ref(&*output)),
        );
        let outlet = ProtocolObject::from_ref(&*output);
        stream
            .addStreamOutput_type_sampleHandlerQueue_error(
                outlet,
                SCStreamOutputType::Screen,
                Some(&pictures),
            )
            .map_err(|error| said(&error))?;
        stream
            .addStreamOutput_type_sampleHandlerQueue_error(
                outlet,
                SCStreamOutputType::Audio,
                Some(&sound),
            )
            .map_err(|error| said(&error))?;
        Ok(Stream {
            stream,
            config,
            output,
            _queues: (pictures, sound),
        })
    }
}

/// The capture's clock, in microseconds: macOS's time for each picture, and,
/// for a picture sent again on a still screen, the time since the last, on
/// the same clock.
#[derive(Default)]
struct Clock {
    since: Option<(u64, Instant)>,
    last: u64,
}

impl Clock {
    fn captured(&mut self, micros: u64) -> u64 {
        self.since = Some((micros, Instant::now()));
        self.last = micros.max(self.last + 1);
        self.last
    }

    fn now(&mut self) -> u64 {
        let now = self.since.map_or(0, |(micros, at)| {
            micros + u64::try_from(at.elapsed().as_micros()).unwrap_or(0)
        });
        self.last = now.max(self.last + 1);
        self.last
    }
}

/// The pump's thread: the encoder, a still screen's picture sent again, and
/// the preview and the look for black.
struct Pump {
    encoder: Encoder,
    preview: Small,
    look: Small,
    /// The last picture, and when it was last sent.
    last: Option<(Picture, Instant)>,
    clock: Clock,
}

impl Pump {
    fn run(
        mut self,
        shared: &Shared,
        ending: &Ending,
        picture: &(impl Fn(Vec<u8>) + Send + Sync),
        looked: &(impl Fn(bool) + Send + Sync),
    ) {
        let still = Duration::from_millis(u64::from(STILL_EVERY_MS));
        let preview_every = Duration::from_millis(1000 / u64::from(PREVIEW_FPS));
        let look_every = Duration::from_millis(1000 / u64::from(LOOK_FPS));
        let mut next_picture = Instant::now();
        let mut next_look = Instant::now();
        loop {
            let (arrived, key, wanted, shown) = {
                let mut asked = lock(&shared.asked);
                loop {
                    if asked.stop {
                        return;
                    }
                    let now = Instant::now();
                    let resend = self.last.as_ref().map(|(_, sent)| *sent + still);
                    let has_picture = self.last.is_some();
                    let wake = [
                        resend,
                        has_picture.then_some(next_look),
                        (has_picture && asked.shown).then_some(next_picture),
                    ]
                    .into_iter()
                    .flatten()
                    .min();
                    if asked.arrived.is_some() || wake.is_some_and(|at| at <= now) {
                        break;
                    }
                    let wait = wake.map_or(Duration::from_secs(1), |at| at - now);
                    asked = shared
                        .wake
                        .wait_timeout(asked, wait)
                        .unwrap_or_else(PoisonError::into_inner)
                        .0;
                }
                let key = std::mem::take(&mut asked.key);
                (asked.arrived.take(), key, asked.wanted, asked.shown)
            };
            let now = Instant::now();
            let sent = match arrived {
                Some((new, micros)) => {
                    let micros = self.clock.captured(micros);
                    let sent = !wanted || self.encoder.encode(&new, micros, key).is_ok();
                    self.last = Some((new, now));
                    sent
                }
                None => match self.last.as_mut() {
                    Some((last, sent_at)) if now >= *sent_at + still => {
                        *sent_at = now;
                        let micros = self.clock.now();
                        !wanted || self.encoder.encode(last, micros, key).is_ok()
                    }
                    _ => {
                        if key {
                            // Asked for with nothing to send: the next picture.
                            shared.ask(|asked| asked.key = true);
                        }
                        true
                    }
                },
            };
            if !sent {
                ending.say(Ended::Failed("the encoder refused a picture".into()));
                return;
            }
            let Some((last, _)) = self.last.as_ref() else {
                continue;
            };
            if shown && now >= next_picture {
                next_picture = now + preview_every;
                match self.preview.jpeg(last) {
                    Ok(jpeg) => picture(jpeg),
                    Err(why) => eprintln!("linger: no preview: {why}"),
                }
            }
            if now >= next_look {
                next_look = now + look_every;
                if let Ok(black) = self.look.black(last) {
                    looked(black);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Frames made from plain pictures, as a share makes them: each in the
    /// socket's shape, the first a key frame with its parameter sets in
    /// front, the rest not. VideoToolbox is on every Mac, so this runs on
    /// GitHub's, which has Apple's software encoder if no hardware one.
    #[test]
    fn the_encoder_makes_frames_a_watcher_can_start_from() {
        if !at_least_macos_14() {
            eprintln!("skipped: before macOS 14");
            return;
        }
        let (made, frames) = mpsc::channel();
        let speed = super::super::common::speed(ScreenQuality::High, true).fitted(1280, 720);
        let encoder = Encoder::open(
            (1280, 720),
            speed,
            Hardware::Prefer,
            Made {
                frame: Box::new(move |frame| {
                    let _ = made.send(frame);
                }),
                failed: Box::new(|why| panic!("the encoder failed: {why}")),
            },
        )
        .expect("an encoder");
        let picture = Picture::grey((1280, 720)).expect("a picture");
        for index in 0..10u64 {
            encoder
                .encode(&picture, index * 16_667, index == 0 || index == 6)
                .expect("encoded");
        }
        encoder.flush();
        drop(encoder);
        let frames: Vec<Vec<u8>> = frames.try_iter().collect();
        assert!(frames.len() >= 8, "only {} frames came out", frames.len());
        let read = |frame: &[u8]| {
            let head = linger_core::screen::ScreenFrameHead::read(frame).expect("a header");
            let body = &frame[linger_core::screen::SCREEN_FRAME_HEADER_BYTES..];
            (head, nal_types(body))
        };
        let (head, types) = read(&frames[0]);
        assert_eq!(head.codec, ScreenCodec::Avc1);
        assert!(head.key, "the first frame is a key frame");
        assert!(
            types.contains(&7) && types.contains(&8) && types.contains(&5),
            "a key frame carries SPS, PPS and its picture: {types:?}"
        );
        let (head, types) = read(&frames[1]);
        assert!(!head.key, "the second isn't a key frame");
        assert!(!types.contains(&5), "{types:?}");
        assert!(
            frames.iter().skip(1).any(|frame| read(frame).0.key),
            "a key frame asked for partway comes"
        );
    }

    #[test]
    fn a_plain_picture_is_found_black_or_not() {
        if !at_least_macos_14() {
            return;
        }
        let look = Small::new((LOOK_WIDTH, LOOK_HEIGHT)).expect("a scaler");
        let black = Picture::new((640, 360), kCVPixelFormatType_32BGRA).expect("a picture");
        black
            .with_bytes(|planes| {
                for (bytes, _) in planes.iter_mut() {
                    bytes.fill(0);
                }
            })
            .expect("written");
        assert!(look.black(&black).expect("looked"));
        let white = Picture::new((640, 360), kCVPixelFormatType_32BGRA).expect("a picture");
        white
            .with_bytes(|planes| {
                for (bytes, _) in planes.iter_mut() {
                    bytes.fill(255);
                }
            })
            .expect("written");
        assert!(!look.black(&white).expect("looked"));
        let preview = Small::new((PREVIEW_WIDTH, PREVIEW_HEIGHT)).expect("a scaler");
        let jpeg = preview.jpeg(&white).expect("a preview");
        assert_eq!(&jpeg[..2], &[0xff, 0xd8], "a JPEG");
    }

    /// The whole path on GitHub's Mac: a screen captured by ScreenCaptureKit,
    /// encoded, and handed over in the socket's shape, with the preview and
    /// the look. A test can't press macOS's picker, so it shares the first
    /// screen macOS offers this process without asking anybody (which names
    /// no window). Where macOS won't let this process capture at all, it
    /// says so and stops: GitHub's Mac may not allow it.
    #[test]
    fn a_screen_is_captured_encoded_and_handed_over() {
        if !at_least_macos_14() {
            return;
        }
        let Some(filter) = first_screen() else {
            eprintln!("skipped: macOS offers this process no screen to capture");
            return;
        };
        let (frames_in, frames) = mpsc::channel();
        let (pictures_in, pictures) = mpsc::channel();
        let (looks_in, looks) = mpsc::channel();
        let (ended_in, ended) = mpsc::channel();
        let outlets = Outlets {
            frame: move |frame: Vec<u8>| {
                let _ = frames_in.send(frame);
            },
            picture: move |picture: Vec<u8>| {
                let _ = pictures_in.send(picture);
            },
            looked: move |black: bool| {
                let _ = looks_in.send(black);
            },
            ended: move |ended: Ended| {
                let _ = ended_in.send(format!("{ended:?}"));
            },
        };
        let speed = super::super::common::speed(ScreenQuality::Low, true);
        let capture = match Capture::start(Picked(filter), speed, true, outlets) {
            Ok(capture) => capture,
            Err(why) => {
                eprintln!("skipped: GitHub's Mac didn't let the capture start: {why}");
                return;
            }
        };
        capture.want(&[ScreenCodec::Avc1]);
        let first = frames
            .recv_timeout(Duration::from_secs(15))
            .expect("a frame within 15 seconds");
        let head = linger_core::screen::ScreenFrameHead::read(&first).expect("a header");
        assert!(head.key, "the first frame sent is a key frame");
        let more = frames
            .recv_timeout(Duration::from_secs(5))
            .expect("another frame");
        assert!(!more.is_empty());
        let preview = pictures
            .recv_timeout(Duration::from_secs(5))
            .expect("a preview");
        assert_eq!(&preview[..2], &[0xff, 0xd8]);
        looks
            .recv_timeout(Duration::from_secs(5))
            .expect("a look for black");
        // The sound, turned on partway as a share turns it on: how many
        // stretches macOS handed over in two seconds, and how many packets
        // came of them, for the log. Silence makes no packets, and nothing
        // plays on GitHub's Mac; and none at all may mean no sound device
        // there, so neither is held to a number.
        let sounder = capture.sounder().expect("a sounder");
        let (packets_in, packets) = mpsc::channel();
        match sounder.start(move |packet| {
            let _ = packets_in.send(packet);
        }) {
            Ok(sound) => {
                std::thread::sleep(Duration::from_secs(2));
                let sent: Vec<Vec<u8>> = packets.try_iter().collect();
                let heard = capture
                    .taker
                    .sound_heard
                    .load(std::sync::atomic::Ordering::Relaxed);
                eprintln!(
                    "note: {heard} stretches of the computer's sound and {} packets in 2 s",
                    sent.len()
                );
                if let Some(first) = sent.first() {
                    let head = linger_core::screen::ScreenSoundHead::read(first);
                    assert!(head.is_some(), "a sound packet in the socket's shape");
                }
                // One owner: turning it on again while it's on is refused,
                // and the first still goes.
                assert!(sounder.start(|_packet| {}).is_err(), "on twice");
                assert!(lock(&capture.taker.sound).is_some(), "the first still on");
                drop(sound);
                assert!(lock(&capture.taker.sound).is_none(), "off with its owner");
                // And macOS stops handing it over, where it handed any over:
                // a quiet second, within a few.
                let given = || {
                    capture
                        .taker
                        .sound_given
                        .load(std::sync::atomic::Ordering::Relaxed)
                };
                if heard > 0 {
                    let deadline = Instant::now() + Duration::from_secs(6);
                    let mut last = given();
                    loop {
                        std::thread::sleep(Duration::from_secs(1));
                        let now = given();
                        if now == last {
                            break;
                        }
                        assert!(
                            Instant::now() < deadline,
                            "macOS still captures the sound 6 s after it's off"
                        );
                        last = now;
                    }
                } else {
                    eprintln!("note: no sound came here, so its stopping can't be seen");
                }
            }
            Err(why) => eprintln!("note: the computer's sound didn't start here: {why}"),
        }
        capture.stop();
        assert!(ended.try_recv().is_err(), "a stop says nothing");
    }

    /// The first screen macOS offers this process without anybody's
    /// permission, as a filter: no window is named or listed.
    fn first_screen() -> Option<Retained<SCContentFilter>> {
        use objc2_screen_capture_kit::{SCShareableContent, SCWindow};
        let (found, answer) = mpsc::channel();
        let block = RcBlock::new(
            move |content: *mut objc2_screen_capture_kit::SCShareableContent,
                  _error: *mut NSError| {
                // SAFETY: what ScreenCaptureKit passed, alive for this call.
                let display = unsafe { content.as_ref() }
                    .and_then(|content| unsafe { content.displays() }.firstObject());
                let _ = found.send(display.map(Held));
            },
        );
        // SAFETY: ScreenCaptureKit's own call, answered on its queue.
        unsafe {
            SCShareableContent::getCurrentProcessShareableContentWithCompletionHandler(&block)
        };
        let display = answer.recv_timeout(CAPTURE_WAIT).ok()??;
        let none: Retained<NSArray<SCWindow>> = NSArray::new();
        // SAFETY: a display macOS offered, and no window left out.
        Some(unsafe {
            SCContentFilter::initWithDisplay_excludingWindows(
                SCContentFilter::alloc(),
                &display.0,
                &none,
            )
        })
    }
}
