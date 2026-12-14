//! The microphone, cleaned up before anything is sent (SPEC §4.14, #904).
//!
//! A microphone as the computer hands it over is whatever the hardware and
//! the system's input volume make it: often a fraction as loud as a voice
//! should be, with the room's fan under it. Until this, the desktop app sent
//! exactly that, while the phone app, whose voice runs on the web engine's
//! WebRTC, sent a microphone that had been levelled and cleaned
//! (`lib/pageVoice.ts`, `MICROPHONE`). People on a computer were too quiet
//! to hear, and the most a listener could turn them up was twice (#904).
//!
//! This is the clean-up a browser gives a call, and then some, in pure Rust,
//! so it needs nothing installed and builds wherever the app does. In this
//! order:
//!
//! - a **high-pass filter**, for rumble under the voice;
//! - **echo cancelling** (#906): what Linger is playing through the speakers
//!   is taken out of what the microphone hears, so somebody on speakers
//!   doesn't send everybody's voice back to them. It needs what's played as
//!   well as the microphone ([`Cleaner::played`]), and leaves a voice alone
//!   when there's no echo of it, as with headphones;
//! - **noise removal**, twice: WebRTC's noise suppression, for what stays
//!   the same while nobody talks, then RNNoise (#1055), for whatever behind
//!   the voice isn't a voice: a fan, a hum, hiss, between words and under
//!   them;
//! - **automatic levelling**: a gain that follows the voice, slowly, towards
//!   a normal speaking level, moved only by speech, so a quiet room isn't
//!   turned up into hiss and digital silence stays silence;
//! - a **limiter** after it, so a levelled voice can't clip.
//!
//! All but RNNoise come from `sonora`, a Rust port of WebRTC's audio
//! processing. RNNoise is from `nnnoiseless`, its Rust port: a small network
//! that has learned what a voice sounds like. WebRTC's suppression was all
//! there was at first, and it takes about 12 dB off steady noise: a ceiling
//! fan came through it, and levelling a quiet voice turned what was left of
//! the fan up with the voice (#1055). Measured through this code on recorded
//! speech, with air conditioners, a washer, a vacuum cleaner and a made fan
//! each 15 dB under the voice: WebRTC's alone left them 23 to 30 dB under it
//! between words; with RNNoise after it they're 44 to 62 dB under, close to
//! silent, and the voice changes a little more than it did, by about half a
//! decibel. RNNoise alone changed the voice least of all, but now and then
//! takes plain steady hiss for a voice and leaves it as it was, which
//! WebRTC's never does: so it's both.
//!
//! The order is why `sonora` is used twice ([`Cleaner`]): the echo canceller
//! needs the microphone as it came, and the levelling a voice with the noise
//! already gone, or it turns the noise up with the voice. The first hands
//! the voice on [`HEADROOM_DB`] down, so that with levelling on it clips
//! nowhere one `sonora` didn't.
//!
//! Three switches choose them ([`Cleanup`]), all on unless the person turned
//! one off in Settings: somebody whose own hardware levels and gates their
//! microphone wants it sent as it is. With all off nothing here touches a
//! sample.
//!
//! It runs where frames are read (`device::Microphone`), not in the audio
//! callback: twenty milliseconds of microphone take it about a seventh of a
//! millisecond on a recent desktop processor, under one percent of one core.
//! RNNoise holds the voice back by ten milliseconds.

use std::sync::atomic::{AtomicBool, Ordering};

use nnnoiseless::DenoiseState;
use sonora::config::{
    AdaptiveDigital, CaptureLevelAdjustment, EchoCanceller, FixedDigital, GainController2,
    HighPassFilter, NoiseSuppression, Pipeline, TransparentModeType,
};
use sonora::{AudioProcessing, Config, StreamConfig};

use super::audio::{CHANNELS, SAMPLE_RATE};

/// What the clean-up works in: ten milliseconds, half of one of our frames.
const PIECE: usize = SAMPLE_RATE as usize / 100;

// The noise remover works in the same ten milliseconds, at the same rate.
const _: () = assert!(PIECE == DenoiseState::FRAME_SIZE);

/// What's played is told to the echo canceller with its left and its right
/// (`Cleaner::played`).
pub const PLAYED_CHANNELS: usize = 2;

/// Which parts of the clean-up are on. Settings' three switches, kept on
/// this computer by the page (`lib/voice.ts`) and told to the shell by
/// `voice_clean_up`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
pub struct Cleanup {
    /// Bring the voice to a normal speaking level, with a limiter after it.
    pub level: bool,
    /// Take out background noise: WebRTC's suppression, then RNNoise
    /// (#1055).
    pub noise: bool,
    /// Take out what Linger is playing through the speakers (#906).
    pub echo: bool,
}

impl Cleanup {
    /// Everything on: what a person who never opened Settings gets.
    pub const ALL: Self = Self {
        level: true,
        noise: true,
        echo: true,
    };

    /// Nothing on: the microphone as the computer hands it over.
    pub const NONE: Self = Self {
        level: false,
        noise: false,
        echo: false,
    };

    /// The same, for a microphone nothing is played beside: a voice
    /// message's, which is opened without speakers. There's no echo to
    /// cancel, and nothing to tell the canceller what was played.
    #[must_use]
    pub fn with_nothing_played(self) -> Self {
        Self {
            echo: false,
            ..self
        }
    }

    fn any(self) -> bool {
        self.level || self.noise || self.echo
    }

    /// Everything before RNNoise: the rumble filter, the echo canceller and
    /// WebRTC's noise suppression, handing the voice on [`HEADROOM_DB`] down.
    fn first(self) -> Config {
        Config {
            // Rumble goes whenever anything is cleaned: it's what the others
            // would otherwise work on.
            high_pass_filter: Some(HighPassFilter::default()),
            // The voice goes down after everything here, not before: the
            // echo canceller tells a microphone clipping on loud speakers
            // by samples at the very top, which a voice taken down first
            // never reaches. So inside, each part holds what it passes to
            // full scale, as when the clean-up was one `sonora`.
            capture_level_adjustment: Some(CaptureLevelAdjustment {
                post_gain_factor: ratio(-HEADROOM_DB),
                ..CaptureLevelAdjustment::default()
            }),
            echo_canceller: self.echo.then(|| EchoCanceller {
                transparent_mode: NO_ECHO_BY,
                ..EchoCanceller::default()
            }),
            // What's played keeps its two sides all the way to the echo
            // canceller (`Cleaner::played`).
            pipeline: Pipeline {
                multi_channel_render: true,
                ..Pipeline::default()
            },
            // Kept under RNNoise, at its own default strength: plain steady
            // hiss now and then looks like a voice to RNNoise, which then
            // leaves it as it was, and this never misses it (#1055).
            noise_suppression: self.noise.then(NoiseSuppression::default),
            ..Config::default()
        }
    }

    /// The levelling and its limiter, last, on a voice [`HEADROOM_DB`] down.
    /// It's told so: it aims that much under where it would, and is that
    /// much stricter about how loud it lets noise come out, then a fixed
    /// gain puts the [`HEADROOM_DB`] back in front of the limiter. So it
    /// picks the gain it would have picked with the voice as it came.
    fn level() -> Config {
        let usual = AdaptiveDigital::default();
        Config {
            gain_controller2: Some(GainController2 {
                adaptive_digital: Some(AdaptiveDigital {
                    initial_gain_db: INITIAL_GAIN_DB,
                    headroom_db: usual.headroom_db + HEADROOM_DB,
                    max_output_noise_level_dbfs: usual.max_output_noise_level_dbfs - HEADROOM_DB,
                    ..usual
                }),
                fixed_digital: FixedDigital {
                    gain_db: HEADROOM_DB,
                },
                ..GainController2::default()
            }),
            ..Config::default()
        }
    }
}

/// How far down the voice is carried from the first `sonora` to the
/// limiter (#1055). `sonora` holds what it hands over to what 16 bits can
/// say, and the clean-up is two of it with RNNoise between them, so a loud
/// voice's peaks, which RNNoise can push a little over the top, would be
/// flattened between the two, where one `sonora` never flattened them.
/// Six decibels down they never reach the top, and the limiter sees the
/// voice as it did when the clean-up was one `sonora`. With levelling off
/// there's no limiter: the six decibels go back at the end, and a peak
/// RNNoise pushed over the top is held to it there.
const HEADROOM_DB: f32 = 6.0;

/// Decibels as a factor to multiply by.
fn ratio(db: f32) -> f32 {
    10f32.powf(db / 20.0)
}

impl Default for Cleanup {
    fn default() -> Self {
        Self::ALL
    }
}

/// The gain levelling starts from, before it has heard anybody. WebRTC's own
/// start is 15 dB: right at once for a microphone 20 dB quiet, and 7 dB too
/// loud, into the limiter, for a normal one's first two seconds. From 0 dB a
/// normal one is right at once and the quiet one takes seven seconds of
/// speech to come up. Measured from 8 dB (#904): the normal one is 4 dB over
/// for its first second, and the quiet one starts 7 dB up and is within a
/// decibel of its level after four seconds of speech.
const INITIAL_GAIN_DB: f32 = 8.0;

/// How the echo canceller decides there's no echo to cancel, as with
/// headphones, and stops holding the voice down while somebody else talks.
/// WebRTC's default counts its way there; this one, also WebRTC's, works it
/// out from how well the echo it expected matched. Measured with two voices
/// talking at once and no echo (#906): by the default the near voice was
/// 4 to 10 dB down for its first six seconds, by this one 4 dB down for
/// four, and within a decibel after either. Real echo goes just the same.
const NO_ECHO_BY: TransparentModeType = TransparentModeType::Hmm;

/// What's chosen in Settings, for every microphone this app opens: a call's
/// and a voice message's are the same microphone.
static LEVEL: AtomicBool = AtomicBool::new(true);
static NOISE: AtomicBool = AtomicBool::new(true);
static ECHO: AtomicBool = AtomicBool::new(true);

/// Settings' choice, from the page. Takes effect on the next frame of any
/// microphone that's open.
pub fn choose(cleanup: Cleanup) {
    LEVEL.store(cleanup.level, Ordering::Relaxed);
    NOISE.store(cleanup.noise, Ordering::Relaxed);
    ECHO.store(cleanup.echo, Ordering::Relaxed);
}

/// What Settings last chose, or everything on.
#[must_use]
pub fn chosen() -> Cleanup {
    Cleanup {
        level: LEVEL.load(Ordering::Relaxed),
        noise: NOISE.load(Ordering::Relaxed),
        echo: ECHO.load(Ordering::Relaxed),
    }
}

/// One microphone's clean-up: what it has learned about the voice and the
/// room so far, and the switches it was built for. Its parts, in the order
/// a piece goes through them, are each `None` while off, so a raw
/// microphone costs nothing.
pub struct Cleaner {
    cleanup: Cleanup,
    /// The rumble filter, the echo canceller and WebRTC's suppression,
    /// handing the voice on [`HEADROOM_DB`] down: on whenever anything is.
    first: Option<AudioProcessing>,
    /// RNNoise (#1055), after WebRTC's suppression in `first`.
    noise: Option<Box<DenoiseState<'static>>>,
    /// The levelling and its limiter: a second `sonora`, since the noise
    /// removal comes between them and the echo canceller.
    level: Option<AudioProcessing>,
    /// What's been played and not yet told to the echo canceller: less than
    /// one piece, waiting for the rest of it. Left and right, in turn.
    played: Vec<i16>,
    /// Said once, not fifty times a second.
    failed: bool,
}

impl Cleaner {
    #[must_use]
    pub fn new(cleanup: Cleanup) -> Self {
        Self {
            cleanup,
            first: cleanup.any().then(|| build(cleanup.first())),
            noise: cleanup.noise.then(DenoiseState::new),
            level: cleanup.level.then(|| build(Cleanup::level())),
            played: Vec::with_capacity(PIECE * PLAYED_CHANNELS * 2),
            failed: false,
        }
    }

    /// Follow Settings. A change starts the clean-up afresh: its parts are
    /// built together, and a moment of relearning the level is all it costs.
    pub fn follow(&mut self, cleanup: Cleanup) {
        if cleanup != self.cleanup {
            *self = Self::new(cleanup);
        }
    }

    /// Another microphone is under this now (#249): what was learned about
    /// the last one's level and noise is forgotten.
    pub fn restart(&mut self) {
        *self = Self::new(self.cleanup);
    }

    /// What the speakers have just been given to play (#906): left and
    /// right in turn at [`SAMPLE_RATE`], any length, in the order it's
    /// played, told before the microphone frame that might hold its echo.
    /// The echo canceller lines the two up by itself, so nothing here
    /// measures the delay between them. With echo cancelling off it's
    /// dropped.
    ///
    /// Both sides, not their average: a shared screen's sound is stereo, and
    /// a sound that's opposite in the two speakers averages to nothing while
    /// both play it. The microphone hears one speaker more than the other,
    /// so it comes back, and a canceller told "nothing played" lets it
    /// through (#909's review).
    pub fn played(&mut self, stereo: &[i16]) {
        const BOTH: usize = PIECE * PLAYED_CHANNELS;
        if !self.cleanup.echo {
            return;
        }
        let Some(first) = self.first.as_mut() else {
            return;
        };
        self.played.extend_from_slice(stereo);
        let mut unused = [0i16; BOTH];
        let whole = self.played.len() / BOTH * BOTH;
        for piece in self.played[..whole].as_chunks::<BOTH>().0 {
            if let Err(error) = first.process_render_i16(piece, &mut unused) {
                if !self.failed {
                    eprintln!("voice: echo cancelling: {error}");
                    self.failed = true;
                }
            }
        }
        self.played.drain(..whole);
    }

    /// Clean one frame in place: mono at [`SAMPLE_RATE`], a whole number of
    /// ten-millisecond pieces, as every frame from a microphone is. Anything
    /// left over at the end is passed as it came, as is every piece the
    /// clean-up fails on: a voice sent raw is better than one not sent. Such
    /// a piece can be heard: at the microphone's own level among levelled
    /// ones, and with noise removal on, out of step with RNNoise's ten
    /// milliseconds, so a piece around it is skipped, repeated or played
    /// out of order.
    pub fn clean(&mut self, frame: &mut [i16]) {
        let Some(first) = self.first.as_mut() else {
            return;
        };
        for piece in frame.as_chunks_mut::<PIECE>().0 {
            let raw = *piece;
            let cleaned = first.process_capture_i16(&raw, piece).and_then(|()| {
                if let Some(noise) = self.noise.as_deref_mut() {
                    remove_noise(noise, piece);
                }
                // The [`HEADROOM_DB`] goes back: by the levelling, in front of
                // its limiter, or else here.
                match self.level.as_mut() {
                    Some(level) => {
                        let unlevelled = *piece;
                        level.process_capture_i16(&unlevelled, piece)
                    }
                    None => {
                        let up = ratio(HEADROOM_DB);
                        for sample in piece.iter_mut() {
                            *sample = to_i16(f32::from(*sample) * up);
                        }
                        Ok(())
                    }
                }
            });
            if let Err(error) = cleaned {
                *piece = raw;
                if !self.failed {
                    eprintln!("voice: microphone clean-up: {error}");
                    self.failed = true;
                }
            }
        }
    }
}

/// One piece through the noise removal, in place. It takes samples as
/// floats on the scale of 16-bit ones, and gives back a piece for each piece
/// it's given, ten milliseconds behind. Digital silence comes back as
/// silence: it leaves alone what's too quiet to hold anything.
fn remove_noise(noise: &mut DenoiseState<'static>, piece: &mut [i16; PIECE]) {
    let heard = piece.map(f32::from);
    let mut kept = [0.0f32; PIECE];
    noise.process_frame(&mut kept, &heard);
    for (sample, kept) in piece.iter_mut().zip(kept) {
        *sample = to_i16(kept);
    }
}

/// A sample worked on as a float, rounded and held to what 16 bits can say,
/// so the cast can't wrap.
fn to_i16(sample: f32) -> i16 {
    #[allow(clippy::cast_possible_truncation)]
    let rounded = sample.round().clamp(-32768.0, 32767.0) as i16;
    rounded
}

fn build(config: Config) -> AudioProcessing {
    #[allow(clippy::cast_possible_truncation)]
    let played = StreamConfig::new(SAMPLE_RATE, PLAYED_CHANNELS as u16);
    AudioProcessing::builder()
        .config(config)
        .capture_config(StreamConfig::new(SAMPLE_RATE, CHANNELS))
        .render_config(played)
        .build()
}

/// Sounds made for the tests, here and in `device.rs`: nothing recorded is
/// kept in the repository. The voice is voice-like enough that the
/// levelling, which only moves for speech, takes it for somebody talking.
#[cfg(test)]
pub(crate) mod sounds {
    use super::SAMPLE_RATE;

    /// Held by a test that changes Settings' choice, or reads it through a
    /// microphone: the choice is one for the whole app, and tests run at the
    /// same time. Tokio's, since one of them holds it across its awaits.
    pub(crate) static CHOICE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    /// Somebody talking, `db` decibels down from a well-recorded voice
    /// (about −21 dBFS, peaks at −6): a pitched buzz whose pitch wanders,
    /// shaped by three formants that move from vowel to vowel, in syllables
    /// with gaps between them and a longer pause now and then.
    pub(crate) fn voice(seconds: f32, db: f32) -> Vec<i16> {
        voice_of(seconds, db, 120.0, 3.3)
    }

    /// Somebody else talking: [`voice`] at another pitch and pace, so the
    /// two are different sounds, as two people's voices are.
    pub(crate) fn another_voice(seconds: f32, db: f32) -> Vec<i16> {
        voice_of(seconds, db, 205.0, 2.6)
    }

    fn voice_of(seconds: f32, db: f32, pitch: f32, pace: f32) -> Vec<i16> {
        const VOWELS: [[f32; 3]; 5] = [
            [730.0, 1090.0, 2440.0],
            [270.0, 2290.0, 3010.0],
            [300.0, 870.0, 2240.0],
            [530.0, 1840.0, 2480.0],
            [570.0, 840.0, 2410.0],
        ];
        const WIDTHS: [f32; 3] = [90.0, 110.0, 160.0];
        const WEIGHTS: [f32; 3] = [1.0, 0.6, 0.3];
        let rate = SAMPLE_RATE as f32;
        let tau = std::f32::consts::TAU;
        let mut phase = [0.0f32; 40];
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let count = (seconds * rate) as usize;
        let mut out = Vec::with_capacity(count);
        for n in 0..count {
            #[allow(clippy::cast_precision_loss)]
            let t = n as f32 / rate;
            let syllable = t * pace;
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let k = syllable as usize;
            #[allow(clippy::cast_precision_loss)]
            let within = syllable - k as f32;
            let envelope = if within < 0.75 && k % 7 != 6 {
                (std::f32::consts::PI * within / 0.75).sin().powi(2)
            } else {
                0.0
            };
            let pitch = pitch * (1.0 + 0.08 * (tau * 0.9 * t).sin() + 0.03 * (tau * 5.1 * t).sin());
            let vowel = VOWELS[k % VOWELS.len()];
            let mut sample = 0.0f32;
            for (h, phase) in phase.iter_mut().enumerate().skip(1) {
                #[allow(clippy::cast_precision_loss)]
                let harmonic = h as f32;
                let frequency = pitch * harmonic;
                if frequency > 7000.0 {
                    break;
                }
                *phase = (*phase + tau * frequency / rate) % tau;
                let mut weight = 0.02;
                for i in 0..3 {
                    weight += WEIGHTS[i] / (1.0 + ((frequency - vowel[i]) / WIDTHS[i]).powi(2));
                }
                sample += weight / harmonic.sqrt() * phase.sin();
            }
            out.push(envelope * sample);
        }
        let peak = out.iter().fold(0.0f32, |most, s| most.max(s.abs()));
        let scale = 0.5 * 10f32.powf(db / 20.0) / peak * f32::from(i16::MAX);
        #[allow(clippy::cast_possible_truncation)]
        let samples = out
            .iter()
            .map(|s| (s * scale).clamp(-32768.0, 32767.0) as i16)
            .collect();
        samples
    }

    /// A ceiling fan (#1055), `dbfs` loud: air pushed by the blades, mostly
    /// low, swelling as each blade passes eight times a second, over the
    /// motor's hum at twice the mains' 60 Hz, with its overtones. The same
    /// every run.
    pub(crate) fn fan(seconds: f32, dbfs: f32) -> Vec<i16> {
        let rate = SAMPLE_RATE as f32;
        let tau = std::f32::consts::TAU;
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let count = (seconds * rate) as usize;
        let mut state = 0x9e37_79b9u32;
        let (mut low, mut lower) = (0.0f32, 0.0f32);
        let mut out = Vec::with_capacity(count);
        for n in 0..count {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            #[allow(clippy::cast_precision_loss)]
            let white = (state >> 8) as f32 / (1u32 << 23) as f32 - 1.0;
            // Twice through a gentle low-pass: air, not hiss.
            low += 0.12 * (white - low);
            lower += 0.12 * (low - lower);
            #[allow(clippy::cast_precision_loss)]
            let t = n as f32 / rate;
            let blades = 1.0 + 0.35 * (tau * 8.0 * t).sin();
            let hum = 0.06 * (tau * 120.0 * t).sin()
                + 0.03 * (tau * 240.0 * t).sin()
                + 0.015 * (tau * 360.0 * t).sin();
            out.push(lower * blades + hum);
        }
        #[allow(clippy::cast_precision_loss)]
        let rms = (out.iter().map(|s| s * s).sum::<f32>() / count as f32).sqrt();
        let scale = 10f32.powf(dbfs / 20.0) / rms * f32::from(i16::MAX);
        #[allow(clippy::cast_possible_truncation)]
        let samples = out
            .iter()
            .map(|s| (s * scale).clamp(-32768.0, 32767.0) as i16)
            .collect();
        samples
    }

    /// Steady hiss, as a fan or a noisy input makes: the same every run.
    pub(crate) fn hiss(seconds: f32, dbfs: f32) -> Vec<i16> {
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let count = (seconds * SAMPLE_RATE as f32) as usize;
        // Uniform noise between −1 and 1 has an RMS of 1/√3.
        let amplitude = 10f32.powf(dbfs / 20.0) * 3f32.sqrt() * f32::from(i16::MAX);
        let mut state = 0x2545_f491u32;
        (0..count)
            .map(|_| {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                #[allow(clippy::cast_precision_loss)]
                let unit = (state >> 8) as f32 / (1u32 << 23) as f32 - 1.0;
                #[allow(clippy::cast_possible_truncation)]
                let sample = (unit * amplitude) as i16;
                sample
            })
            .collect()
    }

    /// How loud samples are, in dBFS: 0 the loudest there is.
    pub(crate) fn dbfs(samples: &[i16]) -> f32 {
        let rms = crate::voice::level::rms(samples);
        if rms <= 0.0 {
            return -120.0;
        }
        20.0 * (rms / f32::from(i16::MAX)).log10()
    }
}

#[cfg(test)]
mod tests {
    use super::sounds::{another_voice, dbfs, fan, hiss, voice};
    use super::*;
    use crate::voice::audio::FRAME_SAMPLES;

    /// A sound through a cleaner, a frame at a time, as a microphone's is.
    fn through(cleaner: &mut Cleaner, sound: &[i16]) -> Vec<i16> {
        let mut out = sound.to_vec();
        for frame in out.chunks_mut(FRAME_SAMPLES) {
            cleaner.clean(frame);
        }
        out
    }

    /// The last `seconds` of a sound: after the levelling has settled.
    fn end(sound: &[i16], seconds: usize) -> &[i16] {
        &sound[sound.len() - seconds * SAMPLE_RATE as usize..]
    }

    /// #904: a microphone 20 dB quiet, and one 30 dB quiet, both come out
    /// at a speaking level, not where they went in.
    #[test]
    fn a_quiet_voice_comes_out_at_a_speaking_level() {
        for (down, least_gain) in [(-20.0, 12.0), (-30.0, 20.0)] {
            let said = voice(12.0, down);
            let heard = through(&mut Cleaner::new(Cleanup::ALL), &said);
            let (before, after) = (dbfs(end(&said, 4)), dbfs(end(&heard, 4)));
            assert!(
                (-30.0..=-18.0).contains(&after),
                "a voice at {before:.1} dBFS came out at {after:.1} dBFS, not a speaking level"
            );
            assert!(
                after - before >= least_gain,
                "a voice {down} dB down gained only {:.1} dB",
                after - before
            );
        }
    }

    /// A microphone that was fine is still about as loud as it was.
    #[test]
    fn a_normal_voice_stays_about_where_it_was() {
        let said = voice(8.0, 0.0);
        let heard = through(&mut Cleaner::new(Cleanup::ALL), &said);
        let moved = dbfs(end(&heard, 4)) - dbfs(end(&said, 4));
        assert!(moved.abs() <= 3.0, "a normal voice moved by {moved:.1} dB");
    }

    /// The echo canceller hears the microphone at its own level: it tells a
    /// microphone clipping on loud speakers by samples at the very top,
    /// which a voice turned down before it never reaches (#1055). So the
    /// headroom is taken after it.
    #[test]
    fn the_echo_canceller_hears_the_microphone_as_it_came() {
        let first = Cleanup::ALL.first();
        assert!(first.echo_canceller.is_some());
        assert!(
            first.pre_amplifier.is_none(),
            "the microphone is turned up or down first"
        );
        let adjustment = first
            .capture_level_adjustment
            .expect("the voice is handed on with headroom");
        assert!(
            (adjustment.pre_gain_factor - 1.0).abs() < f32::EPSILON,
            "the microphone is turned by {} before the echo canceller",
            adjustment.pre_gain_factor
        );
        assert!(adjustment.analog_mic_gain_emulation.is_none());
        assert!(
            (adjustment.post_gain_factor - ratio(-HEADROOM_DB)).abs() < f32::EPSILON,
            "the headroom isn't taken at the end"
        );
    }

    /// A voice louder than the samples can hold once levelled is held under
    /// the top by the limiter, not flattened against it.
    #[test]
    fn a_loud_voice_is_limited_not_clipped() {
        let said = voice(6.0, 5.0);
        let heard = through(&mut Cleaner::new(Cleanup::ALL), &said);
        let flat = heard
            .windows(3)
            .filter(|run| run.iter().all(|s| s.unsigned_abs() >= 32_767))
            .count();
        assert_eq!(flat, 0, "{flat} runs of samples flat against the top");
    }

    /// A noise gate's silence, or a muted input's, stays exactly silence:
    /// levelling moves for speech only (Matt's own microphone, 2026-10-03).
    #[test]
    fn silence_stays_silence() {
        let heard = through(
            &mut Cleaner::new(Cleanup::ALL),
            &vec![0i16; 5 * SAMPLE_RATE as usize],
        );
        assert!(
            heard.iter().all(|s| *s == 0),
            "silence came out as something"
        );
    }

    /// A quiet room with nobody talking isn't turned up into hiss. This is
    /// also what fails if WebRTC's suppression is taken out from under
    /// RNNoise (#1055): this hiss looks like a voice to RNNoise, which
    /// leaves it, and the levelling's first gain turns it up.
    #[test]
    fn a_quiet_room_is_not_turned_up() {
        let room = hiss(10.0, -60.0);
        let heard = through(&mut Cleaner::new(Cleanup::ALL), &room);
        let moved = dbfs(end(&heard, 4)) - dbfs(end(&room, 4));
        assert!(moved <= 3.0, "a quiet room got {moved:.1} dB louder");
    }

    /// Noise suppression by itself takes steady noise down, and moves no
    /// level: the levelling switch is off.
    #[test]
    fn noise_suppression_takes_steady_noise_down() {
        let room = hiss(10.0, -40.0);
        let only_noise = Cleanup {
            noise: true,
            ..Cleanup::NONE
        };
        let heard = through(&mut Cleaner::new(only_noise), &room);
        let moved = dbfs(end(&heard, 4)) - dbfs(end(&room, 4));
        assert!(
            moved <= -6.0,
            "steady noise moved by {moved:.1} dB, not down by 6 or more"
        );

        let said = voice(8.0, -20.0);
        let voiced = through(&mut Cleaner::new(only_noise), &said);
        let moved = dbfs(end(&voiced, 4)) - dbfs(end(&said, 4));
        assert!(
            moved.abs() <= 3.0,
            "with levelling off, a voice moved by {moved:.1} dB"
        );
    }

    /// #1055: a ceiling fan behind a quiet microphone, which the levelling
    /// turns up with the voice. With WebRTC's suppression alone the fan came
    /// out 5 dB louder than it went in, 24 dB under the voice once the
    /// talking stopped and 25 in the pauses between words. With RNNoise
    /// after it, it comes out 42 to 45 dB under once the talking stops
    /// (measured with the fan starting at points through a ten-millisecond
    /// piece; the test runs one) and about 36 in the pauses: close to
    /// silent, in a voice message and in a call, and the voice still at a
    /// speaking level.
    #[test]
    fn a_fan_is_close_to_silent_between_words() {
        let rate = SAMPLE_RATE as usize;
        // Twelve seconds of talking over the fan, 14 dB under the voice,
        // then four of the fan alone.
        let talking = voice(12.0, -20.0);
        let mut said = fan(16.0, -55.0);
        for (sample, voice) in said.iter_mut().zip(&talking) {
            *sample = sample.saturating_add(*voice);
        }
        let nothing = vec![0i16; said.len()];
        for (what, cleanup) in [
            ("a voice message", Cleanup::ALL.with_nothing_played()),
            ("a call", Cleanup::ALL),
        ] {
            // In a call the speakers are open, playing silence here.
            let heard = beside_speakers(&mut Cleaner::new(cleanup), &nothing, &said, 0, 0.0);
            let voice = dbfs(&heard[8 * rate..12 * rate]);
            let left = dbfs(&heard[13 * rate..]);
            let between = dbfs(&pauses(&talking, &heard));
            assert!(
                (-30.0..=-18.0).contains(&voice),
                "in {what}, the voice came out at {voice:.1} dBFS, not a speaking level"
            );
            assert!(
                voice - left >= 36.0,
                "in {what}, the fan came out {:.1} dB under the voice, at {left:.1} dBFS",
                voice - left
            );
            assert!(
                voice - between >= 30.0,
                "in {what}, between words the fan came out {:.1} dB under the voice",
                voice - between
            );
        }
    }

    /// What's heard in the pauses between words, from the third second on
    /// (the clean-up has learned the room by then): wherever `talking` is
    /// silent for a third of a second or more, from a tenth of a second in,
    /// past the clean-up's own delays, to the next word.
    fn pauses(talking: &[i16], heard: &[i16]) -> Vec<i16> {
        let rate = SAMPLE_RATE as usize;
        let mut kept = Vec::new();
        let mut quiet_from = None;
        for (at, &sample) in talking.iter().enumerate() {
            match (sample == 0, quiet_from) {
                (true, None) => quiet_from = Some(at),
                (false, Some(from)) => {
                    if at - from >= rate / 3 && from >= 3 * rate {
                        kept.extend_from_slice(&heard[from + rate / 10..at]);
                    }
                    quiet_from = None;
                }
                _ => {}
            }
        }
        assert!(kept.len() >= rate, "the voice had no pauses to listen in");
        kept
    }

    /// Both switches off is the microphone as it came, to the sample: for
    /// somebody whose own hardware does all this.
    #[test]
    fn with_both_off_nothing_is_touched() {
        let said = voice(2.0, -20.0);
        let heard = through(&mut Cleaner::new(Cleanup::NONE), &said);
        assert_eq!(heard, said);
    }

    /// Settings changed in a call: the next frames follow it, both ways.
    #[test]
    fn a_cleaner_follows_settings() {
        let said = voice(8.0, -20.0);
        let mut cleaner = Cleaner::new(Cleanup::NONE);
        cleaner.follow(Cleanup::ALL);
        let heard = through(&mut cleaner, &said);
        assert!(
            dbfs(end(&heard, 4)) - dbfs(end(&said, 4)) >= 12.0,
            "switched on, it levelled nothing"
        );
        cleaner.follow(Cleanup::NONE);
        assert_eq!(
            through(&mut cleaner, &said),
            said,
            "switched off, it still changed samples"
        );
    }

    /// A one-channel sound as both speakers play it: the same in each.
    fn in_both(mono: &[i16]) -> Vec<i16> {
        mono.iter().flat_map(|s| [*s, *s]).collect()
    }

    /// A microphone and the speakers beside it, for the echo tests: `theirs`
    /// plays, and the microphone hears it `delay` samples later at `echo`
    /// decibels, under `mine`. What comes out of the cleaner.
    fn beside_speakers(
        cleaner: &mut Cleaner,
        theirs: &[i16],
        mine: &[i16],
        delay: usize,
        echo: f32,
    ) -> Vec<i16> {
        let gain = 10f32.powf(echo / 20.0);
        let mut heard = Vec::with_capacity(theirs.len());
        for (at, played) in theirs.chunks(FRAME_SAMPLES).enumerate() {
            cleaner.played(&in_both(played));
            let start = at * FRAME_SAMPLES;
            let mut frame: Vec<i16> = (start..start + played.len())
                .map(|i| {
                    let back = if i >= delay {
                        f32::from(theirs[i - delay]) * gain
                    } else {
                        0.0
                    };
                    #[allow(clippy::cast_possible_truncation)]
                    let sample = (back + f32::from(mine[i])).clamp(-32768.0, 32767.0) as i16;
                    sample
                })
                .collect();
            cleaner.clean(&mut frame);
            heard.extend(frame);
        }
        heard
    }

    const ONLY_ECHO: Cleanup = Cleanup {
        echo: true,
        ..Cleanup::NONE
    };

    /// #906: on speakers, what Linger plays comes back into the microphone
    /// a moment later. With nobody talking at this end, next to nothing of
    /// it goes out again.
    #[test]
    fn what_the_speakers_play_is_taken_out_of_the_microphone() {
        let theirs = another_voice(10.0, 0.0);
        let silence = vec![0i16; theirs.len()];
        // 60 ms later, 10 dB down: speakers on a desk by the microphone.
        let delay = SAMPLE_RATE as usize * 60 / 1000;
        let heard = beside_speakers(
            &mut Cleaner::new(ONLY_ECHO),
            &theirs,
            &silence,
            delay,
            -10.0,
        );
        let echo = dbfs(end(&theirs, 4)) - 10.0;
        let left = dbfs(end(&heard, 4));
        assert!(
            echo - left >= 30.0,
            "an echo at {echo:.1} dBFS came out at {left:.1} dBFS"
        );

        // Switched off, it goes out as it came in.
        let through = beside_speakers(
            &mut Cleaner::new(Cleanup::NONE),
            &theirs,
            &silence,
            delay,
            -10.0,
        );
        assert!((dbfs(end(&through, 4)) - echo).abs() <= 1.0);
    }

    /// Your own voice comes through while theirs is playing: both talking at
    /// once costs a few decibels, not the voice.
    #[test]
    fn your_voice_comes_through_while_theirs_plays() {
        let theirs = another_voice(10.0, 0.0);
        let mine = voice(10.0, 0.0);
        let delay = SAMPLE_RATE as usize * 60 / 1000;
        let heard = beside_speakers(&mut Cleaner::new(ONLY_ECHO), &theirs, &mine, delay, -10.0);
        let lost = dbfs(end(&mine, 4)) - dbfs(end(&heard, 4));
        assert!(
            (-1.0..=6.0).contains(&lost),
            "with both talking, this end's voice came out {lost:.1} dB down"
        );
    }

    /// With headphones nothing comes back: once the canceller has worked
    /// that out, a few seconds in, the voice is left as it was, whatever is
    /// playing.
    #[test]
    fn with_no_echo_a_voice_is_left_alone() {
        let theirs = another_voice(12.0, 0.0);
        let mine = voice(12.0, 0.0);
        let mut cleaner = Cleaner::new(ONLY_ECHO);
        let mut heard = Vec::with_capacity(mine.len());
        for (played, said) in theirs.chunks(FRAME_SAMPLES).zip(mine.chunks(FRAME_SAMPLES)) {
            cleaner.played(&in_both(played));
            let mut frame = said.to_vec();
            cleaner.clean(&mut frame);
            heard.extend(frame);
        }
        // From four seconds to eight: by four it has worked it out
        // (`NO_ECHO_BY`), where WebRTC's default was still holding the
        // voice down.
        let rate = SAMPLE_RATE as usize;
        let moved = dbfs(&heard[4 * rate..8 * rate]) - dbfs(&mine[4 * rate..8 * rate]);
        assert!(
            moved.abs() <= 2.0,
            "with no echo, a voice moved by {moved:.1} dB"
        );
    }

    /// What's played arrives in any lengths, and unevenly: 441 samples at a
    /// time, then several frames at once. The echo still goes.
    #[test]
    fn what_is_played_may_come_in_any_pieces() {
        let theirs = another_voice(10.0, 0.0);
        let delay = SAMPLE_RATE as usize * 80 / 1000;
        let mut cleaner = Cleaner::new(ONLY_ECHO);
        let mut heard = Vec::with_capacity(theirs.len());
        let mut told = 0;
        for (at, frame) in theirs.chunks(FRAME_SAMPLES).enumerate() {
            // Every seventh frame's worth is held back and told with the next.
            let upto = if at % 7 == 3 {
                told
            } else {
                (at + 1) * FRAME_SAMPLES
            };
            while told < upto {
                let next = (told + 441).min(upto);
                cleaner.played(&in_both(&theirs[told..next]));
                told = next;
            }
            let start = at * FRAME_SAMPLES;
            let mut echo: Vec<i16> = (start..start + frame.len())
                .map(|i| if i >= delay { theirs[i - delay] / 2 } else { 0 })
                .collect();
            cleaner.clean(&mut echo);
            heard.extend(echo);
        }
        let echo = dbfs(end(&theirs, 4)) - 6.0;
        let left = dbfs(end(&heard, 4));
        assert!(
            echo - left >= 30.0,
            "told unevenly, an echo at {echo:.1} dBFS came out at {left:.1} dBFS"
        );
    }

    /// A shared screen's sound is stereo, and the canceller is told both
    /// sides (#909's review). A sound that's opposite in the two speakers,
    /// heard more from the left one, comes back into the microphone though
    /// its average is silence; told both sides, the canceller takes it out
    /// once it has seen the two differ (a quarter of a minute here, for a
    /// case made as hard as it gets).
    #[test]
    fn a_sound_opposite_in_the_two_speakers_is_taken_out_too() {
        let left = another_voice(24.0, 0.0);
        let delay = SAMPLE_RATE as usize * 60 / 1000;
        let mut cleaner = Cleaner::new(ONLY_ECHO);
        let mut echo = Vec::with_capacity(left.len());
        let mut heard = Vec::with_capacity(left.len());
        for (at, frame) in left.chunks(FRAME_SAMPLES).enumerate() {
            let played: Vec<i16> = frame
                .iter()
                .flat_map(|s| [*s, s.saturating_neg()])
                .collect();
            cleaner.played(&played);
            // The left speaker at -8 dB and the right at -20 dB: 0.4 and 0.1.
            let start = at * FRAME_SAMPLES;
            let mut back: Vec<i16> = (start..start + frame.len())
                .map(|i| {
                    if i < delay {
                        return 0;
                    }
                    let side = f32::from(left[i - delay]);
                    #[allow(clippy::cast_possible_truncation)]
                    let sample = (side * 0.4 - side * 0.1) as i16;
                    sample
                })
                .collect();
            echo.extend_from_slice(&back);
            cleaner.clean(&mut back);
            heard.extend(back);
        }
        let (came, left_over) = (dbfs(end(&echo, 4)), dbfs(end(&heard, 4)));
        assert!(
            came - left_over >= 30.0,
            "an echo at {came:.1} dBFS, opposite in the two speakers, came out at {left_over:.1} dBFS"
        );
    }

    /// A microphone with no speakers beside it has no echo to cancel, and
    /// nothing is ever told to it: its other switches stay as they are.
    #[test]
    fn a_microphone_alone_cancels_no_echo() {
        assert_eq!(
            Cleanup::ALL.with_nothing_played(),
            Cleanup {
                echo: false,
                ..Cleanup::ALL
            }
        );
        // And what's told to a cleaner with echo cancelling off is dropped.
        let said = voice(2.0, -20.0);
        let mut cleaner = Cleaner::new(Cleanup::NONE);
        cleaner.played(&in_both(&said));
        assert_eq!(through(&mut cleaner, &said), said);
    }

    /// What levelling learned on one microphone isn't used on the next: the
    /// gain goes back to where it starts.
    #[test]
    fn a_restart_forgets_the_level_it_learned() {
        let said = voice(10.0, -30.0);
        let mut cleaner = Cleaner::new(Cleanup::ALL);
        let settled = through(&mut cleaner, &said);
        let learned = dbfs(end(&settled, 2)) - dbfs(end(&said, 2));
        cleaner.restart();
        let first = &said[..SAMPLE_RATE as usize];
        let again = through(&mut cleaner, first);
        let afresh = dbfs(&again) - dbfs(first);
        assert!(
            learned - afresh >= 8.0,
            "after a restart the gain was {afresh:.1} dB, against {learned:.1} dB learned"
        );
    }

    /// A frame that isn't whole pieces has its end passed as it came.
    #[test]
    fn what_is_left_over_passes_as_it_came() {
        let said = voice(1.0, -20.0);
        let mut frame = said[..FRAME_SAMPLES + 100].to_vec();
        Cleaner::new(Cleanup::ALL).clean(&mut frame);
        assert_eq!(
            frame[FRAME_SAMPLES..],
            said[FRAME_SAMPLES..FRAME_SAMPLES + 100]
        );
        assert_ne!(frame[..FRAME_SAMPLES], said[..FRAME_SAMPLES]);
    }

    /// Settings' choice reaches every microphone, and starts with everything
    /// on. Put back at the end: other tests read it.
    #[test]
    fn what_settings_chose_is_what_microphones_read() {
        let _settings = super::sounds::CHOICE.blocking_lock();
        let was = chosen();
        let noise_and_echo = Cleanup {
            level: false,
            ..Cleanup::ALL
        };
        choose(noise_and_echo);
        assert_eq!(chosen(), noise_and_echo);
        choose(was);
        assert_eq!(Cleanup::default(), Cleanup::ALL);
    }
}
