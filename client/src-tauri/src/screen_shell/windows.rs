//! Sharing a screen from the Windows app (#1030, SPEC §4.20): captured,
//! shrunk and encoded on the graphics card, so the picture never leaves it
//! until it's H.264.
//!
//! - **Windows Graphics Capture**, from the system's own picker (`pick`).
//!   What was picked is never asked its name (hard rule 2): the item gives
//!   pictures, and how big they are.
//! - **Shrunk and turned into NV12 by shaders** (`windows.hlsl`): the
//!   screen's BGRA into the encoder's NV12, in BT.709's limited range, at the
//!   share's size, black around a picture of another shape. Direct3D 11's
//!   video processor would do the same, but GitHub's Windows machines have
//!   none, and shaders run on every card, so the tests there run this.
//! - **H.264 from the card's own encoder**, through Media Foundation:
//!   NVIDIA's, AMD's and Intel's, on the card that draws the share. Its
//!   frames go out in the screen socket's shape, as the Linux shell's do.
//! - **The page shares by itself otherwise** (`share.ts`): a Windows without
//!   Graphics Capture, or a card with no encoder that works (`available`).
//!
//! Threads: Windows hands each new picture to a thread of its own, which
//! keeps the ones the speed allows (`Pacer`); one thread here (`Pump`) does
//! all the drawing on the card, hands pictures to the encoder, and makes
//! the preview and the look; the card's encoder, which works by itself,
//! says when it's ready for a picture and when a frame is done, on one more
//! (`events`).

use std::collections::VecDeque;
use std::mem::ManuallyDrop;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use linger_core::screen::{ScreenCodec, ScreenQuality};
use windows::core::{s, IInspectable, Interface, GUID, HRESULT, PCSTR};
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{
    Direct3D11CaptureFrame, Direct3D11CaptureFramePool, GraphicsCaptureAccess,
    GraphicsCaptureAccessKind, GraphicsCaptureItem, GraphicsCapturePicker, GraphicsCaptureSession,
};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Win32::Foundation::{HGLOBAL, HMODULE, HWND};
use windows::Win32::Graphics::Direct3D::Fxc::{D3DCompile, D3DCOMPILE_OPTIMIZATION_LEVEL3};
use windows::Win32::Graphics::Direct3D::{
    ID3DBlob, D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST, D3D11_SRV_DIMENSION_TEXTURE2D,
    D3D_DRIVER_TYPE_HARDWARE, D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_11_1,
};
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Buffer, ID3D11Device, ID3D11DeviceContext, ID3D11Multithread,
    ID3D11PixelShader, ID3D11RenderTargetView, ID3D11SamplerState, ID3D11ShaderResourceView,
    ID3D11Texture2D, ID3D11VertexShader, D3D11_BIND_CONSTANT_BUFFER, D3D11_BIND_RENDER_TARGET,
    D3D11_BIND_SHADER_RESOURCE, D3D11_BUFFER_DESC, D3D11_COMPARISON_NEVER, D3D11_CPU_ACCESS_READ,
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
    D3D11_FILTER_MIN_MAG_MIP_LINEAR, D3D11_FORMAT_SUPPORT_RENDER_TARGET,
    D3D11_FORMAT_SUPPORT_SHADER_SAMPLE, D3D11_FORMAT_SUPPORT_TEXTURE2D, D3D11_MAPPED_SUBRESOURCE,
    D3D11_MAP_FLAG_DO_NOT_WAIT, D3D11_MAP_READ, D3D11_RENDER_TARGET_VIEW_DESC,
    D3D11_RENDER_TARGET_VIEW_DESC_0, D3D11_RTV_DIMENSION_TEXTURE2D, D3D11_SAMPLER_DESC,
    D3D11_SDK_VERSION, D3D11_SHADER_RESOURCE_VIEW_DESC, D3D11_SHADER_RESOURCE_VIEW_DESC_0,
    D3D11_TEX2D_RTV, D3D11_TEX2D_SRV, D3D11_TEXTURE2D_DESC, D3D11_TEXTURE_ADDRESS_CLAMP,
    D3D11_USAGE, D3D11_USAGE_DEFAULT, D3D11_USAGE_STAGING, D3D11_VIEWPORT,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_NV12, DXGI_FORMAT_R8G8_UNORM,
    DXGI_FORMAT_R8_UNORM, DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::{IDXGIDevice, DXGI_ERROR_WAS_STILL_DRAWING};
use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_ContainerFormatJpeg, GUID_WICPixelFormat24bppBGR,
    IWICImagingFactory, WICBitmapEncoderNoCache,
};
use windows::Win32::Media::MediaFoundation::{
    eAVEncAV1VProfile_Main_420_8, eAVEncCommonRateControlMode_CBR, eAVEncH264VProfile_Base,
    eAVEncH264VProfile_ConstrainedBase, CLSID_MSH264EncoderMFT, CODECAPI_AVEncCommonMeanBitRate,
    CODECAPI_AVEncCommonRateControlMode, CODECAPI_AVEncMPVDefaultBPictureCount,
    CODECAPI_AVEncMPVGOPSize, CODECAPI_AVEncVideoForceKeyFrame, CODECAPI_AVLowLatencyMode,
    ICodecAPI, IMF2DBuffer, IMFActivate, IMFAttributes, IMFDXGIDeviceManager,
    IMFMediaEventGenerator, IMFMediaType, IMFSample, IMFShutdown, IMFTransform,
    METransformHaveOutput, METransformNeedInput, MFCreateAttributes, MFCreateDXGIDeviceManager,
    MFCreateDXGISurfaceBuffer, MFCreateMediaType, MFCreateMemoryBuffer, MFCreateSample,
    MFMediaType_Video, MFNominalRange_16_235, MFSampleExtension_CleanPoint, MFStartup, MFTEnum2,
    MFVideoFormat_AV1, MFVideoFormat_H264, MFVideoFormat_NV12, MFVideoInterlace_Progressive,
    MFVideoPrimaries_BT709, MFVideoTransFunc_709, MFVideoTransferMatrix_BT709,
    MEDIA_EVENT_GENERATOR_GET_EVENT_FLAGS, MFSTARTUP_LITE, MFT_CATEGORY_VIDEO_ENCODER,
    MFT_ENUM_ADAPTER_LUID, MFT_ENUM_FLAG_HARDWARE, MFT_ENUM_FLAG_SORTANDFILTER,
    MFT_MESSAGE_COMMAND_FLUSH, MFT_MESSAGE_NOTIFY_BEGIN_STREAMING,
    MFT_MESSAGE_NOTIFY_START_OF_STREAM, MFT_MESSAGE_SET_D3D_MANAGER, MFT_OUTPUT_DATA_BUFFER,
    MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES, MFT_OUTPUT_STREAM_INFO,
    MFT_OUTPUT_STREAM_PROVIDES_SAMPLES, MFT_REGISTER_TYPE_INFO, MF_E_TRANSFORM_NEED_MORE_INPUT,
    MF_E_TRANSFORM_STREAM_CHANGE, MF_MT_AVG_BITRATE, MF_MT_FRAME_RATE, MF_MT_FRAME_SIZE,
    MF_MT_INTERLACE_MODE, MF_MT_MAJOR_TYPE, MF_MT_MPEG2_PROFILE, MF_MT_MPEG_SEQUENCE_HEADER,
    MF_MT_PIXEL_ASPECT_RATIO, MF_MT_SUBTYPE, MF_MT_TRANSFER_FUNCTION, MF_MT_VIDEO_NOMINAL_RANGE,
    MF_MT_VIDEO_PRIMARIES, MF_MT_YUV_MATRIX, MF_SA_D3D11_AWARE, MF_TRANSFORM_ASYNC,
    MF_TRANSFORM_ASYNC_UNLOCK, MF_VERSION,
};
use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_MULTITHREADED, STREAM_SEEK_CUR, STREAM_SEEK_SET,
};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::System::WinRT::Direct3D11::{
    CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess,
};

use super::common::{
    av1_starts, fit, has_av1_header, looks_black, nal_types, packed, with_parameter_sets,
    Av1Headers, Av1Trial, Ended, Outlets, Pacer, Speed, KEYFRAME_EVERY_S, LOOK_FPS, LOOK_HEIGHT,
    LOOK_WIDTH, PREVIEW_FPS, PREVIEW_HEIGHT, PREVIEW_WIDTH, STILL_EVERY_MS,
};

/// The shaders, compiled once a run by Windows' own compiler
/// (`d3dcompiler_47`, part of Windows since 8.1).
const SHADERS: &str = include_str!("windows.hlsl");

/// Pictures the capture keeps ready: two, as Windows' own samples use.
const POOL_BUFFERS: i32 = 2;
/// Pictures in the encoder's format at once: the newest captured, the last
/// sent (kept to send again on a still screen), and two the encoder may
/// still be reading. With none free, a new picture is let go.
const SLOTS: usize = 4;
/// The smallest picture sent: a card's encoder has a smallest size (160 by
/// 64 on NVIDIA's), so a tiny window goes out at this size, black around
/// it, rather than fail (as the Linux shell's `SMALLEST_H264`).
const SMALLEST: (u32, u32) = (320, 180);
/// How long a card's encoder has to make a frame when asked whether it works.
const TRIAL_FOR: Duration = Duration::from_secs(5);
/// How long stopping waits for the encoder's own thread, which only a
/// broken driver would hold: past it, the thread is left to end by itself.
const STOP_WAIT: Duration = Duration::from_secs(2);
/// How often a picture being copied back from the card is asked about.
const READ_BACK_EVERY: Duration = Duration::from_millis(4);

/// Set once a share from here failed, at the picker, at its start or
/// partway: the rest of this run shares from the page instead
/// (`available`), in every window, rather than fail the same way again.
static FAILED: AtomicBool = AtomicBool::new(false);

/// Set once a share's AV1 encoder failed partway (#1032): that share ends
/// as failed, and later shares this run are the card's H.264 alone, as
/// before AV1, rather than the page's (`FAILED`).
static AV1_FAILED: AtomicBool = AtomicBool::new(false);

/// A share from here failed (`FAILED`).
fn failed() {
    FAILED.store(true, Ordering::Relaxed);
}

/// Whether a share from here failed this run: a window that asked
/// `available` before then still shares from the page next (`FAILED`).
pub fn gave_up() -> bool {
    FAILED.load(Ordering::Relaxed)
}

/// Where a share's encoders come from: its H.264, and its AV1 on the card.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Which {
    /// The graphics card's own encoder: what the app uses.
    Card,
    /// Microsoft's encoder, on the processor: for the tests, on GitHub's
    /// Windows machines, which have no graphics card. The app never uses
    /// it: without a card's encoder, the page shares.
    #[cfg_attr(not(test), allow(dead_code))]
    Software,
}

/// Why the picker gave no screen.
pub enum Refused {
    /// The picker was closed.
    Declined,
    /// It couldn't open, or Windows refused: its words.
    NoScreen(String),
}

/// `IInitializeWithWindow`, which puts the picker over Linger's window.
/// Declared here rather than taken from the `windows` crate, whose shell
/// part would be the biggest thing the app builds for one call.
/// Its method is `Initialize`: the name doesn't matter, its place does.
#[windows::core::interface("3E68D4BD-7135-4D10-8018-9FB6D9F33FA1")]
unsafe trait IInitializeWithWindow: windows::core::IUnknown {
    fn initialize(&self, hwnd: HWND) -> HRESULT;
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn said(error: &windows::core::Error) -> String {
    format!("{} ({:#010x})", error.message(), error.code().0)
}

/// COM on this thread, for as long as it's held: the multithreaded kind,
/// which Media Foundation and the capture's free-threaded pool want.
struct Com;

impl Com {
    fn new() -> Result<Self, String> {
        // SAFETY: undone in `drop`, on the same thread.
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }
            .ok()
            .map_err(|error| format!("COM: {}", said(&error)))?;
        Ok(Self)
    }
}

impl Drop for Com {
    fn drop(&mut self) {
        // SAFETY: this thread's own `CoInitializeEx`, which succeeded.
        unsafe { CoUninitialize() };
    }
}

/// Media Foundation, started once a run and left running.
fn media_foundation() -> Result<(), String> {
    static STARTED: OnceLock<Result<(), String>> = OnceLock::new();
    STARTED
        .get_or_init(|| {
            if !media_foundation_here() {
                return Err("no Media Foundation on this computer".into());
            }
            // SAFETY: no arguments but constants.
            unsafe { MFStartup(MF_VERSION, MFSTARTUP_LITE) }
                .map_err(|error| format!("Media Foundation: {}", said(&error)))
        })
        .clone()
}

/// Whether Media Foundation (`mfplat.dll`) is on this computer, asked
/// before it's first called. Windows' N editions leave it out unless their
/// Media Feature Pack is added, so the app links it only when first called
/// (`build.rs`): it starts without it, shares from the page, and calling it
/// missing would end the app.
fn media_foundation_here() -> bool {
    #[link(name = "kernel32", kind = "raw-dylib")]
    extern "system" {
        fn LoadLibraryExW(
            name: *const u16,
            file: *mut core::ffi::c_void,
            flags: u32,
        ) -> *mut core::ffi::c_void;
    }
    const LOAD_LIBRARY_SEARCH_SYSTEM32: u32 = 0x0000_0800;
    let name: Vec<u16> = "mfplat.dll\0".encode_utf16().collect();
    // SAFETY: a name ending in its nul, and Windows' own folder; the
    // library is kept loaded, as Media Foundation stays started.
    !unsafe {
        LoadLibraryExW(
            name.as_ptr(),
            std::ptr::null_mut(),
            LOAD_LIBRARY_SEARCH_SYSTEM32,
        )
    }
    .is_null()
}

/// Run `work` on a thread of its own with COM, and wait for it: the
/// Tauri commands' threads are the async runtime's, whose COM isn't ours
/// to set.
fn on_a_com_thread<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    std::thread::Builder::new()
        .name("linger-screen-ask".into())
        .spawn(move || {
            let _com = Com::new()?;
            work()
        })
        .map_err(|error| format!("no thread: {error}"))?
        .join()
        .map_err(|_| "the thread stopped".to_string())?
}

/// Whether this computer shares a screen from the shell: Windows Graphics
/// Capture, a graphics card that draws NV12, and an H.264 encoder on that
/// card that really makes frames, found once a run by encoding a few. A
/// share from here that failed says no for the rest of the run. Opens
/// nothing anybody sees.
pub fn available() -> bool {
    static FOUND: OnceLock<bool> = OnceLock::new();
    let found = *FOUND.get_or_init(
        || match on_a_com_thread(|| trial(Which::Card, (640, 360))) {
            Ok(()) => {
                // AV1's found now too, beside this, so a share needn't
                // wait for it and Share doesn't wait on its trial.
                let _ = std::thread::Builder::new()
                    .name("linger-screen-av1".into())
                    .spawn(av1_found);
                true
            }
            Err(why) => {
                eprintln!("linger: screens share from the page: {why}");
                false
            }
        },
    );
    found && !FAILED.load(Ordering::Relaxed)
}

/// Whether a share from here offers AV1 too (#1032): the shell shares, and
/// its card's AV1 encoder makes key frames a watcher can start from and
/// hasn't failed this run (`AV1_FAILED`).
pub fn av1_available() -> bool {
    available() && av1_found() && !AV1_FAILED.load(Ordering::Relaxed)
}

/// Whether the card's AV1 encoder passes its trial, found once a run. Most
/// cards have none: NVIDIA's from the RTX 40s, AMD's from the RX 7000s and
/// Intel's Arc do.
fn av1_found() -> bool {
    static FOUND: OnceLock<bool> = OnceLock::new();
    *FOUND.get_or_init(|| {
        match on_a_com_thread(|| trial_of(Which::Card, ScreenCodec::Av1, (640, 360))) {
            Ok(()) => true,
            Err(why) => {
                eprintln!("linger: screens share without AV1: {why}");
                false
            }
        }
    })
}

/// The biggest of Share's options this computer's card makes (#1031): a
/// few frames encoded at 4K, then at 1440p, as a share at Original size or
/// Best quality would. High where it makes neither. Found once a run.
pub fn biggest() -> ScreenQuality {
    static FOUND: OnceLock<ScreenQuality> = OnceLock::new();
    if !available() {
        return ScreenQuality::High;
    }
    *FOUND.get_or_init(|| {
        for quality in [ScreenQuality::Original, ScreenQuality::Best] {
            let speed = super::common::speed(quality, true);
            let size = (speed.max_width, speed.max_height);
            match on_a_com_thread(move || trial(Which::Card, size)) {
                Ok(()) => return quality,
                Err(why) => eprintln!("linger: the card can't share at {quality:?}: {why}"),
            }
        }
        ScreenQuality::High
    })
}

/// Encode a few frames of a plain picture `size` big with `which`, as a
/// share would, in H.264.
fn trial(which: Which, size: (u32, u32)) -> Result<(), String> {
    trial_of(which, ScreenCodec::Avc1, size)
}

/// Encode a few frames of a plain picture `size` big with `which` in
/// `codec`. AV1 passes only if its first frame is a key frame a watcher can
/// start from (`av1_starts`): what Media Foundation's AV1 encoders hand out
/// isn't written down anywhere, so a card whose AV1 isn't that shares in
/// H.264 alone, as before (#1032).
fn trial_of(which: Which, codec: ScreenCodec, size: (u32, u32)) -> Result<(), String> {
    // One at a time: AV1's runs on its own thread (`available`), and two on
    // one card at once could run past `TRIAL_FOR`, whose answer is kept.
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _one = lock(&ONE_AT_A_TIME);
    if !GraphicsCaptureSession::IsSupported().unwrap_or(false) {
        return Err("no Windows Graphics Capture".into());
    }
    media_foundation()?;
    let gpu = Gpu::new()?;
    let slot = Arc::new(gpu.slot(size)?);
    gpu.fill(&slot);
    let speed = super::common::speed(ScreenQuality::Original, true).fitted(size.0, size.1);
    let (made, frames) = mpsc::channel();
    let encoder = Encoder::open(
        &gpu,
        size,
        speed,
        which,
        codec,
        Box::new(move |_, key, bytes: Vec<u8>| {
            let starts = codec == ScreenCodec::Av1 && key && av1_starts(&bytes);
            let _ = made.send((key, starts));
        }),
        Box::new(|_| {}),
    )?;
    // Fed until a frame comes out, at a share's pace: a card's encoder
    // may want a few pictures before its first frame. AV1's until it has
    // made a key frame when asked, too (`Av1Trial`).
    let av1 = codec == ScreenCodec::Av1;
    let mut judge = Av1Trial::default();
    let until = Instant::now() + TRIAL_FOR;
    let mut frame = 0u64;
    let worked = loop {
        if Instant::now() >= until {
            break None;
        }
        encoder.submit(
            &gpu,
            Job {
                slot: slot.clone(),
                micros: frame * 16_667,
                key: frame == 0 || (av1 && judge.ask()),
            },
        )?;
        frame += 1;
        let Ok(first) = frames.recv_timeout(Duration::from_millis(16)) else {
            continue;
        };
        let said = std::iter::once(first)
            .chain(frames.try_iter())
            .find_map(|(key, starts)| {
                if av1 {
                    judge.made(key, starts)
                } else {
                    Some(Ok(()))
                }
            });
        if let Some(said) = said {
            break Some(said);
        }
    };
    encoder.close();
    let name = if av1 { "AV1" } else { "H.264" };
    match worked {
        Some(Ok(())) => Ok(()),
        Some(Err(why)) => Err(format!("the graphics card's {name} encoder: {why}")),
        None if av1 => Err(format!(
            "the graphics card's {name} encoder: {}",
            judge.short()
        )),
        None => Err(format!("the graphics card's {name} encoder made no frames")),
    }
}

/// Open the system's picker over the window `hwnd`, which Windows wants
/// done on that window's own thread, the app's main one. It answers on
/// `answer` once the picker closes, from a thread of its own.
pub fn pick(hwnd: isize, answer: mpsc::Sender<Result<GraphicsCaptureItem, Refused>>) {
    let opened = (|| {
        let picker = GraphicsCapturePicker::new()?;
        let over: IInitializeWithWindow = picker.cast()?;
        // SAFETY: the window is Linger's own, open while the picker is.
        unsafe { over.initialize(HWND(hwnd as *mut core::ffi::c_void)) }.ok()?;
        picker.PickSingleItemAsync()
    })();
    let picking = match opened {
        Ok(picking) => picking,
        Err(error) => {
            failed();
            let _ = answer.send(Err(Refused::NoScreen(said(&error))));
            return;
        }
    };
    let waiting = std::thread::Builder::new()
        .name("linger-screen-pick".into())
        .spawn(move || {
            let _com = Com::new();
            let _ = answer.send(match picking.join() {
                Ok(item) => Ok(item),
                // Closed without a pick: no item, and no error.
                Err(error) if error.code().is_ok() => Err(Refused::Declined),
                Err(error) => {
                    failed();
                    Err(Refused::NoScreen(said(&error)))
                }
            });
        });
    // No thread: `answer` went with the closure, and its end hears nothing.
    drop(waiting);
}

/// The size a share of a `width` by `height` screen is sent at: fitted to
/// the speed's largest, its shape kept, never bigger, and never smaller
/// than `SMALLEST`. Fixed for the share: a window that changes size is
/// fitted into it, black around it.
fn sent(width: u32, height: u32, speed: Speed) -> (u32, u32) {
    let (width, height) = fit(width, height, speed.max_width, speed.max_height);
    (width.max(SMALLEST.0), height.max(SMALLEST.1))
}

/// Where a picture goes in a bigger one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Place {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

/// `width` by `height` fitted into `into`, its shape kept, never bigger,
/// in even numbers, in the middle: black around it, where the shapes differ.
fn placed(width: u32, height: u32, into: (u32, u32)) -> Place {
    let (fitted_width, fitted_height) = fit(width, height, into.0, into.1);
    Place {
        x: (into.0.saturating_sub(fitted_width) / 2) & !1,
        y: (into.1.saturating_sub(fitted_height) / 2) & !1,
        width: fitted_width,
        height: fitted_height,
    }
}

/// How far from a pixel's middle each of its four taps sits, in the
/// source's pixels, for a pixel `scale` of them across. From two across,
/// on the corners between pixels, so each tap's bilinear read averages four
/// and the four taps all sixteen of a four-across pixel (and two by two of
/// a two-across one, from their middles). Less than two across, closer in,
/// down to the middle itself when nothing shrinks, so a share at its own
/// size is sent as sharp as it is.
fn tap(scale: f32) -> f32 {
    if scale >= 2.0 {
        scale / 4.0
    } else {
        (scale - 1.0).max(0.0) / 2.0
    }
}

/// A picture in the encoder's NV12, at the share's size, with the views
/// that draw into it and read it.
struct Slot {
    texture: ID3D11Texture2D,
    luma: ID3D11RenderTargetView,
    chroma: ID3D11RenderTargetView,
    planes: [Option<ID3D11ShaderResourceView>; 2],
    size: (u32, u32),
}

// SAFETY: Direct3D 11's resources and views are free-threaded, as its
// device is. A slot's views are only used on the pump's thread; other
// threads only hand its texture to the encoder.
unsafe impl Send for Slot {}
// SAFETY: as for Send.
unsafe impl Sync for Slot {}

/// A small picture, BGRA, drawn on the card and copied back: the preview's
/// or the look's.
struct Small {
    texture: ID3D11Texture2D,
    target: ID3D11RenderTargetView,
    read: Option<ID3D11ShaderResourceView>,
    staging: ID3D11Texture2D,
    size: (u32, u32),
    /// Copied to `staging`, not read back yet.
    waiting: bool,
}

/// One share's graphics card: its device, and what draws on it. Used on
/// one thread at a time.
struct Gpu {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    /// The card's id this boot, to find an encoder on the same card.
    luid: [u8; 8],
    cover: ID3D11VertexShader,
    to_luma: ID3D11PixelShader,
    to_chroma: ID3D11PixelShader,
    from_nv12: ID3D11PixelShader,
    shrink: ID3D11PixelShader,
    smooth: ID3D11SamplerState,
    fit: ID3D11Buffer,
}

/// The shaders' code, compiled.
struct Compiled {
    cover: Vec<u8>,
    to_luma: Vec<u8>,
    to_chroma: Vec<u8>,
    from_nv12: Vec<u8>,
    shrink: Vec<u8>,
}

fn compiled() -> Result<&'static Compiled, String> {
    static CODE: OnceLock<Result<Compiled, String>> = OnceLock::new();
    CODE.get_or_init(|| {
        Ok(Compiled {
            cover: compile(s!("cover"), s!("vs_4_0"))?,
            to_luma: compile(s!("to_luma"), s!("ps_4_0"))?,
            to_chroma: compile(s!("to_chroma"), s!("ps_4_0"))?,
            from_nv12: compile(s!("from_nv12"), s!("ps_4_0"))?,
            shrink: compile(s!("shrink"), s!("ps_4_0"))?,
        })
    })
    .as_ref()
    .map_err(Clone::clone)
}

fn blob_bytes(blob: &ID3DBlob) -> Vec<u8> {
    // SAFETY: the blob's own pointer and size, read while it's held.
    unsafe {
        std::slice::from_raw_parts(blob.GetBufferPointer().cast::<u8>(), blob.GetBufferSize())
    }
    .to_vec()
}

fn compile(entry: PCSTR, target: PCSTR) -> Result<Vec<u8>, String> {
    let mut code: Option<ID3DBlob> = None;
    let mut errors: Option<ID3DBlob> = None;
    // SAFETY: the source is a static string, its length given; the blobs
    // are ours on return.
    let done = unsafe {
        D3DCompile(
            SHADERS.as_ptr().cast(),
            SHADERS.len(),
            s!("windows.hlsl"),
            None,
            None,
            entry,
            target,
            D3DCOMPILE_OPTIMIZATION_LEVEL3,
            0,
            &mut code,
            Some(&mut errors),
        )
    };
    match (done, code) {
        (Ok(()), Some(code)) => Ok(blob_bytes(&code)),
        (done, _) => Err(format!(
            "the shaders didn't compile: {} {}",
            done.err().map(|error| said(&error)).unwrap_or_default(),
            errors
                .map(|errors| String::from_utf8_lossy(&blob_bytes(&errors)).into_owned())
                .unwrap_or_default()
        )),
    }
}

fn texture(
    device: &ID3D11Device,
    size: (u32, u32),
    format: DXGI_FORMAT,
    usage: D3D11_USAGE,
    bind: u32,
    cpu: u32,
) -> Result<ID3D11Texture2D, String> {
    let desc = D3D11_TEXTURE2D_DESC {
        Width: size.0,
        Height: size.1,
        MipLevels: 1,
        ArraySize: 1,
        Format: format,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        Usage: usage,
        BindFlags: bind,
        CPUAccessFlags: cpu,
        MiscFlags: 0,
    };
    let mut made = None;
    // SAFETY: the description is a local, the out pointer too.
    unsafe { device.CreateTexture2D(&desc, None, Some(&mut made)) }
        .map_err(|error| format!("a texture: {}", said(&error)))?;
    made.ok_or_else(|| "no texture".into())
}

fn render_view(
    device: &ID3D11Device,
    texture: &ID3D11Texture2D,
    format: DXGI_FORMAT,
) -> Result<ID3D11RenderTargetView, String> {
    let desc = D3D11_RENDER_TARGET_VIEW_DESC {
        Format: format,
        ViewDimension: D3D11_RTV_DIMENSION_TEXTURE2D,
        Anonymous: D3D11_RENDER_TARGET_VIEW_DESC_0 {
            Texture2D: D3D11_TEX2D_RTV { MipSlice: 0 },
        },
    };
    let mut view = None;
    // SAFETY: as for `texture`.
    unsafe { device.CreateRenderTargetView(texture, Some(&desc), Some(&mut view)) }
        .map_err(|error| format!("a view to draw in: {}", said(&error)))?;
    view.ok_or_else(|| "no view to draw in".into())
}

fn read_view(
    device: &ID3D11Device,
    texture: &ID3D11Texture2D,
    format: DXGI_FORMAT,
) -> Result<ID3D11ShaderResourceView, String> {
    let desc = D3D11_SHADER_RESOURCE_VIEW_DESC {
        Format: format,
        ViewDimension: D3D11_SRV_DIMENSION_TEXTURE2D,
        Anonymous: D3D11_SHADER_RESOURCE_VIEW_DESC_0 {
            Texture2D: D3D11_TEX2D_SRV {
                MostDetailedMip: 0,
                MipLevels: 1,
            },
        },
    };
    let mut view = None;
    // SAFETY: as for `texture`.
    unsafe { device.CreateShaderResourceView(texture, Some(&desc), Some(&mut view)) }
        .map_err(|error| format!("a view to read: {}", said(&error)))?;
    view.ok_or_else(|| "no view to read".into())
}

impl Gpu {
    /// The default graphics card, the one Windows draws the desktop with
    /// (or the one picked for Linger in Windows' graphics settings).
    fn new() -> Result<Self, String> {
        let mut device = None;
        let mut context = None;
        let levels = [D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0];
        // SAFETY: the out pointers are to locals.
        unsafe {
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_HARDWARE,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                Some(&levels),
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
        }
        .map_err(|error| format!("no graphics card: {}", said(&error)))?;
        let (Some(device), Some(context)) = (device, context) else {
            return Err("no graphics card".into());
        };
        // The encoder uses the same device from its own threads.
        if let Ok(guarded) = device.cast::<ID3D11Multithread>() {
            // SAFETY: a plain switch on the device.
            let _ = unsafe { guarded.SetMultithreadProtected(true) };
        }
        // SAFETY: a plain question of the device.
        let nv12 = unsafe { device.CheckFormatSupport(DXGI_FORMAT_NV12) }.unwrap_or(0);
        let needed = u32::try_from(
            D3D11_FORMAT_SUPPORT_TEXTURE2D.0
                | D3D11_FORMAT_SUPPORT_RENDER_TARGET.0
                | D3D11_FORMAT_SUPPORT_SHADER_SAMPLE.0,
        )
        .unwrap_or(u32::MAX);
        if nv12 & needed != needed {
            return Err("the graphics card can't draw NV12".into());
        }
        let adapter = device
            .cast::<IDXGIDevice>()
            // SAFETY: plain questions of the device and its card.
            .and_then(|dxgi| unsafe { dxgi.GetAdapter() })
            .and_then(|adapter| unsafe { adapter.GetDesc() })
            .map_err(|error| format!("the graphics card: {}", said(&error)))?;
        let mut luid = [0u8; 8];
        luid[..4].copy_from_slice(&adapter.AdapterLuid.LowPart.to_le_bytes());
        luid[4..].copy_from_slice(&adapter.AdapterLuid.HighPart.to_le_bytes());
        let code = compiled()?;
        let pixel = |bytes: &[u8]| {
            let mut shader = None;
            // SAFETY: compiled bytecode, the out pointer a local.
            unsafe { device.CreatePixelShader(bytes, None, Some(&mut shader)) }
                .map_err(|error| format!("a shader: {}", said(&error)))?;
            shader.ok_or_else(|| "no shader".to_string())
        };
        let mut cover = None;
        // SAFETY: as for `pixel`.
        unsafe { device.CreateVertexShader(&code.cover, None, Some(&mut cover)) }
            .map_err(|error| format!("a shader: {}", said(&error)))?;
        let sampler = D3D11_SAMPLER_DESC {
            Filter: D3D11_FILTER_MIN_MAG_MIP_LINEAR,
            AddressU: D3D11_TEXTURE_ADDRESS_CLAMP,
            AddressV: D3D11_TEXTURE_ADDRESS_CLAMP,
            AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
            ComparisonFunc: D3D11_COMPARISON_NEVER,
            MaxLOD: f32::MAX,
            ..Default::default()
        };
        let mut smooth = None;
        // SAFETY: the description is a local.
        unsafe { device.CreateSamplerState(&sampler, Some(&mut smooth)) }
            .map_err(|error| format!("a sampler: {}", said(&error)))?;
        let constants = D3D11_BUFFER_DESC {
            ByteWidth: 16,
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: u32::try_from(D3D11_BIND_CONSTANT_BUFFER.0).unwrap_or(0),
            ..Default::default()
        };
        let mut fit = None;
        // SAFETY: the description is a local.
        unsafe { device.CreateBuffer(&constants, None, Some(&mut fit)) }
            .map_err(|error| format!("a buffer: {}", said(&error)))?;
        Ok(Self {
            to_luma: pixel(&code.to_luma)?,
            to_chroma: pixel(&code.to_chroma)?,
            from_nv12: pixel(&code.from_nv12)?,
            shrink: pixel(&code.shrink)?,
            cover: cover.ok_or("no shader")?,
            smooth: smooth.ok_or("no sampler")?,
            fit: fit.ok_or("no buffer")?,
            device,
            context,
            luid,
        })
    }

    fn slot(&self, size: (u32, u32)) -> Result<Slot, String> {
        let bind =
            u32::try_from(D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0).unwrap_or(0);
        let texture = texture(
            &self.device,
            size,
            DXGI_FORMAT_NV12,
            D3D11_USAGE_DEFAULT,
            bind,
            0,
        )?;
        Ok(Slot {
            luma: render_view(&self.device, &texture, DXGI_FORMAT_R8_UNORM)?,
            chroma: render_view(&self.device, &texture, DXGI_FORMAT_R8G8_UNORM)?,
            planes: [
                Some(read_view(&self.device, &texture, DXGI_FORMAT_R8_UNORM)?),
                Some(read_view(&self.device, &texture, DXGI_FORMAT_R8G8_UNORM)?),
            ],
            texture,
            size,
        })
    }

    fn small(&self, size: (u32, u32)) -> Result<Small, String> {
        let bind =
            u32::try_from(D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0).unwrap_or(0);
        let made = texture(
            &self.device,
            size,
            DXGI_FORMAT_B8G8R8A8_UNORM,
            D3D11_USAGE_DEFAULT,
            bind,
            0,
        )?;
        let cpu = u32::try_from(D3D11_CPU_ACCESS_READ.0).unwrap_or(0);
        Ok(Small {
            target: render_view(&self.device, &made, DXGI_FORMAT_B8G8R8A8_UNORM)?,
            read: Some(read_view(&self.device, &made, DXGI_FORMAT_B8G8R8A8_UNORM)?),
            staging: texture(
                &self.device,
                size,
                DXGI_FORMAT_B8G8R8A8_UNORM,
                D3D11_USAGE_STAGING,
                0,
                cpu,
            )?,
            texture: made,
            size,
            waiting: false,
        })
    }

    /// Draw `shader` over `place` in `target`, reading `views` from
    /// register `first`, with the picture filling `extent` of them and the
    /// taps `tap` from each pixel's middle (both in the views' uv).
    #[allow(clippy::too_many_arguments)] // One draw, each part of it named.
    fn draw(
        &self,
        target: &ID3D11RenderTargetView,
        place: Place,
        shader: &ID3D11PixelShader,
        first: u32,
        views: &[Option<ID3D11ShaderResourceView>],
        extent: [f32; 2],
        tap: [f32; 2],
    ) {
        let fit = [extent[0], extent[1], tap[0], tap[1]];
        let viewport = D3D11_VIEWPORT {
            TopLeftX: place.x as f32,
            TopLeftY: place.y as f32,
            Width: place.width as f32,
            Height: place.height as f32,
            MinDepth: 0.0,
            MaxDepth: 1.0,
        };
        let none: Vec<Option<ID3D11ShaderResourceView>> = vec![None; views.len()];
        // SAFETY: every argument is held for the call; the constants are a
        // local of the buffer's size.
        unsafe {
            self.context
                .UpdateSubresource(&self.fit, 0, None, fit.as_ptr().cast(), 0, 0);
            self.context
                .IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
            self.context.IASetInputLayout(None);
            self.context.VSSetShader(&self.cover, None);
            self.context
                .VSSetConstantBuffers(0, Some(&[Some(self.fit.clone())]));
            self.context.PSSetShader(shader, None);
            self.context
                .PSSetConstantBuffers(0, Some(&[Some(self.fit.clone())]));
            self.context
                .PSSetSamplers(0, Some(&[Some(self.smooth.clone())]));
            self.context.PSSetShaderResources(first, Some(views));
            self.context.RSSetViewports(Some(&[viewport]));
            self.context
                .OMSetRenderTargets(Some(&[Some(target.clone())]), None);
            self.context.Draw(3, 0);
            // Let go of what was read and drawn in: a captured picture goes
            // back to Windows' pool once nothing holds it.
            self.context.PSSetShaderResources(first, Some(&none));
            self.context.OMSetRenderTargets(None, None);
        }
    }

    /// A captured picture, `content` of `source` (the top left of it), into
    /// `slot` at the slot's size: fitted, black around it, in NV12.
    fn to_nv12(
        &self,
        source: &ID3D11Texture2D,
        content: (u32, u32),
        slot: &Slot,
    ) -> Result<(), String> {
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        // SAFETY: the out pointer is a local.
        unsafe { source.GetDesc(&mut desc) };
        let content = (
            content.0.clamp(1, desc.Width.max(1)),
            content.1.clamp(1, desc.Height.max(1)),
        );
        let view = read_view(&self.device, source, desc.Format)?;
        let place = placed(content.0, content.1, slot.size);
        let texels = (desc.Width as f32, desc.Height as f32);
        let extent = [content.0 as f32 / texels.0, content.1 as f32 / texels.1];
        let scale = (
            content.0 as f32 / place.width.max(1) as f32,
            content.1 as f32 / place.height.max(1) as f32,
        );
        // SAFETY: the views are the slot's own.
        unsafe {
            self.context
                .ClearRenderTargetView(&slot.luma, &[16.0 / 255.0, 0.0, 0.0, 0.0]);
            self.context
                .ClearRenderTargetView(&slot.chroma, &[128.0 / 255.0, 128.0 / 255.0, 0.0, 0.0]);
        }
        let views = [Some(view)];
        self.draw(
            &slot.luma,
            place,
            &self.to_luma,
            0,
            &views,
            extent,
            [tap(scale.0) / texels.0, tap(scale.1) / texels.1],
        );
        let half = Place {
            x: place.x / 2,
            y: place.y / 2,
            width: place.width / 2,
            height: place.height / 2,
        };
        self.draw(
            &slot.chroma,
            half,
            &self.to_chroma,
            0,
            &views,
            extent,
            [tap(scale.0 * 2.0) / texels.0, tap(scale.1 * 2.0) / texels.1],
        );
        Ok(())
    }

    /// A slot filled with a plain grey, for `trial`.
    fn fill(&self, slot: &Slot) {
        // SAFETY: the views are the slot's own.
        unsafe {
            self.context
                .ClearRenderTargetView(&slot.luma, &[0.5, 0.0, 0.0, 0.0]);
            self.context
                .ClearRenderTargetView(&slot.chroma, &[0.5, 0.5, 0.0, 0.0]);
        }
    }

    /// What `slot` holds, back in colour, into `small`, fitted.
    fn back_to_colour(&self, slot: &Slot, small: &Small) {
        let place = placed(slot.size.0, slot.size.1, small.size);
        let scale = (
            slot.size.0 as f32 / place.width.max(1) as f32,
            slot.size.1 as f32 / place.height.max(1) as f32,
        );
        // SAFETY: the view is the small picture's own.
        unsafe {
            self.context
                .ClearRenderTargetView(&small.target, &[0.0, 0.0, 0.0, 1.0]);
        }
        self.draw(
            &small.target,
            place,
            &self.from_nv12,
            1,
            &slot.planes,
            [1.0, 1.0],
            [
                tap(scale.0) / slot.size.0 as f32,
                tap(scale.1) / slot.size.1 as f32,
            ],
        );
    }

    /// `from` made smaller into `to`, fitted.
    fn shrink(&self, from: &Small, to: &Small) {
        let place = placed(from.size.0, from.size.1, to.size);
        let scale = (
            from.size.0 as f32 / place.width.max(1) as f32,
            from.size.1 as f32 / place.height.max(1) as f32,
        );
        // SAFETY: the view is the small picture's own.
        unsafe {
            self.context
                .ClearRenderTargetView(&to.target, &[0.0, 0.0, 0.0, 1.0]);
        }
        self.draw(
            &to.target,
            place,
            &self.shrink,
            0,
            std::slice::from_ref(&from.read),
            [1.0, 1.0],
            [
                tap(scale.0) / from.size.0 as f32,
                tap(scale.1) / from.size.1 as f32,
            ],
        );
    }

    /// Start copying `small` back from the card.
    fn copy_back(&self, small: &mut Small) {
        // SAFETY: both are the small picture's own, the same size and format.
        unsafe { self.context.CopyResource(&small.staging, &small.texture) };
        small.waiting = true;
    }

    /// `small`'s pixels, BGRA, row after row, once the card has copied them
    /// back; None while it hasn't. Never waits for the card, which may be
    /// busy drawing a game.
    fn read_back(&self, small: &mut Small) -> Option<Vec<u8>> {
        if !small.waiting {
            return None;
        }
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        // SAFETY: the staging texture is the small picture's own; the out
        // pointer a local.
        let done = unsafe {
            self.context.Map(
                &small.staging,
                0,
                D3D11_MAP_READ,
                u32::try_from(D3D11_MAP_FLAG_DO_NOT_WAIT.0).unwrap_or(0),
                Some(&mut mapped),
            )
        };
        match done {
            Err(error) if error.code() == DXGI_ERROR_WAS_STILL_DRAWING => return None,
            Err(_) => {
                small.waiting = false;
                return None;
            }
            Ok(()) => {}
        }
        small.waiting = false;
        let row = small.size.0 as usize * 4;
        let mut pixels = Vec::with_capacity(row * small.size.1 as usize);
        for line in 0..small.size.1 as usize {
            // SAFETY: Windows mapped `RowPitch` bytes a row, for every row,
            // each at least `row` long.
            let bytes = unsafe {
                std::slice::from_raw_parts(
                    mapped
                        .pData
                        .cast::<u8>()
                        .add(line * mapped.RowPitch as usize),
                    row,
                )
            };
            pixels.extend_from_slice(bytes);
        }
        // SAFETY: mapped just above.
        unsafe { self.context.Unmap(&small.staging, 0) };
        Some(pixels)
    }

    /// `slot`'s picture as NV12 bytes, row after row, for Microsoft's
    /// encoder, which reads memory. Waits for the card: the tests' only.
    fn nv12_bytes(&self, slot: &Slot) -> Result<Vec<u8>, String> {
        let cpu = u32::try_from(D3D11_CPU_ACCESS_READ.0).unwrap_or(0);
        let staging = texture(
            &self.device,
            slot.size,
            DXGI_FORMAT_NV12,
            D3D11_USAGE_STAGING,
            0,
            cpu,
        )?;
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        // SAFETY: both textures are the same size and format.
        unsafe {
            self.context.CopyResource(&staging, &slot.texture);
            self.context
                .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
                .map_err(|error| format!("reading back: {}", said(&error)))?;
        }
        let (width, height) = (slot.size.0 as usize, slot.size.1 as usize);
        let pitch = mapped.RowPitch as usize;
        let mut bytes = Vec::with_capacity(width * height * 3 / 2);
        // NV12: every row of brightness, then half as many of colour, each
        // `width` bytes, the colour after the brightness's last row.
        for line in 0..height + height / 2 {
            // SAFETY: Windows mapped both planes, `pitch` bytes a row.
            let row = unsafe {
                std::slice::from_raw_parts(mapped.pData.cast::<u8>().add(line * pitch), width)
            };
            bytes.extend_from_slice(row);
        }
        // SAFETY: mapped just above.
        unsafe { self.context.Unmap(&staging, 0) };
        Ok(bytes)
    }
}

/// A picture for the encoder: which, when it was captured, and whether
/// it's to be a key frame.
struct Job {
    slot: Arc<Slot>,
    micros: u64,
    key: bool,
}

/// What the encoder makes: each frame, with its capture time and whether
/// it's a key frame, in Annex B with its parameter sets in front when it is.
type Made = Box<dyn Fn(u64, bool, Vec<u8>) + Send + Sync>;
/// Told once if the encoder fails.
type Failed = Box<dyn Fn(String) + Send + Sync>;

/// The encoder, as Media Foundation hands it out, and its settings.
struct Transform {
    mft: IMFTransform,
    codec: Option<ICodecAPI>,
}

// SAFETY: a card's encoder is asynchronous, and Media Foundation's rules
// for those are that they're called from any thread; Microsoft's own, the
// tests', is only called from one. Calls into either are one at a time,
// under `Feed::state`'s lock, from threads with the multithreaded COM.
unsafe impl Send for Transform {}
// SAFETY: as for Send.
unsafe impl Sync for Transform {}

/// The capture's device, as Windows' capture takes it, for the thread
/// Windows hands pictures to.
struct CaptureDevice(IDirect3DDevice);

// SAFETY: the device is Direct3D 11's, wrapped for WinRT, and free-threaded
// as Direct3D 11's devices are.
unsafe impl Send for CaptureDevice {}
// SAFETY: as for Send.
unsafe impl Sync for CaptureDevice {}

impl CaptureDevice {
    /// The device, by a method: a closure that names the field alone would
    /// capture the field, which isn't Send, not this.
    fn get(&self) -> &IDirect3DDevice {
        &self.0
    }
}

/// The encoder's event queue, for `events`.
struct Generator(IMFMediaEventGenerator);

// SAFETY: as for `Transform`: it's the same object.
unsafe impl Send for Generator {}

/// What's handed to the encoder and what's waiting to be.
struct FeedState {
    /// Pictures the encoder has asked for and not been given (a card's).
    needs: u32,
    /// The newest picture, waiting for the encoder to ask.
    pending: Option<(Job, Option<Vec<u8>>)>,
    /// Pictures the encoder may still be reading, by sample time: kept
    /// from being drawn over until a frame at or after it comes out.
    reading: VecDeque<(i64, Arc<Slot>)>,
    /// The parameter sets, Annex B, from the encoder's output type.
    sets: Vec<u8>,
    /// AV1's sequence header, from the encoder's output type or its frames,
    /// put back on a key frame without it (#1032).
    av1: Av1Headers,
    /// Whether `av1` has been told the output type's header.
    learnt: bool,
    /// The last frame's time, in 100 ns: one the encoder didn't stamp,
    /// with no picture waiting, goes a frame after it.
    last: i64,
    info: MFT_OUTPUT_STREAM_INFO,
    done: bool,
}

struct Feed {
    transform: Transform,
    asynchronous: bool,
    /// What it makes: H.264, or AV1 (#1032).
    codec: ScreenCodec,
    /// A frame's length, in Media Foundation's 100 ns.
    duration: i64,
    state: Mutex<FeedState>,
    made: Made,
    failed: Failed,
    said_failed: AtomicBool,
}

/// One of a share's encoders: its H.264, or its AV1 (#1032).
struct Encoder {
    feed: Arc<Feed>,
    activate: Option<IMFActivate>,
    /// Kept for the encoder's sake: the card's device, as it's handed it.
    _manager: Option<IMFDXGIDeviceManager>,
    /// Told when `events` has ended.
    events_ended: Option<mpsc::Receiver<()>>,
}

fn video_type(subtype: &GUID, size: (u32, u32), fps: u32) -> windows::core::Result<IMFMediaType> {
    // SAFETY: a new media type, set with values only.
    unsafe {
        let kind = MFCreateMediaType()?;
        kind.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
        kind.SetGUID(&MF_MT_SUBTYPE, subtype)?;
        kind.SetUINT64(
            &MF_MT_FRAME_SIZE,
            (u64::from(size.0) << 32) | u64::from(size.1),
        )?;
        kind.SetUINT64(&MF_MT_FRAME_RATE, (u64::from(fps) << 32) | 1)?;
        kind.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, (1 << 32) | 1)?;
        kind.SetUINT32(
            &MF_MT_INTERLACE_MODE,
            u32::try_from(MFVideoInterlace_Progressive.0).unwrap_or(2),
        )?;
        Ok(kind)
    }
}

/// The pictures' colour, as the shaders make it: BT.709, limited range.
fn with_colour(kind: &IMFMediaType) -> windows::core::Result<()> {
    // SAFETY: values only.
    unsafe {
        kind.SetUINT32(
            &MF_MT_VIDEO_PRIMARIES,
            u32::try_from(MFVideoPrimaries_BT709.0).unwrap_or(2),
        )?;
        kind.SetUINT32(
            &MF_MT_TRANSFER_FUNCTION,
            u32::try_from(MFVideoTransFunc_709.0).unwrap_or(5),
        )?;
        kind.SetUINT32(
            &MF_MT_YUV_MATRIX,
            u32::try_from(MFVideoTransferMatrix_BT709.0).unwrap_or(1),
        )?;
        kind.SetUINT32(
            &MF_MT_VIDEO_NOMINAL_RANGE,
            u32::try_from(MFNominalRange_16_235.0).unwrap_or(2),
        )
    }
}

/// A share's settings, as the Linux shell's encoders have them: constant
/// bits a second, made for low latency, no B-frames, a key frame at least
/// every `KEYFRAME_EVERY_S`. Set before the types, and again after, as
/// encoders differ in which they keep.
fn settings(codec: &ICodecAPI, speed: Speed) {
    let set = |key: &GUID, value: VARIANT| {
        // SAFETY: a value for a key, both held for the call.
        let _ = unsafe { codec.SetValue(key, &value) };
    };
    set(
        &CODECAPI_AVEncCommonRateControlMode,
        VARIANT::from(u32::try_from(eAVEncCommonRateControlMode_CBR.0).unwrap_or(0)),
    );
    set(
        &CODECAPI_AVEncCommonMeanBitRate,
        VARIANT::from(speed.bits_per_second),
    );
    set(&CODECAPI_AVLowLatencyMode, VARIANT::from(true));
    set(
        &CODECAPI_AVEncMPVGOPSize,
        VARIANT::from(speed.fps * KEYFRAME_EVERY_S),
    );
    set(&CODECAPI_AVEncMPVDefaultBPictureCount, VARIANT::from(0u32));
}

/// The encoders on the card `luid` names that make `subtype` (H.264 or
/// AV1), best first.
fn card_encoders(luid: &[u8; 8], subtype: &GUID) -> Result<Vec<IMFActivate>, String> {
    let mut attributes: Option<IMFAttributes> = None;
    // SAFETY: the out pointer is a local.
    unsafe { MFCreateAttributes(&mut attributes, 1) }
        .map_err(|error| format!("attributes: {}", said(&error)))?;
    let attributes = attributes.ok_or("no attributes")?;
    // SAFETY: a value for a key.
    unsafe { attributes.SetBlob(&MFT_ENUM_ADAPTER_LUID, luid) }
        .map_err(|error| format!("attributes: {}", said(&error)))?;
    let input = MFT_REGISTER_TYPE_INFO {
        guidMajorType: MFMediaType_Video,
        guidSubtype: MFVideoFormat_NV12,
    };
    let output = MFT_REGISTER_TYPE_INFO {
        guidMajorType: MFMediaType_Video,
        guidSubtype: *subtype,
    };
    let mut found: *mut Option<IMFActivate> = std::ptr::null_mut();
    let mut count = 0u32;
    // SAFETY: the out pointers are locals; the list is freed below.
    unsafe {
        MFTEnum2(
            MFT_CATEGORY_VIDEO_ENCODER,
            MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER,
            Some(&input),
            Some(&output),
            &attributes,
            &mut found,
            &mut count,
        )
    }
    .map_err(|error| format!("listing encoders: {}", said(&error)))?;
    let mut encoders = Vec::new();
    if !found.is_null() {
        // SAFETY: Media Foundation's list of `count`, each taken once, and
        // the list freed as it says to.
        unsafe {
            for entry in std::slice::from_raw_parts_mut(found, count as usize) {
                if let Some(encoder) = entry.take() {
                    encoders.push(encoder);
                }
            }
            CoTaskMemFree(Some(found.cast_const().cast()));
        }
    }
    Ok(encoders)
}

impl Encoder {
    /// The first encoder of `which` that makes `codec` with a share's
    /// settings at `size`: on the card, NVIDIA's, AMD's or Intel's, on the
    /// card `gpu` is. AV1 only on a card (#1032), at its own rate.
    fn open(
        gpu: &Gpu,
        size: (u32, u32),
        speed: Speed,
        which: Which,
        codec: ScreenCodec,
        made: Made,
        failed: Failed,
    ) -> Result<Self, String> {
        let av1 = codec == ScreenCodec::Av1;
        let speed = if av1 {
            Speed {
                bits_per_second: speed.av1_bits(),
                ..speed
            }
        } else {
            speed
        };
        let subtype = if av1 {
            MFVideoFormat_AV1
        } else {
            MFVideoFormat_H264
        };
        // The card's encoders, each made only when it's tried, so the ones
        // not used are never running.
        let candidates: Vec<Option<IMFActivate>> = match which {
            Which::Card => card_encoders(&gpu.luid, &subtype)?
                .into_iter()
                .map(Some)
                .collect(),
            Which::Software if av1 => Vec::new(),
            Which::Software => vec![None],
        };
        let mut why = if av1 {
            "no AV1 encoder on this graphics card".to_string()
        } else {
            "no H.264 encoder on this graphics card".to_string()
        };
        let mut made = Some(made);
        let mut failed = Some(failed);
        for activate in candidates {
            let transform = match &activate {
                // SAFETY: Media Foundation's own activation object.
                Some(activate) => unsafe { activate.ActivateObject::<IMFTransform>() },
                // SAFETY: a plain COM object, made in this process.
                None => unsafe {
                    CoCreateInstance(&CLSID_MSH264EncoderMFT, None, CLSCTX_INPROC_SERVER)
                },
            };
            let tried = transform.map_err(|error| said(&error)).and_then(|mft| {
                Self::configure(gpu, mft, size, speed, which == Which::Card, codec)
            });
            match tried {
                Ok((transform, asynchronous, manager)) => {
                    let (Some(made), Some(failed)) = (made.take(), failed.take()) else {
                        break;
                    };
                    let mft = transform.mft.clone();
                    let begun = Self::begin(
                        transform,
                        asynchronous,
                        manager,
                        activate.clone(),
                        (speed, codec),
                        made,
                        failed,
                    );
                    if begun.is_err() {
                        // SAFETY: an encoder nothing else holds now.
                        unsafe {
                            if let Ok(shutdown) = mft.cast::<IMFShutdown>() {
                                let _ = shutdown.Shutdown();
                            }
                            if let Some(activate) = activate {
                                let _ = activate.ShutdownObject();
                            }
                        }
                    }
                    // Its outlets went with it, so the next isn't tried.
                    return begun;
                }
                Err(error) => {
                    why = error;
                    if let Some(activate) = activate {
                        // SAFETY: the object it made is dropped above.
                        let _ = unsafe { activate.ShutdownObject() };
                    }
                }
            }
        }
        Err(why)
    }

    fn configure(
        gpu: &Gpu,
        mft: IMFTransform,
        size: (u32, u32),
        speed: Speed,
        on_card: bool,
        codec: ScreenCodec,
    ) -> Result<(Transform, bool, Option<IMFDXGIDeviceManager>), String> {
        let av1 = codec == ScreenCodec::Av1;
        let fail = |what: &'static str| {
            move |error: windows::core::Error| format!("{what}: {}", said(&error))
        };
        // SAFETY: questions and settings of a new encoder, its arguments
        // held for each call.
        unsafe {
            let attributes = mft.GetAttributes().ok();
            let asynchronous = attributes.as_ref().is_some_and(|attributes| {
                attributes.GetUINT32(&MF_TRANSFORM_ASYNC).unwrap_or(0) != 0
            });
            if let (true, Some(attributes)) = (asynchronous, attributes.as_ref()) {
                attributes
                    .SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1)
                    .map_err(fail("unlocking the encoder"))?;
            }
            let mut manager = None;
            if on_card {
                let aware = attributes.as_ref().is_some_and(|attributes| {
                    attributes.GetUINT32(&MF_SA_D3D11_AWARE).unwrap_or(0) != 0
                });
                if !aware {
                    return Err("the encoder doesn't take pictures on the graphics card".into());
                }
                let mut token = 0u32;
                let mut made: Option<IMFDXGIDeviceManager> = None;
                MFCreateDXGIDeviceManager(&mut token, &mut made).map_err(fail("device manager"))?;
                let made = made.ok_or("no device manager")?;
                made.ResetDevice(&gpu.device, token)
                    .map_err(fail("device manager"))?;
                mft.ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, made.as_raw() as usize)
                    .map_err(fail("giving the encoder the card"))?;
                manager = Some(made);
            }
            let api = mft.cast::<ICodecAPI>().ok();
            if let Some(api) = &api {
                settings(api, speed);
            }
            let subtype = if av1 {
                MFVideoFormat_AV1
            } else {
                MFVideoFormat_H264
            };
            let output = video_type(&subtype, size, speed.fps).map_err(fail("output type"))?;
            output
                .SetUINT32(&MF_MT_AVG_BITRATE, speed.bits_per_second)
                .map_err(fail("output type"))?;
            let _ = with_colour(&output);
            // H.264's simplest profiles, which every watcher plays; AV1's
            // Main, 8-bit 4:2:0, as `presets.ts` names it, or the encoder's
            // own where it takes no profile.
            let profiles: &[Option<i32>] = if av1 {
                &[Some(eAVEncAV1VProfile_Main_420_8.0), None]
            } else {
                &[
                    Some(eAVEncH264VProfile_ConstrainedBase.0),
                    Some(eAVEncH264VProfile_Base.0),
                ]
            };
            let mut set = Err("no profile".to_string());
            for profile in profiles {
                match profile {
                    Some(profile) => output
                        .SetUINT32(&MF_MT_MPEG2_PROFILE, u32::try_from(*profile).unwrap_or(66))
                        .map_err(fail("output type"))?,
                    None => {
                        let _ = output.DeleteItem(&MF_MT_MPEG2_PROFILE);
                    }
                }
                set = mft
                    .SetOutputType(0, &output, 0)
                    .map_err(fail("output type"));
                if set.is_ok() {
                    break;
                }
            }
            set?;
            let input =
                video_type(&MFVideoFormat_NV12, size, speed.fps).map_err(fail("input type"))?;
            let _ = with_colour(&input);
            if mft.SetInputType(0, &input, 0).is_err() {
                // Some cards' encoders take only a type they offer: theirs,
                // with the share's size and speed.
                let mut index = 0;
                loop {
                    let offered = mft
                        .GetInputAvailableType(0, index)
                        .map_err(fail("input type"))?;
                    index += 1;
                    if offered.GetGUID(&MF_MT_SUBTYPE).ok() != Some(MFVideoFormat_NV12) {
                        continue;
                    }
                    offered
                        .SetUINT64(
                            &MF_MT_FRAME_SIZE,
                            (u64::from(size.0) << 32) | u64::from(size.1),
                        )
                        .map_err(fail("input type"))?;
                    offered
                        .SetUINT64(&MF_MT_FRAME_RATE, (u64::from(speed.fps) << 32) | 1)
                        .map_err(fail("input type"))?;
                    let _ = with_colour(&offered);
                    mft.SetInputType(0, &offered, 0)
                        .map_err(fail("input type"))?;
                    break;
                }
            }
            if let Some(api) = &api {
                settings(api, speed);
            }
            mft.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)
                .map_err(fail("starting the encoder"))?;
            mft.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)
                .map_err(fail("starting the encoder"))?;
            Ok((Transform { mft, codec: api }, asynchronous, manager))
        }
    }

    fn begin(
        transform: Transform,
        asynchronous: bool,
        manager: Option<IMFDXGIDeviceManager>,
        activate: Option<IMFActivate>,
        (speed, codec): (Speed, ScreenCodec),
        made: Made,
        failed: Failed,
    ) -> Result<Self, String> {
        // SAFETY: a question of the encoder.
        let info = unsafe { transform.mft.GetOutputStreamInfo(0) }
            .map_err(|error| format!("the encoder's output: {}", said(&error)))?;
        let generator = if asynchronous {
            Some(Generator(
                transform
                    .mft
                    .cast::<IMFMediaEventGenerator>()
                    .map_err(|error| format!("the encoder's events: {}", said(&error)))?,
            ))
        } else {
            None
        };
        let feed = Arc::new(Feed {
            transform,
            asynchronous,
            codec,
            duration: 10_000_000 / i64::from(speed.fps.max(1)),
            state: Mutex::new(FeedState {
                needs: 0,
                pending: None,
                reading: VecDeque::new(),
                last: 0,
                sets: Vec::new(),
                av1: Av1Headers::default(),
                learnt: false,
                info,
                done: false,
            }),
            made,
            failed,
            said_failed: AtomicBool::new(false),
        });
        let events_ended = match generator {
            Some(generator) => {
                let (ended, events_ended) = mpsc::channel();
                let feed = feed.clone();
                std::thread::Builder::new()
                    .name("linger-screen-encoder".into())
                    .spawn(move || {
                        events(&feed, &generator);
                        let _ = ended.send(());
                    })
                    .map_err(|error| format!("no thread: {error}"))?;
                Some(events_ended)
            }
            None => None,
        };
        Ok(Self {
            feed,
            activate,
            _manager: manager,
            events_ended,
        })
    }

    /// Hand the encoder `job`: at once if it has asked for a picture, or
    /// kept until it does, in place of an older one waiting, which is let
    /// go (a key frame asked of it goes to the newer).
    fn submit(&self, gpu: &Gpu, job: Job) -> Result<(), String> {
        // Microsoft's encoder reads memory; a card's, the card.
        let bytes = if self.feed.asynchronous || self.activate.is_some() {
            None
        } else {
            Some(gpu.nv12_bytes(&job.slot)?)
        };
        let made = {
            let mut state = lock(&self.feed.state);
            if state.done {
                return Ok(());
            }
            if !self.feed.asynchronous {
                self.feed.input(&mut state, job, bytes)?;
                self.feed.drain(&mut state)?
            } else if state.needs > 0 {
                state.needs -= 1;
                self.feed.input(&mut state, job, bytes)?;
                Vec::new()
            } else {
                let key = state.pending.as_ref().is_some_and(|(older, _)| older.key);
                state.pending = Some((
                    Job {
                        key: job.key || key,
                        ..job
                    },
                    bytes,
                ));
                Vec::new()
            }
        };
        for (micros, key, frame) in made {
            (self.feed.made)(micros, key, frame);
        }
        Ok(())
    }

    /// Stop the encoder, and wait (briefly) for its own thread to end
    /// (`Drop`, which also does this when it's dropped on a failure).
    fn close(self) {
        drop(self);
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        lock(&self.feed.state).done = true;
        // SAFETY: plain messages to the encoder, then shutting it down,
        // which ends a card's event queue, and so `events`.
        unsafe {
            let _ = self
                .feed
                .transform
                .mft
                .ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0);
            if let Ok(shutdown) = self.feed.transform.mft.cast::<IMFShutdown>() {
                let _ = shutdown.Shutdown();
            }
            if let Some(activate) = &self.activate {
                let _ = activate.ShutdownObject();
            }
        }
        if let Some(ended) = self.events_ended.take() {
            let _ = ended.recv_timeout(STOP_WAIT);
        }
    }
}

impl Feed {
    fn fail(&self, why: String) {
        if !self.said_failed.swap(true, Ordering::Relaxed) {
            (self.failed)(why);
        }
    }

    fn input(&self, state: &mut FeedState, job: Job, bytes: Option<Vec<u8>>) -> Result<(), String> {
        let time = i64::try_from(job.micros).unwrap_or(i64::MAX / 10) * 10;
        // SAFETY: a new sample, its buffer the slot's texture (which the
        // slot keeps from being drawn over until the encoder is done with
        // it) or memory of ours; the encoder's own calls, under the lock.
        let given = unsafe {
            (|| {
                if job.key {
                    if let Some(codec) = &self.transform.codec {
                        let _ =
                            codec.SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &VARIANT::from(1u32));
                    }
                }
                let buffer = match &bytes {
                    Some(bytes) => {
                        let length = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
                        let buffer = MFCreateMemoryBuffer(length)?;
                        let mut data = std::ptr::null_mut();
                        buffer.Lock(&mut data, None, None)?;
                        std::ptr::copy_nonoverlapping(bytes.as_ptr(), data, bytes.len());
                        buffer.Unlock()?;
                        buffer.SetCurrentLength(length)?;
                        buffer
                    }
                    None => {
                        let buffer = MFCreateDXGISurfaceBuffer(
                            &ID3D11Texture2D::IID,
                            &job.slot.texture,
                            0,
                            false,
                        )?;
                        if let Ok(length) = buffer
                            .cast::<IMF2DBuffer>()
                            .and_then(|planes| planes.GetContiguousLength())
                        {
                            buffer.SetCurrentLength(length)?;
                        }
                        buffer
                    }
                };
                let sample: IMFSample = MFCreateSample()?;
                sample.AddBuffer(&buffer)?;
                sample.SetSampleTime(time)?;
                sample.SetSampleDuration(self.duration)?;
                self.transform.mft.ProcessInput(0, &sample, 0)
            })()
        };
        given.map_err(|error| format!("encoding: {}", said(&error)))?;
        state.reading.push_back((time, job.slot));
        Ok(())
    }

    /// Every frame the encoder has ready.
    fn drain(&self, state: &mut FeedState) -> Result<Vec<(u64, bool, Vec<u8>)>, String> {
        let mut made = Vec::new();
        while let Some(frame) = self.output(state)? {
            made.push(frame);
        }
        Ok(made)
    }

    /// The encoder's next frame, or None when it wants more first.
    fn output(&self, state: &mut FeedState) -> Result<Option<(u64, bool, Vec<u8>)>, String> {
        loop {
            let provides = state.info.dwFlags
                & u32::try_from(
                    MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES.0,
                )
                .unwrap_or(0)
                != 0;
            // SAFETY: the encoder's own calls, under the lock; the sample
            // and events handed back are taken out of the ManuallyDrops
            // once, whatever the answer.
            let (done, sample) = unsafe {
                let given = if provides {
                    None
                } else {
                    let sample = MFCreateSample().map_err(|error| said(&error))?;
                    let buffer = MFCreateMemoryBuffer(state.info.cbSize.max(1 << 20))
                        .map_err(|error| said(&error))?;
                    sample.AddBuffer(&buffer).map_err(|error| said(&error))?;
                    Some(sample)
                };
                let mut out = [MFT_OUTPUT_DATA_BUFFER {
                    dwStreamID: 0,
                    pSample: ManuallyDrop::new(given),
                    dwStatus: 0,
                    pEvents: ManuallyDrop::new(None),
                }];
                let mut status = 0u32;
                let done = self.transform.mft.ProcessOutput(0, &mut out, &mut status);
                let sample = ManuallyDrop::take(&mut out[0].pSample);
                drop(ManuallyDrop::take(&mut out[0].pEvents));
                (done, sample)
            };
            match done {
                Err(error) if error.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => return Ok(None),
                Err(error) if error.code() == MF_E_TRANSFORM_STREAM_CHANGE => {
                    // SAFETY: the encoder's own calls, under the lock.
                    unsafe {
                        let offered = self
                            .transform
                            .mft
                            .GetOutputAvailableType(0, 0)
                            .map_err(|error| format!("the encoder's output: {}", said(&error)))?;
                        self.transform
                            .mft
                            .SetOutputType(0, &offered, 0)
                            .map_err(|error| format!("the encoder's output: {}", said(&error)))?;
                        state.info =
                            self.transform.mft.GetOutputStreamInfo(0).map_err(|error| {
                                format!("the encoder's output: {}", said(&error))
                            })?;
                    }
                    state.sets.clear();
                    state.learnt = false;
                }
                Err(error) => return Err(format!("encoding: {}", said(&error))),
                Ok(()) => {
                    let Some(sample) = sample else { continue };
                    return self.frame(state, &sample).map(Some);
                }
            }
        }
    }

    fn frame(
        &self,
        state: &mut FeedState,
        sample: &IMFSample,
    ) -> Result<(u64, bool, Vec<u8>), String> {
        // SAFETY: the sample the encoder handed back, read while held.
        let (stamped, bytes) = unsafe {
            let stamped = sample.GetSampleTime().ok();
            let buffer = sample
                .ConvertToContiguousBuffer()
                .map_err(|error| format!("a frame: {}", said(&error)))?;
            let mut data = std::ptr::null_mut();
            let mut length = 0u32;
            buffer
                .Lock(&mut data, None, Some(&mut length))
                .map_err(|error| format!("a frame: {}", said(&error)))?;
            let bytes = std::slice::from_raw_parts(data, length as usize).to_vec();
            let _ = buffer.Unlock();
            (stamped, bytes)
        };
        // Frames come out in the order pictures went in: one the encoder
        // didn't stamp is the oldest picture it still had.
        let time = stamped
            .or_else(|| state.reading.front().map(|(read, _)| *read))
            .unwrap_or(state.last + self.duration);
        state.last = time;
        // A picture the encoder is done with can be drawn over.
        while state.reading.front().is_some_and(|(read, _)| *read <= time) {
            state.reading.pop_front();
        }
        // SAFETY: a question of the sample.
        let clean = unsafe { sample.GetUINT32(&MFSampleExtension_CleanPoint) }.ok();
        if self.codec == ScreenCodec::Av1 {
            // A key frame is marked, or carries the sequence header where the
            // encoder marks none; one without that header gets it back.
            let key = clean.map_or_else(|| has_av1_header(&bytes), |clean| clean != 0);
            if !state.learnt {
                state.learnt = true;
                state.av1.learn(&self.sequence_header());
            }
            let bytes = state.av1.with_header(&bytes, key);
            return Ok((u64::try_from(time / 10).unwrap_or(0), key, bytes));
        }
        let key = nal_types(&bytes).contains(&5) || clean.unwrap_or(0) != 0;
        let bytes = if key {
            if state.sets.is_empty() {
                state.sets = self.parameter_sets();
            }
            with_parameter_sets(&bytes, &state.sets)
        } else {
            bytes
        };
        Ok((u64::try_from(time / 10).unwrap_or(0), key, bytes))
    }

    /// What the encoder's output type says comes before its frames: H.264's
    /// SPS and PPS, or AV1's sequence header. Empty if it says none.
    fn sequence_header(&self) -> Vec<u8> {
        // SAFETY: questions of the encoder's output type, into a buffer of
        // the size it gives.
        unsafe {
            let Ok(output) = self.transform.mft.GetOutputCurrentType(0) else {
                return Vec::new();
            };
            let Ok(size) = output.GetBlobSize(&MF_MT_MPEG_SEQUENCE_HEADER) else {
                return Vec::new();
            };
            let mut header = vec![0u8; size as usize];
            if output
                .GetBlob(&MF_MT_MPEG_SEQUENCE_HEADER, &mut header, None)
                .is_err()
            {
                return Vec::new();
            }
            header
        }
    }

    /// The encoder's SPS and PPS, from its output type, when it gives them
    /// in Annex B; else none, and key frames go as the encoder made them.
    fn parameter_sets(&self) -> Vec<u8> {
        let sets = self.sequence_header();
        if sets.starts_with(&[0, 0, 1]) || sets.starts_with(&[0, 0, 0, 1]) {
            sets
        } else {
            Vec::new()
        }
    }

    /// The encoder asked for a picture: the one waiting, or the next.
    fn needs_input(&self) {
        let mut state = lock(&self.state);
        if state.done {
            return;
        }
        match state.pending.take() {
            Some((job, bytes)) => {
                if let Err(why) = self.input(&mut state, job, bytes) {
                    drop(state);
                    self.fail(why);
                }
            }
            None => state.needs += 1,
        }
    }

    /// The encoder has a frame.
    fn has_output(&self) {
        let made = {
            let mut state = lock(&self.state);
            if state.done {
                return;
            }
            self.output(&mut state)
        };
        match made {
            Ok(Some((micros, key, frame))) => (self.made)(micros, key, frame),
            Ok(None) => {}
            Err(why) => self.fail(why),
        }
    }
}

/// A card's encoder's events, until it's shut down.
fn events(feed: &Feed, generator: &Generator) {
    let Ok(_com) = Com::new() else {
        feed.fail("COM on the encoder's thread".into());
        return;
    };
    loop {
        // SAFETY: waits for the encoder's next event; shutting it down
        // ends the wait with an error.
        let event = match unsafe {
            generator
                .0
                .GetEvent(MEDIA_EVENT_GENERATOR_GET_EVENT_FLAGS(0))
        } {
            Ok(event) => event,
            Err(error) => {
                if !lock(&feed.state).done {
                    feed.fail(format!("the encoder stopped: {}", said(&error)));
                }
                return;
            }
        };
        // SAFETY: a question of the event.
        let kind = unsafe { event.GetType() }.unwrap_or(0);
        if kind == u32::try_from(METransformNeedInput.0).unwrap_or(u32::MAX) {
            feed.needs_input();
        } else if kind == u32::try_from(METransformHaveOutput.0).unwrap_or(u32::MAX) {
            feed.has_output();
        }
    }
}

/// A small picture as JPEG, for the preview: Windows' own encoder (WIC).
fn jpeg(factory: &IWICImagingFactory, bgra: &[u8], size: (u32, u32)) -> Result<Vec<u8>, String> {
    let bgr: Vec<u8> = bgra
        .as_chunks::<4>()
        .0
        .iter()
        .flat_map(|pixel| [pixel[0], pixel[1], pixel[2]])
        .collect();
    let fail = |error: windows::core::Error| format!("a JPEG: {}", said(&error));
    // SAFETY: Windows' own JPEG encoder, writing into a stream of its own,
    // read back after; every argument held for its call.
    unsafe {
        let stream = CreateStreamOnHGlobal(HGLOBAL::default(), true).map_err(fail)?;
        let encoder = factory
            .CreateEncoder(&GUID_ContainerFormatJpeg, std::ptr::null())
            .map_err(fail)?;
        encoder
            .Initialize(&stream, WICBitmapEncoderNoCache)
            .map_err(fail)?;
        let mut frame = None;
        let mut options = None;
        encoder
            .CreateNewFrame(&mut frame, &mut options)
            .map_err(fail)?;
        let frame = frame.ok_or("no JPEG frame")?;
        frame.Initialize(options.as_ref()).map_err(fail)?;
        frame.SetSize(size.0, size.1).map_err(fail)?;
        let mut format = GUID_WICPixelFormat24bppBGR;
        frame.SetPixelFormat(&mut format).map_err(fail)?;
        if format != GUID_WICPixelFormat24bppBGR {
            return Err("the JPEG encoder wants another format".into());
        }
        frame.WritePixels(size.1, size.0 * 3, &bgr).map_err(fail)?;
        frame.Commit().map_err(fail)?;
        encoder.Commit().map_err(fail)?;
        let mut length = 0u64;
        stream
            .Seek(0, STREAM_SEEK_CUR, Some(&mut length))
            .map_err(fail)?;
        stream.Seek(0, STREAM_SEEK_SET, None).map_err(fail)?;
        let mut bytes = vec![0u8; usize::try_from(length).unwrap_or(0)];
        let mut read = 0u32;
        stream
            .Read(
                bytes.as_mut_ptr().cast(),
                u32::try_from(length).unwrap_or(0),
                Some(&mut read),
            )
            .ok()
            .map_err(fail)?;
        bytes.truncate(read as usize);
        Ok(bytes)
    }
}

/// When the pump has work of its own, besides what it's asked.
struct Timing {
    next_look: Instant,
    next_picture: Instant,
    /// When the last picture is sent again: none before the first.
    resend: Option<Instant>,
    look_waiting: bool,
    preview_waiting: bool,
}

impl Timing {
    /// When to wake, with the preview `shown` and a picture `held` for its
    /// step. Only work that can run then counts: a time already past for
    /// work that can't (a preview before the first picture, or a copy
    /// still on its way back) would wake the pump at once, again and again.
    fn wake_at(&self, now: Instant, shown: bool, held: Option<Instant>) -> Instant {
        let has_picture = self.resend.is_some();
        [
            (!self.look_waiting).then_some(self.next_look),
            self.resend,
            (shown && has_picture && !self.preview_waiting).then_some(self.next_picture),
            (self.look_waiting || self.preview_waiting).then(|| now + READ_BACK_EVERY),
            held,
        ]
        .into_iter()
        .flatten()
        .min()
        .map_or(now + Duration::from_secs(1), |at| at.max(now))
    }
}

/// What the pump is asked to do.
struct Asked {
    /// Which of Windows' pictures go out, at the share's speed.
    pacer: Pacer,
    /// The newest picture Windows gave that the speed keeps, not drawn yet.
    arrived: Option<(Direct3D11CaptureFrame, u64)>,
    /// The newest picture the speed let go, and when its step comes: a
    /// screen that stops changing sends nothing more, so it goes then,
    /// unless a newer picture went first (`Pacer`).
    held: Option<(Direct3D11CaptureFrame, u64, Instant)>,
    /// A key frame is asked for: of every format wanted, so of both only
    /// when somebody wants each, which takes a watcher who plays AV1 and
    /// not H.264 with one who plays H.264 and not AV1.
    key: bool,
    /// The formats somebody watching wants, of those the share makes.
    wanted: Vec<ScreenCodec>,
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

/// What a share's `encoder` failing gives up for the rest of the run: AV1's,
/// AV1 alone (`AV1_FAILED`), so the next share is the card's H.264; any
/// other, sharing from here (`FAILED`), so the next is the page's.
fn gives_up(encoder: ScreenCodec) -> &'static AtomicBool {
    if encoder == ScreenCodec::Av1 {
        &AV1_FAILED
    } else {
        &FAILED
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
            if matches!(ended, Ended::Failed(_)) {
                failed();
            }
            say(ended);
        }
    }

    /// What `encoder` failing says: the share ends as failed, and gives up
    /// what `gives_up` says for the rest of the run.
    fn encoder_failed(&self, encoder: ScreenCodec, why: String) {
        let said = lock(&self.0).take();
        if let Some(say) = said {
            gives_up(encoder).store(true, Ordering::Relaxed);
            say(Ended::Failed(why));
        }
    }

    fn hush(&self) {
        lock(&self.0).take();
    }
}

/// The capture's clock, in microseconds: Windows' time for each picture
/// (`SystemRelativeTime`), and, for a picture sent again on a still
/// screen, the time since the last, on the same clock.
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

/// Asks a running share for the formats somebody watching wants, and for
/// key frames, from any thread. Once the share has stopped, nobody reads it.
#[derive(Clone)]
pub struct Asker(Arc<Shared>);

impl Asker {
    /// Encode H.264, and AV1 where the card makes it (#1032), while
    /// somebody watching wants each; one started again begins with a key
    /// frame.
    pub fn want(&self, codecs: &[ScreenCodec]) {
        let wanted: Vec<ScreenCodec> = codecs
            .iter()
            .copied()
            .filter(|codec| matches!(codec, ScreenCodec::Avc1 | ScreenCodec::Av1))
            .collect();
        self.0.ask(|asked| {
            if wanted.iter().any(|codec| !asked.wanted.contains(codec)) {
                asked.key = true;
            }
            asked.wanted = wanted;
        });
    }

    /// Make the next frame a key frame, of the format named or of every one.
    pub fn keyframe(&self, codec: Option<ScreenCodec>) {
        if codec.is_none_or(|codec| matches!(codec, ScreenCodec::Avc1 | ScreenCodec::Av1)) {
            self.0.ask(|asked| asked.key = true);
        }
    }
}

/// A share from the shell, running.
pub struct Capture {
    shared: Arc<Shared>,
    ending: Arc<Ending>,
    pump: Option<std::thread::JoinHandle<()>>,
    formats: Vec<ScreenCodec>,
}

impl Capture {
    /// Share `item` at `speed`: frames go to `outlets.frame` once `want`
    /// asks for H.264, the preview's pictures while it's `shown`. Answers
    /// once the capture runs, or why it couldn't start.
    pub fn start<F, P, L, E>(
        item: GraphicsCaptureItem,
        speed: Speed,
        shown: bool,
        outlets: Outlets<F, P, L, E>,
        which: Which,
    ) -> Result<Self, String>
    where
        F: Fn(Vec<u8>) + Send + Sync + 'static,
        P: Fn(Vec<u8>) + Send + Sync + 'static,
        L: Fn(bool) + Send + Sync + 'static,
        E: Fn(Ended) + Send + Sync + 'static,
    {
        let shared = Arc::new(Shared {
            asked: Mutex::new(Asked {
                pacer: Pacer::new(speed.fps),
                arrived: None,
                held: None,
                key: false,
                wanted: Vec::new(),
                shown,
                stop: false,
            }),
            wake: Condvar::new(),
        });
        let ending = Arc::new(Ending(Mutex::new(Some(Box::new(outlets.ended)))));
        let (started, answer) = mpsc::channel();
        let pump = std::thread::Builder::new()
            .name("linger-screen".into())
            .spawn({
                let shared = shared.clone();
                let ending = ending.clone();
                let frame = outlets.frame;
                let picture = outlets.picture;
                let looked = outlets.looked;
                move || {
                    let com = Com::new();
                    let pump = com.and_then(|_com| {
                        let pump = Pump::open(&item, speed, which, &shared, &ending, frame)?;
                        let _ = started.send(Ok(pump.formats()));
                        pump.run(&shared, &ending, &picture, &looked);
                        Ok(())
                    });
                    if let Err(why) = pump {
                        let _ = started.send(Err(why));
                    }
                }
            })
            .map_err(|error| {
                failed();
                format!("no thread: {error}")
            })?;
        let begun = match answer.recv() {
            Ok(Ok(formats)) => Ok(Self {
                shared,
                ending,
                pump: Some(pump),
                formats,
            }),
            Ok(Err(why)) => {
                let _ = pump.join();
                Err(why)
            }
            Err(_) => Err("the share's thread stopped".into()),
        };
        if begun.is_err() {
            failed();
        }
        begun
    }

    /// The formats it makes, best first: the card's AV1 where it makes it
    /// (#1032), and its H.264.
    pub fn formats(&self) -> Vec<ScreenCodec> {
        self.formats.clone()
    }

    /// Encode each format while somebody watching wants it; started again, it
    /// begins with a key frame.
    pub fn want(&self, codecs: &[ScreenCodec]) {
        self.asker().want(codecs);
    }

    /// Make the next frame a key frame: somebody new is watching, or a
    /// watcher fell behind.
    pub fn keyframe(&self, codec: Option<ScreenCodec>) {
        self.asker().keyframe(codec);
    }

    /// What asks the share for formats and key frames from elsewhere: the
    /// screen socket, when the shell sends the share itself (`sender.rs`).
    pub fn asker(&self) -> Asker {
        Asker(self.shared.clone())
    }

    /// Show the preview or hide it. Hidden, none of its pictures are made.
    pub fn show_preview(&self, shown: bool) {
        self.shared.ask(|asked| asked.shown = shown);
    }

    /// Stop: the capture, its encoder and its threads, and Windows' yellow
    /// border, where it drew one. Says nothing of how it ended.
    pub fn stop(mut self) {
        self.halt();
    }

    fn halt(&mut self) {
        self.ending.hush();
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

/// The pump's thread: the card, the capture, the encoder.
struct Pump {
    gpu: Gpu,
    size: (u32, u32),
    slots: Vec<Arc<Slot>>,
    preview: Small,
    look: Small,
    /// Its encoders, in the order the hello names their formats.
    encoders: Vec<Coded>,
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    item: GraphicsCaptureItem,
    tokens: (i64, i64),
    wic: Option<IWICImagingFactory>,
}

/// One of a share's encoders, and its own key frames' timing.
struct Coded {
    codec: ScreenCodec,
    encoder: Encoder,
    /// Somebody wanted it at the last picture: one wanted again starts with
    /// a key frame.
    was_wanted: bool,
    last_key: Option<Instant>,
}

impl Coded {
    fn new(codec: ScreenCodec, encoder: Encoder) -> Self {
        Self {
            codec,
            encoder,
            was_wanted: false,
            last_key: None,
        }
    }
}

impl Pump {
    /// The formats the share makes, best first.
    fn formats(&self) -> Vec<ScreenCodec> {
        self.encoders.iter().map(|coded| coded.codec).collect()
    }

    fn open<F>(
        item: &GraphicsCaptureItem,
        speed: Speed,
        which: Which,
        shared: &Arc<Shared>,
        ending: &Arc<Ending>,
        frame: F,
    ) -> Result<Self, String>
    where
        F: Fn(Vec<u8>) + Send + Sync + 'static,
    {
        let fail = |what: &'static str| {
            move |error: windows::core::Error| format!("{what}: {}", said(&error))
        };
        media_foundation()?;
        let gpu = Gpu::new()?;
        let picked = item.Size().map_err(fail("the screen's size"))?;
        let size = sent(
            u32::try_from(picked.Width).unwrap_or(0),
            u32::try_from(picked.Height).unwrap_or(0),
            speed,
        );
        // Its rate for the size it's sent at, not the option's (#1031).
        let speed = speed.fitted(size.0, size.1);
        let slots = (0..SLOTS)
            .map(|_| gpu.slot(size).map(Arc::new))
            .collect::<Result<Vec<_>, _>>()?;
        let preview = gpu.small((PREVIEW_WIDTH, PREVIEW_HEIGHT))?;
        let look = gpu.small((LOOK_WIDTH, LOOK_HEIGHT))?;
        let frame = Arc::new(frame);
        let open = |codec: ScreenCodec| {
            let frame = frame.clone();
            let ending = ending.clone();
            Encoder::open(
                &gpu,
                size,
                speed,
                which,
                codec,
                Box::new(move |micros, key, bytes| frame(packed(codec, key, micros, &bytes))),
                Box::new(move |why| ending.encoder_failed(codec, why)),
            )
        };
        let h264 = open(ScreenCodec::Avc1)?;
        // AV1 first where the card makes it (#1032), at the share's size;
        // where it won't open, the share is H.264's alone, as before.
        let mut encoders = Vec::new();
        if which == Which::Card && av1_available() {
            match open(ScreenCodec::Av1) {
                Ok(av1) => encoders.push(Coded::new(ScreenCodec::Av1, av1)),
                Err(why) => eprintln!("linger: this share goes without AV1: {why}"),
            }
        }
        encoders.push(Coded::new(ScreenCodec::Avc1, h264));
        let dxgi = gpu.device.cast::<IDXGIDevice>().map_err(fail("the card"))?;
        // SAFETY: the share's own device.
        let device: IDirect3DDevice = unsafe { CreateDirect3D11DeviceFromDXGIDevice(&dxgi) }
            .and_then(|device| device.cast())
            .map_err(fail("the card, for the capture"))?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            &device,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            POOL_BUFFERS,
            picked,
        )
        .map_err(fail("the capture"))?;
        let session = pool
            .CreateCaptureSession(item)
            .map_err(fail("the capture"))?;
        let _ = session.SetIsCursorCaptureEnabled(true);
        // The yellow border off, where Windows allows it: Windows 11 asks
        // nobody for it, and a package needs it declared; elsewhere it stays.
        if let Ok(asking) =
            GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless)
        {
            let _ = asking.join();
        }
        let _ = session.SetIsBorderRequired(false);
        let arrived = {
            let shared = shared.clone();
            let pool_size = Mutex::new(picked);
            let device = CaptureDevice(device.clone());
            TypedEventHandler::<Direct3D11CaptureFramePool, IInspectable>::new(move |pool, _| {
                let Some(pool) = pool.as_ref() else {
                    return Ok(());
                };
                let Ok(frame) = pool.TryGetNextFrame() else {
                    return Ok(());
                };
                let micros = frame
                    .SystemRelativeTime()
                    .map_or(0, |time| u64::try_from(time.Duration / 10).unwrap_or(0));
                // A window that changed size: the pool's pictures follow it.
                if let Ok(content) = frame.ContentSize() {
                    let mut pool_size = lock(&pool_size);
                    if content != *pool_size && content.Width > 0 && content.Height > 0 {
                        let _ = pool.Recreate(
                            device.get(),
                            DirectXPixelFormat::B8G8R8A8UIntNormalized,
                            POOL_BUFFERS,
                            content,
                        );
                        *pool_size = content;
                    }
                }
                shared.ask(|asked| {
                    let wait = asked.pacer.wait_for(micros);
                    let older = if wait == 0 {
                        asked.pacer.took(micros);
                        if let Some((held, _, _)) = asked.held.take() {
                            let _ = held.Close();
                        }
                        asked.arrived.replace((frame, micros))
                    } else {
                        let due = Instant::now() + Duration::from_micros(wait);
                        asked
                            .held
                            .replace((frame, micros, due))
                            .map(|(older, micros, _)| (older, micros))
                    };
                    if let Some((older, _)) = older {
                        let _ = older.Close();
                    }
                });
                Ok(())
            })
        };
        let arrived = pool.FrameArrived(&arrived).map_err(fail("the capture"))?;
        let closed = item
            .Closed(
                &TypedEventHandler::<GraphicsCaptureItem, IInspectable>::new({
                    let ending = ending.clone();
                    move |_, _| {
                        ending.say(Ended::Gone);
                        Ok(())
                    }
                }),
            )
            .map_err(fail("the capture"))?;
        session.StartCapture().map_err(fail("the capture"))?;
        Ok(Self {
            // SAFETY: Windows' own imaging factory, made in this process.
            wic: unsafe { CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER) }
                .ok(),
            gpu,
            size,
            slots,
            preview,
            look,
            encoders,
            pool,
            session,
            item: item.clone(),
            tokens: (arrived, closed),
        })
    }

    #[allow(clippy::too_many_lines)] // One loop, its steps in order.
    fn run<P, L>(mut self, shared: &Shared, ending: &Ending, picture: &P, looked: &L)
    where
        P: Fn(Vec<u8>),
        L: Fn(bool),
    {
        let still = Duration::from_millis(u64::from(STILL_EVERY_MS));
        let key_every = Duration::from_secs(u64::from(KEYFRAME_EVERY_S));
        let look_every = Duration::from_millis(1000 / u64::from(LOOK_FPS));
        let picture_every = Duration::from_millis(1000 / u64::from(PREVIEW_FPS));
        let mut clock = Clock::default();
        let mut last: Option<Arc<Slot>> = None;
        let mut last_sent = Instant::now();
        let mut next_look = Instant::now();
        let mut next_picture = Instant::now();
        loop {
            let (arrived, key, wanted, shown) = {
                let mut asked = lock(&shared.asked);
                loop {
                    let now = Instant::now();
                    let held = asked.held.as_ref().map(|(_, _, due)| *due);
                    let until = Timing {
                        next_look,
                        next_picture,
                        resend: last.as_ref().map(|_| last_sent + still),
                        look_waiting: self.look.waiting,
                        preview_waiting: self.preview.waiting,
                    }
                    .wake_at(now, asked.shown, held);
                    let ready = asked.stop
                        || asked.arrived.is_some()
                        || held.is_some_and(|due| due <= now)
                        || (asked.key && last.is_some());
                    if ready || now >= until {
                        break;
                    }
                    asked = shared
                        .wake
                        .wait_timeout(asked, until - now)
                        .unwrap_or_else(PoisonError::into_inner)
                        .0;
                }
                if asked.stop {
                    break;
                }
                let mut arrived = asked.arrived.take();
                // The picture held back, its step come and nothing newer gone.
                let held_due = asked
                    .held
                    .as_ref()
                    .is_some_and(|(_, _, due)| *due <= Instant::now());
                if arrived.is_none() && held_due {
                    if let Some((frame, micros, _)) = asked.held.take() {
                        asked.pacer.took(micros);
                        arrived = Some((frame, micros));
                    }
                }
                let key = if arrived.is_some() || last.is_some() {
                    std::mem::take(&mut asked.key)
                } else {
                    false
                };
                (arrived, key, asked.wanted.clone(), asked.shown)
            };
            let now = Instant::now();
            let mut job = None;
            if let Some((frame, micros)) = arrived {
                // With every slot waiting on the encoder, this picture goes.
                if let Some(slot) = self.slots.iter().find(|slot| Arc::strong_count(slot) == 1) {
                    match self.draw(&frame, slot) {
                        Ok(()) => {
                            last = Some(slot.clone());
                            job = Some(Job {
                                slot: slot.clone(),
                                micros: clock.captured(micros),
                                key,
                            });
                        }
                        Err(why) => ending.say(Ended::Failed(why)),
                    }
                }
                let _ = frame.Close();
            }
            if job.is_none() {
                if let Some(slot) = &last {
                    if key || now >= last_sent + still {
                        job = Some(Job {
                            slot: slot.clone(),
                            micros: clock.now(),
                            key,
                        });
                    }
                }
            }
            if let Some(job) = job {
                for coded in &mut self.encoders {
                    let wants = wanted.contains(&coded.codec);
                    if wants {
                        let key = job.key
                            || !coded.was_wanted
                            || coded.last_key.is_none_or(|at| now - at >= key_every);
                        if key {
                            coded.last_key = Some(now);
                        }
                        let job = Job {
                            slot: job.slot.clone(),
                            micros: job.micros,
                            key,
                        };
                        if let Err(why) = coded.encoder.submit(&self.gpu, job) {
                            ending.encoder_failed(coded.codec, why);
                        }
                    }
                    coded.was_wanted = wants;
                }
                last_sent = now;
            }
            // The look, once a second, and the preview, a few times a second
            // while shown: both from the last picture sent.
            if let Some(slot) = &last {
                let look_due = now >= next_look && !self.look.waiting;
                let picture_due = shown && now >= next_picture && !self.preview.waiting;
                if look_due || picture_due {
                    self.gpu.back_to_colour(slot, &self.preview);
                }
                if picture_due {
                    self.gpu.copy_back(&mut self.preview);
                    next_picture = now + picture_every;
                }
                if look_due {
                    self.gpu.shrink(&self.preview, &self.look);
                    self.gpu.copy_back(&mut self.look);
                    next_look = now + look_every;
                }
            } else if now >= next_look {
                next_look = now + look_every;
            }
            if let Some(bgra) = self.gpu.read_back(&mut self.preview) {
                if let Some(wic) = &self.wic {
                    if let Ok(jpeg) = jpeg(wic, &bgra, self.preview.size) {
                        picture(jpeg);
                    }
                }
            }
            if let Some(bgra) = self.gpu.read_back(&mut self.look) {
                let rgb: Vec<u8> = bgra
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .flat_map(|pixel| [pixel[2], pixel[1], pixel[0]])
                    .collect();
                looked(looks_black(&rgb));
            }
        }
        self.close(shared);
    }

    /// A picture Windows gave into `slot`.
    fn draw(&self, frame: &Direct3D11CaptureFrame, slot: &Slot) -> Result<(), String> {
        let fail = |error: windows::core::Error| format!("the captured picture: {}", said(&error));
        let surface = frame.Surface().map_err(fail)?;
        let access: IDirect3DDxgiInterfaceAccess = surface.cast().map_err(fail)?;
        // SAFETY: the frame's own texture, held while it's drawn from.
        let texture: ID3D11Texture2D = unsafe { access.GetInterface() }.map_err(fail)?;
        let content = frame.ContentSize().map_err(fail)?;
        self.gpu.to_nv12(
            &texture,
            (
                u32::try_from(content.Width).unwrap_or(1),
                u32::try_from(content.Height).unwrap_or(1),
            ),
            slot,
        )
    }

    fn close(mut self, shared: &Shared) {
        let _ = self.pool.RemoveFrameArrived(self.tokens.0);
        let _ = self.item.RemoveClosed(self.tokens.1);
        let _ = self.session.Close();
        let _ = self.pool.Close();
        let (arrived, held) = {
            let mut asked = lock(&shared.asked);
            (asked.arrived.take(), asked.held.take())
        };
        if let Some((frame, _)) = arrived {
            let _ = frame.Close();
        }
        if let Some((frame, _, _)) = held {
            let _ = frame.Close();
        }
        for coded in self.encoders.drain(..) {
            coded.encoder.close();
        }
        let _ = self.size;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Direct3D11::D3D11_SUBRESOURCE_DATA;

    #[test]
    fn the_taps_sit_where_a_box_needs_them() {
        assert!((tap(1.0) - 0.0).abs() < f32::EPSILON);
        assert!((tap(1.5) - 0.25).abs() < f32::EPSILON);
        assert!((tap(2.0) - 0.5).abs() < f32::EPSILON);
        assert!((tap(4.0) - 1.0).abs() < f32::EPSILON);
        // Never past the middle of the pixels at the picture's edge.
        assert!((tap(3.0) - 0.75).abs() < f32::EPSILON);
    }

    #[test]
    fn a_picture_of_another_shape_goes_in_the_middle_with_black_around() {
        assert_eq!(
            placed(1024, 768, (1280, 720)),
            Place {
                x: 160,
                y: 0,
                width: 960,
                height: 720
            }
        );
        assert_eq!(
            placed(1920, 1080, (1920, 1080)),
            Place {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080
            }
        );
        // Smaller, it stays its own size.
        assert_eq!(
            placed(640, 360, (1920, 1080)),
            Place {
                x: 640,
                y: 360,
                width: 640,
                height: 360
            }
        );
    }

    #[test]
    fn a_share_is_sent_at_its_speeds_size_and_never_below_the_encoders_smallest() {
        let high = crate::screen_shell::common::speed(ScreenQuality::High, false);
        let low = crate::screen_shell::common::speed(ScreenQuality::Low, false);
        assert_eq!(sent(3840, 2160, high), (1920, 1080));
        assert_eq!(sent(1024, 768, low), (960, 720));
        assert_eq!(sent(200, 100, high), (320, 180));
        assert_eq!(sent(1000, 100, high), (1000, 180));
    }

    #[test]
    fn a_resent_picture_is_stamped_after_the_last_on_the_capture_clock() {
        let mut clock = Clock::default();
        assert_eq!(clock.captured(5_000_000), 5_000_000);
        let again = clock.now();
        assert!(again > 5_000_000);
        // A capture time Windows repeats still goes forward.
        assert!(clock.captured(5_000_000) > again);
    }

    /// A BGRA picture `size` big, each pixel `colour(x, y)`, on `gpu`'s card.
    fn picture(
        gpu: &Gpu,
        size: (u32, u32),
        colour: impl Fn(u32, u32) -> [u8; 4],
    ) -> ID3D11Texture2D {
        let mut pixels = Vec::new();
        for y in 0..size.1 {
            for x in 0..size.0 {
                pixels.extend_from_slice(&colour(x, y));
            }
        }
        let desc = D3D11_TEXTURE2D_DESC {
            Width: size.0,
            Height: size.1,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: u32::try_from(D3D11_BIND_SHADER_RESOURCE.0).expect("flags"),
            CPUAccessFlags: 0,
            MiscFlags: 0,
        };
        let data = D3D11_SUBRESOURCE_DATA {
            pSysMem: pixels.as_ptr().cast(),
            SysMemPitch: size.0 * 4,
            SysMemSlicePitch: 0,
        };
        let mut made = None;
        // SAFETY: the pixels outlive the call.
        unsafe {
            gpu.device
                .CreateTexture2D(&desc, Some(&data), Some(&mut made))
        }
        .expect("a picture");
        made.expect("a picture")
    }

    const WHITE: [u8; 4] = [255, 255, 255, 255];
    const RED: [u8; 4] = [0, 0, 255, 255];
    const BLACK: [u8; 4] = [0, 0, 0, 255];

    fn near(found: u8, wanted: u8) -> bool {
        found.abs_diff(wanted) <= 2
    }

    fn com() -> Com {
        Com::new().expect("COM")
    }

    #[test]
    fn a_screen_becomes_nv12_in_bt709s_limited_range() {
        let _com = com();
        let gpu = Gpu::new().expect("a graphics card");
        let size = (64, 32);
        let source = picture(&gpu, size, |x, _| if x < 32 { WHITE } else { RED });
        let slot = gpu.slot(size).expect("a slot");
        gpu.to_nv12(&source, size, &slot).expect("drawn");
        let bytes = gpu.nv12_bytes(&slot).expect("read back");
        let (luma, chroma) = bytes.split_at(64 * 32);
        // White: brightest, no colour.
        assert!(near(luma[8], 235), "white's Y {}", luma[8]);
        assert!(
            near(chroma[8], 128) && near(chroma[9], 128),
            "white's UV {:?}",
            &chroma[8..10]
        );
        // Red: Y 63, U 102, V 240.
        assert!(near(luma[48], 63), "red's Y {}", luma[48]);
        assert!(
            near(chroma[48], 102) && near(chroma[49], 240),
            "red's UV {:?}",
            &chroma[48..50]
        );
    }

    #[test]
    fn a_picture_of_another_shape_is_sent_with_black_around_it() {
        let _com = com();
        let gpu = Gpu::new().expect("a graphics card");
        let source = picture(&gpu, (32, 32), |_, _| WHITE);
        let slot = gpu.slot((64, 32)).expect("a slot");
        gpu.to_nv12(&source, (32, 32), &slot).expect("drawn");
        let bytes = gpu.nv12_bytes(&slot).expect("read back");
        let row = &bytes[64 * 16..64 * 17];
        assert!(
            row[..16].iter().all(|&y| near(y, 16)),
            "left {:?}",
            &row[..16]
        );
        assert!(
            row[16..48].iter().all(|&y| near(y, 235)),
            "middle {:?}",
            &row[16..48]
        );
        assert!(
            row[48..].iter().all(|&y| near(y, 16)),
            "right {:?}",
            &row[48..]
        );
        let colour = &bytes[64 * 32..];
        assert!(colour.iter().all(|&c| near(c, 128)), "colour around it");
    }

    #[test]
    fn half_the_size_averages_each_two_by_two() {
        let _com = com();
        let gpu = Gpu::new().expect("a graphics card");
        // A fine checker, black and white: half the size, every pixel grey.
        let source = picture(&gpu, (128, 64), |x, y| {
            if (x + y) % 2 == 0 {
                WHITE
            } else {
                BLACK
            }
        });
        let slot = gpu.slot((64, 32)).expect("a slot");
        gpu.to_nv12(&source, (128, 64), &slot).expect("drawn");
        let bytes = gpu.nv12_bytes(&slot).expect("read back");
        // 16 + 219 / 2.
        assert!(
            bytes[..64 * 32].iter().all(|&y| near(y, 126)),
            "{:?}",
            &bytes[..64]
        );
    }

    /// `small`'s pixels once the card has copied them back.
    fn read(gpu: &Gpu, small: &mut Small) -> Vec<u8> {
        gpu.copy_back(small);
        for _ in 0..500 {
            if let Some(pixels) = gpu.read_back(small) {
                return pixels;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        panic!("never copied back");
    }

    #[test]
    fn the_preview_and_the_look_come_from_what_is_sent() {
        let _com = com();
        let gpu = Gpu::new().expect("a graphics card");
        let preview = gpu
            .small((PREVIEW_WIDTH, PREVIEW_HEIGHT))
            .expect("a preview");
        let mut look = gpu.small((LOOK_WIDTH, LOOK_HEIGHT)).expect("a look");
        let slot = gpu.slot((1280, 720)).expect("a slot");
        let rgb = |bgra: &[u8]| -> Vec<u8> {
            bgra.as_chunks::<4>()
                .0
                .iter()
                .flat_map(|p| [p[2], p[1], p[0]])
                .collect()
        };
        for (colour, black) in [(WHITE, false), (BLACK, true)] {
            let source = picture(&gpu, (1280, 720), |_, _| colour);
            gpu.to_nv12(&source, (1280, 720), &slot).expect("drawn");
            gpu.back_to_colour(&slot, &preview);
            gpu.shrink(&preview, &look);
            let seen = read(&gpu, &mut look);
            assert_eq!(seen.len(), (LOOK_WIDTH * LOOK_HEIGHT * 4) as usize);
            assert_eq!(
                looks_black(&rgb(&seen)),
                black,
                "{colour:?}: {:?}",
                &seen[..8]
            );
        }
        // White comes back white.
        let source = picture(&gpu, (1280, 720), |_, _| WHITE);
        gpu.to_nv12(&source, (1280, 720), &slot).expect("drawn");
        gpu.back_to_colour(&slot, &preview);
        let mut preview = preview;
        let seen = read(&gpu, &mut preview);
        assert!(seen
            .as_chunks::<4>()
            .0
            .iter()
            .all(|p| p[0] > 250 && p[1] > 250 && p[2] > 250));
    }

    #[test]
    fn a_preview_picture_is_a_jpeg() {
        let _com = com();
        // SAFETY: Windows' own imaging factory.
        let wic: IWICImagingFactory =
            unsafe { CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER) }
                .expect("WIC");
        let pixels = vec![128u8; (PREVIEW_WIDTH * PREVIEW_HEIGHT * 4) as usize];
        let made = jpeg(&wic, &pixels, (PREVIEW_WIDTH, PREVIEW_HEIGHT)).expect("a JPEG");
        assert!(made.starts_with(&[0xff, 0xd8]), "{:?}", &made[..4]);
        assert!(made.ends_with(&[0xff, 0xd9]));
    }

    #[test]
    fn the_pump_sleeps_until_work_it_can_do() {
        let now = Instant::now();
        let past = now - Duration::from_millis(50);
        let soon = now + Duration::from_millis(900);
        // The preview shown before the first picture: its time has passed,
        // but there's nothing to make it from, so it waits for the look.
        let before_any = Timing {
            next_look: soon,
            next_picture: past,
            resend: None,
            look_waiting: false,
            preview_waiting: false,
        };
        assert_eq!(before_any.wake_at(now, true, None), soon);
        // A copy of the preview on its way back: asked again shortly, not
        // at once, though the next preview's time has passed.
        let copying = Timing {
            resend: Some(now + Duration::from_millis(400)),
            preview_waiting: true,
            ..before_any
        };
        assert_eq!(copying.wake_at(now, true, None), now + READ_BACK_EVERY);
        // The look on its way back, its time passed too.
        let looking = Timing {
            next_look: past,
            look_waiting: true,
            preview_waiting: false,
            next_picture: soon,
            ..copying
        };
        assert_eq!(looking.wake_at(now, true, None), now + READ_BACK_EVERY);
        // Work that can run and is late: at once.
        let late = Timing {
            look_waiting: false,
            ..looking
        };
        assert_eq!(late.wake_at(now, false, None), now);
        // A picture held for its step.
        let held = now + Duration::from_millis(10);
        assert_eq!(before_any.wake_at(now, false, Some(held)), held);
    }

    #[test]
    fn a_frame_the_encoder_didnt_stamp_takes_the_oldest_pictures_time_and_frees_it() {
        let _com = com();
        media_foundation().expect("Media Foundation");
        let gpu = Gpu::new().expect("a graphics card");
        let slot = Arc::new(gpu.slot((320, 180)).expect("a slot"));
        let encoder = Encoder::open(
            &gpu,
            (320, 180),
            crate::screen_shell::common::speed(ScreenQuality::Low, false),
            Which::Software,
            ScreenCodec::Avc1,
            Box::new(|_, _, _| {}),
            Box::new(|why| panic!("failed: {why}")),
        )
        .expect("Microsoft's H.264 encoder");
        // A frame with no time on it, as an encoder might hand one back.
        let frame = [0u8, 0, 0, 1, 0x41, 0x9a, 0x02];
        // SAFETY: a new sample and buffer of our own, the buffer the
        // frame's length.
        let sample = unsafe {
            let buffer = MFCreateMemoryBuffer(frame.len() as u32).expect("a buffer");
            let mut data = std::ptr::null_mut();
            buffer.Lock(&mut data, None, None).expect("locked");
            std::ptr::copy_nonoverlapping(frame.as_ptr(), data, frame.len());
            buffer.Unlock().expect("unlocked");
            buffer
                .SetCurrentLength(frame.len() as u32)
                .expect("its length");
            let sample = MFCreateSample().expect("a sample");
            sample.AddBuffer(&buffer).expect("its buffer");
            sample
        };
        let mut state = lock(&encoder.feed.state);
        state.reading.push_back((5_000_000, slot.clone()));
        state.reading.push_back((5_333_333, slot.clone()));
        let (micros, key, bytes) = encoder.feed.frame(&mut state, &sample).expect("read");
        assert_eq!((micros, key), (500_000, false));
        assert_eq!(bytes, frame);
        // The oldest picture is free to be drawn over; the next isn't.
        assert_eq!(state.reading.len(), 1);
        drop(state);
        encoder.close();
    }

    /// A sample holding `bytes`, marked a key frame or not, or left unmarked.
    fn sample_of(bytes: &[u8], clean: Option<bool>) -> IMFSample {
        // SAFETY: a new sample and buffer of our own, the buffer the bytes'
        // length.
        unsafe {
            let buffer = MFCreateMemoryBuffer(bytes.len() as u32).expect("a buffer");
            let mut data = std::ptr::null_mut();
            buffer.Lock(&mut data, None, None).expect("locked");
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), data, bytes.len());
            buffer.Unlock().expect("unlocked");
            buffer
                .SetCurrentLength(bytes.len() as u32)
                .expect("its length");
            let sample = MFCreateSample().expect("a sample");
            sample.AddBuffer(&buffer).expect("its buffer");
            if let Some(clean) = clean {
                sample
                    .SetUINT32(&MFSampleExtension_CleanPoint, u32::from(clean))
                    .expect("marked");
            }
            sample
        }
    }

    #[test]
    fn an_av1_encoder_failing_ends_the_share_and_gives_up_av1_alone() {
        /// Puts AV1 back for the rest of this run's tests, failed or not.
        struct PutBack;
        impl Drop for PutBack {
            fn drop(&mut self) {
                AV1_FAILED.store(false, Ordering::Relaxed);
            }
        }
        let _put_back = PutBack;
        assert!(std::ptr::eq(gives_up(ScreenCodec::Av1), &AV1_FAILED));
        assert!(std::ptr::eq(gives_up(ScreenCodec::Avc1), &FAILED));
        let said: Arc<Mutex<Vec<String>>> = Arc::default();
        let heard = Arc::clone(&said);
        let ending = Ending(Mutex::new(Some(Box::new(move |ended| {
            if let Ended::Failed(why) = ended {
                lock(&heard).push(why);
            }
        }))));
        ending.encoder_failed(ScreenCodec::Av1, "AV1 broke".into());
        // Said once: the H.264 encoder stopping with it says nothing more.
        ending.encoder_failed(ScreenCodec::Avc1, "and H.264".into());
        assert_eq!(*lock(&said), ["AV1 broke".to_string()]);
        assert!(AV1_FAILED.load(Ordering::Relaxed));
        assert!(!av1_available());
    }

    #[test]
    fn an_av1_encoders_key_frames_are_told_and_keep_their_sequence_header() {
        // No card here has AV1, so the reading of its frames is tried on a
        // feed of AV1 around Microsoft's H.264 encoder, whose output type
        // gives no AV1 header (#1032).
        let _com = com();
        media_foundation().expect("Media Foundation");
        let gpu = Gpu::new().expect("a graphics card");
        let encoder = Encoder::open(
            &gpu,
            (320, 180),
            crate::screen_shell::common::speed(ScreenQuality::Low, false),
            Which::Software,
            ScreenCodec::Avc1,
            Box::new(|_, _, _| {}),
            Box::new(|why| panic!("failed: {why}")),
        )
        .expect("Microsoft's H.264 encoder");
        let feed = Feed {
            transform: Transform {
                mft: encoder.feed.transform.mft.clone(),
                codec: None,
            },
            asynchronous: false,
            codec: ScreenCodec::Av1,
            duration: 333_333,
            state: Mutex::new(FeedState {
                needs: 0,
                pending: None,
                reading: VecDeque::new(),
                last: 0,
                sets: Vec::new(),
                av1: Av1Headers::default(),
                learnt: false,
                info: MFT_OUTPUT_STREAM_INFO::default(),
                done: false,
            }),
            made: Box::new(|_, _, _| {}),
            failed: Box::new(|_| {}),
            said_failed: AtomicBool::new(false),
        };
        let obu = |kind: u8, body: &[u8]| {
            let mut bytes = vec![(kind << 3) | 0x02, u8::try_from(body.len()).expect("small")];
            bytes.extend_from_slice(body);
            bytes
        };
        let header = obu(1, &[0, 0, 0, 0x42, 0xa6, 0x7f]);
        let key = [obu(2, &[]), header.clone(), obu(6, &[7; 12])].concat();
        let between = [obu(2, &[]), obu(6, &[8; 12])].concat();
        let read = |bytes: &[u8], clean: Option<bool>| {
            let mut state = lock(&feed.state);
            let (_, key, bytes) = feed
                .frame(&mut state, &sample_of(bytes, clean))
                .expect("read");
            (key, bytes)
        };
        // Marked a key frame, with its header: as it is.
        assert_eq!(read(&key, Some(true)), (true, key.clone()));
        // Marked not: as it is.
        assert_eq!(read(&between, Some(false)), (false, between.clone()));
        // A key frame marked, without the header: it gets the last one
        // back, before its own picture.
        let healed = [obu(2, &[]), header.clone(), obu(6, &[8; 12])].concat();
        assert_eq!(read(&between, Some(true)), (true, healed));
        // Unmarked: a key frame if it has the header, else not.
        assert_eq!(read(&key, None), (true, key.clone()));
        assert_eq!(read(&between, None), (false, between.clone()));
        drop(feed);
        encoder.close();
    }

    #[test]
    fn no_av1_without_a_card_that_makes_it() {
        let _com = com();
        media_foundation().expect("Media Foundation");
        let gpu = Gpu::new().expect("a graphics card");
        // Microsoft makes no AV1 encoder: AV1 is a card's alone.
        let opened = Encoder::open(
            &gpu,
            (320, 180),
            crate::screen_shell::common::speed(ScreenQuality::Low, false),
            Which::Software,
            ScreenCodec::Av1,
            Box::new(|_, _, _| {}),
            Box::new(|why| panic!("failed: {why}")),
        );
        assert!(opened.is_err_and(|why| why.contains("AV1")));
        // A computer whose shell doesn't share, as GitHub's, offers no AV1.
        if !available() {
            assert!(!av1_available());
        }
    }

    #[test]
    fn an_encoder_let_go_without_close_is_shut_down() {
        let _com = com();
        media_foundation().expect("Media Foundation");
        let gpu = Gpu::new().expect("a graphics card");
        let encoder = Encoder::open(
            &gpu,
            (320, 180),
            crate::screen_shell::common::speed(ScreenQuality::Low, false),
            Which::Software,
            ScreenCodec::Avc1,
            Box::new(|_, _, _| {}),
            Box::new(|why| panic!("failed: {why}")),
        )
        .expect("Microsoft's H.264 encoder");
        let feed = encoder.feed.clone();
        // As a `?` after it opened would.
        drop(encoder);
        // The shutting down ran: nothing more is fed to it.
        assert!(lock(&feed.state).done);
    }

    #[test]
    fn microsofts_encoder_makes_h264_key_frames_where_asked_and_keeps_the_times() {
        let _com = com();
        media_foundation().expect("Media Foundation");
        let gpu = Gpu::new().expect("a graphics card");
        let slot = Arc::new(gpu.slot((320, 180)).expect("a slot"));
        gpu.fill(&slot);
        type Frames = Arc<Mutex<Vec<(u64, bool, Vec<u8>)>>>;
        let made: Frames = Arc::default();
        let encoder = Encoder::open(
            &gpu,
            (320, 180),
            crate::screen_shell::common::speed(ScreenQuality::Low, false),
            Which::Software,
            ScreenCodec::Avc1,
            Box::new({
                let made = made.clone();
                move |micros, key, frame| lock(&made).push((micros, key, frame))
            }),
            Box::new(|why| panic!("failed: {why}")),
        )
        .expect("Microsoft's H.264 encoder");
        for frame in 0..130u64 {
            encoder
                .submit(
                    &gpu,
                    Job {
                        slot: slot.clone(),
                        micros: 1_000_000 + frame * 33_333,
                        key: frame == 45,
                    },
                )
                .expect("encoded");
        }
        encoder.close();
        let made = lock(&made);
        assert!(made.len() >= 125, "only {} frames", made.len());
        let (first_time, first_key, first) = &made[0];
        assert_eq!(*first_time, 1_000_000);
        assert!(*first_key);
        let types = nal_types(first);
        assert!(
            types.contains(&7) && types.contains(&8) && types.contains(&5),
            "{types:?}"
        );
        // Times come out as they went in, in order.
        assert!(made.windows(2).all(|pair| pair[1].0 > pair[0].0));
        // A key frame at the start and where one was asked for, and no
        // others: the encoder's own every 10 seconds is 300 frames at 30,
        // and without the setting it makes one every 60 (measured
        // 2026-12-11), so frame 45 is the encoder doing as it's told.
        let keys: Vec<u64> = made
            .iter()
            .filter(|(_, key, _)| *key)
            .map(|(time, _, _)| (time - 1_000_000) / 33_333)
            .collect();
        println!("key frames at {keys:?}");
        assert_eq!(keys, vec![0, 45]);
    }

    #[test]
    fn media_foundation_is_linked_when_first_called_so_the_app_starts_without_it() {
        #[link(name = "kernel32", kind = "raw-dylib")]
        extern "system" {
            fn GetModuleHandleW(name: *const u16) -> *const u8;
        }
        // This test program's own image, as Windows loaded it.
        // SAFETY: no name is this program; the reads below stay inside its
        // headers and import tables, as the PE format lays them out.
        let base = unsafe { GetModuleHandleW(std::ptr::null()) };
        let read = |at: usize| unsafe { base.add(at).cast::<u32>().read_unaligned() } as usize;
        let name = |at: usize| {
            unsafe { std::ffi::CStr::from_ptr(base.add(at).cast()) }
                .to_string_lossy()
                .to_ascii_lowercase()
        };
        // A 64-bit image's data directories start 112 bytes into its
        // optional header: imports are the second, delayed ones the 14th.
        let directories = read(0x3C) + 4 + 20 + 112;
        let mut imported = Vec::new();
        let mut at = read(directories + 8);
        while at != 0 && read(at + 12) != 0 {
            imported.push(name(read(at + 12)));
            at += 20;
        }
        let mut delayed = Vec::new();
        let mut at = read(directories + 13 * 8);
        while at != 0 && read(at + 4) != 0 {
            delayed.push(name(read(at + 4)));
            at += 32;
        }
        println!("imported: {imported:?}; when first called: {delayed:?}");
        assert!(!imported.iter().any(|dll| dll == "mfplat.dll"));
        assert!(delayed.iter().any(|dll| dll == "mfplat.dll"));
        assert!(media_foundation_here());
    }

    #[test]
    fn asking_whether_the_card_encodes_answers_and_returns() {
        let started = Instant::now();
        let answer = available();
        println!(
            "shares from the shell here: {answer}, asked in {:?}",
            started.elapsed()
        );
        assert!(started.elapsed() < Duration::from_secs(30));
    }

    #[test]
    fn the_biggest_option_is_what_the_card_makes_and_high_without_one() {
        // GitHub's Windows machine has no graphics card: there the answer is
        // High, and a share asked for Original size goes at High (#1031).
        let started = Instant::now();
        let biggest = biggest();
        println!(
            "the biggest here: {biggest:?} (the card shares: {}), asked in {:?}",
            available(),
            started.elapsed()
        );
        assert!(started.elapsed() < Duration::from_secs(60));
        if !available() {
            assert_eq!(biggest, ScreenQuality::High);
            assert_eq!(
                super::super::kept_to(ScreenQuality::Original, biggest),
                ScreenQuality::High
            );
        }
    }

    /// `IGraphicsCaptureItemInterop`, for a screen without the picker: the
    /// tests' only, so the app itself can't capture anything not picked.
    /// Its first method, which would capture a window, is declared only so
    /// the second sits where it does, and is never called.
    #[windows::core::interface("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356")]
    unsafe trait IGraphicsCaptureItemInterop: windows::core::IUnknown {
        fn never_called(
            &self,
            window: HWND,
            iid: *const GUID,
            item: *mut *mut core::ffi::c_void,
        ) -> HRESULT;
        fn create_for_monitor(
            &self,
            monitor: *mut core::ffi::c_void,
            iid: *const GUID,
            item: *mut *mut core::ffi::c_void,
        ) -> HRESULT;
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn MonitorFromPoint(point: POINT, flags: u32) -> *mut core::ffi::c_void;
        fn SetCursorPos(x: i32, y: i32) -> i32;
    }

    /// The main screen, as the picker would give it.
    fn main_screen() -> GraphicsCaptureItem {
        // SAFETY: plain calls, MONITOR_DEFAULTTOPRIMARY (1).
        let monitor = unsafe { MonitorFromPoint(POINT { x: 0, y: 0 }, 1) };
        let interop = windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()
            .expect("interop");
        let mut item = std::ptr::null_mut();
        // SAFETY: the out pointer is a local, made into an item below.
        unsafe { interop.create_for_monitor(monitor, &GraphicsCaptureItem::IID, &mut item) }
            .ok()
            .expect("the main screen");
        // SAFETY: a new item, ours to own.
        unsafe { GraphicsCaptureItem::from_raw(item) }
    }

    #[test]
    fn a_whole_screen_is_shared_at_its_speed_with_its_looks_and_preview() {
        let _com = com();
        let item = main_screen();
        let size = item.Size().expect("a size");
        println!("the main screen is {} by {}", size.Width, size.Height);
        let frames: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
        let pictures: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
        let looks: Arc<Mutex<Vec<bool>>> = Arc::default();
        let ended: Arc<Mutex<Vec<String>>> = Arc::default();
        let capture = Capture::start(
            item,
            crate::screen_shell::common::speed(ScreenQuality::Low, false),
            true,
            Outlets {
                frame: {
                    let frames = frames.clone();
                    move |frame| lock(&frames).push(frame)
                },
                picture: {
                    let pictures = pictures.clone();
                    move |picture| lock(&pictures).push(picture)
                },
                looked: {
                    let looks = looks.clone();
                    move |black| lock(&looks).push(black)
                },
                ended: {
                    let ended = ended.clone();
                    move |how| {
                        lock(&ended).push(match how {
                            Ended::Gone => "gone".into(),
                            Ended::Failed(why) => why,
                        })
                    }
                },
            },
            Which::Software,
        )
        .expect("a share");
        // Nobody watching yet: nothing encoded.
        std::thread::sleep(Duration::from_millis(500));
        assert!(lock(&frames).is_empty());
        capture.want(&[ScreenCodec::Avc1]);
        // The pointer moving makes the screen change, as it's captured too.
        let started = Instant::now();
        let mut step = 0;
        while started.elapsed() < Duration::from_secs(3) {
            step += 1;
            // SAFETY: a plain call.
            unsafe { SetCursorPos(100 + (step * 7) % 600, 100 + (step * 3) % 400) };
            std::thread::sleep(Duration::from_millis(8));
        }
        capture.stop();
        let after = lock(&frames).len();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(lock(&frames).len(), after, "frames after it stopped");
        let frames = lock(&frames);
        let heads: Vec<_> = frames
            .iter()
            .map(|frame| linger_core::screen::ScreenFrameHead::read(frame).expect("a header"))
            .collect();
        println!(
            "{} frames in 3 s; {} looks; {} pictures",
            frames.len(),
            lock(&looks).len(),
            lock(&pictures).len()
        );
        assert!(frames.len() >= 3, "only {} frames", frames.len());
        assert!(
            frames.len() <= 3 * 31 + 2,
            "{} frames: faster than 30 a second",
            frames.len()
        );
        assert!(heads[0].key && heads[0].codec == ScreenCodec::Avc1);
        // Stamped on the capture's clock, each after the last (PROTOCOL §8:
        // bytes 4 to 12, big-endian microseconds).
        let stamps: Vec<u64> = frames
            .iter()
            .map(|frame| u64::from_be_bytes(frame[4..12].try_into().expect("a stamp")))
            .collect();
        assert!(
            stamps.windows(2).all(|pair| pair[1] > pair[0]),
            "{stamps:?}"
        );
        assert!(lock(&looks).len() >= 2);
        assert!(lock(&pictures)
            .iter()
            .all(|picture| picture.starts_with(&[0xff, 0xd8])));
        assert!(!lock(&pictures).is_empty());
        assert!(lock(&ended).is_empty(), "ended: {:?}", lock(&ended));
    }

    /// What the stand-in server read off the socket, frames only, for `for`.
    async fn frames_for(
        served: &mut tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
        how_long: Duration,
    ) -> Vec<Vec<u8>> {
        use futures_util::StreamExt;
        use tokio_tungstenite::tungstenite::protocol::Message;
        let until = tokio::time::Instant::now() + how_long;
        let mut frames = Vec::new();
        while let Ok(Some(Ok(message))) = tokio::time::timeout_at(until, served.next()).await {
            if let Message::Binary(data) = message {
                if data.first() == Some(&linger_core::screen::SCREEN_FRAME_VERSION) {
                    frames.push(data.to_vec());
                }
            }
        }
        frames
    }

    #[test]
    fn a_whole_screen_goes_to_the_server_from_the_shell_itself() {
        use super::super::sender;
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::protocol::Message;
        let _com = com();
        let runtime = tokio::runtime::Runtime::new().expect("a runtime");
        runtime.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
                .await
                .expect("bind");
            let port = listener.local_addr().expect("an address").port();
            let line: Arc<OnceLock<Arc<sender::Line>>> = Arc::default();
            let ended: Arc<Mutex<Vec<String>>> = Arc::default();
            let capture = Capture::start(
                main_screen(),
                crate::screen_shell::common::speed(ScreenQuality::Low, false),
                false,
                Outlets {
                    frame: {
                        let line = line.clone();
                        move |frame| {
                            if let Some(line) = line.get() {
                                line.frame(frame);
                            }
                        }
                    },
                    picture: |_| {},
                    looked: |_| {},
                    ended: {
                        let ended = ended.clone();
                        move |how| lock(&ended).push(format!("{how:?}"))
                    },
                },
                Which::Software,
            )
            .expect("a share");
            // The computer's sound too, where the runner has an audio engine.
            let sound = crate::screen_sound::for_share(
                {
                    let line = line.clone();
                    move |packet| {
                        if let Some(line) = line.get() {
                            line.sound(packet);
                        }
                    }
                },
                |_| {},
            );
            if let Err(why) = &sound {
                println!("no sound here: {why}");
            }
            let asker = capture.asker();
            let dial = sender::Dial {
                base_url: format!("http://127.0.0.1:{port}"),
                session_id: "s-1".into(),
                fps: 30,
                encode: capture.formats(),
                sound: sound.is_ok(),
                frame_bytes: linger_core::limits::MAX_SCREEN_FRAME_BYTES,
                most_waiting: sender::MOST_WAITING,
            };
            let accepting = async {
                let (stream, _) = listener.accept().await.expect("accept");
                tokio_tungstenite::accept_async(stream)
                    .await
                    .expect("upgrade")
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
            let (opened, mut served) = tokio::join!(opening, accepting);
            let (sending, run) = opened.expect("connected");
            let _ = line.set(sending.line());
            tokio::spawn(run);
            let Some(Ok(Message::Text(hello))) = served.next().await else {
                panic!("the hello first");
            };
            let hello: serde_json::Value = serde_json::from_str(&hello).expect("json");
            assert_eq!(hello["op"], "share");
            assert_eq!(hello["encode"], serde_json::json!(["avc1"]));
            assert_eq!(hello["sound"].as_bool(), sound.as_ref().ok().map(|_| true));
            // Nobody watching yet: nothing comes.
            assert!(frames_for(&mut served, Duration::from_millis(500))
                .await
                .is_empty());
            served
                .send(Message::Text(
                    r#"{"op":"want","codecs":["avc1"],"sound":true}"#.into(),
                ))
                .await
                .expect("want");
            // The pointer moving makes the screen change, as it's captured too.
            let moving = std::thread::spawn(|| {
                let started = Instant::now();
                let mut step = 0;
                while started.elapsed() < Duration::from_secs(3) {
                    step += 1;
                    // SAFETY: a plain call.
                    unsafe { SetCursorPos(100 + (step * 7) % 600, 100 + (step * 3) % 400) };
                    std::thread::sleep(Duration::from_millis(8));
                }
            });
            let mut frames = frames_for(&mut served, Duration::from_millis(1500)).await;
            let before = frames.len();
            served
                .send(Message::Text(r#"{"op":"keyframe","codec":"avc1"}"#.into()))
                .await
                .expect("keyframe");
            frames.extend(frames_for(&mut served, Duration::from_millis(1500)).await);
            moving.join().expect("moved");
            let heads: Vec<_> = frames
                .iter()
                .map(|frame| linger_core::screen::ScreenFrameHead::read(frame).expect("a header"))
                .collect();
            println!(
                "{} frames in 3 s, {} key frames, {} of them after the server asked",
                frames.len(),
                heads.iter().filter(|head| head.key).count(),
                heads[before..].iter().filter(|head| head.key).count()
            );
            assert!(frames.len() >= 3, "only {} frames", frames.len());
            assert!(heads[0].key && heads[0].codec == ScreenCodec::Avc1);
            assert!(
                heads[before..].iter().any(|head| head.key),
                "no key frame after one was asked for"
            );
            let stamps: Vec<u64> = frames
                .iter()
                .map(|frame| u64::from_be_bytes(frame[4..12].try_into().expect("a stamp")))
                .collect();
            assert!(
                stamps.windows(2).all(|pair| pair[1] > pair[0]),
                "{stamps:?}"
            );
            // Stop: the socket closes as a stop.
            capture.stop();
            sending.stop();
            let closed = tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    match served.next().await {
                        Some(Ok(Message::Close(frame))) => {
                            return frame.map(|frame| u16::from(frame.code))
                        }
                        Some(Ok(_)) => {}
                        _ => return None,
                    }
                }
            })
            .await
            .expect("closed in time");
            assert_eq!(closed, Some(1000));
            drop(sound);
            assert!(lock(&ended).is_empty(), "ended: {:?}", lock(&ended));
        });
    }
}
