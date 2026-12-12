import type { ScreenCodec } from "../../generated/ScreenCodec";
import type { ScreenQuality } from "../../generated/ScreenQuality";

/** The two frame rates a share is sent at (SPEC §4.20): its hello says one. */
export type ScreenFps = 30 | 60;

/**
 * What each of Share's options asks of the encoder (PROTOCOL §8, #732,
 * #1031). Low fits 1280×720 at 30, lighter on every line and on the
 * sharer's computer, and keeps its sharpness over its frames; High fits
 * 1920×1080 at 60 and keeps its frames, for motion; Best fits 2560×1440 at
 * 60, and Original size up to 3840×2160 at 60, both made on the graphics
 * card in H.264 alone. A smaller window is sent at its own size whichever
 * it is, and at that size's rate (`bitsFor`).
 */
export interface ScreenSpeed {
  quality: ScreenQuality;
  fps: ScreenFps;
  maxWidth: number;
  maxHeight: number;
  /** Bits a second the encoder aims for, at most, at the option's largest size. */
  bitrate: number;
  /** What the picture is mostly: text that must stay sharp, or motion. */
  hint: "detail" | "motion";
  /** The server said which options it allows (`screen_quality`): High goes at its newer rate there. */
  newer: boolean;
  /** The biggest frame sent: one bigger is skipped and a key frame asked for (PROTOCOL §8). */
  frameBytes: number;
  /** How much may wait to go on the socket before the share skips to a key frame. */
  mostWaiting: number;
}

/** Share's options, biggest first, as its menu lists them. */
export const SCREEN_QUALITIES: readonly ScreenQuality[] = ["original", "best", "high", "low"];

const SIZES: Readonly<Record<ScreenQuality, { fps: ScreenFps; maxWidth: number; maxHeight: number; hint: "detail" | "motion" }>> = {
  low: { fps: 30, maxWidth: 1280, maxHeight: 720, hint: "detail" },
  high: { fps: 60, maxWidth: 1920, maxHeight: 1080, hint: "motion" },
  best: { fps: 60, maxWidth: 2560, maxHeight: 1440, hint: "motion" },
  original: { fps: 60, maxWidth: 3840, maxHeight: 2160, hint: "motion" },
};

/** The biggest frame a server takes at Low and High, as every server since #360 does. */
const SMALL_FRAME_BYTES = 1024 * 1024;
/** And at Best and Original, from a server that allows them (`ScreenCeiling`). */
const BIG_FRAME_BYTES = 4 * 1024 * 1024;

/** Whether `quality` is one only a server that says it allows it takes, made on the card alone. */
export function isBig(quality: ScreenQuality): boolean {
  return quality === "best" || quality === "original";
}

/**
 * An option's settings, on a server that says which it allows (`newer`) or
 * one from before. The shell has its copy (`screen_shell/common.rs`).
 */
export function screenSpeed(quality: ScreenQuality, newer: boolean): ScreenSpeed {
  const size = SIZES[quality];
  const big = isBig(quality);
  return {
    quality,
    ...size,
    bitrate: bitsFor(size.fps, size.maxWidth, size.maxHeight, newer),
    newer,
    frameBytes: big ? BIG_FRAME_BYTES : SMALL_FRAME_BYTES,
    // About two seconds at High's rate; room for a few of the bigger key frames.
    mostWaiting: big ? 6_000_000 : 1_500_000,
  };
}

/**
 * What a picture `width` by `height` is sent at (#1031), by its size and not
 * the option's name, so a 1080p screen shared at Original size isn't sent
 * at 4K's rate: 2.5 Mbit/s at 30 frames a second; at 60, 8 Mbit/s up to
 * 1080p (6 to a server from before, as then), 12 up to 1440p, and 20 past it.
 */
export function bitsFor(fps: ScreenFps, width: number, height: number, newer: boolean): number {
  if (fps <= 30) return 2_500_000;
  const pixels = width * height;
  if (pixels <= 1920 * 1080) return newer ? 8_000_000 : 6_000_000;
  if (pixels <= 2560 * 1440) return 12_000_000;
  return 20_000_000;
}

/**
 * The options Share offers, biggest first: up to the biggest the server
 * allows, or Low and High from a server that doesn't say, or says one this
 * app doesn't know; Best and Original only where this computer's card
 * makes them (`biggest`).
 */
export function offeredQualities(serverAllows: string | null | undefined, biggest: ScreenQuality): ScreenQuality[] {
  const allowed = SCREEN_QUALITIES.find((quality) => quality === serverAllows) ?? "high";
  const rank = (quality: ScreenQuality) => SCREEN_QUALITIES.length - SCREEN_QUALITIES.indexOf(quality);
  return SCREEN_QUALITIES.filter((quality) => rank(quality) <= rank(allowed) && (!isBig(quality) || rank(quality) <= rank(biggest)));
}

/** A key frame at least this often, whatever the server asks: a player that lost its place finds it again. */
export const KEYFRAME_EVERY_MS = 10_000;

/**
 * The codec strings WebCodecs is asked for. H.264's is Constrained Baseline
 * at level 4.2, which reaches 1080p at 60 frames a second and which every
 * hardware encoder and phone decoder takes. A decoder set up for it plays
 * the bigger pictures too (measured in Chromium and WebKit, 2026-12-11).
 * AV1's is the Main profile at level 5.1, which covers 4K at 60 frames a
 * second, 8-bit (#1032); only a sharing app's graphics card makes it, never
 * the page.
 */
export const CODEC_STRING: Readonly<Record<ScreenCodec, string>> = { vp8: "vp8", avc1: "avc1.42E02A", av1: "av01.0.13M.08" };

/** Every format a share can be made in. */
export const EVERY_CODEC: readonly ScreenCodec[] = ["av1", "avc1", "vp8"];

/**
 * Which of a sharing app's shell's formats its graphics card makes: its
 * H.264 and its AV1 (#1032) always do; its VP8 is the processor's.
 */
export function shellCardMakes(codecs: readonly ScreenCodec[]): Set<ScreenCodec> {
  return new Set(codecs.filter((codec) => codec === "avc1" || codec === "av1"));
}

/**
 * The H.264 level an encoder is asked for at `width` by `height` and `fps`:
 * 4.2 up to 1080p at 60, 5.1 up to 1440p at 60, and 5.2 to 4K at 60, by the
 * standard's largest picture and most macroblocks a second for each. An
 * engine turns away a size past its level.
 */
export function h264For(width: number, height: number, fps: number): string {
  const blocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  if (blocks <= 8_704 && blocks * fps <= 522_240) return CODEC_STRING.avc1;
  if (blocks <= 36_864 && blocks * fps <= 983_040) return "avc1.42E033";
  return "avc1.42E034";
}

/**
 * A picture's size, fitted inside `maxWidth`×`maxHeight` with its shape kept,
 * never made bigger, and in even numbers, which every encoder wants.
 */
export function fitWithin(width: number, height: number, maxWidth: number, maxHeight: number): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 2, height: 2 };
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  const even = (value: number) => Math.max(2, Math.floor((value * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/** The encoder's settings for one format at one option and the size it's sent at. */
export function encoderConfig(codec: ScreenCodec, speed: ScreenSpeed, width: number, height: number, hardware: boolean): VideoEncoderConfig {
  const config: VideoEncoderConfig = {
    codec: codec === "avc1" ? h264For(width, height, speed.fps) : CODEC_STRING[codec],
    width,
    height,
    bitrate: bitsFor(speed.fps, width, height, speed.newer),
    framerate: speed.fps,
    latencyMode: "realtime",
    bitrateMode: "variable",
    hardwareAcceleration: hardware ? "prefer-hardware" : "no-preference",
  };
  if (codec === "avc1") config.avc = { format: "annexb" };
  // Newer engines read what the picture is mostly; older ones ignore it.
  Reflect.set(config, "contentHint", speed.hint === "detail" ? "text" : "motion");
  return config;
}

/**
 * The decoder's settings for one format. AV1's asks for the graphics card
 * (#1032), so an engine that would play it only on the processor says it
 * can't, and the watcher is sent H.264.
 */
export function decoderConfig(codec: ScreenCodec): VideoDecoderConfig {
  const config: VideoDecoderConfig = { codec: CODEC_STRING[codec], optimizeForLatency: true };
  if (codec === "av1") config.hardwareAcceleration = "prefer-hardware";
  return config;
}
