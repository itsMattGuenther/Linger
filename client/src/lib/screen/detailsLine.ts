import { useEffect, useState, useSyncExternalStore } from "react";
import { ShareReader, shareLine, WatchReader, watchLine } from "./details";
import { shareMeter } from "./share";
import { watchMeter } from "./watch";

/**
 * The details line under a share (#1028): whether it's shown, kept on this
 * computer for your share's box and every watched screen alike, off until
 * it's turned on (Matt, 2026-12-10); and the line itself, read once a second
 * while it's shown and never otherwise.
 */
const SHOWN_KEY = "linger.next.screenDetails";
let shown = readShown();
const listeners = new Set<() => void>();

function readShown(): boolean {
  try {
    return localStorage.getItem(SHOWN_KEY) === "shown";
  } catch {
    return false;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Turned on or off in another of your windows: this one follows.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== SHOWN_KEY && event.key !== null) return;
    const now = readShown();
    if (now === shown) return;
    shown = now;
    for (const listener of listeners) listener();
  });
}

/** Whether the details line is shown. */
export function useDetailsShown(): boolean {
  return useSyncExternalStore(subscribe, () => shown);
}

/** Show the details line or hide it, kept for next time. */
export function setDetailsShown(next: boolean): void {
  shown = next;
  try {
    if (next) localStorage.setItem(SHOWN_KEY, "shown");
    else localStorage.removeItem(SHOWN_KEY);
  } catch {
    // Not kept; it still holds until the app closes.
  }
  for (const listener of listeners) listener();
}

/** How often the line is read again. */
export const DETAILS_EVERY_MS = 1_000;

/**
 * A line read from a meter once a second while `on`: null until the first
 * second has been counted, and while there's nothing to read.
 */
function useLine<Meter, Reader extends { meter: Meter; read: (now: number) => Reading }, Reading>(
  on: boolean,
  meterNow: () => Meter | null,
  readerFor: (meter: Meter) => Reader,
  words: (reading: Reading) => string,
): string | null {
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    if (!on) {
      setLine(null);
      return;
    }
    let reader: Reader | null = null;
    const look = () => {
      const meter = meterNow();
      if (!meter) {
        reader = null;
        setLine(null);
        return;
      }
      // A new share or watch: its first reading starts the count, and says nothing yet.
      if (reader?.meter !== meter) {
        reader = readerFor(meter);
        reader.read(performance.now());
        setLine(null);
        return;
      }
      setLine(words(reader.read(performance.now())));
    };
    look();
    const timer = window.setInterval(look, DETAILS_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [on, meterNow, readerFor, words]);
  return line;
}

const shareReader = (meter: NonNullable<ReturnType<typeof shareMeter>>) => new ShareReader(meter);
const watchReader = (meter: NonNullable<ReturnType<typeof watchMeter>>) => new WatchReader(meter);

/** Your share's details, from this window's share, while `on`. */
export function useShareLine(on: boolean): string | null {
  return useLine(on, shareMeter, shareReader, shareLine);
}

/** The watched screen's details, from this window's watch, while `on`. */
export function useWatchLine(on: boolean): string | null {
  return useLine(on, watchMeter, watchReader, watchLine);
}
