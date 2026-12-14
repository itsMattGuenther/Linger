//! What sharing a screen from the shell is the same for on Linux, Windows
//! and the Mac (#360, #1030, #1062): the four options, the sizes of what's sent, of the
//! preview and of the look for black, how a frame is packed for the screen
//! socket, and where a share's output goes.

use linger_core::screen::{ScreenCodec, ScreenFrameHead, ScreenQuality};

/// One option's settings, as `presets.ts` has them for the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Speed {
    pub quality: ScreenQuality,
    pub fps: u32,
    /// What the encoder aims for: the option's own rate until the picture's
    /// size is known (`fitted`), then the rate for that size.
    pub bits_per_second: u32,
    /// The largest picture sent, as for the page's shares.
    pub max_width: u32,
    pub max_height: u32,
    /// libvpx's speed for real time: higher is less work for a little less
    /// sharpness. A 60 fps share does twice the frames in the same time.
    pub effort: i32,
    /// The server says the options it allows (`screen_quality`, #1031): one
    /// that does takes High at its newer rate, and Best and Original at all.
    pub newer: bool,
}

/// An option's settings (SPEC §4.20), on a server that says what it allows
/// (`newer`) or one from before.
pub fn speed(quality: ScreenQuality, newer: bool) -> Speed {
    let (fps, max_width, max_height, effort) = match quality {
        ScreenQuality::Low => (30, 1280, 720, 8),
        ScreenQuality::High => (60, 1920, 1080, 12),
        ScreenQuality::Best => (60, 2560, 1440, 12),
        ScreenQuality::Original => (60, 3840, 2160, 12),
    };
    Speed {
        quality,
        fps,
        bits_per_second: bits_for(fps, max_width, max_height, newer),
        max_width,
        max_height,
        effort,
        newer,
    }
}

/// What a picture `width` by `height` at `fps` is sent at (#1031), by its
/// size and not the option's name, so a 1080p screen shared at Original
/// size isn't sent at 4K's rate: 2.5 Mbit/s at 30 frames a second; at 60,
/// 8 Mbit/s up to 1080p (6 to a server from before, as then), 12 up to
/// 1440p, and 20 past it. In H.264; `presets.ts` has the page's copy.
pub fn bits_for(fps: u32, width: u32, height: u32, newer: bool) -> u32 {
    if fps <= 30 {
        return 2_500_000;
    }
    let pixels = u64::from(width) * u64::from(height);
    if pixels <= 1920 * 1080 {
        if newer {
            8_000_000
        } else {
            6_000_000
        }
    } else if pixels <= 2560 * 1440 {
        12_000_000
    } else {
        20_000_000
    }
}

impl Speed {
    /// These settings for a picture sent `width` by `height`.
    #[must_use]
    pub fn fitted(self, width: u32, height: u32) -> Self {
        Self {
            bits_per_second: bits_for(self.fps, width, height, self.newer),
            ..self
        }
    }

    /// What AV1 aims for (#1032): two thirds of H.264's rate, about the
    /// same picture from a card's AV1 encoder.
    // AV1 is made on Linux and Windows only (#1032).
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn av1_bits(self) -> u32 {
        self.bits_per_second / 3 * 2
    }

    /// Whether this option's frames are the bigger ones Best and Original
    /// send, which only a server that says it allows them takes.
    pub fn big(self) -> bool {
        self.quality >= ScreenQuality::Best
    }

    /// The biggest frame sent (PROTOCOL §8): today's 1 MiB at Low and High,
    /// which every server takes, and Best's and Original's own.
    // Sent by the Windows and Mac shells themselves (`screen_shell.rs`,
    // #1030, #1062).
    #[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
    pub fn frame_bytes(self) -> usize {
        if self.big() {
            self.quality.ceiling().frame_bytes
        } else {
            ScreenQuality::High.ceiling().frame_bytes
        }
    }

    /// How much may wait to go on the screen socket before the share skips
    /// to a key frame (`share.ts`'s `mostWaiting`): about two seconds at
    /// High, and room for a few of Best's and Original's bigger key frames.
    // Sent by the Windows and Mac shells themselves (`screen_shell.rs`,
    // #1030, #1062).
    #[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
    pub fn most_waiting(self) -> usize {
        if self.big() {
            6_000_000
        } else {
            super::sender::MOST_WAITING
        }
    }
}

/// The preview: your own small copy of what's sent, beside Stop, a few
/// times a second (`client/src/next/app/screen/SharingBox.tsx`).
pub const PREVIEW_WIDTH: u32 = 480;
pub const PREVIEW_HEIGHT: u32 = 270;
pub const PREVIEW_FPS: u32 = 4;
/// A share, looked at once a second for whether it has gone black, at a
/// small size, as the page looks at its own (`client/src/lib/screen/black.ts`,
/// which has why): a slide show runs in a window of its own, and a shared
/// window comes out black.
pub const LOOK_WIDTH: u32 = 160;
pub const LOOK_HEIGHT: u32 = 90;
pub const LOOK_FPS: u32 = 1;
/// The brightest a black picture's pixel is, out of 255, in its brightest
/// of red, green and blue: a capture's black can come through a little above 0.
pub const BLACK_LEVEL: u8 = 24;

/// Whether a picture, as RGB, three bytes a pixel, is black: no pixel's
/// red, green or blue above `BLACK_LEVEL`, but one pixel in a thousand, for
/// a pointer over it. The page's own rule (`looksBlack` in `black.ts`), so
/// a dark blue slide is black on neither: brightness alone counts a deep
/// blue as black, and a near-black grey as not.
pub fn looks_black(rgb: &[u8]) -> bool {
    let pixels = rgb.len() / 3;
    if pixels == 0 {
        return false;
    }
    let allowed = pixels / 1000;
    rgb.as_chunks::<3>()
        .0
        .iter()
        .filter(|pixel| pixel.iter().any(|&value| value > BLACK_LEVEL))
        .count()
        <= allowed
}

/// `width` by `height` made to fit `most_width` by `most_height`, its shape
/// kept, never made bigger, in even numbers (I420 halves both). As
/// `fitWithin` in `presets.ts`.
pub fn fit(width: u32, height: u32, most_width: u32, most_height: u32) -> (u32, u32) {
    if width == 0 || height == 0 {
        return (most_width, most_height);
    }
    let scale = (f64::from(most_width) / f64::from(width))
        .min(f64::from(most_height) / f64::from(height))
        .min(1.0);
    let even = |side: u32| -> u32 {
        // In range by construction: side * scale is at most `most_*`.
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let scaled = (f64::from(side) * scale).round() as u32;
        (scaled & !1).max(2)
    };
    (even(width), even(height))
}
/// A key frame at least this often, in seconds (`KEYFRAME_EVERY_MS`).
pub const KEYFRAME_EVERY_S: u32 = 10;
/// A screen that isn't changing still sends a picture this often, so a
/// watcher who arrives gets one and a key frame asked for comes soon.
pub const STILL_EVERY_MS: u32 = 500;

/// How a share ended by itself.
#[derive(Debug, PartialEq, Eq)]
pub enum Ended {
    /// The screen went: the desktop's own Stop, or the window shared closed.
    Gone,
    /// It couldn't be read or encoded: GStreamer's error on Linux, the
    /// graphics card's or Media Foundation's on Windows.
    Failed(String),
}

/// Where a share's output goes, each from the capture's own threads: every
/// frame, already in the screen socket's shape (PROTOCOL §8: the 12-byte
/// header, then the frame); the preview's pictures, as JPEG, while it's
/// shown; once a second, whether it's black; and,
/// once, how it ended if it ended by itself.
pub struct Outlets<F, P, L, E> {
    pub frame: F,
    pub picture: P,
    pub looked: L,
    pub ended: E,
}

/// A frame in the screen socket's shape: the header, then the frame.
pub fn packed(codec: ScreenCodec, key: bool, micros: u64, data: &[u8]) -> Vec<u8> {
    let head = ScreenFrameHead { codec, key }.write(micros);
    let mut out = Vec::with_capacity(head.len() + data.len());
    out.extend_from_slice(&head);
    out.extend_from_slice(data);
    out
}

/// Holds a share to its speed, from a screen that gives a picture each time
/// it changes, as fast as it draws (Windows Graphics Capture, #1030): the
/// first picture at or after each step of `1/fps` is taken, the rest let go
/// before anything is done with them. A screen drawing at 144 or 165 Hz
/// gives `fps` pictures a second, never more and evenly spaced, to within
/// one of its own refreshes. A picture a little early (a quarter of a step)
/// still counts, so a 60 Hz screen's jitter doesn't halve a 60 fps share,
/// and the steps keep their pace however early each picture comes.
/// After a pause (nothing changed), the next picture is taken at once.
///
/// A picture let go isn't lost when it's the last: such a screen sends
/// nothing more until something changes, so the newest picture is kept,
/// and goes when its step comes due (`wait_for`, `took`).
#[cfg_attr(not(windows), allow(dead_code))]
pub struct Pacer {
    step: u64,
    due: Option<u64>,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl Pacer {
    pub fn new(fps: u32) -> Self {
        Self {
            step: 1_000_000 / u64::from(fps.max(1)),
            due: None,
        }
    }

    /// Whether the picture captured at `micros` goes out, and if so, that
    /// it went: the tests' shorthand for `wait_for` then `took`.
    #[cfg(test)]
    pub fn take(&mut self, micros: u64) -> bool {
        if self.wait_for(micros) > 0 {
            return false;
        }
        self.took(micros);
        true
    }

    /// How long after `micros` the picture captured then may go, in
    /// microseconds: 0 for now.
    pub fn wait_for(&self, micros: u64) -> u64 {
        self.due
            .map_or(0, |due| (due - self.step / 4).saturating_sub(micros))
    }

    /// The picture captured at `micros` went, on time or held until its step.
    pub fn took(&mut self, micros: u64) {
        let Some(due) = self.due else {
            self.due = Some(micros + self.step);
            return;
        };
        // Behind by a whole step or more (a pause): start the steps again from here.
        self.due = Some(if micros >= due + self.step {
            micros + self.step
        } else {
            due + self.step
        });
    }
}

/// The type of each NAL unit in an H.264 frame in Annex B: 5 a key frame's
/// picture, 7 and 8 its parameter sets (SPS and PPS), 1 any other picture.
#[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
pub fn nal_types(annex_b: &[u8]) -> Vec<u8> {
    let mut types = Vec::new();
    let mut at = 0;
    while at + 3 < annex_b.len() {
        if annex_b[at] == 0 && annex_b[at + 1] == 0 && annex_b[at + 2] == 1 {
            types.push(annex_b[at + 3] & 0x1f);
            at += 3;
        } else {
            at += 1;
        }
    }
    types
}

/// A key frame as `ScreenCodec::Avc1` sends it, with its parameter sets in
/// front (PROTOCOL §8), so a watcher can start from it: as it is when the
/// encoder put them there, else `sets` (the encoder's SPS and PPS, in Annex
/// B, from its output type) before it. Without them, somebody who started
/// watching mid-share would see nothing until one that had them.
#[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
pub fn with_parameter_sets(frame: &[u8], sets: &[u8]) -> Vec<u8> {
    let types = nal_types(frame);
    if types.contains(&7) && types.contains(&8) {
        return frame.to_vec();
    }
    let mut out = Vec::with_capacity(sets.len() + frame.len());
    out.extend_from_slice(sets);
    out.extend_from_slice(frame);
    out
}

/// An H.264 frame whose NAL units each come after their length, in
/// `length_bytes` bytes, big end first (what the Mac's encoder makes,
/// #1062), in Annex B instead: each after a start code, as the screen
/// socket sends H.264 (PROTOCOL §8). None when a length runs past the end.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn annex_b_from_lengths(frame: &[u8], length_bytes: usize) -> Option<Vec<u8>> {
    if !(1..=4).contains(&length_bytes) {
        return None;
    }
    let mut out = Vec::with_capacity(frame.len() + frame.len() / 64);
    let mut at = 0;
    while at < frame.len() {
        let length = frame
            .get(at..at + length_bytes)?
            .iter()
            .fold(0usize, |length, byte| length << 8 | usize::from(*byte));
        at += length_bytes;
        out.extend_from_slice(&[0, 0, 0, 1]);
        out.extend_from_slice(frame.get(at..at + length)?);
        at += length;
    }
    Some(out)
}

/// AV1's sequence header OBU, kept from the encoder's frames so a key frame
/// without one gets it back (#1032): a watcher starting from any key frame
/// needs it, and `ScreenCodec::Av1` says every key frame has it. NVIDIA's
/// encoder puts it on each already; nothing says every card's does.
#[derive(Default)]
pub struct Av1Headers {
    header: Option<Vec<u8>>,
}

/// AV1's OBU types this reads: the sequence header, the temporal delimiter
/// that starts a unit, and a frame's header, alone or with the frame.
const OBU_SEQUENCE_HEADER: u8 = 1;
#[cfg_attr(target_os = "macos", allow(dead_code))]
const OBU_TEMPORAL_DELIMITER: u8 = 2;
#[cfg_attr(not(windows), allow(dead_code))]
const OBU_FRAME_HEADER: u8 = 3;
#[cfg_attr(not(windows), allow(dead_code))]
const OBU_FRAME: u8 = 6;

impl Av1Headers {
    /// Learn the sequence header from what an encoder says of its output
    /// before its first frame (Media Foundation's sequence header blob): an
    /// `av1C` record, whose OBUs follow its first four bytes, or the OBUs
    /// alone. An OBU's first bit is always 0, so the record's first byte,
    /// 0x81, tells them apart. Windows' alone: GStreamer's encoders put it
    /// on their frames.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn learn(&mut self, config: &[u8]) {
        let config = match config {
            [0x81, _, _, _, rest @ ..] => rest,
            _ => config,
        };
        if let Some(found) = obus(config) {
            if let Some(&(_, start, end)) =
                found.iter().find(|(kind, ..)| *kind == OBU_SEQUENCE_HEADER)
            {
                self.header = Some(with_size(&config[start..end]));
            }
        }
    }

    /// `unit`, one temporal unit of OBUs with their sizes, with the last
    /// sequence header put in after its temporal delimiter when it's a key
    /// frame without one. One that has one is kept for later. A unit this
    /// can't read goes as it is.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn with_header(&mut self, unit: &[u8], key: bool) -> Vec<u8> {
        let Some(obus) = obus(unit) else {
            return unit.to_vec();
        };
        if let Some(&(_, start, end)) = obus.iter().find(|(kind, ..)| *kind == OBU_SEQUENCE_HEADER)
        {
            self.header = Some(with_size(&unit[start..end]));
            return unit.to_vec();
        }
        match (&self.header, key) {
            (Some(header), true) => {
                let at = match obus.first() {
                    Some(&(OBU_TEMPORAL_DELIMITER, _, end)) => end,
                    _ => 0,
                };
                let mut whole = Vec::with_capacity(unit.len() + header.len());
                whole.extend_from_slice(&unit[..at]);
                whole.extend_from_slice(header);
                whole.extend_from_slice(&unit[at..]);
                whole
            }
            _ => unit.to_vec(),
        }
    }
}

/// Whether `unit` is an AV1 key frame a watcher can start from: OBUs with
/// their sizes, its sequence header, and a frame. The Windows shell offers
/// AV1 only where its card's first key frame is one (#1032).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn av1_starts(unit: &[u8]) -> bool {
    obus(unit).is_some_and(|found| {
        found.iter().any(|(kind, ..)| *kind == OBU_SEQUENCE_HEADER)
            && found
                .iter()
                .any(|(kind, ..)| matches!(*kind, OBU_FRAME | OBU_FRAME_HEADER))
    })
}

/// What a card's AV1 trial has seen (#1032). Its first frame must be a key
/// frame a watcher can start from, and so must one it's asked for after: a
/// watcher who joins later gets a key frame only by asking, so an encoder
/// that ignored the ask would leave them waiting.
#[derive(Default)]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct Av1Trial {
    first: bool,
    asked: bool,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl Av1Trial {
    /// Whether to ask for a key frame with the next picture: once, after
    /// the first frame came.
    pub fn ask(&mut self) -> bool {
        let ask = self.first && !self.asked;
        self.asked |= ask;
        ask
    }

    /// Told each frame the encoder made: whether it's a key frame, and one
    /// a watcher can start from. The trial's answer once it has one.
    pub fn made(&mut self, key: bool, starts: bool) -> Option<Result<(), &'static str>> {
        if !self.first {
            self.first = true;
            return (!(key && starts))
                .then_some(Err("its first frame isn't one a watcher can start from"));
        }
        match (key, starts, self.asked) {
            (false, ..) => None,
            (true, false, _) => Some(Err("a key frame isn't one a watcher can start from")),
            (true, true, true) => Some(Ok(())),
            (true, true, false) => None,
        }
    }

    /// Why a trial that ran out of time failed.
    pub fn short(&self) -> &'static str {
        if self.first {
            "no key frame when asked for one"
        } else {
            "no frames"
        }
    }
}

/// Whether `unit` carries a sequence header, which encoders put on key
/// frames: what tells one, where an encoder doesn't mark its key frames.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn has_av1_header(unit: &[u8]) -> bool {
    obus(unit).is_some_and(|found| found.iter().any(|(kind, ..)| *kind == OBU_SEQUENCE_HEADER))
}

/// `obu` with its size in it, as an OBU put before another must have: as it
/// is when it has one already.
fn with_size(obu: &[u8]) -> Vec<u8> {
    let Some(&head) = obu.first() else {
        return Vec::new();
    };
    if head & 0x02 != 0 {
        return obu.to_vec();
    }
    let header = (1 + usize::from(head & 0x04 != 0)).min(obu.len());
    let payload = &obu[header..];
    let mut sized = Vec::with_capacity(obu.len() + 8);
    sized.push(head | 0x02);
    sized.extend_from_slice(&obu[1..header]);
    let mut size = payload.len();
    loop {
        let byte = u8::try_from(size & 0x7f).unwrap_or(0);
        size >>= 7;
        if size == 0 {
            sized.push(byte);
            break;
        }
        sized.push(byte | 0x80);
    }
    sized.extend_from_slice(payload);
    sized
}

/// The OBUs in `unit`: each one's type and where it starts and ends. None
/// if one runs past the end, or one without its size isn't the last.
pub fn obus(unit: &[u8]) -> Option<Vec<(u8, usize, usize)>> {
    let mut found = Vec::new();
    let mut at = 0;
    while at < unit.len() {
        let head = unit[at];
        let kind = (head >> 3) & 0x0f;
        let extended = head & 0x04 != 0;
        let sized = head & 0x02 != 0;
        let mut next = at + 1 + usize::from(extended);
        let end = if sized {
            let (size, read) = leb128(unit.get(next..)?)?;
            next += read;
            next.checked_add(size)?
        } else {
            unit.len()
        };
        if end > unit.len() || next > end {
            return None;
        }
        found.push((kind, at, end));
        at = end;
    }
    Some(found)
}

/// An unsigned LEB128 number at the start of `bytes`, and how many bytes it
/// took: at most eight, as AV1's are.
fn leb128(bytes: &[u8]) -> Option<(usize, usize)> {
    let mut value: u64 = 0;
    for (index, byte) in bytes.iter().take(8).enumerate() {
        value |= u64::from(byte & 0x7f) << (7 * index);
        if byte & 0x80 == 0 {
            return Some((usize::try_from(value).ok()?, index + 1));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lengths_become_start_codes() {
        // Two NAL units, a key frame's picture (5) and another's (1), each
        // after a 4-byte length, as the Mac's encoder makes them.
        let frame = [0, 0, 0, 2, 0x65, 0xaa, 0, 0, 0, 3, 0x41, 0xbb, 0xcc];
        let annex_b = annex_b_from_lengths(&frame, 4).expect("read");
        assert_eq!(
            annex_b,
            [0, 0, 0, 1, 0x65, 0xaa, 0, 0, 0, 1, 0x41, 0xbb, 0xcc]
        );
        assert_eq!(nal_types(&annex_b), [5, 1]);
        // Two-byte lengths read the same way.
        assert_eq!(
            annex_b_from_lengths(&[0, 1, 0x65], 2).expect("read"),
            [0, 0, 0, 1, 0x65]
        );
        // A length past the end, or a length size no encoder uses, is refused.
        assert_eq!(annex_b_from_lengths(&[0, 0, 0, 9, 0x65], 4), None);
        assert_eq!(annex_b_from_lengths(&[0, 0, 0], 4), None);
        assert_eq!(annex_b_from_lengths(&frame, 0), None);
        assert_eq!(annex_b_from_lengths(&[], 4), Some(Vec::new()));
    }

    #[test]
    fn the_options_match_the_pages() {
        // presets.ts: Low quality, 720p at 30 fps and 2.5 Mbit/s; High
        // quality, 1080p at 60 fps and 6 (#732), 8 to a newer server; Best,
        // 1440p at 12; Original size, up to 4K at 20 (#1031).
        let shape = |speed: Speed| {
            (
                speed.fps,
                speed.bits_per_second,
                speed.max_width,
                speed.max_height,
            )
        };
        assert_eq!(
            shape(speed(ScreenQuality::Low, false)),
            (30, 2_500_000, 1280, 720)
        );
        assert_eq!(
            shape(speed(ScreenQuality::High, false)),
            (60, 6_000_000, 1920, 1080)
        );
        assert_eq!(
            shape(speed(ScreenQuality::High, true)),
            (60, 8_000_000, 1920, 1080)
        );
        assert_eq!(
            shape(speed(ScreenQuality::Best, true)),
            (60, 12_000_000, 2560, 1440)
        );
        assert_eq!(
            shape(speed(ScreenQuality::Original, true)),
            (60, 20_000_000, 3840, 2160)
        );
    }

    #[test]
    fn the_rate_is_the_pictures_size_not_the_options_name() {
        let original = speed(ScreenQuality::Original, true);
        // A 1080p screen at Original size is sent at 1080p's rate.
        assert_eq!(original.fitted(1920, 1080).bits_per_second, 8_000_000);
        assert_eq!(original.fitted(2560, 1440).bits_per_second, 12_000_000);
        assert_eq!(original.fitted(3440, 1440).bits_per_second, 20_000_000);
        assert_eq!(original.fitted(3840, 2160).bits_per_second, 20_000_000);
        // A small window at High, on a server from before: today's 6.
        assert_eq!(
            speed(ScreenQuality::High, false)
                .fitted(800, 600)
                .bits_per_second,
            6_000_000
        );
        assert_eq!(
            speed(ScreenQuality::Low, true)
                .fitted(1280, 720)
                .bits_per_second,
            2_500_000
        );
    }

    /// An OBU of `kind` with its size and `body`.
    fn obu(kind: u8, body: &[u8]) -> Vec<u8> {
        let mut bytes = vec![(kind << 3) | 0x02, u8::try_from(body.len()).expect("small")];
        bytes.extend_from_slice(body);
        bytes
    }

    #[test]
    fn an_av1_key_frame_without_its_sequence_header_gets_the_last_one_back() {
        let delimiter = obu(2, &[]);
        let header = obu(1, &[1, 2, 3]);
        let picture = obu(6, &[9; 20]);
        let mut headers = Av1Headers::default();
        // A key frame with its header goes as it is, and the header is kept.
        let first = [delimiter.clone(), header.clone(), picture.clone()].concat();
        assert_eq!(headers.with_header(&first, true), first);
        // A frame between key frames needs none.
        let between = [delimiter.clone(), picture.clone()].concat();
        assert_eq!(headers.with_header(&between, false), between);
        // A key frame without one gets it, after its temporal delimiter.
        assert_eq!(headers.with_header(&between, true), first);
        // Without a temporal delimiter, in front.
        assert_eq!(
            headers.with_header(&picture, true),
            [header.clone(), picture.clone()].concat()
        );
    }

    #[test]
    fn an_av1_unit_that_cant_be_read_goes_as_it_is() {
        let mut headers = Av1Headers::default();
        headers.with_header(&[obu(1, &[7]), obu(6, &[1])].concat(), true);
        // An OBU that says it's longer than what's there.
        let cut = [0x32, 0x40, 1, 2];
        assert_eq!(headers.with_header(&cut, true), cut);
        // A size that never ends.
        let endless = [0x32, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
        assert_eq!(headers.with_header(&endless, true), endless);
        // Nothing kept yet: a key frame without a header goes as it is.
        let mut fresh = Av1Headers::default();
        let alone = obu(6, &[3]);
        assert_eq!(fresh.with_header(&alone, true), alone);
        // An OBU without its size is read to the end.
        let unsized_last = [obu(2, &[]), vec![0x30, 5, 5]].concat();
        let mut kept = Av1Headers::default();
        kept.with_header(&obu(1, &[8]), true);
        assert_eq!(
            kept.with_header(&unsized_last, true),
            [obu(2, &[]), obu(1, &[8]), vec![0x30, 5, 5]].concat()
        );
    }

    /// The sequence header an RTX 4090's AV1 encoder put on a 1280x720
    /// share's key frames (nvav1enc, 2026-12-11).
    const REAL_HEADER: [u8; 16] = [
        0x0a, 0x0e, 0x00, 0x00, 0x00, 0x42, 0xa6, 0x7f, 0xd9, 0xe0, 0x10, 0xce, 0x80, 0x80, 0x80,
        0x82,
    ];

    #[test]
    fn an_encoders_own_av1_header_is_learnt_from_its_record_or_its_obus() {
        let delimiter = obu(2, &[]);
        let picture = obu(6, &[9; 20]);
        let key_without = [delimiter.clone(), picture.clone()].concat();
        let key_with = [delimiter.clone(), REAL_HEADER.to_vec(), picture.clone()].concat();
        // An av1C record: four bytes, then the sequence header.
        let mut headers = Av1Headers::default();
        headers.learn(&[[0x81, 0x08, 0x0c, 0x00].as_slice(), &REAL_HEADER].concat());
        assert_eq!(headers.with_header(&key_without, true), key_with);
        // The OBUs alone.
        let mut headers = Av1Headers::default();
        headers.learn(&REAL_HEADER);
        assert_eq!(headers.with_header(&key_without, true), key_with);
        // A header given without its size gets one, so a frame can follow it.
        let mut headers = Av1Headers::default();
        headers.learn(&[[0x08].as_slice(), &REAL_HEADER[2..]].concat());
        assert_eq!(headers.with_header(&key_without, true), key_with);
        // Nothing it can read: nothing learnt.
        let mut headers = Av1Headers::default();
        headers.learn(&[0x81, 0x08]);
        headers.learn(&[]);
        assert_eq!(headers.with_header(&key_without, true), key_without);
    }

    #[test]
    fn only_an_av1_key_frame_with_its_header_and_a_frame_is_one_to_start_from() {
        let delimiter = obu(2, &[]);
        let picture = obu(6, &[9; 20]);
        let key = [delimiter.clone(), REAL_HEADER.to_vec(), picture.clone()].concat();
        assert!(av1_starts(&key));
        assert!(has_av1_header(&key));
        // A frame's header and its tiles apart count as a frame too.
        assert!(av1_starts(
            &[REAL_HEADER.to_vec(), obu(3, &[1]), obu(4, &[2; 8])].concat()
        ));
        // Without the header, without a frame, or not OBUs at all: no.
        let between = [delimiter.clone(), picture.clone()].concat();
        assert!(!av1_starts(&between));
        assert!(!has_av1_header(&between));
        assert!(!av1_starts(&[delimiter, REAL_HEADER.to_vec()].concat()));
        // H.264 in Annex B, as an encoder giving the wrong format would.
        let annex_b = [0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1f, 0, 0, 0, 1, 0x65, 0x88];
        assert!(!av1_starts(&annex_b));
        assert!(!has_av1_header(&annex_b));
    }

    #[test]
    fn an_av1_trial_passes_only_with_a_key_frame_first_and_another_when_asked() {
        // A good encoder: a key frame, frames between, a key frame when asked.
        let mut trial = Av1Trial::default();
        assert!(!trial.ask());
        assert_eq!(trial.made(true, true), None);
        assert!(trial.ask());
        assert!(!trial.ask());
        assert_eq!(trial.made(false, false), None);
        assert_eq!(trial.made(true, true), Some(Ok(())));
        // A first frame that isn't a key frame, or isn't one to start from.
        assert!(Av1Trial::default()
            .made(false, false)
            .is_some_and(|said| said.is_err()));
        assert!(Av1Trial::default()
            .made(true, false)
            .is_some_and(|said| said.is_err()));
        // A key frame asked for that a watcher can't start from.
        let mut trial = Av1Trial::default();
        trial.made(true, true);
        trial.ask();
        assert!(trial.made(true, false).is_some_and(|said| said.is_err()));
        // One that ignores the ask never passes; out of time, it says why.
        let mut trial = Av1Trial::default();
        assert_eq!(trial.short(), "no frames");
        trial.made(true, true);
        trial.ask();
        for _ in 0..100 {
            assert_eq!(trial.made(false, false), None);
        }
        assert_eq!(trial.short(), "no key frame when asked for one");
    }

    #[test]
    fn av1_aims_for_two_thirds_of_h264s_rate() {
        assert_eq!(speed(ScreenQuality::High, true).av1_bits(), 5_333_332);
        assert_eq!(
            speed(ScreenQuality::Original, true)
                .fitted(3840, 2160)
                .av1_bits(),
            13_333_332
        );
        assert_eq!(speed(ScreenQuality::Low, true).av1_bits(), 1_666_666);
    }

    #[test]
    fn only_best_and_original_send_the_bigger_frames() {
        for quality in [ScreenQuality::Low, ScreenQuality::High] {
            let speed = speed(quality, true);
            assert!(!speed.big());
            assert_eq!(speed.frame_bytes(), 1024 * 1024);
            assert_eq!(speed.most_waiting(), 1_500_000);
        }
        for quality in [ScreenQuality::Best, ScreenQuality::Original] {
            let speed = speed(quality, true);
            assert!(speed.big());
            assert_eq!(speed.frame_bytes(), 4 * 1024 * 1024);
            // Room for a key frame as big as the server takes, and more.
            assert!(speed.most_waiting() > speed.frame_bytes());
        }
    }

    #[test]
    fn a_frame_is_packed_as_the_socket_reads_it() {
        let frame = packed(ScreenCodec::Vp8, true, 1_234_567, &[9, 8, 7]);
        let head = ScreenFrameHead::read(&frame).expect("a header");
        assert_eq!(head.codec, ScreenCodec::Vp8);
        assert!(head.key);
        assert_eq!(&frame[frame.len() - 3..], &[9, 8, 7]);
        assert!(
            !ScreenFrameHead::read(&packed(ScreenCodec::Vp8, false, 0, &[1]))
                .expect("a header")
                .key
        );
    }

    #[test]
    fn a_black_picture_is_black_and_a_dark_one_with_something_on_it_isnt() {
        let pixels = (LOOK_WIDTH * LOOK_HEIGHT) as usize;
        let picture = |rgb: [u8; 3], lit: usize| {
            let mut bytes = Vec::with_capacity(pixels * 3);
            for at in 0..pixels {
                bytes.extend_from_slice(if at < lit { &[255, 255, 255] } else { &rgb });
            }
            bytes
        };
        assert!(looks_black(&picture([0, 0, 0], 0)));
        assert!(looks_black(&picture([BLACK_LEVEL; 3], 0)));
        assert!(!looks_black(&picture([BLACK_LEVEL + 1, 0, 0], 0)));
        // A deep blue slide isn't black, as on the page.
        assert!(!looks_black(&picture([0, 0, 88], 0)));
        // A pointer over it: one pixel in a thousand, and no more.
        assert!(looks_black(&picture([0, 0, 0], pixels / 1000)));
        assert!(!looks_black(&picture([0, 0, 0], pixels / 1000 + 1)));
        // A line of white text across a black slide.
        assert!(!looks_black(&picture([0, 0, 0], 300)));
        assert!(!looks_black(&[]));
    }

    #[test]
    fn a_picture_is_fitted_its_shape_kept_never_bigger_in_even_numbers() {
        assert_eq!(fit(3840, 2160, 1920, 1080), (1920, 1080));
        assert_eq!(fit(3440, 1440, 1920, 1080), (1920, 804));
        assert_eq!(fit(801, 601, 1920, 1080), (800, 600));
        assert_eq!(fit(1024, 768, 1280, 720), (960, 720));
        assert_eq!(fit(0, 0, 1920, 1080), (1920, 1080));
    }
    /// The gaps between the pictures a pacer takes from pictures at these times.
    fn paced(fps: u32, times: impl IntoIterator<Item = u64>) -> Vec<u64> {
        let mut pacer = Pacer::new(fps);
        let taken: Vec<u64> = times.into_iter().filter(|&at| pacer.take(at)).collect();
        taken.windows(2).map(|pair| pair[1] - pair[0]).collect()
    }

    /// `hz` refreshes a second for `seconds`, each `jitter` early or late in turn.
    fn screen(hz: u64, seconds: u64, jitter: u64) -> Vec<u64> {
        (0..hz * seconds)
            .map(|at| at * 1_000_000 / hz + 1_000)
            .enumerate()
            .map(|(index, at)| {
                if index % 2 == 0 {
                    at + jitter
                } else {
                    at - jitter
                }
            })
            .collect()
    }

    #[test]
    fn a_share_keeps_to_its_speed_from_a_faster_screen_evenly() {
        for hz in [60, 75, 120, 144, 165, 240] {
            let gaps = paced(60, screen(hz, 4, 0));
            let per_second = (gaps.len() + 1) as f64 / 4.0;
            assert!(
                (57.0..=60.5).contains(&per_second),
                "{hz} Hz gave {per_second} a second"
            );
            // Within one of the screen's refreshes of a step either way: a
            // screen's pictures come only on its refreshes (from 75 Hz, one
            // in five is let go, so the rest come a refresh apart).
            let refresh = 1_000_000 / hz;
            let (shortest, longest) = (16_667 - refresh - 1, 16_667 + refresh + 1);
            assert!(
                gaps.iter().all(|gap| (shortest..=longest).contains(gap)),
                "{hz} Hz: {gaps:?}"
            );
        }
        // Low quality takes every other picture of a 60 Hz screen.
        let gaps = paced(30, screen(60, 2, 0));
        assert!(
            gaps.iter().all(|gap| (33_000..=34_000).contains(gap)),
            "{gaps:?}"
        );
    }

    #[test]
    fn a_60_hz_screens_jitter_doesnt_halve_a_60_fps_share() {
        let gaps = paced(60, screen(60, 4, 1_500));
        assert!(gaps.len() >= 235, "only {} taken", gaps.len() + 1);
    }

    #[test]
    fn after_a_pause_the_next_picture_goes_at_once() {
        let mut pacer = Pacer::new(60);
        assert!(pacer.take(0));
        assert!(!pacer.take(5_000));
        assert!(pacer.take(16_700));
        // Nothing changed for two seconds.
        assert!(pacer.take(2_016_700));
        assert!(!pacer.take(2_020_000));
        assert!(pacer.take(2_033_400));
    }

    #[test]
    fn the_last_change_before_a_still_screen_goes_when_its_step_comes() {
        let mut pacer = Pacer::new(30);
        assert!(pacer.take(0));
        // Two changes 5 ms apart, then nothing: both too soon for a 30 fps step.
        assert!(!pacer.take(10_000));
        assert!(!pacer.take(15_000));
        // The newer is kept, and may go a quarter step before the step.
        assert_eq!(pacer.wait_for(15_000), 33_333 - 8_333 - 15_000);
        pacer.took(15_000);
        // And the steps keep their pace from there.
        assert!(!pacer.take(50_000));
        assert!(pacer.take(60_000));
    }

    const SPS_PPS: [u8; 12] = [0, 0, 0, 1, 0x67, 1, 2, 0, 0, 0, 1, 0x68];

    #[test]
    fn a_key_frame_goes_out_with_its_parameter_sets() {
        let bare = [0, 0, 0, 1, 0x65, 9, 9];
        let fixed = with_parameter_sets(&bare, &SPS_PPS);
        assert_eq!(nal_types(&fixed), vec![7, 8, 5]);
        assert!(fixed.ends_with(&bare));
        // Already there (Media Foundation's encoder puts them on every key
        // frame, after an access unit delimiter): left as it is.
        let whole = [
            0, 0, 0, 1, 0x09, 0xf0, 0, 0, 0, 1, 0x67, 1, 0, 0, 1, 0x68, 2, 0, 0, 1, 0x65, 3,
        ];
        assert_eq!(with_parameter_sets(&whole, &SPS_PPS), whole.to_vec());
        assert_eq!(nal_types(&whole), vec![9, 7, 8, 5]);
        // One without the other isn't enough.
        let half = [0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x65, 3];
        assert_eq!(
            nal_types(&with_parameter_sets(&half, &SPS_PPS)),
            vec![7, 8, 7, 5]
        );
        assert!(nal_types(&[]).is_empty());
    }
}
